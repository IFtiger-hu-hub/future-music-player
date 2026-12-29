import { LyricLine, SourceId } from '../../types/music';
import { LruCache } from '../../utils/lruCache';
import { revokeObjectUrlIfNeeded } from '../audioEngine';
import { isTestMode } from './bridgeRuntime';
import {
  GatewayTelemetryStats,
  HuaweiPlaylistDetailResult,
  HuaweiRecommendedPlaylistCard,
  ResolvedStreamResult,
} from './types';

const GATEWAY_REQUEST_TIMEOUT_MS = 18_000;

export const lyricLruCache = new LruCache<string, LyricLine[]>({
  maxEntries: 96,
  ttlMs: 30 * 60 * 1000,
});

export const resolvedUrlLruCache = new LruCache<string, ResolvedStreamResult>({
  maxEntries: 128,
  ttlMs: 8 * 60 * 1000,
  onEvict: (_key, val) => {
    revokeObjectUrlIfNeeded(val.streamUrl);
  },
});

export const playlistDetailLruCache = new LruCache<
  string,
  HuaweiPlaylistDetailResult
>({
  maxEntries: 32,
  ttlMs: 8 * 60 * 1000,
});

export const recommendationsLruCache = new LruCache<
  string,
  HuaweiRecommendedPlaylistCard[]
>({
  maxEntries: 16,
  ttlMs: 10 * 60 * 1000,
});

const inflightRequests = new Map<string, Promise<unknown>>();
const activeChannelControllers = new Map<string, AbortController>();

/**
 * Deduplicates concurrent identical async operations by `key`.
 * Automatically removes `key` once the Promise settles.
 */
export function dedupeInflightRequest<T>(
  key: string,
  factory: () => Promise<T>
): Promise<T> {
  const existing = inflightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = factory().finally(() => {
    if (inflightRequests.get(key) === promise) {
      inflightRequests.delete(key);
    }
  });
  inflightRequests.set(key, promise);
  return promise;
}

/**
 * Aborts any superseded in-flight HTTP request in `channel` and creates a fresh
 * `AbortController` with automatic timeout cleanup.
 */
export function acquireChannelAbortSignal(
  channel: string,
  options?: { supersedePrevious?: boolean; timeoutMs?: number }
): { signal: AbortSignal; release: () => void } {
  const supersede = options?.supersedePrevious ?? true;
  if (supersede) {
    const prev = activeChannelControllers.get(channel);
    if (prev) {
      prev.abort();
      activeChannelControllers.delete(channel);
    }
  }

  const controller = new AbortController();
  if (supersede) {
    activeChannelControllers.set(channel, controller);
  }

  const timeoutMs = options?.timeoutMs ?? GATEWAY_REQUEST_TIMEOUT_MS;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  const release = () => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (activeChannelControllers.get(channel) === controller) {
      activeChannelControllers.delete(channel);
    }
  };

  return { signal: controller.signal, release };
}

export function abortGatewayChannel(channel: string): boolean {
  const controller = activeChannelControllers.get(channel);
  if (!controller) return false;
  controller.abort();
  activeChannelControllers.delete(channel);
  return true;
}

export function clearGatewayCaches(): void {
  lyricLruCache.clear();
  resolvedUrlLruCache.clear();
  playlistDetailLruCache.clear();
  recommendationsLruCache.clear();
  for (const ctrl of activeChannelControllers.values()) {
    ctrl.abort();
  }
  activeChannelControllers.clear();
  inflightRequests.clear();
}

export function getGatewayTelemetryStats(): GatewayTelemetryStats {
  return {
    lyricsCache: lyricLruCache.getStats(),
    resolvedUrlCache: resolvedUrlLruCache.getStats(),
    playlistCache: playlistDetailLruCache.getStats(),
    recommendationsCache: recommendationsLruCache.getStats(),
    inflightCount: inflightRequests.size,
    activeAbortChannels: activeChannelControllers.size,
  };
}

export function hydrateAndCacheResolvedStream(
  source: SourceId,
  cacheKey: string,
  lyricKey: string,
  normalized: ResolvedStreamResult
): ResolvedStreamResult {
  if (Array.isArray(normalized.lyrics) && normalized.lyrics.length > 0) {
    lyricLruCache.set(lyricKey, normalized.lyrics);
  } else {
    const cachedLyrics = lyricLruCache.get(lyricKey);
    if (cachedLyrics && cachedLyrics.length > 0) {
      normalized = { ...normalized, lyrics: cachedLyrics };
    }
  }
  if (normalized.ok && normalized.streamUrl && !isTestMode()) {
    resolvedUrlLruCache.set(`${source}:${cacheKey}`, normalized);
  }
  return normalized;
}
