import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Heart,
  Loader2,
  SlidersHorizontal,
  Lock,
  Repeat,
  Repeat1,
  Shuffle,
  ListMusic,
  Volume2,
  VolumeX,
  Maximize2,
  Check,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { CanonicalTrack, NavSection, SourceId } from '../types/music';
import {
  ParametricEqualizerEngine,
  subscribeAudioSeek,
  updateMediaSessionPosition,
  updateNativeMediaSession,
} from '../services/audioEngine';
import { useSidebarCollapsed } from './shell/libraryViewTab';
import { registerDockElement } from './ui/dockRectBus';
import { ElasticLiquidPopover } from './ui/ElasticLiquidMenu';

const SOURCE_LABELS: Record<SourceId, { name: string; badge: string; short: string }> = {
  huawei: { name: '华为音乐 VIP', badge: '华为VIP', short: '华为' },
  local: { name: '本地曲库', badge: '本地', short: '本地' },
  netease: { name: '网易云音乐', badge: '网易云', short: '网易' },
  webdav: { name: 'WebDAV 私有云', badge: 'WebDAV', short: 'WebDAV' },
};

export function formatTransportTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function toCompactCoverUrl(url: string): string {
  if (!url) return url;
  return url
    .replace('music_cover_1000x1000.', 'music_cover_300x300.')
    .replace('music_cover_500x500.', 'music_cover_300x300.')
    .replace('-1000X1000-', '-240X240-')
    .replace('-600X600-', '-240X240-')
    .replace('w=1200', 'w=160')
    .replace('w=1000', 'w=160')
    .replace('w=800', 'w=160');
}

export interface TransportSignalMeta {
  codecLabel: string;
  sourceBadge: string;
  isFallback: boolean;
  isLossless: boolean;
}

/**
 * Derive audiophile codec & authorized source metadata for the transport bar.
 * Surfaces policy-compliant NetEase VIP/preview fallback to Huawei VIP, WebDAV, or Local.
 */
export function resolveTransportSignalMeta(
  track: CanonicalTrack,
  activeSource: SourceId
): TransportSignalMeta {
  const activeBinding =
    track.bindings.find((b) => b.source === activeSource) || track.bindings[0];
  const neteaseBinding = track.bindings.find((b) => b.source === 'netease');

  const isFallback =
    activeSource !== 'netease' &&
    Boolean(
      neteaseBinding &&
        (neteaseBinding.access === 'preview' ||
          track.id.startsWith('ncm_') ||
          /回退|替补/.test(track.version || ''))
    );

  const rawFormat = (activeBinding?.formatLabel || '').trim();
  const isHiRes =
    activeBinding?.quality === 'hires' ||
    /24-?bit|96k|192k|hi-?res/i.test(rawFormat);
  const isLossless =
    isHiRes ||
    activeBinding?.quality === 'lossless' ||
    /flac|wav|alac|ape|无损/i.test(rawFormat);

  let codecLabel = 'AAC 320k';
  if (isHiRes) {
    codecLabel =
      rawFormat && /\d/.test(rawFormat)
        ? rawFormat.replace(/^无损\s*/, '')
        : 'FLAC 24-bit';
  } else if (isLossless) {
    if (!rawFormat || rawFormat === 'FLAC' || rawFormat === '无损 FLAC') {
      codecLabel = activeSource === 'huawei' ? 'FLAC 24-bit' : 'FLAC 16-bit';
    } else {
      codecLabel = rawFormat.replace(/^无损\s*/, '');
    }
  } else if (rawFormat) {
    codecLabel = rawFormat;
  }

  const baseBadge =
    activeSource === 'netease' && activeBinding?.access === 'preview'
      ? '网易云·试听'
      : SOURCE_LABELS[activeSource]?.badge || '本地';

  const sourceBadge = isFallback
    ? `网易云·音源回退 → ${baseBadge}`
    : baseBadge;

  return {
    codecLabel,
    sourceBadge,
    isFallback,
    isLossless,
  };
}

/**
 * Razor-Thin Precision Scrubber:
 * - 3px resting height, 5px on hover.
 * - GPU-only `transform: scaleX(...)` progress & buffer fills (zero layout reflows).
 * - Imperative DOM-ref hover time-preview tooltip (zero React re-renders on pointer move).
 */
