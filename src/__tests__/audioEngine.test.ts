import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getTrackedObjectUrlCount,
  ParametricEqualizerEngine,
  revokeAllTrackedObjectUrls,
  revokeObjectUrlIfNeeded,
  setupMediaSessionActionHandlers,
  trackObjectUrl,
} from '../services/audioEngine';
import {
  abortGatewayChannel,
  acquireChannelAbortSignal,
  clearGatewayCaches,
  dedupeInflightRequest,
} from '../services/musicGateway';
import { LruCache } from '../utils/lruCache';

describe('audioEngine MediaSession cleanup, Web Audio node reuse, and memory-bounded caches', () => {
  afterEach(() => {
    revokeAllTrackedObjectUrls();
    clearGatewayCaches();
    vi.restoreAllMocks();
  });

  it('registers seek action handlers using live currentTimeSec and cleans up on unregister', () => {
    const handlers = new Map<string, ((details: any) => void) | null>();
    const originalMediaSession = (navigator as any).mediaSession;

    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        setActionHandler: vi.fn((action: string, cb: any) => {
          handlers.set(action, cb);
        }),
      },
    });

    const onSeekTo = vi.fn();
    let liveSec = 42;
    const cleanup = setupMediaSessionActionHandlers({
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onPrev: vi.fn(),
      onNext: vi.fn(),
      onSeekTo,
      getCurrentTimeSec: () => liveSec,
    });

    handlers.get('seekforward')?.({ seekOffset: 10 });
    expect(onSeekTo).toHaveBeenCalledWith(52);

    liveSec = 15;
    handlers.get('seekbackward')?.({ seekOffset: 5 });
    expect(onSeekTo).toHaveBeenCalledWith(10);

    cleanup();
    expect(handlers.get('play')).toBeNull();
    expect(handlers.get('seekforward')).toBeNull();
    expect(handlers.get('seekbackward')).toBeNull();

    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: originalMediaSession,
    });
  });

  it('disposes ParametricEqualizerEngine cleanly and reports detached state', () => {
    const engine = new ParametricEqualizerEngine();
    expect(engine.isAttached()).toBe(false);
    engine.dispose();
    expect(engine.isAttached()).toBe(false);
  });

  it('reuses AudioContext and MediaElementSourceNode across EQ re-attaches without leaking contexts', () => {
    let createdContexts = 0;
    let createSourceCalls = 0;

    class MockAudioContext {
      state: AudioContextState = 'running';
      currentTime = 0;
      destination = {} as AudioDestinationNode;
      constructor() {
        createdContexts += 1;
      }
      createMediaElementSource = vi.fn(() => {
        createSourceCalls += 1;
        return {
          connect: vi.fn(),
          disconnect: vi.fn(),
        } as unknown as MediaElementAudioSourceNode;
      });
      createBiquadFilter = vi.fn(
        () =>
          ({
            type: 'peaking',
            frequency: { value: 0 },
            Q: { value: 1.4 },
            gain: { value: 0, setTargetAtTime: vi.fn() },
            connect: vi.fn(),
            disconnect: vi.fn(),
          }) as unknown as BiquadFilterNode
      );
      createGain = vi.fn(
        () =>
          ({
            gain: {
              value: 1,
              setValueAtTime: vi.fn(),
              cancelScheduledValues: vi.fn(),
              linearRampToValueAtTime: vi.fn(),
            },
            connect: vi.fn(),
            disconnect: vi.fn(),
          }) as unknown as GainNode
      );
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = 'closed';
      });
    }

    const prevAudioCtx = window.AudioContext;
    (window as any).AudioContext = MockAudioContext;

    try {
      const audioEl = document.createElement('audio');
      const bands = [
        { freqHz: 60, label: '60Hz', gainDb: 2 },
        { freqHz: 1000, label: '1kHz', gainDb: -1 },
      ];

      const engineA = new ParametricEqualizerEngine();
      engineA.attach(audioEl, bands);
      expect(engineA.isAttached()).toBe(true);
      expect(createdContexts).toBe(1);
      expect(createSourceCalls).toBe(1);

      // Calling attach again on the same element reuses filter nodes in place
      engineA.attach(audioEl, [
        { freqHz: 60, label: '60Hz', gainDb: 4 },
        { freqHz: 1000, label: '1kHz', gainDb: 1 },
      ]);
      expect(createdContexts).toBe(1);
      expect(createSourceCalls).toBe(1);

      // Disposing without closing context and attaching a new EQ instance reuses WeakMap binding
      engineA.dispose(false);
      expect(engineA.isAttached()).toBe(false);

      const engineB = new ParametricEqualizerEngine();
      engineB.attach(audioEl, bands);
      expect(engineB.isAttached()).toBe(true);
      expect(createdContexts).toBe(1);
      expect(createSourceCalls).toBe(1);

      engineB.dispose(true);
      expect(engineB.isAttached()).toBe(false);
    } finally {
      (window as any).AudioContext = prevAudioCtx;
    }
  });

  it('tracks and revokes blob: ObjectURLs with strict capacity bounds', () => {
    const originalRevoke = (URL as any).revokeObjectURL;
    const revokeSpy = vi.fn();
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeSpy,
    });

    try {
      for (let i = 0; i < 36; i++) {
        trackObjectUrl(`blob:http://localhost/track-${i}`);
      }
      // Bounded to MAX_TRACKED_OBJECT_URLS = 32; oldest 4 must have been auto-revoked
      expect(getTrackedObjectUrlCount()).toBe(32);
      expect(revokeSpy).toHaveBeenCalledTimes(4);

      expect(revokeObjectUrlIfNeeded('https://example.com/normal.flac')).toBe(
        false
      );
      expect(revokeObjectUrlIfNeeded('blob:http://localhost/track-35')).toBe(
        true
      );
      expect(getTrackedObjectUrlCount()).toBe(31);

      const remaining = revokeAllTrackedObjectUrls();
      expect(remaining).toBe(31);
      expect(getTrackedObjectUrlCount()).toBe(0);
    } finally {
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: originalRevoke,
      });
    }
  });

  it('enforces LRU cache capacity, TTL expiration, and AbortController request deduplication', async () => {
    const evicted: string[] = [];
    const cache = new LruCache<string, string>({
      maxEntries: 3,
      ttlMs: 500,
      onEvict: (k) => evicted.push(k),
    });

    cache.set('a', '1', undefined, 1000);
    cache.set('b', '2', undefined, 1000);
    cache.set('c', '3', undefined, 1000);
    // Touch 'a' so 'b' becomes least-recently-used
    expect(cache.get('a', 1100)).toBe('1');
    cache.set('d', '4', undefined, 1100);

    expect(evicted).toEqual(['b']);
    expect(cache.has('b', 1100)).toBe(false);
    expect(cache.get('c', 1600)).toBeUndefined(); // TTL expired at 1500ms

    // Test in-flight deduplication
    let executions = 0;
    const [r1, r2] = await Promise.all([
      dedupeInflightRequest('key-1', async () => {
        executions += 1;
        return 'shared-payload';
      }),
      dedupeInflightRequest('key-1', async () => {
        executions += 1;
        return 'duplicate';
      }),
    ]);
    expect(executions).toBe(1);
    expect(r1).toBe('shared-payload');
    expect(r2).toBe('shared-payload');

    // Test channel AbortController superseding
    const first = acquireChannelAbortSignal('search:test');
    expect(first.signal.aborted).toBe(false);
    const second = acquireChannelAbortSignal('search:test');
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(abortGatewayChannel('search:test')).toBe(true);
    expect(second.signal.aborted).toBe(true);
    second.release();
  });
});
