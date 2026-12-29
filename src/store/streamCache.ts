import { AudioQuality, LyricLine } from '../types/music';
import { LruCache } from '../utils/lruCache';
import { revokeObjectUrlIfNeeded } from '../services/audioEngine';

export const RESOLVED_STREAM_CACHE_TTL_MS = 10 * 60 * 1000;
export const MAX_RESOLVED_STREAM_CACHE_ENTRIES = 128;

export interface CachedResolvedStream {
  url: string;
  durationSeconds?: number;
  lyrics?: LyricLine[];
  contentCode?: string;
  isPreview?: boolean;
  quality?: AudioQuality;
  formatLabel?: string;
  ts: number;
}

/**
 * Memory-bounded LRU cache for resolved playback URLs and synced lyrics.
 * Automatically revokes any `blob:` URLs upon eviction or cache flush.
 */
export const resolvedStreamCache = new LruCache<string, CachedResolvedStream>({
  maxEntries: MAX_RESOLVED_STREAM_CACHE_ENTRIES,
  ttlMs: RESOLVED_STREAM_CACHE_TTL_MS,
  onEvict: (_key, entry) => {
    revokeObjectUrlIfNeeded(entry.url);
  },
});

// ============================================================================
// Lightweight Playback Progress Clock (Decoupled from Heavy Library Re-Renders)
// ============================================================================

type PlaybackClockListener = (timeMs: number) => void;

let latestClockTimeMs = 0;
const clockListeners = new Set<PlaybackClockListener>();

export function emitPlaybackClock(timeMs: number): void {
  latestClockTimeMs = timeMs;
  if (clockListeners.size === 0) return;
  for (const listener of clockListeners) {
    listener(timeMs);
  }
}

export function getPlaybackClockMs(): number {
  return latestClockTimeMs;
}

export function subscribePlaybackClock(
  listener: PlaybackClockListener
): () => void {
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
  };
}
