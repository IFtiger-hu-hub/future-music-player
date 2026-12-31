import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlignCenter,
  BookOpen,
  Check,
  ChevronDown,
  Disc3,
  Heart,
  LayoutGrid,
  ListMusic,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Sparkles,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  CanonicalTrack,
  LyricLine,
  PlaylistItem,
  PlayMode,
  SourceId,
  StageLayoutMode,
} from '../types/music';
import { usePlayerStore } from '../store/usePlayerStore';
import { SleevePalette } from './backdropShade';
import {
  formatTransportTime,
  resolveTransportSignalMeta,
} from './FloatingPlayerBar';

export type EditorialSubTab = 'now_playing' | 'queue' | 'similar';

export interface SimilarTrackCandidate {
  track: CanonicalTrack;
  score: number;
  reason: string;
}

const SOURCE_NAMES: Record<SourceId, string> = {
  huawei: '华为音乐 VIP',
  local: '本地曲库',
  netease: '网易云音乐',
  webdav: 'WebDAV 私有云',
};

const EQ_PRESET_LABELS: Record<string, string> = {
  harman: 'Harman',
  flat: 'Flat',
  vocal: '人声',
  bass: '低频',
  custom: 'Custom',
};

const COMPACT_LAYOUT_OPTIONS: Array<{
  id: StageLayoutMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'combo', label: '默认组合', icon: LayoutGrid },
  { id: 'vinyl', label: '黑胶唱片', icon: Disc3 },
  { id: 'lyrics', label: '纯歌词', icon: AlignCenter },
  { id: 'editorial', label: '唱片封套', icon: BookOpen },
];

