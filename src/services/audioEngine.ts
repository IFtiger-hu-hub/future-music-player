import { CanonicalTrack, EqualizerBand } from '../types/music';

const AUDIO_SEEK_EVENT = 'future-audio-seek';
const MAX_TRACKED_OBJECT_URLS = 32;

let lastMediaMetadataKey = '';
const trackedObjectUrls = new Set<string>();

function inferArtworkMime(url: string): string {
  const lower = url.split('?')[0].toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.avif')) return 'image/avif';
  return 'image/jpeg';
}

/**
 * Tracks a `blob:` ObjectURL in a bounded registry, automatically revoking the oldest
 * entry when exceeding `MAX_TRACKED_OBJECT_URLS` so audio/artwork blobs never leak in RAM.
 */
export function trackObjectUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  if (!url.startsWith('blob:')) return url;

  if (trackedObjectUrls.has(url)) {
    trackedObjectUrls.delete(url);
    trackedObjectUrls.add(url);
    return url;
  }

  trackedObjectUrls.add(url);
  while (trackedObjectUrls.size > MAX_TRACKED_OBJECT_URLS) {
    const oldest = trackedObjectUrls.values().next().value;
    if (!oldest) break;
    revokeObjectUrlIfNeeded(oldest);
  }
  return url;
}

/**
 * Safely revokes a `blob:` ObjectURL if valid and removes it from the active registry.
 */
export function revokeObjectUrlIfNeeded(url?: string | null): boolean {
  if (!url || !url.startsWith('blob:')) return false;
  trackedObjectUrls.delete(url);
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
      return true;
    }
  } catch {
    // Ignore invalid or already revoked blob URLs
  }
  return false;
}

/**
 * Revokes all currently tracked `blob:` ObjectURLs (for teardown / cache flush).
 */
export function revokeAllTrackedObjectUrls(): number {
  let count = 0;
  for (const url of Array.from(trackedObjectUrls)) {
    if (revokeObjectUrlIfNeeded(url)) {
      count += 1;
    }
  }
  trackedObjectUrls.clear();
  return count;
}

export function getTrackedObjectUrlCount(): number {
  return trackedObjectUrls.size;
}

/**
 * Releases any `blob:` source attached to an `HTMLAudioElement` before switching streams.
 */
export function releaseAudioElementSource(audioElement: HTMLAudioElement | null): void {
  if (!audioElement) return;
  const currentSrc = audioElement.currentSrc || audioElement.src;
  if (currentSrc && currentSrc.startsWith('blob:')) {
    try {
      audioElement.pause();
      audioElement.removeAttribute('src');
      audioElement.load();
    } catch {
      // ignore
    }
    revokeObjectUrlIfNeeded(currentSrc);
  }
}

/**
 * Dispatch a playback seek command (in milliseconds) to the active HTML5 <audio> element.
 */
export function dispatchAudioSeek(targetMs: number) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<number>(AUDIO_SEEK_EVENT, { detail: Math.max(0, targetMs) })
  );
}

/**
 * Subscribe to playback seek commands. Returns an unsubscribe function.
 */
export function subscribeAudioSeek(onSeekMs: (targetMs: number) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: Event) => {
    const custom = e as CustomEvent<number>;
    if (typeof custom.detail === 'number' && Number.isFinite(custom.detail)) {
      onSeekMs(custom.detail);
    }
  };
  window.addEventListener(AUDIO_SEEK_EVENT, handler);
  return () => window.removeEventListener(AUDIO_SEEK_EVENT, handler);
}

export function updateMediaSessionPosition(params: {
  isPlaying: boolean;
  currentTimeSec?: number;
  durationSec?: number;
}) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const { isPlaying, currentTimeSec, durationSec } = params;
  try {
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    if (
      typeof durationSec === 'number' &&
      Number.isFinite(durationSec) &&
      durationSec > 0 &&
      typeof currentTimeSec === 'number' &&
      Number.isFinite(currentTimeSec) &&
      'setPositionState' in navigator.mediaSession
    ) {
      // W3C Media Session spec requires playbackRate > 0; paused state is conveyed via playbackState
      navigator.mediaSession.setPositionState({
        duration: durationSec,
        playbackRate: 1.0,
        position: Math.max(0, Math.min(durationSec, currentTimeSec)),
      });
    }
  } catch {
    // Ignore unsupported mediaSession actions on older webviews
  }
}