const TactileDockScrubber: React.FC<{
  totalDurationMs: number;
  bufferedPercent: number;
  seekToMs: (ms: number) => void;
}> = memo(({ totalDurationMs, bufferedPercent, seekToMs }) => {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipTextRef = useRef<HTMLSpanElement | null>(null);

  const calcPointerMetrics = useCallback((clientX: number) => {
    const el = barRef.current;
    if (!el) return { ratio: 0, localX: 0, width: 1 };
    const rect = el.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const rawX = clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, rawX / width));
    const clampedX = Math.max(18, Math.min(width - 18, rawX));
    return { ratio, localX: clampedX, width };
  }, []);

  const updateHoverTooltip = useCallback(
    (clientX: number) => {
      const { ratio, localX } = calcPointerMetrics(clientX);
      if (tooltipRef.current) {
        tooltipRef.current.style.transform = `translate3d(${localX.toFixed(1)}px, 0, 0) translateX(-50%)`;
      }
      if (tooltipTextRef.current) {
        const previewSec = Math.floor((ratio * totalDurationMs) / 1000);
        tooltipTextRef.current.textContent = formatTransportTime(previewSec);
      }
      return ratio;
    },
    [calcPointerMetrics, totalDurationMs]
  );

  const liveRatio =
    dragRatio !== null
      ? dragRatio
      : Math.min(1, Math.max(0, currentTimeMs / Math.max(1, totalDurationMs)));
  const bufferedRatio = Math.min(1, Math.max(0, bufferedPercent / 100));

  return (
    <div
      ref={barRef}
      role="slider"
      tabIndex={0}
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(totalDurationMs / 1000)}
      aria-valuenow={Math.round((liveRatio * totalDurationMs) / 1000)}
      onPointerEnter={(e) => {
        updateHoverTooltip(e.clientX);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const ratio = updateHoverTooltip(e.clientX);
        setDragRatio(ratio);
      }}
      onPointerMove={(e) => {
        const ratio = updateHoverTooltip(e.clientX);
        if (dragRatio !== null) {
          setDragRatio(ratio);
        }
      }}
      onPointerUp={(e) => {
        if (dragRatio === null) return;
        const { ratio } = calcPointerMetrics(e.clientX);
        setDragRatio(null);
        seekToMs(Math.floor(ratio * totalDurationMs));
      }}
      onPointerCancel={() => setDragRatio(null)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          seekToMs(Math.min(totalDurationMs, currentTimeMs + 5000));
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          seekToMs(Math.max(0, currentTimeMs - 5000));
        }
      }}
      className="relative flex-1 h-4 flex items-center cursor-pointer touch-none group/scrub focus-visible:outline-none"
    >
      {/* Hover Time-Preview Tooltip */}
      <div
        ref={tooltipRef}
        aria-hidden="true"
        style={{ willChange: 'transform, opacity' }}
        className={`pointer-events-none absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-[#14171F]/95 border border-white/12 shadow-md text-[10px] font-mono-tabular tabular-nums !text-white leading-none transition-opacity duration-120 z-40 ${
          dragRatio !== null
            ? 'opacity-100'
            : 'opacity-0 group-hover/scrub:opacity-100'
        }`}
      >
        <span ref={tooltipTextRef}>0:00</span>
      </div>

      {/* Razor-thin 3px -> 5px Scrub Track */}
      <div
        style={{
          backgroundColor:
            'color-mix(in srgb, var(--theme-text) 12%, transparent)',
        }}
        className="relative w-full h-[3px] group-hover/scrub:h-[5px] transition-[height] duration-150 rounded-full overflow-hidden"
      >
        {/* Buffered Fill */}
        <div
          style={{
            transform: `scaleX(${bufferedRatio.toFixed(4)})`,
            transformOrigin: 'left center',
            backgroundColor:
              'color-mix(in srgb, var(--theme-text) 18%, transparent)',
            willChange: 'transform',
          }}
          className="absolute inset-0 rounded-full transition-transform duration-300"
        />

        {/* Active Progress Fill */}
        <div
          style={{
            transform: `scaleX(${liveRatio.toFixed(4)})`,
            transformOrigin: 'left center',
            backgroundColor: 'var(--theme-text)',
            willChange: 'transform',
          }}
          className="absolute inset-0 rounded-full z-10 group-hover/scrub:!bg-[var(--theme-accent)] transition-colors duration-150"
        />
      </div>
    </div>
  );
});