function toSleeveThumbUrl(url: string): string {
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

export interface AcousticSignalChain {
  sourceNode: string;
  bitrateNode: string;
  eqNode: string;
  outputNode: string;
  isFallback: boolean;
  isLossless: boolean;
}

/**
 * Construct the audiophile signal path summary:
 * Source -> Codec/Bitrate -> 10-Band Parametric EQ -> Output
 */
export function buildAcousticSignalChain(
  track: CanonicalTrack,
  activeSource: SourceId,
  eqPreset: string
): AcousticSignalChain {
  const meta = resolveTransportSignalMeta(track, activeSource);
  const eqLabel = EQ_PRESET_LABELS[eqPreset] || 'Flat';
  return {
    sourceNode: meta.sourceBadge,
    bitrateNode: meta.codecLabel,
    eqNode: `10-Band EQ (${eqLabel})`,
    outputNode: meta.isLossless ? '32-bit Float' : 'Stereo PCM',
    isFallback: meta.isFallback,
    isLossless: meta.isLossless,
  };
}

/**
 * Rank library tracks by affinity with the current track (shared artists, playlist
 * co-occurrence, album, and playback source) for the in-stage Similar tab.
 */
export function computeSimilarTracks(
  currentTrack: CanonicalTrack,
  tracks: CanonicalTrack[],
  playlists: PlaylistItem[],
  limit = 12
): SimilarTrackCandidate[] {
  const currentArtists = new Set(
    currentTrack.artists.map((a) => a.trim().toLowerCase()).filter(Boolean)
  );
  const currentAlbum = currentTrack.album.trim().toLowerCase();
  const currentSources = new Set(currentTrack.bindings.map((b) => b.source));

  const coPlaylistTrackIds = new Set<string>();
  for (const pl of playlists) {
    if (pl.trackIds.includes(currentTrack.id)) {
      for (const tid of pl.trackIds) {
        if (tid !== currentTrack.id) coPlaylistTrackIds.add(tid);
      }
    }
  }

  const scored: SimilarTrackCandidate[] = [];
  for (const candidate of tracks) {
    if (candidate.id === currentTrack.id) continue;

    let score = 0;
    let reason = '曲库推荐';

    const sharedArtist = candidate.artists.some((a) =>
      currentArtists.has(a.trim().toLowerCase())
    );
    const inSamePlaylist = coPlaylistTrackIds.has(candidate.id);
    const sameAlbum =
      Boolean(currentAlbum) &&
      candidate.album.trim().toLowerCase() === currentAlbum;
    const sharedSource = candidate.bindings.some((b) =>
      currentSources.has(b.source)
    );

    if (sharedArtist) {
      score += 100;
      reason = '同歌手';
    }
    if (inSamePlaylist) {
      score += 45;
      if (!sharedArtist) reason = '同歌单';
    }
    if (sameAlbum) {
      score += 25;
      if (!sharedArtist && !inSamePlaylist) reason = '同专辑';
    }
    if (sharedSource) {
      score += 10;
    }

    scored.push({ track: candidate, score, reason });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Critically-damped spring scroll helper for editorial reading flow.
 */
function animateSpringScrollTop(
  container: HTMLElement,
  targetTop: number,
  cancelRef: React.MutableRefObject<number | null>
): void {
  if (cancelRef.current !== null) {
    window.cancelAnimationFrame(cancelRef.current);
    cancelRef.current = null;
  }
  const clampedTarget = Math.max(
    0,
    Math.min(
      Math.max(0, container.scrollHeight - container.clientHeight),
      targetTop
    )
  );
  if (
    typeof window === 'undefined' ||
    Math.abs(container.scrollTop - clampedTarget) < 1.5
  ) {
    container.scrollTop = clampedTarget;
    return;
  }

  let velocity = 0;
  let lastTs: number | null = null;
  const stiffness = 170;
  const damping = 26;

  const step = (ts: number) => {
    const dt =
      lastTs === null
        ? 1 / 60
        : Math.min(0.04, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    const current = container.scrollTop;
    const displacement = current - clampedTarget;
    const accel = -stiffness * displacement - damping * velocity;
    velocity += accel * dt;
    const next = current + velocity * dt;

    if (Math.abs(clampedTarget - next) < 0.8 && Math.abs(velocity) < 6) {
      container.scrollTop = clampedTarget;
      cancelRef.current = null;
      return;
    }
    container.scrollTop = next;
    cancelRef.current = window.requestAnimationFrame(step);
  };

  cancelRef.current = window.requestAnimationFrame(step);
}

/**
 * Gallery-Grade Razor-Thin Precision Scrubber (5Hz quantized, GPU `scaleX` fill, hover time preview).
 */
const EditorialThinScrubber: React.FC<{
  durationSeconds: number;
  seekToMs: (ms: number) => void;
}> = memo(({ durationSeconds, seekToMs }) => {
  const quantizedTick = usePlayerStore((s) => Math.floor(s.currentTimeMs / 200));
  const currentTimeMs = quantizedTick * 200;
  const totalMs = Math.max(1000, durationSeconds * 1000);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewTextRef = useRef<HTMLSpanElement | null>(null);

  const calcMetrics = useCallback((clientX: number) => {
    const el = barRef.current;
    if (!el) return { ratio: 0, localX: 0 };
    const rect = el.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const rawX = clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, rawX / width));
    const localX = Math.max(20, Math.min(width - 20, rawX));
    return { ratio, localX };
  }, []);

  const syncHoverPreview = useCallback(
    (clientX: number) => {
      const { ratio, localX } = calcMetrics(clientX);
      if (previewRef.current) {
        previewRef.current.style.transform = `translate3d(${localX.toFixed(1)}px, 0, 0) translateX(-50%)`;
      }
      if (previewTextRef.current) {
        previewTextRef.current.textContent = formatTransportTime(
          Math.floor((ratio * totalMs) / 1000)
        );
      }
      return ratio;
    },
    [calcMetrics, totalMs]
  );

  const progressRatio = Math.max(
    0,
    Math.min(1, dragRatio !== null ? dragRatio : currentTimeMs / totalMs)
  );
  const displayTimeSec = Math.floor((progressRatio * totalMs) / 1000);

  return (
    <div className="flex-1 min-w-0 flex items-center gap-3">
      <span className="w-9 text-right text-[11px] font-mono-tabular tabular-nums !text-white/50 shrink-0">
        {formatTransportTime(displayTimeSec)}
      </span>

      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={durationSeconds}
        aria-valuenow={displayTimeSec}
        onPointerEnter={(e) => syncHoverPreview(e.clientX)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const ratio = syncHoverPreview(e.clientX);
          setDragRatio(ratio);
          seekToMs(Math.floor(ratio * totalMs));
        }}
        onPointerMove={(e) => {
          const ratio = syncHoverPreview(e.clientX);
          if (dragRatio !== null) {
            setDragRatio(ratio);
          }
        }}
        onPointerUp={(e) => {
          if (dragRatio === null) return;
          const { ratio } = calcMetrics(e.clientX);
          setDragRatio(null);
          seekToMs(Math.floor(ratio * totalMs));
        }}
        onPointerCancel={() => setDragRatio(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            seekToMs(Math.min(totalMs, currentTimeMs + 5000));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            seekToMs(Math.max(0, currentTimeMs - 5000));
          }
        }}
        className="relative flex-1 h-5 flex items-center cursor-pointer select-none group/edscrub touch-none focus-visible:outline-none"
      >
        <div
          ref={previewRef}
          aria-hidden="true"
          style={{ willChange: 'transform, opacity' }}
          className={`pointer-events-none absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-black/85 border border-white/12 text-[10px] font-mono-tabular tabular-nums !text-white transition-opacity duration-120 z-30 ${
            dragRatio !== null
              ? 'opacity-100'
              : 'opacity-0 group-hover/edscrub:opacity-100'
          }`}
        >
          <span ref={previewTextRef}>0:00</span>
        </div>

        <div className="relative w-full h-[3px] group-hover/edscrub:h-[5px] transition-[height] duration-150 rounded-full bg-white/[0.16] overflow-hidden">
          <div
            style={{
              transform: `scaleX(${progressRatio.toFixed(4)})`,
              transformOrigin: 'left center',
              willChange: 'transform',
            }}
            className="absolute inset-0 bg-white rounded-full"
          />
        </div>
      </div>

      <span className="w-9 text-[11px] font-mono-tabular tabular-nums !text-white/50 shrink-0">
        {formatTransportTime(durationSeconds)}
      </span>
    </div>
  );
});

const EDITORIAL_QUEUE_ROW_H = 56;
const EDITORIAL_QUEUE_OVERSCAN = 6;