/**
 * Update system native Media Session API (Windows SMTC, macOS Now Playing, Linux MPRIS / WebKitGTK)
 */
export function updateNativeMediaSession(params: {
  track: CanonicalTrack;
  isPlaying: boolean;
  currentTimeSec?: number;
  durationSec?: number;
}) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const { track, isPlaying, currentTimeSec, durationSec } = params;

  try {
    const artist = track.artists.join(' / ');
    const album = track.album || 'Future Music';
    const metadataKey = `${track.id}|${track.title}|${artist}|${album}|${track.coverUrl}`;
    if (metadataKey !== lastMediaMetadataKey) {
      lastMediaMetadataKey = metadataKey;
      const mime = inferArtworkMime(track.coverUrl || '');
      const artwork = track.coverUrl
        ? [
            { src: track.coverUrl, sizes: '300x300', type: mime },
            { src: track.coverUrl, sizes: '512x512', type: mime },
          ]
        : [];
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist,
          album,
          artwork,
        });
      }
    }

    updateMediaSessionPosition({ isPlaying, currentTimeSec, durationSec });
  } catch {
    // Ignore unsupported mediaSession actions on older webviews
  }
}

/**
 * Register global Media Session hardware keyboard / OS notification action handlers.
 * Returns a cleanup function that unregisters all registered handlers.
 */
export function setupMediaSessionActionHandlers(handlers: {
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekTo: (sec: number) => void;
  getCurrentTimeSec: () => number;
}): () => void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return () => {};
  }
  const registeredActions: MediaSessionAction[] = [];
  const bind = (
    action: MediaSessionAction,
    fn: MediaSessionActionHandler
  ) => {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
      registeredActions.push(action);
    } catch {
      // Ignore individual unsupported actions on older WebViews
    }
  };

  bind('play', () => handlers.onPlay());
  bind('pause', () => handlers.onPause());
  bind('previoustrack', () => handlers.onPrev());
  bind('nexttrack', () => handlers.onNext());
  bind('seekto', (details) => {
    if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      handlers.onSeekTo(Math.max(0, details.seekTime));
    }
  });
  bind('seekbackward', (details) => {
    const skip = details.seekOffset || 10;
    const current = handlers.getCurrentTimeSec();
    handlers.onSeekTo(Math.max(0, (Number.isFinite(current) ? current : 0) - skip));
  });
  bind('seekforward', (details) => {
    const skip = details.seekOffset || 10;
    const current = handlers.getCurrentTimeSec();
    handlers.onSeekTo((Number.isFinite(current) ? current : 0) + skip);
  });

  return () => {
    for (const action of registeredActions) {
      try {
        navigator.mediaSession.setActionHandler(action, null);
      } catch {
        // ignore
      }
    }
  };
}

interface MediaElementBinding {
  ctx: AudioContext;
  sourceNode: MediaElementAudioSourceNode;
}

/**
 * Web Audio API 10-Band Peaking Parametric Equalizer Graph Controller with Smooth Gain Ramping.
 * Reuses `AudioContext` + `MediaElementAudioSourceNode` per `<audio>` element via `WeakMap`
 * so remounting or re-attaching never leaks AudioContexts or throws `InvalidStateError`.
 */
export class ParametricEqualizerEngine {
  private static readonly elementBindings = new WeakMap<
    HTMLAudioElement,
    MediaElementBinding
  >();

  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private gainNode: GainNode | null = null;
  private attachedElement: HTMLAudioElement | null = null;

  isAttached(): boolean {
    return Boolean(
      this.ctx &&
        this.ctx.state !== 'closed' &&
        this.attachedElement &&
        this.filters.length > 0
    );
  }

  getDiagnostics(): {
    attached: boolean;
    contextState: AudioContextState | 'detached';
    filterCount: number;
    trackedBlobUrls: number;
  } {
    return {
      attached: this.isAttached(),
      contextState: this.ctx ? this.ctx.state : 'detached',
      filterCount: this.filters.length,
      trackedBlobUrls: trackedObjectUrls.size,
    };
  }