/**
 * 1Hz Quantized Tabular Elapsed Time Readout.
 */
const DockElapsedTimeLabel: React.FC = memo(() => {
  const elapsedSec = usePlayerStore((s) => Math.floor(s.currentTimeMs / 1000));
  return (
    <span className="w-8 text-right text-[10.5px] font-mono-tabular tabular-nums text-[var(--theme-muted)] shrink-0">
      {formatTransportTime(elapsedSec)}
    </span>
  );
});

/**
 * Isolated HTML5 Audio + 10-Band Web Audio Parametric EQ Engine Host.
 * Subscribes only to structural playback slices (never `currentTimeMs`).
 */
const AudioEngineHost: React.FC<{
  onBufferedPercentChange: (pct: number) => void;
}> = memo(({ onBufferedPercentChange }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const activeSourceForPlayback = usePlayerStore((s) => s.activeSourceForPlayback);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const eqBands = usePlayerStore((s) => s.eqBands);
  const isStageOpen = usePlayerStore((s) => s.isStageOpen);
  const isDesktopLyricOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const setIsBuffering = usePlayerStore((s) => s.setIsBuffering);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const setCurrentTimeMs = usePlayerStore((s) => s.setCurrentTimeMs);
  const setTrackDurationSeconds = usePlayerStore((s) => s.setTrackDurationSeconds);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const eqEngineRef = useRef<ParametricEqualizerEngine | null>(null);
  const queuedSeekMsRef = useRef<number | null>(null);
  const recoveryKeyRef = useRef<string>('');
  const lastBufferedIntRef = useRef<number>(0);

  useEffect(() => {
    updateNativeMediaSession({
      track: currentTrack,
      isPlaying,
      durationSec: currentTrack.durationSeconds,
      currentTimeSec: usePlayerStore.getState().currentTimeMs / 1000,
    });
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    return () => {
      eqEngineRef.current?.dispose();
      eqEngineRef.current = null;
    };
  }, []);

  const initialResumePendingRef = useRef<boolean>(
    Boolean(
      usePlayerStore.getState().rememberPlaybackProgress &&
        usePlayerStore.getState().currentTimeMs > 500
    )
  );
  const prevTrackIdRef = useRef<string>(currentTrack.id);
  const prevAudioUrlRef = useRef<string | undefined>(currentTrack.audioUrl);

  useEffect(() => {
    const trackChanged = prevTrackIdRef.current !== currentTrack.id;
    const urlChanged = prevAudioUrlRef.current !== currentTrack.audioUrl;
    if (trackChanged || urlChanged) {
      prevAudioUrlRef.current = currentTrack.audioUrl;
      lastBufferedIntRef.current = 0;
      onBufferedPercentChange(0);
      setIsBuffering(false);
    }
    if (trackChanged) {
      prevTrackIdRef.current = currentTrack.id;
      initialResumePendingRef.current = false;
      queuedSeekMsRef.current = null;
      const el = audioRef.current;
      if (el) {
        try {
          el.pause();
          el.currentTime = 0;
        } catch {
          // ignore
        }
      }
      setCurrentTimeMs(0);
    }
  }, [
    currentTrack.id,
    currentTrack.audioUrl,
    onBufferedPercentChange,
    setCurrentTimeMs,
    setIsBuffering,
  ]);

  if (!eqEngineRef.current) {
    eqEngineRef.current = new ParametricEqualizerEngine();
  }

  useEffect(() => {
    eqEngineRef.current?.updateBands(eqBands);
  }, [eqBands]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume / 100));
  }, [volume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!currentTrack.audioUrl) {
      try {
        el.pause();
      } catch {
        // ignore in headless test environments
      }
      return;
    }
    if (isPlaying) {
      eqEngineRef.current?.attach(el, eqBands);
      eqEngineRef.current?.resumeIfNeeded();
      el.play().catch((err) => {
        if (err?.name !== 'AbortError') {
          usePlayerStore.setState({ isPlaying: false });
          setIsBuffering(false);
        }
      });
    } else {
      try {
        el.pause();
      } catch {
        // ignore in headless test environments
      }
    }
  }, [isPlaying, currentTrack.audioUrl, eqBands, setIsBuffering]);

  useEffect(() => {
    const inTauri =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    const needsHighFreqStoreSync =
      isStageOpen || (!inTauri && isDesktopLyricOpen);
    if (!isPlaying || !needsHighFreqStoreSync) return;
    let rafId = 0;
    let lastDispatchedMs = -1;
    const tick = () => {
      const el = audioRef.current;
      if (
        el &&
        !el.paused &&
        el.readyState >= 1 &&
        Number.isFinite(el.currentTime)
      ) {
        const nowMs = Math.floor(el.currentTime * 1000);
        if (Math.abs(nowMs - lastDispatchedMs) >= 32) {
          lastDispatchedMs = nowMs;
          setCurrentTimeMs(nowMs);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, isStageOpen, isDesktopLyricOpen, setCurrentTimeMs]);

  useEffect(() => {
    return subscribeAudioSeek((targetMs) => {
      const el = audioRef.current;
      if (!el || !currentTrack.audioUrl) {
        queuedSeekMsRef.current = targetMs;
        return;
      }
      const targetSec = Math.max(0, targetMs / 1000);
      if (el.readyState < 1) {
        queuedSeekMsRef.current = targetMs;
        return;
      }
      queuedSeekMsRef.current = null;
      el.currentTime = targetSec;
      updateMediaSessionPosition({
        isPlaying: !el.paused,
        currentTimeSec: targetSec,
        durationSec: Number.isFinite(el.duration)
          ? el.duration
          : currentTrack.durationSeconds,
      });
    });
  }, [currentTrack.audioUrl, currentTrack.durationSeconds]);

  return (
    <audio
      ref={audioRef}
      crossOrigin={
        typeof window !== 'undefined' &&
        window.location.protocol.startsWith('http')
          ? 'anonymous'
          : undefined
      }
      preload="metadata"
      src={currentTrack.audioUrl || undefined}
      onLoadedMetadata={(e) => {
        const dur = e.currentTarget.duration;
        if (Number.isFinite(dur) && dur > 0) {
          setTrackDurationSeconds(currentTrack.id, dur);
        }

        const pendingSourceSwitchMs = usePlayerStore
          .getState()
          .consumePendingResumeMs();
        const queuedMs = queuedSeekMsRef.current;
        queuedSeekMsRef.current = null;

        let resumeTargetMs: number | null = null;
        if (pendingSourceSwitchMs !== null && pendingSourceSwitchMs > 0) {
          resumeTargetMs = pendingSourceSwitchMs;
          initialResumePendingRef.current = false;
        } else if (queuedMs !== null) {
          resumeTargetMs = queuedMs;
          initialResumePendingRef.current = false;
        } else if (initialResumePendingRef.current) {
          initialResumePendingRef.current = false;
          const bootMs = usePlayerStore.getState().currentTimeMs;
          if (bootMs > 500) {
            resumeTargetMs = bootMs;
          }
        }

        if (resumeTargetMs !== null) {
          const targetSec = Math.max(0, resumeTargetMs / 1000);
          const clampedSec =
            Number.isFinite(dur) && dur > 1
              ? Math.min(dur - 0.5, targetSec)
              : targetSec;
          e.currentTarget.currentTime = clampedSec;
          updateMediaSessionPosition({
            isPlaying,
            currentTimeSec: clampedSec,
            durationSec: Number.isFinite(dur)
              ? dur
              : currentTrack.durationSeconds,
          });
        }

        if (isPlaying) {
          eqEngineRef.current?.attach(e.currentTarget, eqBands);
          eqEngineRef.current?.resumeIfNeeded();
          e.currentTarget.play().catch((err) => {
            if (err?.name !== 'AbortError') {
              usePlayerStore.setState({ isPlaying: false });
              setIsBuffering(false);
            }
          });
        }
      }}
      onDurationChange={(e) => {
        const dur = e.currentTarget.duration;
        if (Number.isFinite(dur) && dur > 0) {
          setTrackDurationSeconds(currentTrack.id, dur);
        }
      }}
      onTimeUpdate={(e) => {
        if (isStageOpen || e.currentTarget.readyState < 1) return;
        setCurrentTimeMs(Math.floor(e.currentTarget.currentTime * 1000));
      }}
      onWaiting={() => setIsBuffering(true)}
      onPlaying={() => setIsBuffering(false)}
      onCanPlay={() => setIsBuffering(false)}
      onProgress={(e) => {
        const el = e.currentTarget;
        if (el.buffered.length > 0 && el.duration > 0) {
          const end = el.buffered.end(el.buffered.length - 1);
          const nextInt = Math.min(100, Math.round((end / el.duration) * 100));
          if (nextInt !== lastBufferedIntRef.current) {
            lastBufferedIntRef.current = nextInt;
            onBufferedPercentChange(nextInt);
          }
        }
      }}
      onError={() => {
        setIsBuffering(false);
        const url = currentTrack.audioUrl;
        if (!url) return;
        const attemptKey = `${currentTrack.id}:${activeSourceForPlayback}:${url}`;
        if (
          recoveryKeyRef.current !== attemptKey &&
          activeSourceForPlayback !== 'local'
        ) {
          recoveryKeyRef.current = attemptKey;
          void usePlayerStore
            .getState()
            .resolveTrackStream(currentTrack, activeSourceForPlayback, isPlaying);
        } else {
          usePlayerStore.setState({ isPlaying: false });
          usePlayerStore
            .getState()
            .pushToast(
              `《${currentTrack.title}》音频播放中断`,
              '音频流已失效或格式不受支持，可尝试切换音源',
              'warning'
            );
        }
      }}
      onEnded={() => {
        initialResumePendingRef.current = false;
        const store = usePlayerStore.getState();
        const { playMode } = store;
        if (playMode === 'repeat_one') {
          const el = audioRef.current;
          if (el) {
            el.currentTime = 0;
            el.play().catch(() => {});
          }
          setCurrentTimeMs(0);
        } else {
          const prevId = store.currentTrack.id;
          const prevUrl = store.currentTrack.audioUrl;
          nextTrack();
          const after = usePlayerStore.getState();
          if (
            after.currentTrack.id === prevId &&
            after.currentTrack.audioUrl === prevUrl
          ) {
            const el = audioRef.current;
            if (el) {
              el.currentTime = 0;
              el.play().catch(() => {});
            }
            setCurrentTimeMs(0);
          }
        }
      }}
    />
  );
});

export const FloatingPlayerBar: React.FC = () => {
  const activeNav = usePlayerStore((s) => s.activeNav);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const activeSourceForPlayback = usePlayerStore((s) => s.activeSourceForPlayback);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isResolvingAudio = usePlayerStore((s) => s.isResolvingAudio);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const volume = usePlayerStore((s) => s.volume);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const eqPreset = usePlayerStore((s) => s.eqPreset);
  const isStageOpen = usePlayerStore((s) => s.isStageOpen);
  const setStageOpen = usePlayerStore((s) => s.setStageOpen);
  const isDesktopLyricOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const isDesktopLyricLocked = usePlayerStore((s) => s.isDesktopLyricLocked);
  const setDesktopLyricOpen = usePlayerStore((s) => s.setDesktopLyricOpen);
  const setDesktopLyricLocked = usePlayerStore((s) => s.setDesktopLyricLocked);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const playQueueCount = usePlayerStore((s) => s.playQueue.length);
  const isPlayQueueOpen = usePlayerStore((s) => s.isPlayQueueOpen);
  const setPlayQueueOpen = usePlayerStore((s) => s.setPlayQueueOpen);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const seekToMs = usePlayerStore((s) => s.seekToMs);
  const switchPlaybackSource = usePlayerStore((s) => s.switchPlaybackSource);
  const toggleFavorite = usePlayerStore((s) => s.toggleFavorite);
  const sidebarCollapsed = useSidebarCollapsed();

  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);
  const preMuteVolRef = useRef<number>(volume > 0 ? volume : 80);
  const lastNonSettingsNavRef = useRef<NavSection>('favorites');

  if (volume > 0) {
    preMuteVolRef.current = volume;
  }
  if (activeNav !== 'settings') {
    lastNonSettingsNavRef.current = activeNav;
  }

  useEffect(() => {
    if (!sourceMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (
        sourceMenuRef.current &&
        !sourceMenuRef.current.contains(e.target as Node)
      ) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [sourceMenuOpen]);

  const handleOpenStage = useCallback(() => setStageOpen(true), [setStageOpen]);
  const handleToggleEq = useCallback(() => {
    if (activeNav === 'settings') {
      setActiveNav(lastNonSettingsNavRef.current || 'favorites');
    } else {
      setActiveNav('settings');
    }
  }, [activeNav, setActiveNav]);

  const totalDurationMs = Math.max(1000, currentTrack.durationSeconds * 1000);
  const signalMeta = resolveTransportSignalMeta(
    currentTrack,
    activeSourceForPlayback
  );
  const isEqActive = eqPreset !== 'flat';
  const hasMultipleSources = currentTrack.bindings.length > 1;

  return (
    <>
      {/* Persistent HTML5 Audio + 10-Band Parametric EQ Engine */}
      <AudioEngineHost onBufferedPercentChange={setBufferedPercent} />

      {/* Centered Floating Liquid Glass Island Dock (Concentric R_outer=22, inset=10 -> R_inner=12) */}
      <AnimatePresence>
        {!isStageOpen && (
          <motion.div
            key="floating-dock-shell"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.14 } }}
            transition={{ duration: 0.2 }}
            className={`pointer-events-none fixed bottom-3 sm:bottom-4 left-0 ${
              sidebarCollapsed ? 'md:left-[68px]' : 'md:left-[220px]'
            } right-0 z-30 flex justify-center px-3.5 sm:px-6 lg:px-10 transition-[left] duration-250 ease-out`}
          >
            <section
              ref={registerDockElement}
              aria-label="播放控制坞"
              className="pointer-events-auto relative overflow-visible w-full max-w-[1320px] h-[64px] md:h-[68px] px-2.5 sm:px-4 floating-island-dock select-none grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(210px,1fr)_minmax(280px,1.45fr)_minmax(190px,1fr)] items-center gap-3 sm:gap-5"
            >
            {/* Mobile / Narrow-Window Embedded Bottom Progress Rail (< md) */}
            <div className="md:hidden absolute inset-x-4 bottom-0 z-20 flex items-center">
              <TactileDockScrubber
                totalDurationMs={totalDurationMs}
                bufferedPercent={bufferedPercent}
                seekToMs={seekToMs}
              />
            </div>
            {/* LEFT: Artwork + Track Meta + Inline Source Switcher */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={handleOpenStage}
                title="展开播放舞台"
                aria-label="展开全屏沉浸式音乐舞台"
                className="relative w-11 h-11 md:w-12 md:h-12 rounded-[12px] overflow-hidden shrink-0 cursor-pointer group artwork-frame bg-[var(--theme-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
              >
                <img
                  src={toCompactCoverUrl(currentTrack.coverUrl)}
                  alt={currentTrack.title}
                  width={44}
                  height={44}
                  decoding="async"
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.06]"
                />
                <span className="absolute inset-0 bg-black/0 group-hover:bg-black/38 transition-colors flex items-center justify-center">
                  <Maximize2 className="w-3.5 h-3.5 !text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                </span>
              </button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1 min-w-0">
                  <button
                    type="button"
                    onClick={handleOpenStage}
                    className="text-[13px] font-semibold text-[var(--theme-text)] truncate leading-snug hover:opacity-80 cursor-pointer text-left"
                  >
                    {currentTrack.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFavorite(currentTrack.id)}
                    title={currentTrack.isFavorite ? '取消收藏' : '收藏'}
                    aria-label={currentTrack.isFavorite ? '取消收藏' : '加入收藏'}
                    className="w-5.5 h-5.5 rounded-md flex items-center justify-center shrink-0 cursor-pointer text-[var(--theme-muted)] hover:text-[var(--theme-text)] active:scale-90 transition"
                  >
                    <Heart
                      className={`w-3.5 h-3.5 ${
                        currentTrack.isFavorite
                          ? 'fill-current text-[#E11D48]'
                          : ''
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center gap-1.5 min-w-0 mt-0.5 text-[11px] leading-tight">
                  <span className="text-[var(--theme-secondary)] truncate">
                    {currentTrack.artists.join(' / ')}
                  </span>
                  <span className="text-[var(--theme-muted)] opacity-45 shrink-0">
                    ·
                  </span>
                  <div ref={sourceMenuRef} className="relative shrink-0">
                    <button
                      type="button"
                      disabled={!hasMultipleSources}
                      onClick={() =>
                        hasMultipleSources && setSourceMenuOpen((v) => !v)
                      }
                      title={
                        hasMultipleSources
                          ? '点击切换当前曲目播放音源'
                          : `${signalMeta.codecLabel} · ${signalMeta.sourceBadge}`
                      }
                      className={`text-[10.5px] font-mono-tabular tabular-nums text-[var(--theme-muted)] whitespace-nowrap ${
                        hasMultipleSources
                          ? 'hover:text-[var(--theme-text)] cursor-pointer underline-offset-2 hover:underline'
                          : 'cursor-default'
                      }`}
                    >
                      {signalMeta.codecLabel} · {signalMeta.sourceBadge}
                    </button>

                    <ElasticLiquidPopover
                      open={sourceMenuOpen && hasMultipleSources}
                      origin="bottom left"
                      outerRadius={20}
                      className="absolute bottom-8 left-0 min-w-[184px] p-1.5 z-50 space-y-0.5"
                    >
                      {currentTrack.bindings.map((b) => {
                        const info = SOURCE_LABELS[b.source];
                        const selected = activeSourceForPlayback === b.source;
                        return (
                          <button
                            type="button"
                            key={b.source}
                            onClick={() => {
                              switchPlaybackSource(b.source);
                              setSourceMenuOpen(false);
                            }}
                            className="w-full px-3 py-1.5 rounded-[14px] text-[11.5px] flex items-center justify-between gap-3 hover:bg-[var(--theme-subtle)] text-[var(--theme-text)] cursor-pointer transition-colors"
                          >
                            <span className="font-medium">{info.name}</span>
                            <span className="flex items-center gap-1.5 text-[10.5px] font-mono-tabular text-[var(--theme-muted)]">
                              <span>{b.formatLabel || b.quality}</span>
                              {selected && (
                                <Check className="w-3 h-3 text-[var(--theme-accent)]" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </ElasticLiquidPopover>
                  </div>
                </div>
              </div>
            </div>

            {/* CENTER: Transport Controls + Scrubber */}
            <div className="hidden md:flex flex-col items-center justify-center gap-1 min-w-0">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={cyclePlayMode}
                  title={
                    playMode === 'sequential'
                      ? '列表循环'
                      : playMode === 'repeat_one'
                      ? '单曲循环'
                      : '随机播放'
                  }
                  aria-label={
                    playMode === 'sequential'
                      ? '列表循环'
                      : playMode === 'repeat_one'
                      ? '单曲循环'
                      : '随机播放'
                  }
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] transition-colors cursor-pointer active:scale-95"
                >
                  {playMode === 'shuffle' ? (
                    <Shuffle
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--theme-accent)' }}
                    />
                  ) : playMode === 'repeat_one' ? (
                    <Repeat1
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--theme-accent)' }}
                    />
                  ) : (
                    <Repeat className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={prevTrack}
                  title="上一首"
                  aria-label="上一首"
                  className="w-7.5 h-7.5 rounded-lg flex items-center justify-center text-[var(--theme-text)] opacity-75 hover:opacity-100 transition-opacity cursor-pointer active:scale-95"
                >
                  <SkipBack className="w-4 h-4 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={togglePlay}
                  title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                  aria-label={isPlaying ? '暂停' : '播放'}
                  style={{
                    backgroundColor: 'var(--theme-text)',
                    color: 'var(--theme-surface)',
                  }}
                  className="w-8.5 h-8.5 rounded-full flex items-center justify-center shadow-sm hover:scale-[1.05] active:scale-[0.94] transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
                >
                  {isResolvingAudio || isBuffering ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isPlaying ? (
                    <Pause className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={nextTrack}
                  title="下一首"
                  aria-label="下一首"
                  className="w-7.5 h-7.5 rounded-lg flex items-center justify-center text-[var(--theme-text)] opacity-75 hover:opacity-100 transition-opacity cursor-pointer active:scale-95"
                >
                  <SkipForward className="w-4 h-4 fill-current" />
                </button>
              </div>

              <div className="w-full flex items-center gap-2">
                <DockElapsedTimeLabel />
                <TactileDockScrubber
                  totalDurationMs={totalDurationMs}
                  bufferedPercent={bufferedPercent}
                  seekToMs={seekToMs}
                />
                <span className="w-8 text-[10.5px] font-mono-tabular tabular-nums text-[var(--theme-muted)] shrink-0">
                  {formatTransportTime(currentTrack.durationSeconds)}
                </span>
              </div>
            </div>

            {/* RIGHT: Quiet Utilities + Volume */}
            <div className="flex items-center justify-end gap-0.5 shrink-0">
              {/* Compact Mobile Transport */}
              <div className="flex md:hidden items-center gap-1 mr-1">
                <button
                  type="button"
                  onClick={togglePlay}
                  title={isPlaying ? '暂停' : '播放'}
                  aria-label={isPlaying ? '暂停' : '播放'}
                  style={{
                    backgroundColor: 'var(--theme-text)',
                    color: 'var(--theme-surface)',
                  }}
                  className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
                >
                  {isResolvingAudio || isBuffering ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isPlaying ? (
                    <Pause className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={nextTrack}
                  title="下一首"
                  aria-label="下一首"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                >
                  <SkipForward className="w-4 h-4 fill-current" />
                </button>
              </div>

              <button
                type="button"
                onClick={handleToggleEq}
                title={`均衡器 (${eqPreset.toUpperCase()})`}
                aria-label="10 段参量均衡器"
                className={`relative w-7.5 h-7.5 rounded-lg hidden sm:flex items-center justify-center transition-colors cursor-pointer ${
                  activeNav === 'settings'
                    ? 'text-[var(--theme-text)] bg-[var(--theme-subtle)]'
                    : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {isEqActive && (
                  <span
                    className="absolute bottom-1 w-1 h-1 rounded-full"
                    style={{ backgroundColor: 'var(--theme-accent)' }}
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => setDesktopLyricOpen(!isDesktopLyricOpen)}
                title="桌面歌词"
                aria-label="桌面歌词"
                className={`relative w-7.5 h-7.5 rounded-lg text-[11.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                  isDesktopLyricOpen
                    ? 'text-[var(--theme-accent)] bg-[var(--theme-subtle)]'
                    : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                }`}
              >
                词
              </button>

              {isDesktopLyricOpen && isDesktopLyricLocked && (
                <button
                  type="button"
                  onClick={() => setDesktopLyricLocked(false)}
                  title="桌面歌词已锁定穿透，点击解锁"
                  aria-label="解锁桌面歌词"
                  className="w-7.5 h-7.5 rounded-lg text-amber-500 hover:bg-[var(--theme-subtle)] flex items-center justify-center cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setPlayQueueOpen(!isPlayQueueOpen)}
                title="播放队列"
                aria-label="播放队列"
                className={`relative w-7.5 h-7.5 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isPlayQueueOpen
                    ? 'text-[var(--theme-text)] bg-[var(--theme-subtle)]'
                    : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                }`}
              >
                <ListMusic className="w-3.5 h-3.5" />
                {playQueueCount > 0 && (
                  <span
                    style={{ color: 'var(--theme-accent)' }}
                    className="absolute top-0.5 right-0.5 text-[8.5px] font-mono-tabular tabular-nums font-bold leading-none"
                  >
                    {playQueueCount}
                  </span>
                )}
              </button>

              {/* Inline Volume */}
              <div
                onWheel={(e) => {
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 4 : -4;
                  setVolume(Math.max(0, Math.min(100, volume + delta)));
                }}
                className="hidden lg:flex items-center gap-1 pl-1"
              >
                <button
                  type="button"
                  onClick={() =>
                    setVolume(
                      volume === 0 ? Math.max(10, preMuteVolRef.current) : 0
                    )
                  }
                  title={volume === 0 ? '取消静音' : `音量 ${volume}%`}
                  aria-label={`音量 ${volume}%`}
                  className="w-6.5 h-6.5 rounded-lg flex items-center justify-center text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                >
                  {volume === 0 ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <div className="relative w-16 h-4 flex items-center group/vol">
                  <div
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--theme-text) 14%, transparent)',
                    }}
                    className="w-full h-[3px] group-hover/vol:h-[4px] rounded-full overflow-hidden transition-[height]"
                  >
                    <div
                      style={{
                        transform: `scaleX(${(volume / 100).toFixed(3)})`,
                        transformOrigin: 'left center',
                        backgroundColor: 'var(--theme-secondary)',
                      }}
                      className="h-full w-full rounded-full group-hover/vol:!bg-[var(--theme-text)] transition-colors"
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={volume}
                    aria-label="音量调节"
                    onChange={(e) => setVolume(Number(e.target.value))}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                </div>
              </div>
            </div>
            </section>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