const VirtualEditorialQueueList: React.FC<{
  items: CanonicalTrack[];
  hasCustomQueue: boolean;
  onPlayTrack: (track: CanonicalTrack) => void;
  onPlayQueueTrack?: (trackId: string) => void;
  onRemoveFromQueue: (trackId: string) => void;
}> = memo(
  ({
    items,
    hasCustomQueue,
    onPlayTrack,
    onPlayQueueTrack,
    onRemoveFromQueue,
  }) => {
    const listRef = useRef<HTMLDivElement | null>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportH, setViewportH] = useState(440);

    useEffect(() => {
      const el = listRef.current;
      if (!el) return;
      setViewportH(el.clientHeight || 440);
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver((entries) => {
        const h = entries[0]?.contentRect.height;
        if (h && h > 0) setViewportH(h);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const totalHeight = items.length * EDITORIAL_QUEUE_ROW_H;
    const startIdx = Math.max(
      0,
      Math.floor(scrollTop / EDITORIAL_QUEUE_ROW_H) - EDITORIAL_QUEUE_OVERSCAN
    );
    const endIdx = Math.min(
      items.length,
      Math.ceil((scrollTop + viewportH) / EDITORIAL_QUEUE_ROW_H) +
        EDITORIAL_QUEUE_OVERSCAN
    );
    const slice = items.slice(startIdx, endIdx);

    return (
      <div
        ref={listRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 min-h-0 overflow-y-auto pr-2 no-scrollbar pb-4"
      >
        <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
          {slice.map((t, offset) => {
            const idx = startIdx + offset;
            return (
              <div
                key={`${t.id}-${idx}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  height: `${EDITORIAL_QUEUE_ROW_H - 4}px`,
                  transform: `translate3d(0, ${idx * EDITORIAL_QUEUE_ROW_H}px, 0)`,
                }}
                onClick={() =>
                  hasCustomQueue && onPlayQueueTrack
                    ? onPlayQueueTrack(t.id)
                    : onPlayTrack(t)
                }
                className="group px-2.5 rounded-xl hover:bg-white/[0.06] flex items-center gap-3 cursor-pointer transition-colors"
              >
                <span className="w-6 text-center text-[11px] font-mono-tabular tabular-nums !text-white/40 shrink-0">
                  {idx + 1}
                </span>
                <img
                  src={toSleeveThumbUrl(t.coverUrl)}
                  alt={t.title}
                  width={38}
                  height={38}
                  decoding="async"
                  className="w-9.5 h-9.5 rounded-lg object-cover shrink-0 bg-white/5"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-medium !text-white/92 truncate">
                    {t.title}
                  </div>
                  <div className="text-[11.5px] !text-white/50 truncate mt-0.5">
                    {t.artists.join(' / ')} · {t.album}
                  </div>
                </div>
                <span className="text-[11px] font-mono-tabular tabular-nums !text-white/45 shrink-0">
                  {formatTransportTime(t.durationSeconds)}
                </span>
                {hasCustomQueue && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFromQueue(t.id);
                    }}
                    title="从队列移除"
                    className="opacity-0 group-hover:opacity-100 w-7 h-7 rounded-lg hover:bg-white/12 flex items-center justify-center !text-white/60 hover:!text-white transition-opacity cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);

export interface EditorialStageViewProps {
  currentTrack: CanonicalTrack;
  tracks: CanonicalTrack[];
  playlists: PlaylistItem[];
  playQueue: CanonicalTrack[];
  isPlaying: boolean;
  volume: number;
  playMode: PlayMode;
  activeLineIndex: number;
  showTranslation: boolean;
  showRomanization: boolean;
  sleevePalette: SleevePalette;
  hudIdle: boolean;
  activeSourceForPlayback: SourceId;
  lyricOffsetMs: number;
  isDesktopLyricOpen: boolean;
  isDesktopLyricLocked: boolean;
  isFullscreen: boolean;
  layoutMode: StageLayoutMode;
  renderLyricLine: (line: LyricLine, isActive: boolean) => React.ReactNode;
  onSelectLayoutMode: (mode: StageLayoutMode) => void;
  onTogglePlay: () => void;
  onPrevTrack: () => void;
  onNextTrack: () => void;
  onSeekToMs: (ms: number) => void;
  onToggleFavorite: (trackId: string) => void;
  onCyclePlayMode: () => void;
  onVolumeChange: (pct: number) => void;
  onCloseStage: () => void;
  onPlayTrack: (track: CanonicalTrack) => void;
  onPlayQueueTrack?: (trackId: string) => void;
  onRemoveFromQueue: (trackId: string) => void;
  onClearQueue: () => void;
  onSwitchSource: (source: SourceId) => void;
  onAdjustLyricOffset: (deltaMs: number) => void;
  onToggleTranslation: () => void;
  onToggleRomanization: () => void;
  onToggleDesktopLyric: () => void;
  onToggleDesktopLyricLock: () => void;
  onToggleFullscreen: () => void;
  onOpenEq: () => void;
}

export const EditorialStageView: React.FC<EditorialStageViewProps> = memo(({
  currentTrack,
  tracks,
  playlists,
  playQueue,
  isPlaying,
  volume,
  playMode,
  activeLineIndex,
  showTranslation,
  showRomanization,
  sleevePalette,
  hudIdle,
  activeSourceForPlayback,
  lyricOffsetMs,
  isDesktopLyricOpen,
  isDesktopLyricLocked,
  isFullscreen,
  layoutMode,
  renderLyricLine,
  onSelectLayoutMode,
  onTogglePlay,
  onPrevTrack,
  onNextTrack,
  onSeekToMs,
  onToggleFavorite,
  onCyclePlayMode,
  onVolumeChange,
  onCloseStage,
  onPlayTrack,
  onPlayQueueTrack,
  onRemoveFromQueue,
  onClearQueue,
  onSwitchSource,
  onAdjustLyricOffset,
  onToggleTranslation,
  onToggleRomanization,
  onToggleDesktopLyric,
  onToggleDesktopLyricLock,
  onToggleFullscreen,
  onOpenEq,
}) => {
  const eqPreset = usePlayerStore((s) => s.eqPreset);
  const [activeTab, setActiveTab] = useState<EditorialSubTab>('now_playing');
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const volumeBoxRef = useRef<HTMLDivElement | null>(null);
  const settingsBoxRef = useRef<HTMLDivElement | null>(null);
  const preMuteVolumeRef = useRef<number>(volume > 0 ? volume : 80);
  if (volume > 0) {
    preMuteVolumeRef.current = volume;
  }

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const springAnimRef = useRef<number | null>(null);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const userScrollTimerRef = useRef<number | null>(null);

  // Horizontal cover swipe state (straight horizontal translation, zero tilt skew)
  const pointerStartXRef = useRef<number | null>(null);
  const dragOffsetXRef = useRef(0);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  const signalChain = useMemo(
    () =>
      buildAcousticSignalChain(
        currentTrack,
        activeSourceForPlayback,
        eqPreset
      ),
    [currentTrack, activeSourceForPlayback, eqPreset]
  );

  const handleManualScrollActivity = useCallback(() => {
    if (springAnimRef.current !== null) {
      window.cancelAnimationFrame(springAnimRef.current);
      springAnimRef.current = null;
    }
    setIsUserScrolling((prev) => (prev ? prev : true));
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = window.setTimeout(() => {
      setIsUserScrolling(false);
    }, 4200);
  }, []);

  const resumeAutoFollow = useCallback(() => {
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
    setIsUserScrolling(false);
  }, []);

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current !== null) {
        window.clearTimeout(userScrollTimerRef.current);
      }
      if (springAnimRef.current !== null) {
        window.cancelAnimationFrame(springAnimRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setIsUserScrolling(false);
  }, [currentTrack.id]);

  useEffect(() => {
    if (activeTab !== 'now_playing' || isUserScrolling) return;
    const container = scrollContainerRef.current;
    const targetEl = lineRefs.current[activeLineIndex];
    if (container && targetEl) {
      const targetTop =
        targetEl.offsetTop -
        container.clientHeight * 0.44 +
        targetEl.clientHeight / 2;
      animateSpringScrollTop(container, targetTop, springAnimRef);
    }
  }, [activeLineIndex, activeTab, isUserScrolling, currentTrack.id]);

  useEffect(() => {
    if (!volumeOpen && !settingsOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        volumeOpen &&
        volumeBoxRef.current &&
        !volumeBoxRef.current.contains(target)
      ) {
        setVolumeOpen(false);
      }
      if (
        settingsOpen &&
        settingsBoxRef.current &&
        !settingsBoxRef.current.contains(target)
      ) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [volumeOpen, settingsOpen]);

  const similarItems = useMemo(
    () =>
      activeTab === 'similar'
        ? computeSimilarTracks(currentTrack, tracks, playlists, 12)
        : [],
    [activeTab, currentTrack, tracks, playlists]
  );

  const fallbackQueueTracks = useMemo(() => {
    if (playQueue.length > 0) return playQueue;
    const idx = tracks.findIndex((t) => t.id === currentTrack.id);
    if (idx < 0) return tracks.slice(0, 24);
    return [...tracks.slice(idx + 1), ...tracks.slice(0, idx)].slice(0, 24);
  }, [playQueue, tracks, currentTrack.id]);

  const handleCoverPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointerStartXRef.current = e.clientX;
    dragOffsetXRef.current = 0;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCoverPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerStartXRef.current === null) return;
    const dx = Math.max(-140, Math.min(140, e.clientX - pointerStartXRef.current));
    dragOffsetXRef.current = dx;
    setDragOffsetX(dx);
  };

  const cancelCoverPointer = () => {
    pointerStartXRef.current = null;
    dragOffsetXRef.current = 0;
    setDragOffsetX(0);
  };

  const finishCoverPointer = () => {
    if (pointerStartXRef.current === null) return;
    const dx = dragOffsetXRef.current;
    pointerStartXRef.current = null;
    dragOffsetXRef.current = 0;
    setDragOffsetX(0);
    if (dx <= -48) {
      onNextTrack();
    } else if (dx >= 48) {
      onPrevTrack();
    }
  };

  const isDraggingCover = Math.abs(dragOffsetX) > 4;
  // Straight, confident gallery presentation (zero tilt skew)
  const coverTransform = isDraggingCover
    ? `translate3d(${dragOffsetX}px, 0, 0) scale(0.985)`
    : isPlaying
    ? 'translate3d(0, 0, 0) scale(1)'
    : 'translate3d(0, 0, 0) scale(0.975)';

  return (
    <div className="relative z-10 flex-1 min-h-0 flex flex-col justify-between overflow-hidden">
      {/* Subtle Optical Contrast Overlay ensuring luminous white lyrics over any sleeve hue */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none z-0 bg-black/22"
      />

      {/* =====================================================================
          1. TRUE OVERLAY IMMERSIVE TOP NAVIGATION (ABSOLUTE, AUTO-HIDES)
         ===================================================================== */}
      <header
        className={`absolute top-0 inset-x-0 z-30 px-6 sm:px-10 xl:px-14 pt-4 pb-3 grid grid-cols-[1fr_auto_1fr] items-center gap-3 transition-all duration-400 ease-out ${
          hudIdle && !settingsOpen
            ? 'opacity-0 -translate-y-3 pointer-events-none'
            : 'opacity-100 translate-y-0'
        }`}
      >
        {/* Left: Dismiss Chevron (Hidden while OS-fullscreen) + Quiet Mode Switcher */}
        <div className="flex items-center gap-3 sm:gap-5 justify-start min-w-0">
          {!isFullscreen && (
            <button
              type="button"
              onClick={onCloseStage}
              title="收起播放舞台 (ESC)"
              aria-label="收起播放舞台"
              className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer shrink-0"
            >
              <ChevronDown className="w-5 h-5" />
            </button>
          )}

          <div
            role="group"
            aria-label="播放页布局模式"
            className="flex items-center gap-3 sm:gap-4"
          >
            {COMPACT_LAYOUT_OPTIONS.map((m) => {
              const Icon = m.icon;
              const active = layoutMode === m.id;
              return (
                <button
                  type="button"
                  key={m.id}
                  onClick={() => onSelectLayoutMode(m.id)}
                  title={m.label}
                  aria-label={m.label}
                  className={`relative py-1 text-[12px] flex items-center gap-1 transition-colors cursor-pointer ${
                    active
                      ? '!text-white font-semibold'
                      : '!text-white/42 hover:!text-white/85 font-medium'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 xl:hidden" />
                  <span className="hidden xl:inline">{m.label}</span>
                  {active && (
                    <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-3 h-[1.5px] rounded-full bg-white" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Center: Clean Typographic Sub-Tab Navigation with Spring Indicator */}
        <nav
          aria-label="唱片封套视图标签"
          className="flex items-center justify-center gap-6 sm:gap-8 justify-self-center"
        >
          <button
            type="button"
            onClick={() => setActiveTab('now_playing')}
            className={`relative py-1.5 text-[12.5px] transition-colors cursor-pointer ${
              activeTab === 'now_playing'
                ? '!text-white font-semibold'
                : '!text-white/48 hover:!text-white/85 font-medium'
            }`}
          >
            <span>正在播放</span>
            {activeTab === 'now_playing' && (
              <motion.span
                layoutId="editorial-tab-indicator"
                transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                className="absolute bottom-0 left-1/2 -translate-x-1/2 w-5 h-[2px] rounded-full bg-white"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('queue')}
            className={`relative py-1.5 text-[12.5px] transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'queue'
                ? '!text-white font-semibold'
                : '!text-white/48 hover:!text-white/85 font-medium'
            }`}
          >
            <span>播放队列</span>
            {playQueue.length > 0 && (
              <span className="text-[10.5px] font-mono-tabular tabular-nums !text-white/60">
                {playQueue.length}
              </span>
            )}
            {activeTab === 'queue' && (
              <motion.span
                layoutId="editorial-tab-indicator"
                transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                className="absolute bottom-0 left-1/2 -translate-x-1/2 w-5 h-[2px] rounded-full bg-white"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('similar')}
            className={`relative py-1.5 text-[12.5px] transition-colors cursor-pointer ${
              activeTab === 'similar'
                ? '!text-white font-semibold'
                : '!text-white/48 hover:!text-white/85 font-medium'
            }`}
          >
            <span>相似歌曲</span>
            {activeTab === 'similar' && (
              <motion.span
                layoutId="editorial-tab-indicator"
                transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                className="absolute bottom-0 left-1/2 -translate-x-1/2 w-5 h-[2px] rounded-full bg-white"
              />
            )}
          </button>
        </nav>

        {/* Right: Quiet Borderless Icon Actions */}
        <div className="flex items-center gap-1 justify-end">
          <div ref={settingsBoxRef} className="relative">
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              title="音源、双语与词轴设置"
              aria-label="音源、双语与词轴设置"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                settingsOpen || lyricOffsetMs !== 0
                  ? '!text-white bg-white/[0.1]'
                  : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
            </button>

            {settingsOpen && (
              <div className="absolute top-10 right-0 w-60 p-3 rounded-xl bg-[#121115]/95 backdrop-blur-2xl border border-white/12 shadow-2xl space-y-3 z-50">
                {currentTrack.bindings.length > 1 && (
                  <div className="space-y-1.5 pb-2.5 border-b border-white/[0.08]">
                    <div className="text-[11px] !text-white/45">播放音源</div>
                    <div className="space-y-0.5">
                      {currentTrack.bindings.map((b) => {
                        const selected = activeSourceForPlayback === b.source;
                        return (
                          <button
                            type="button"
                            key={b.source}
                            onClick={() => onSwitchSource(b.source)}
                            className="w-full px-2 py-1 rounded-md text-[12px] flex items-center justify-between !text-white/80 hover:!text-white hover:bg-white/[0.06] cursor-pointer"
                          >
                            <span>{SOURCE_NAMES[b.source]}</span>
                            <span className="flex items-center gap-1.5 text-[10.5px] font-mono-tabular !text-white/45">
                              <span>{b.formatLabel}</span>
                              {selected && (
                                <Check className="w-3 h-3 !text-white" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-[12px] !text-white/80">
                  <span>双语辅助</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={onToggleTranslation}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                        showTranslation
                          ? 'bg-white !text-[#121115]'
                          : 'bg-white/[0.07] !text-white/55 hover:!text-white'
                      }`}
                    >
                      译文
                    </button>
                    <button
                      type="button"
                      onClick={onToggleRomanization}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                        showRomanization
                          ? 'bg-white !text-[#121115]'
                          : 'bg-white/[0.07] !text-white/55 hover:!text-white'
                      }`}
                    >
                      注音
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-white/[0.08] space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular !text-white/50">
                    <span>词轴偏移</span>
                    <span className="!text-white/85">
                      {lyricOffsetMs >= 0
                        ? `+${lyricOffsetMs}`
                        : lyricOffsetMs}
                      ms
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onAdjustLyricOffset(-200)}
                      className="py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-mono-tabular !text-white/85 cursor-pointer"
                    >
                      -0.2s 提前
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjustLyricOffset(200)}
                      className="py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-mono-tabular !text-white/85 cursor-pointer"
                    >
                      +0.2s 延后
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleDesktopLyric}
            title="桌面歌词"
            aria-label="桌面歌词"
            className={`w-8 h-8 rounded-lg text-[11.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
              isDesktopLyricOpen
                ? '!text-white bg-white/[0.12]'
                : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
            }`}
          >
            词
          </button>

          {isDesktopLyricOpen && (
            <button
              type="button"
              onClick={onToggleDesktopLyricLock}
              title={isDesktopLyricLocked ? '解锁桌面歌词' : '锁定穿透'}
              aria-label={isDesktopLyricLocked ? '解锁桌面歌词' : '锁定穿透'}
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                isDesktopLyricLocked
                  ? '!text-amber-300 bg-amber-500/15'
                  : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
              }`}
            >
              {isDesktopLyricLocked ? (
                <Lock className="w-3.5 h-3.5" />
              ) : (
                <Unlock className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? '退出全屏 (F11)' : '全屏模式 (F11)'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
              isFullscreen
                ? '!text-white bg-white/[0.12]'
                : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </header>

      {/* =====================================================================
          2. GALLERY SPLIT STAGE: LEFT READING COLUMN + RIGHT STRAIGHT ARTWORK
         ===================================================================== */}
      <div className="relative z-10 flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.18fr)_minmax(320px,0.82fr)] gap-6 lg:gap-16 xl:gap-24 items-center px-6 sm:px-12 lg:px-16 xl:px-24 max-w-[1640px] w-full mx-auto overflow-hidden">
        {/* Left Column */}
        <div className="flex flex-col min-h-0 h-full justify-center py-2">
          {/* Editorial Track Masthead + Quiet Hairline Acoustic Signal Caption */}
          <div className="shrink-0 pt-1 pb-3 border-b border-white/[0.08]">
            <h1 className="text-[24px] sm:text-[28px] xl:text-[32px] font-bold !text-white tracking-[-0.02em] leading-[1.14] truncate">
              {currentTrack.title}
            </h1>

            <div className="text-[13.5px] font-medium !text-white/62 truncate mt-1">
              {currentTrack.artists.join(' / ')}
              {currentTrack.album ? ` · ${currentTrack.album}` : ''}
            </div>

            {/* Quiet Hairline Signal Path Caption (Zero Chunky Pill Chrome) */}
            <button
              type="button"
              onClick={onOpenEq}
              title="点击打开均衡器与声学设置"
              className="mt-1.5 inline-flex items-center flex-wrap gap-1.5 text-[11px] font-mono-tabular tabular-nums !text-white/44 hover:!text-white/80 transition-colors cursor-pointer text-left"
            >
              <span>{signalChain.sourceNode}</span>
              <span className="!text-white/25">·</span>
              <span style={{ color: sleevePalette.accentHex }}>
                {signalChain.bitrateNode}
              </span>
              <span className="!text-white/25">·</span>
              <span>{signalChain.eqNode}</span>
              <span className="!text-white/25">·</span>
              <span>{signalChain.outputNode}</span>
            </button>
          </div>

          {/* Tab Content Area with Instant-Response Smooth Transitions */}
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative flex-1 min-h-0 flex flex-col"
          >
          {activeTab === 'now_playing' ? (
            <div className="relative flex-1 min-h-0 flex flex-col">
              {isUserScrolling && currentTrack.lyrics.length > 0 && (
                <div className="absolute top-3 left-0 z-20">
                  <button
                    type="button"
                    onClick={resumeAutoFollow}
                    className="px-3 py-1 rounded-full bg-black/55 backdrop-blur-md border border-white/12 text-[11px] font-medium !text-white/90 hover:!text-white flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>恢复歌词同步</span>
                  </button>
                </div>
              )}

              <div
                ref={scrollContainerRef}
                onWheel={handleManualScrollActivity}
                onTouchMove={handleManualScrollActivity}
                style={{
                  maskImage:
                    'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
                }}
                className="flex-1 min-h-0 overflow-y-auto pr-2 sm:pr-6 py-20 lg:py-32 flex flex-col space-y-5 lg:space-y-6 no-scrollbar relative"
              >
                {currentTrack.lyrics.length === 0 ? (
                  <div className="py-12 space-y-2">
                    <div className="text-[28px] sm:text-[32px] font-bold !text-white">
                      纯音乐，敬请聆听
                    </div>
                    <div className="text-[14px] !text-white/50">
                      {currentTrack.title} · {currentTrack.artists.join(' / ')}
                    </div>
                  </div>
                ) : (
                  currentTrack.lyrics.map((line, index) => {
                    const isActiveLine = index === activeLineIndex;
                    const distance = Math.abs(index - activeLineIndex);
                    const opacityVal = isActiveLine
                      ? 1
                      : isUserScrolling
                      ? 0.68
                      : distance === 1
                      ? 0.38
                      : distance === 2
                      ? 0.26
                      : 0.18;

                    return (
                      <div
                        key={index}
                        ref={(el) => {
                          lineRefs.current[index] = el;
                        }}
                        onClick={() => {
                          resumeAutoFollow();
                          onSeekToMs(Math.max(0, line.timeMs - lyricOffsetMs));
                        }}
                        style={{
                          opacity: opacityVal,
                          transform: isActiveLine
                            ? 'translate3d(0, 0, 0) scale(1)'
                            : 'translate3d(0, 0, 0) scale(0.82)',
                          transformOrigin: 'left center',
                        }}
                        className="group cursor-pointer transition-[transform,opacity] duration-300 ease-out hover:!opacity-95 py-1 px-3 -mx-3 rounded-xl flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          {line.romanization && showRomanization && (
                            <div
                              className={`text-[12.5px] font-mono-tabular mb-1 tracking-wide ${
                                isActiveLine ? '!text-white/75' : '!text-white/52'
                              }`}
                            >
                              {line.romanization}
                            </div>
                          )}

                          <div className="text-[26px] sm:text-[32px] xl:text-[38px] font-extrabold leading-[1.2] tracking-[-0.02em] break-words !text-white">
                            {renderLyricLine(line, isActiveLine)}
                          </div>

                          {line.translation && showTranslation && (
                            <div
                              className={`text-[15px] xl:text-[16.5px] mt-1.5 font-normal leading-relaxed ${
                                isActiveLine ? '!text-white/78' : '!text-white/55'
                              }`}
                            >
                              {line.translation}
                            </div>
                          )}
                        </div>

                        {!isActiveLine && (
                          <span className="opacity-0 group-hover:opacity-100 text-[11px] font-mono-tabular tabular-nums !text-white/65 shrink-0 transition-opacity flex items-center gap-1">
                            <Play className="w-2.5 h-2.5 fill-current" />
                            <span>
                              {formatTransportTime(Math.floor(line.timeMs / 1000))}
                            </span>
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : activeTab === 'queue' ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden pt-4">
              <div className="flex items-center justify-between pb-3 shrink-0">
                <div className="flex items-center gap-2 text-[12px] font-medium !text-white/60">
                  <ListMusic className="w-3.5 h-3.5" />
                  <span>
                    {playQueue.length > 0
                      ? `待播队列 (${playQueue.length})`
                      : '当前按曲库顺序播放'}
                  </span>
                </div>
                {playQueue.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearQueue}
                    className="text-[11.5px] !text-white/55 hover:!text-white cursor-pointer transition-colors"
                  >
                    清空队列
                  </button>
                )}
              </div>

              <div className="p-2.5 mb-2 rounded-xl bg-white/[0.08] border border-white/[0.08] flex items-center gap-3 shrink-0">
                <img
                  src={toSleeveThumbUrl(currentTrack.coverUrl)}
                  alt={currentTrack.title}
                  width={40}
                  height={40}
                  decoding="async"
                  className="w-10 h-10 rounded-lg object-cover shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold !text-white truncate">
                      {currentTrack.title}
                    </span>
                    <span className="text-[10.5px] !text-white/55 shrink-0">
                      正在播放
                    </span>
                  </div>
                  <div className="text-[11.5px] !text-white/55 truncate mt-0.5">
                    {currentTrack.artists.join(' / ')}
                  </div>
                </div>
                <span className="text-[11px] font-mono-tabular tabular-nums !text-white/50 shrink-0 pr-1">
                  {formatTransportTime(currentTrack.durationSeconds)}
                </span>
              </div>

              <VirtualEditorialQueueList
                items={fallbackQueueTracks}
                hasCustomQueue={playQueue.length > 0}
                onPlayTrack={onPlayTrack}
                onPlayQueueTrack={onPlayQueueTrack}
                onRemoveFromQueue={onRemoveFromQueue}
              />
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden pt-4">
              <div className="flex items-center gap-2 pb-3 text-[12px] font-medium !text-white/60 shrink-0">
                <Sparkles className="w-3.5 h-3.5" />
                <span>根据歌手、歌单与专辑关联推荐 ({similarItems.length})</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-1 no-scrollbar pb-4">
                {similarItems.length === 0 ? (
                  <div className="py-12 text-[13.5px] !text-white/50">
                    曲库中暂无其他可推荐曲目
                  </div>
                ) : (
                  similarItems.map(({ track: item, reason }) => (
                    <div
                      key={item.id}
                      onClick={() => onPlayTrack(item)}
                      className="group p-2 rounded-xl hover:bg-white/[0.06] flex items-center gap-3 cursor-pointer transition-colors"
                    >
                      <img
                        src={toSleeveThumbUrl(item.coverUrl)}
                        alt={item.title}
                        width={40}
                        height={40}
                        decoding="async"
                        className="w-10 h-10 rounded-lg object-cover shrink-0 bg-white/5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-medium !text-white/95 truncate">
                          {item.title}
                        </div>
                        <div className="text-[11.5px] !text-white/50 truncate mt-0.5">
                          {item.artists.join(' / ')} · {item.album}
                        </div>
                      </div>
                      <span className="text-[11px] !text-white/45 shrink-0">
                        {reason}
                      </span>
                      <span className="text-[11px] font-mono-tabular tabular-nums !text-white/45 shrink-0 pl-2">
                        {formatTransportTime(item.durationSeconds)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
          </motion.div>
        </div>

        {/* Right Column: Straight, Confident, Frameless Gallery Album Cover (Zero Tilt Skew) */}
        <div className="hidden lg:flex items-center justify-center">
          <div
            onPointerDown={handleCoverPointerDown}
            onPointerMove={handleCoverPointerMove}
            onPointerUp={finishCoverPointer}
            onPointerCancel={cancelCoverPointer}
            title="左右滑动封面切歌"
            style={{
              transform: coverTransform,
              transition: isDraggingCover
                ? 'none'
                : 'transform 460ms cubic-bezier(0.22, 1, 0.36, 1)',
              willChange: 'transform',
            }}
            className="relative w-[340px] h-[340px] xl:w-[416px] xl:h-[416px] 2xl:w-[464px] 2xl:h-[464px] cursor-grab active:cursor-grabbing select-none touch-pan-y"
          >
            {/* Ultra-Subtle Satin Vinyl Edge Peeking Straight from Right of Jacket */}
            <div
              aria-hidden="true"
              style={{
                transform: isPlaying
                  ? 'translate3d(16px, 0, 0)'
                  : 'translate3d(4px, 0, 0)',
                background:
                  'conic-gradient(from 30deg, #09090C 0deg, #1E1F27 52deg, #0B0B0F 115deg, #181920 190deg, #22232D 240deg, #0A0A0E 310deg, #13141A 360deg)',
              }}
              className="absolute inset-y-2.5 right-0 w-[94%] rounded-full ring-1 ring-white/[0.08] shadow-[14px_24px_48px_rgba(0,0,0,0.45)] transition-transform duration-500 ease-out pointer-events-none"
            />

            {/* Straight Gallery Album Sleeve */}
            <div className="relative z-10 w-full h-full rounded-xl overflow-hidden ring-1 ring-white/14 shadow-[0_34px_88px_rgba(0,0,0,0.52),0_10px_28px_rgba(0,0,0,0.3)] bg-[#121216]">
              <img
                src={currentTrack.coverUrl}
                alt={currentTrack.title}
                draggable={false}
                decoding="async"
                className="w-full h-full object-cover select-none pointer-events-none"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]"
              />
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          3. MINIMALIST GALLERY BOTTOM TRANSPORT STRIP (RAZOR-THIN SCRUBBER)
         ===================================================================== */}
      <div className="relative z-30 px-6 sm:px-12 lg:px-16 xl:px-24 pb-6 pt-2 max-w-[1640px] w-full mx-auto flex items-center gap-4 sm:gap-6 shrink-0">
        {/* Transport Controls */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onPrevTrack}
            title="上一首"
            className="w-9 h-9 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
          >
            <SkipBack className="w-4.5 h-4.5 fill-current" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            title={isPlaying ? '暂停' : '播放'}
            className="w-10 h-10 rounded-full bg-white text-[#121012] shadow-[0_8px_22px_rgba(0,0,0,0.32)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-4.5 h-4.5 fill-current" />
            ) : (
              <Play className="w-4.5 h-4.5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onNextTrack}
            title="下一首"
            className="w-9 h-9 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
          >
            <SkipForward className="w-4.5 h-4.5 fill-current" />
          </button>
        </div>

        {/* Razor-Thin Precision Scrubber */}
        <EditorialThinScrubber
          durationSeconds={currentTrack.durationSeconds}
          seekToMs={onSeekToMs}
        />

        {/* Quiet Right Utility Cluster */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onCyclePlayMode}
            title={
              playMode === 'sequential'
                ? '列表循环'
                : playMode === 'repeat_one'
                ? '单曲循环'
                : '随机播放'
            }
            className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer"
          >
            {playMode === 'shuffle' ? (
              <Shuffle className="w-4 h-4" />
            ) : playMode === 'repeat_one' ? (
              <Repeat1 className="w-4 h-4 !text-white" />
            ) : (
              <Repeat className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleFavorite(currentTrack.id)}
            title="收藏"
            className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
          >
            <Heart
              className={`w-4 h-4 ${
                currentTrack.isFavorite
                  ? 'text-[#FA2D48] fill-current'
                  : '!text-white/55 hover:!text-white'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={onOpenEq}
            title="均衡器"
            className="hidden sm:flex w-8 h-8 rounded-lg hover:bg-white/[0.08] items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <div
            ref={volumeBoxRef}
            onWheel={(e) => {
              e.preventDefault();
              onVolumeChange(
                Math.max(0, Math.min(100, volume + (e.deltaY < 0 ? 4 : -4)))
              );
            }}
            className="relative"
          >
            {volumeOpen && (
              <div className="absolute bottom-11 right-0 w-44 px-3 py-2.5 rounded-xl bg-[#121014]/95 backdrop-blur-xl border border-white/14 shadow-2xl flex items-center gap-2.5 z-40">
                <button
                  type="button"
                  onClick={() =>
                    onVolumeChange(
                      volume === 0 ? Math.max(10, preMuteVolumeRef.current) : 0
                    )
                  }
                  className="!text-white/75 hover:!text-white cursor-pointer shrink-0"
                  title={volume === 0 ? '取消静音' : '静音'}
                >
                  {volume === 0 ? (
                    <VolumeX className="w-4 h-4" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={volume}
                  aria-label="音量"
                  onChange={(e) => onVolumeChange(Number(e.target.value))}
                  className="w-full cursor-pointer accent-white"
                />
                <span className="text-[10.5px] font-mono-tabular tabular-nums !text-white/70 w-7 text-right shrink-0">
                  {volume}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setVolumeOpen((v) => !v)}
              title={`音量 ${volume}%`}
              className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer"
            >
              {volume === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