  attach(audioElement: HTMLAudioElement, bands: EqualizerBand[]) {
    if (
      typeof window !== 'undefined' &&
      !window.location.protocol.startsWith('http')
    ) {
      return;
    }

    // Fast path: already attached to the exact same <audio> element with matching band count
    if (
      this.attachedElement === audioElement &&
      this.ctx &&
      this.ctx.state !== 'closed' &&
      this.filters.length === bands.length
    ) {
      this.updateBands(bands);
      return;
    }

    // Disconnect previous filter chain before rewiring
    this.disconnectFilterChainOnly();

    let createdFreshContext: AudioContext | null = null;
    try {
      let binding = ParametricEqualizerEngine.elementBindings.get(audioElement);
      if (!binding || binding.ctx.state === 'closed') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return;

        createdFreshContext = new AudioCtx();
        const sourceNode = createdFreshContext.createMediaElementSource(audioElement);
        binding = { ctx: createdFreshContext, sourceNode };
        ParametricEqualizerEngine.elementBindings.set(audioElement, binding);
      } else {
        try {
          binding.sourceNode.disconnect();
        } catch {
          // ignore if not currently connected
        }
      }

      const { ctx, sourceNode } = binding;
      const filters = bands.map((band) => {
        const filter = ctx.createBiquadFilter();
        filter.type = 'peaking';
        filter.frequency.value = band.freqHz;
        filter.Q.value = 1.4;
        filter.gain.value = band.gainDb;
        return filter;
      });

      const gainNode = ctx.createGain();
      try {
        gainNode.gain.setValueAtTime(1.0, ctx.currentTime);
      } catch {
        gainNode.gain.value = 1.0;
      }

      let prevNode: AudioNode = sourceNode;
      for (const f of filters) {
        prevNode.connect(f);
        prevNode = f;
      }
      prevNode.connect(gainNode);
      gainNode.connect(ctx.destination);

      this.ctx = ctx;
      this.sourceNode = sourceNode;
      this.filters = filters;
      this.gainNode = gainNode;
      this.attachedElement = audioElement;
    } catch {
      if (createdFreshContext) {
        createdFreshContext.close().catch(() => {});
      }
      this.ctx = null;
      this.sourceNode = null;
      this.filters = [];
      this.gainNode = null;
      this.attachedElement = null;
    }
  }

  updateBands(bands: EqualizerBand[]) {
    if (!this.filters.length || !this.ctx || this.ctx.state === 'closed') return;
    const now = this.ctx.currentTime;
    bands.forEach((band, idx) => {
      const filter = this.filters[idx];
      if (filter) {
        if (filter.frequency.value !== band.freqHz) {
          filter.frequency.value = band.freqHz;
        }
        try {
          filter.gain.setTargetAtTime(band.gainDb, now, 0.015);
        } catch {
          filter.gain.value = band.gainDb;
        }
      }
    });
  }

  microFadeOut(durationMs = 60) {
    if (!this.gainNode || !this.ctx || this.ctx.state === 'closed') return;
    try {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(0.01, now + durationMs / 1000);
    } catch {}
  }

  microFadeIn(durationMs = 80) {
    if (!this.gainNode || !this.ctx || this.ctx.state === 'closed') return;
    try {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(0.01, now);
      this.gainNode.gain.linearRampToValueAtTime(1.0, now + durationMs / 1000);
    } catch {}
  }

  resumeIfNeeded() {
    if (this.ctx?.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private disconnectFilterChainOnly() {
    for (const f of this.filters) {
      try {
        f.disconnect();
      } catch {
        // ignore
      }
    }
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {
        // ignore
      }
    }
    this.filters = [];
    this.gainNode = null;
  }

  dispose(closeContext = false) {
    const prevElement = this.attachedElement;
    const prevCtx = this.ctx;
    const prevSource = this.sourceNode;

    this.disconnectFilterChainOnly();

    if (prevSource) {
      try {
        prevSource.disconnect();
        if (!closeContext && prevCtx && prevCtx.state !== 'closed') {
          // Keep direct pass-through alive if the <audio> element remains mounted
          prevSource.connect(prevCtx.destination);
        }
      } catch {
        // ignore
      }
    }

    if (closeContext && prevCtx) {
      if (prevElement) {
        ParametricEqualizerEngine.elementBindings.delete(prevElement);
      }
      if (prevCtx.state !== 'closed') {
        prevCtx.close().catch(() => {});
      }
    }

    this.ctx = null;
    this.sourceNode = null;
    this.attachedElement = null;
  }
}
