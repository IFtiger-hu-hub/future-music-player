import { useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CanonicalTrack, FallbackResolutionInfo } from '../types/music';
import { getGatewayTelemetryStats } from '../services/musicGateway';
import {
  getPlaybackClockMs,
  MAX_RESOLVED_STREAM_CACHE_ENTRIES,
  resolvedStreamCache,
  subscribePlaybackClock,
} from './streamCache';
import { getTrackByIdO1, getTrackIndex } from './trackIndex';
import { PerformanceStats, PlayerState } from './slices/types';
import { StoreApi, UseBoundStore } from 'zustand';

export function createPlayerSelectors(
  useStore: UseBoundStore<StoreApi<PlayerState>>
) {
  /**
   * Subscribes to playback progress (in ms) quantized to `quantizeMs` (default: 0 = raw clock ticks)
   * via the lightweight external `playbackClock` observable, decoupling progress bars/readouts
   * from the Zustand library state graph.
   */
  function usePlaybackProgress(quantizeMs = 0): number {
    return useSyncExternalStore(
      subscribePlaybackClock,
      () => {
        const raw = getPlaybackClockMs() || useStore.getState().currentTimeMs;
        return quantizeMs > 1 ? Math.floor(raw / quantizeMs) * quantizeMs : raw;
      },
      () => 0
    );
  }

  /**
   * Re-renders at most once per second (1Hz) for tabular duration / elapsed-time labels.
   */
  function usePlaybackSeconds(): number {
    return useStore((s) => Math.floor(s.currentTimeMs / 1000));
  }

  /**
   * Shallow-memoized active track + resolved source + fallback badge state.
   * Never re-renders on `currentTimeMs` ticks!
   */
  function useActiveTrack() {
    return useStore(
      useShallow((s) => ({
        currentTrack: s.currentTrack,
        activeSource: s.activeSourceForPlayback,
        activeFallback: s.activeFallback,
        isPlaying: s.isPlaying,
        isResolvingAudio: s.isResolvingAudio,
        isBuffering: s.isBuffering,
      }))
    );
  }

  /**
   * Shallow-memoized playback transport actions & mode (zero re-render on progress ticks).
   */
  function usePlaybackTransport() {
    return useStore(
      useShallow((s) => ({
        isPlaying: s.isPlaying,
        playMode: s.playMode,
        volume: s.volume,
        togglePlay: s.togglePlay,
        nextTrack: s.nextTrack,
        prevTrack: s.prevTrack,
        cyclePlayMode: s.cyclePlayMode,
        setVolume: s.setVolume,
        seekToMs: s.seekToMs,
      }))
    );
  }

  /**
   * Shallow-memoized multi-source connection & sync statuses for Sources Hub / TopSourceBar.
   */
  function useSourceStatuses() {
    return useStore(
      useShallow((s) => ({
        sources: s.sources,
        activeSourceFilter: s.activeSourceFilter,
        isSyncingHuawei: s.isSyncingHuawei,
        isSyncingNetease: s.isSyncingNetease,
        isSyncingWebdav: s.isSyncingWebdav,
        isScanningLocal: s.isScanningLocal,
      }))
    );
  }

  /**
   * O(1) Map-backed single-track selector by `trackId`.
   */
  function useLibraryTrackById(trackId: string): CanonicalTrack | undefined {
    return useStore((s) => getTrackByIdO1(s.tracks, trackId));
  }

  /**
   * Returns current cross-source fallback metadata when playing a fallback-resolved track.
   */
  function useFallbackStatus(): FallbackResolutionInfo | null {
    return useStore((s) => s.activeFallback);
  }

  /**
   * Live memory & cache efficiency telemetry for SettingsView / Performance diagnostics.
   * Never re-renders on `currentTimeMs` ticks!
   */
  function usePerformanceStats(): PerformanceStats {
    return useStore(
      useShallow((s) => {
        const idx = getTrackIndex(s.tracks);
        const streamStats = resolvedStreamCache.getStats();
        const gwStats = getGatewayTelemetryStats();
        // ~0.65 KB average metadata footprint per CanonicalTrack object in V8/JSC
        const estimatedTrackMemoryKb = Math.round(s.tracks.length * 0.65);

        return {
          trackCount: s.tracks.length,
          playlistCount: s.playlists.length,
          queueCount: s.playQueue.length,
          favoriteCount: idx.favoriteCount,
          streamCacheSize: streamStats.size,
          streamCacheMax: MAX_RESOLVED_STREAM_CACHE_ENTRIES,
          gatewayLyricsCacheSize: gwStats.lyricsCache.size,
          gatewayUrlCacheSize: gwStats.resolvedUrlCache.size,
          inflightRequests: gwStats.inflightCount,
          estimatedTrackMemoryKb,
        };
      })
    );
  }

  return {
    usePlaybackProgress,
    usePlaybackSeconds,
    useActiveTrack,
    usePlaybackTransport,
    useSourceStatuses,
    useLibraryTrackById,
    useFallbackStatus,
    usePerformanceStats,
  };
}
