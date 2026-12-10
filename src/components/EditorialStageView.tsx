import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  BookOpen,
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
import { formatDuration, toThumbnailCoverUrl } from './TrackTable';

export type EditorialSubTab = 'now_playing' | 'queue' | 'similar';

export interface SimilarTrackCandidate {
  track: CanonicalTrack;
  score: number;
  reason: string;
}

const SOURCE_SHORT_LABELS: Record<SourceId, string> = {
  huawei: '华为',
  local: '本地',
  netease: '网易',
  webdav: 'WebDAV',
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
 * Isolated block scrubber leaf component: ONLY this leaf subscribes to `currentTimeMs`
 * quantized to 200ms (5Hz), keeping the rest of the editorial stage render-free during playback.
 */
const EditorialBlockScrubber: React.FC<{
  durationSeconds: number;
  seekToMs: (ms: number) => void;
}> = memo(({ durationSeconds, seekToMs }) => {
  const quantizedTick = usePlayerStore((s) => Math.floor(s.currentTimeMs / 200));
  const currentTimeMs = quantizedTick * 200;
  const totalMs = Math.max(1000, durationSeconds * 1000);
  const progressPercent = Math.max(
    0,
    Math.min(100, (currentTimeMs / totalMs) * 100)
  );

  const barRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = barRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(
        0,
        Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))
      );
      seekToMs(Math.floor(ratio * totalMs));
    },
    [seekToMs, totalMs]
  );

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => seekFromClientX(e.clientX);
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging, seekFromClientX]);

  return (
    <div
      ref={barRef}
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={durationSeconds}
      aria-valuenow={Math.floor(currentTimeMs / 1000)}
      onMouseDown={(e) => {
        setDragging(true);
        seekFromClientX(e.clientX);
      }}
      className="flex-1 min-w-0 h-11 rounded-[14px] bg-black/28 hover:bg-black/34 border border-white/[0.1] overflow-hidden relative cursor-pointer select-none transition-colors group"
    >
      <div
        className="absolute inset-y-0 left-0 bg-white transition-[width] duration-75"
        style={{ width: `${progressPercent}%` }}
      />
      <div className="relative z-10 h-full px-3.5 flex items-center justify-between text-[11.5px] font-mono-tabular font-semibold pointer-events-none">
        <span
          className={
            progressPercent > 8 ? '!text-[#161214]' : '!text-white/85'
          }
        >
          {formatDuration(Math.floor(currentTimeMs / 1000))}
        </span>
        <span
          className={
            progressPercent > 90 ? '!text-[#161214]' : '!text-white/85'
          }
        >
          {formatDuration(durationSeconds)}
        </span>
      </div>
    </div>
  );
});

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

export const EditorialStageView: React.FC<EditorialStageViewProps> = ({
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
  const [activeTab, setActiveTab] = useState<EditorialSubTab>('now_playing');
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volumeBoxRef = useRef<HTMLDivElement | null>(null);

  // Lyrics scroll & manual-scroll pause (4s cooldown)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const userScrollTimerRef = useRef<number | null>(null);

  // Horizontal cover swipe state
  const pointerStartXRef = useRef<number | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  const handleManualScrollActivity = useCallback(() => {
    setIsUserScrolling((prev) => (prev ? prev : true));
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = window.setTimeout(() => {
      setIsUserScrolling(false);
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current !== null) {
        window.clearTimeout(userScrollTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'now_playing' || isUserScrolling) return;
    const container = scrollContainerRef.current;
    const targetEl = lineRefs.current[activeLineIndex];
    if (container && targetEl) {
      const targetTop =
        targetEl.offsetTop -
        container.clientHeight / 2 +
        targetEl.clientHeight / 2;
      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior: 'smooth',
      });
    }
  }, [activeLineIndex, activeTab, isUserScrolling, currentTrack.id]);

  // Close volume popover when clicking outside
  useEffect(() => {
    if (!volumeOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (
        volumeBoxRef.current &&
        !volumeBoxRef.current.contains(e.target as Node)
      ) {
        setVolumeOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [volumeOpen]);

  const similarItems = useMemo(
    () => computeSimilarTracks(currentTrack, tracks, playlists, 12),
    [currentTrack, tracks, playlists]
  );

  const fallbackQueueTracks = useMemo(() => {
    if (playQueue.length > 0) return playQueue;
    const idx = tracks.findIndex((t) => t.id === currentTrack.id);
    if (idx < 0) return tracks.slice(0, 12);
    return [...tracks.slice(idx + 1), ...tracks.slice(0, idx)].slice(0, 12);
  }, [playQueue, tracks, currentTrack.id]);

  const handleCoverPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointerStartXRef.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCoverPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerStartXRef.current === null) return;
    const dx = e.clientX - pointerStartXRef.current;
    setDragOffsetX(Math.max(-140, Math.min(140, dx)));
  };

  const finishCoverPointer = () => {
    if (pointerStartXRef.current === null) return;
    const dx = dragOffsetX;
    pointerStartXRef.current = null;
    setDragOffsetX(0);
    if (dx <= -48) {
      onNextTrack();
    } else if (dx >= 48) {
      onPrevTrack();
    }
  };

  const isDraggingCover = Math.abs(dragOffsetX) > 4;
  const coverTransform = isDraggingCover
    ? `translate3d(${dragOffsetX}px, 0, 0) rotate(${4.5 + dragOffsetX * 0.04}deg) scale(0.98)`
    : isPlaying
    ? 'rotate(4.5deg) scale(1)'
    : 'rotate(1.5deg) scale(0.96)';

  return (
    <div className="relative z-10 flex-1 min-h-0 flex flex-col justify-between overflow-hidden">
      {/* =====================================================================
          1. RESTRAINED 3-ZONE TOP HUD WITH CENTERED CAPSULE TABS
         ===================================================================== */}
      <header
        className={`relative z-30 px-5 sm:px-10 xl:px-14 pt-4 sm:pt-5 pb-2 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-2.5 transition-opacity duration-500 shrink-0 ${
          hudIdle ? 'opacity-15 hover:opacity-100' : 'opacity-100'
        }`}
      >
        {/* Left Zone: Layout Switcher + Compact Source Pill */}
        <div className="flex items-center gap-2 flex-wrap justify-start">
          <div
            role="group"
            aria-label="播放页布局模式"
            className="flex items-center bg-black/22 border border-white/[0.1] p-0.5 rounded-full"
          >
            {COMPACT_LAYOUT_OPTIONS.map((m) => {
              const Icon = m.icon;
              const active = layoutMode === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => onSelectLayoutMode(m.id)}
                  title={m.label}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                    active
                      ? 'bg-white/22 !text-white font-semibold'
                      : '!text-white/60 hover:!text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{m.label}</span>
                </button>
              );
            })}
          </div>

          {currentTrack.bindings.length > 0 && (
            <div className="hidden 2xl:flex items-center gap-0.5 bg-black/22 border border-white/[0.1] p-0.5 rounded-full">
              {currentTrack.bindings.map((b) => {
                const selected = activeSourceForPlayback === b.source;
                return (
                  <button
                    key={b.source}
                    onClick={() => onSwitchSource(b.source)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                      selected
                        ? 'bg-white/22 !text-white font-semibold'
                        : '!text-white/55 hover:!text-white/95'
                    }`}
                  >
                    {SOURCE_SHORT_LABELS[b.source]}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Center Zone: Signature Figure 4 Centered Pill Navigation */}
        <nav
          aria-label="唱片封套视图标签"
          className="flex items-center justify-center gap-1.5 bg-black/22 border border-white/[0.1] p-1 rounded-full justify-self-center"
        >
          <button
            onClick={() => setActiveTab('now_playing')}
            className={`px-4 py-1.5 rounded-full text-[12px] transition-all cursor-pointer ${
              activeTab === 'now_playing'
                ? 'bg-white !text-[#181214] font-semibold shadow-[0_6px_18px_rgba(0,0,0,0.22)]'
                : '!text-white/75 hover:!text-white hover:bg-white/[0.06]'
            }`}
          >
            正在播放
          </button>
          <button
            onClick={() => setActiveTab('queue')}
            className={`px-4 py-1.5 rounded-full text-[12px] transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'queue'
                ? 'bg-white !text-[#181214] font-semibold shadow-[0_6px_18px_rgba(0,0,0,0.22)]'
                : '!text-white/75 hover:!text-white hover:bg-white/[0.06]'
            }`}
          >
            <span>播放队列</span>
            {playQueue.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono-tabular ${
                  activeTab === 'queue'
                    ? 'bg-black/10 !text-[#181214]'
                    : 'bg-white/15 !text-white'
                }`}
              >
                {playQueue.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('similar')}
            className={`px-4 py-1.5 rounded-full text-[12px] transition-all cursor-pointer ${
              activeTab === 'similar'
                ? 'bg-white !text-[#181214] font-semibold shadow-[0_6px_18px_rgba(0,0,0,0.22)]'
                : '!text-white/75 hover:!text-white hover:bg-white/[0.06]'
            }`}
          >
            相似歌曲
          </button>
        </nav>

        {/* Right Zone: Subtle Utility Controls */}
        <div className="flex items-center gap-1.5 justify-end flex-wrap">
          <div className="hidden 2xl:flex items-center gap-1 bg-black/22 border border-white/[0.1] px-2.5 py-1 rounded-full text-[11px] font-mono-tabular !text-white/75">
            <span>
              {lyricOffsetMs >= 0 ? `+${lyricOffsetMs}` : lyricOffsetMs}ms
            </span>
            <button
              onClick={() => onAdjustLyricOffset(-200)}
              className="px-1 rounded hover:bg-white/15 !text-white/85 cursor-pointer"
              title="歌词提前 0.2s"
            >
              -0.2s
            </button>
            <button
              onClick={() => onAdjustLyricOffset(200)}
              className="px-1 rounded hover:bg-white/15 !text-white/85 cursor-pointer"
              title="歌词延后 0.2s"
            >
              +0.2s
            </button>
          </div>

          <div className="hidden sm:flex items-center bg-black/22 border border-white/[0.1] p-0.5 rounded-full">
            <button
              onClick={onToggleTranslation}
              title={showTranslation ? '隐藏歌词中文翻译' : '显示歌词中文翻译'}
              className={`px-2 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                showTranslation
                  ? 'bg-white/22 !text-white'
                  : '!text-white/45 hover:!text-white/85'
              }`}
            >
              译
            </button>
            <button
              onClick={onToggleRomanization}
              title={showRomanization ? '隐藏罗马音/拼音' : '显示罗马音/拼音'}
              className={`px-2 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                showRomanization
                  ? 'bg-white/22 !text-white'
                  : '!text-white/45 hover:!text-white/85'
              }`}
            >
              音
            </button>
          </div>

          <button
            onClick={onToggleDesktopLyric}
            className={`h-8 px-2.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
              isDesktopLyricOpen
                ? 'bg-white/22 border-white/25 !text-white font-semibold'
                : 'bg-black/22 border-white/[0.1] !text-white/75 hover:!text-white'
            }`}
          >
            桌面歌词
          </button>

          {isDesktopLyricOpen && (
            <button
              onClick={onToggleDesktopLyricLock}
              className={`h-8 px-2 rounded-full border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                isDesktopLyricLocked
                  ? 'bg-amber-500/20 border-amber-400/50 !text-amber-200'
                  : 'bg-black/22 border-white/[0.1] !text-white/70 hover:!text-white'
              }`}
              title={isDesktopLyricLocked ? '解锁桌面歌词' : '锁定穿透'}
            >
              {isDesktopLyricLocked ? (
                <Lock className="w-3 h-3" />
              ) : (
                <Unlock className="w-3 h-3" />
              )}
            </button>
          )}

          <button
            onClick={onToggleFullscreen}
            title={isFullscreen ? '退出全屏 (F11)' : '全屏模式 (F11)'}
            className={`h-8 px-2.5 rounded-full border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
              isFullscreen
                ? 'bg-white !text-[#181214] border-white font-semibold'
                : 'bg-black/22 hover:bg-black/34 border-white/[0.1] !text-white/85'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen ? '退出全屏' : '全屏'}
            </span>
          </button>
        </div>
      </header>

      {/* =====================================================================
          2. MAIN SPLIT STAGE: LEFT LYRICS / QUEUE / SIMILAR + RIGHT TILTED COVER
         ===================================================================== */}
      <div className="relative z-10 flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.12fr)_minmax(320px,0.88fr)] gap-6 lg:gap-14 xl:gap-20 items-center px-6 sm:px-12 lg:px-16 xl:px-24 max-w-[1680px] w-full mx-auto overflow-hidden">
        {/* Left Column */}
        <div className="flex flex-col min-h-0 h-full justify-center py-2">
          {/* Top-Left Minimal Track Header */}
          <div className="shrink-0 pt-1">
            <div className="text-[11.5px] font-medium !text-white/60 tracking-wide truncate">
              From {currentTrack.album || 'Single'}
            </div>
            <h1 className="text-[20px] sm:text-[23px] font-bold !text-white tracking-tight truncate mt-0.5">
              {currentTrack.title}
            </h1>
            <div className="text-[12.5px] !text-white/65 truncate mt-0.5">
              {currentTrack.artists.join(' / ')}
            </div>
            <div
              className="w-8 h-[1.5px] mt-3.5 mb-3 rounded-full"
              style={{ backgroundColor: sleevePalette.accentHex, opacity: 0.65 }}
            />
          </div>

          {/* Tab Content Area */}
          {activeTab === 'now_playing' ? (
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
              className="flex-1 min-h-0 overflow-y-auto pr-2 sm:pr-6 py-24 lg:py-36 flex flex-col space-y-5 lg:space-y-6 no-scrollbar relative"
            >
              {currentTrack.lyrics.length === 0 ? (
                <div className="py-12 space-y-2">
                  <div className="text-[28px] sm:text-[34px] font-extrabold !text-white/85">
                    纯音乐 / 暂无滚动歌词
                  </div>
                  <div className="text-[14px] !text-white/55">
                    静静聆听 {currentTrack.title} — {currentTrack.artists.join(' / ')}
                  </div>
                </div>
              ) : (
                currentTrack.lyrics.map((line, index) => {
                  const isActiveLine = index === activeLineIndex;
                  const distance = Math.abs(index - activeLineIndex);
                  const opacityVal = isActiveLine
                    ? 1
                    : isUserScrolling
                    ? 0.72
                    : Math.max(0.22, 0.56 - distance * 0.11);

                  return (
                    <div
                      key={index}
                      ref={(el) => {
                        lineRefs.current[index] = el;
                      }}
                      onClick={() => {
                        setIsUserScrolling(false);
                        onSeekToMs(line.timeMs);
                      }}
                      style={{
                        opacity: opacityVal,
                        transformOrigin: 'left center',
                      }}
                      className="group cursor-pointer transition-opacity duration-300 ease-out hover:!opacity-95 py-1.5 px-3 -mx-3 rounded-2xl hover:bg-white/[0.04]"
                    >
                      {line.romanization && showRomanization && (
                        <div
                          className={`text-[13px] font-medium mb-1 tracking-wide ${
                            isActiveLine ? '!text-white/80' : '!text-white/45'
                          }`}
                        >
                          {line.romanization}
                        </div>
                      )}

                      <div
                        className={`tracking-tight break-words ${
                          isActiveLine
                            ? 'text-[30px] sm:text-[36px] xl:text-[44px] 2xl:text-[50px] font-extrabold leading-[1.15] !text-white'
                            : 'text-[17px] sm:text-[19px] xl:text-[22px] font-semibold leading-snug !text-white/50'
                        }`}
                      >
                        {renderLyricLine(line, isActiveLine)}
                      </div>

                      {line.translation && showTranslation && (
                        <div
                          className={`text-[14px] xl:text-[15.5px] mt-1 font-normal ${
                            isActiveLine ? '!text-white/75' : '!text-white/45'
                          }`}
                        >
                          {line.translation}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : activeTab === 'queue' ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between pb-3 shrink-0">
                <div className="flex items-center gap-2 text-[12.5px] font-medium !text-white/70">
                  <ListMusic className="w-4 h-4" />
                  <span>
                    {playQueue.length > 0
                      ? `待播队列 (${playQueue.length})`
                      : '当前使用曲库顺序播放'}
                  </span>
                </div>
                {playQueue.length > 0 && (
                  <button
                    onClick={onClearQueue}
                    className="px-3 py-1 rounded-full bg-black/24 hover:bg-black/38 border border-white/[0.1] text-[11.5px] !text-white/75 hover:!text-white cursor-pointer transition-colors"
                  >
                    清空队列
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-1.5 no-scrollbar pb-4">
                {/* Currently playing card */}
                <div className="p-2.5 rounded-2xl bg-white/[0.12] border border-white/15 flex items-center gap-3">
                  <img
                    src={toThumbnailCoverUrl(currentTrack.coverUrl)}
                    alt={currentTrack.title}
                    className="w-11 h-11 rounded-xl object-cover shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-bold !text-white truncate">
                        {currentTrack.title}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white !text-[#181214] text-[10px] font-semibold shrink-0">
                        正在播放
                      </span>
                    </div>
                    <div className="text-[11.5px] !text-white/65 truncate mt-0.5">
                      {currentTrack.artists.join(' / ')}
                    </div>
                  </div>
                  <span className="text-[11.5px] font-mono-tabular !text-white/65 shrink-0 pr-1">
                    {formatDuration(currentTrack.durationSeconds)}
                  </span>
                </div>

                {fallbackQueueTracks.map((t, idx) => (
                  <div
                    key={`${t.id}-${idx}`}
                    onClick={() => onPlayTrack(t)}
                    className="group p-2.5 rounded-2xl hover:bg-white/[0.08] border border-transparent hover:border-white/[0.08] flex items-center gap-3 cursor-pointer transition-colors"
                  >
                    <span className="w-5 text-center text-[11.5px] font-mono-tabular !text-white/45 shrink-0">
                      {idx + 1}
                    </span>
                    <img
                      src={toThumbnailCoverUrl(t.coverUrl)}
                      alt={t.title}
                      className="w-10 h-10 rounded-xl object-cover shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-semibold !text-white/92 truncate">
                        {t.title}
                      </div>
                      <div className="text-[11.5px] !text-white/55 truncate mt-0.5">
                        {t.artists.join(' / ')} · {t.album}
                      </div>
                    </div>
                    <span className="text-[11.5px] font-mono-tabular !text-white/55 shrink-0">
                      {formatDuration(t.durationSeconds)}
                    </span>
                    {playQueue.length > 0 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromQueue(t.id);
                        }}
                        title="从队列移除"
                        className="opacity-0 group-hover:opacity-100 w-7 h-7 rounded-full hover:bg-white/15 flex items-center justify-center !text-white/70 hover:!text-white transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex items-center gap-2 pb-3 text-[12.5px] font-medium !text-white/70 shrink-0">
                <Sparkles className="w-4 h-4" />
                <span>根据歌手、歌单与专辑关联推荐 ({similarItems.length})</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-1.5 no-scrollbar pb-4">
                {similarItems.length === 0 ? (
                  <div className="py-12 text-[14px] !text-white/55">
                    曲库中暂无其他可推荐曲目
                  </div>
                ) : (
                  similarItems.map(({ track: item, reason }) => (
                    <div
                      key={item.id}
                      onClick={() => onPlayTrack(item)}
                      className="group p-2.5 rounded-2xl hover:bg-white/[0.08] border border-transparent hover:border-white/[0.08] flex items-center gap-3 cursor-pointer transition-colors"
                    >
                      <img
                        src={toThumbnailCoverUrl(item.coverUrl)}
                        alt={item.title}
                        className="w-11 h-11 rounded-xl object-cover shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-semibold !text-white/95 truncate">
                          {item.title}
                        </div>
                        <div className="text-[11.5px] !text-white/60 truncate mt-0.5">
                          {item.artists.join(' / ')} · {item.album}
                        </div>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full bg-black/26 border border-white/[0.1] text-[10.5px] !text-white/80 shrink-0">
                        {reason}
                      </span>
                      <span className="text-[11.5px] font-mono-tabular !text-white/55 shrink-0 pl-1">
                        {formatDuration(item.durationSeconds)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Signature Tilted Record-Sleeve Cover */}
        <div className="hidden lg:flex items-center justify-center">
          <div
            onPointerDown={handleCoverPointerDown}
            onPointerMove={handleCoverPointerMove}
            onPointerUp={finishCoverPointer}
            onPointerCancel={finishCoverPointer}
            title="左右滑动唱片封套切歌"
            style={{
              transform: coverTransform,
              transition: isDraggingCover
                ? 'none'
                : 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            className="w-[340px] h-[340px] xl:w-[420px] xl:h-[420px] 2xl:w-[470px] 2xl:h-[470px] rounded-[26px] overflow-hidden ring-1 ring-white/15 shadow-[0_36px_90px_rgba(0,0,0,0.52),0_12px_28px_rgba(0,0,0,0.32)] cursor-grab active:cursor-grabbing select-none touch-pan-y"
          >
            <img
              src={currentTrack.coverUrl}
              alt={currentTrack.title}
              draggable={false}
              decoding="async"
              className="w-full h-full object-cover select-none pointer-events-none"
            />
          </div>
        </div>
      </div>

      {/* =====================================================================
          3. BOTTOM EDITORIAL CONTROL BAR (BLOCK SCRUBBER + WHITE TRANSPORT PILL)
         ===================================================================== */}
      <div className="relative z-30 px-6 sm:px-12 lg:px-16 xl:px-24 pb-5 pt-2 max-w-[1680px] w-full mx-auto flex items-center gap-2.5 sm:gap-3 shrink-0">
        <button
          onClick={onCloseStage}
          title="收起播放页 (ESC)"
          className="w-11 h-11 rounded-full bg-black/26 hover:bg-black/38 border border-white/[0.1] flex items-center justify-center !text-white/85 hover:!text-white transition-colors cursor-pointer shrink-0"
        >
          <ChevronDown className="w-5 h-5" />
        </button>

        <EditorialBlockScrubber
          durationSeconds={currentTrack.durationSeconds}
          seekToMs={onSeekToMs}
        />

        <button
          onClick={onCyclePlayMode}
          title={
            playMode === 'sequential'
              ? '列表循环'
              : playMode === 'repeat_one'
              ? '单曲循环'
              : '随机播放'
          }
          className="w-11 h-11 rounded-full bg-black/26 hover:bg-black/38 border border-white/[0.1] flex items-center justify-center !text-white/80 hover:!text-white transition-colors cursor-pointer shrink-0"
        >
          {playMode === 'shuffle' ? (
            <Shuffle className="w-4 h-4" />
          ) : playMode === 'repeat_one' ? (
            <Repeat1 className="w-4 h-4 text-[#FA2D48]" />
          ) : (
            <Repeat className="w-4 h-4" />
          )}
        </button>

        {/* Pure White Pill Transport Group */}
        <div className="h-11 px-2 rounded-full bg-white text-[#141012] shadow-[0_10px_28px_rgba(0,0,0,0.28)] flex items-center gap-0.5 shrink-0">
          <button
            onClick={onPrevTrack}
            title="上一首"
            className="w-9 h-9 rounded-full hover:bg-black/[0.06] flex items-center justify-center text-[#141012] transition-transform active:scale-90 cursor-pointer"
          >
            <SkipBack className="w-4 h-4 fill-current" />
          </button>
          <button
            onClick={onTogglePlay}
            title={isPlaying ? '暂停' : '播放'}
            className="w-9 h-9 rounded-full hover:bg-black/[0.06] flex items-center justify-center text-[#141012] transition-transform active:scale-90 cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-4.5 h-4.5 fill-current" />
            ) : (
              <Play className="w-4.5 h-4.5 fill-current ml-0.5" />
            )}
          </button>
          <button
            onClick={onNextTrack}
            title="下一首"
            className="w-9 h-9 rounded-full hover:bg-black/[0.06] flex items-center justify-center text-[#141012] transition-transform active:scale-90 cursor-pointer"
          >
            <SkipForward className="w-4 h-4 fill-current" />
          </button>
        </div>

        <button
          onClick={() => onToggleFavorite(currentTrack.id)}
          title="收藏至我喜欢"
          className="w-11 h-11 rounded-full bg-black/26 hover:bg-black/38 border border-white/[0.1] flex items-center justify-center transition-transform active:scale-90 cursor-pointer shrink-0"
        >
          <Heart
            className={`w-4 h-4 ${
              currentTrack.isFavorite
                ? 'text-[#FA2D48] fill-current'
                : '!text-white/80 hover:!text-white'
            }`}
          />
        </button>

        <button
          onClick={onOpenEq}
          title="打开 10 段参量均衡器"
          className="hidden sm:flex w-11 h-11 rounded-full bg-black/26 hover:bg-black/38 border border-white/[0.1] items-center justify-center !text-white/80 hover:!text-white transition-colors cursor-pointer shrink-0"
        >
          <Sliders className="w-4 h-4" />
        </button>

        {/* Pure White Volume Pill Button + Anchored Slider Popover */}
        <div ref={volumeBoxRef} className="relative shrink-0">
          {volumeOpen && (
            <div className="absolute bottom-14 right-0 w-44 p-3 rounded-2xl bg-[#141014]/92 backdrop-blur-xl border border-white/15 shadow-[0_18px_40px_rgba(0,0,0,0.48)] flex items-center gap-2.5 z-40">
              <button
                onClick={() => onVolumeChange(volume === 0 ? 80 : 0)}
                className="!text-white/80 hover:!text-white cursor-pointer shrink-0"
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
              <span className="text-[11px] font-mono-tabular !text-white/75 w-7 text-right shrink-0">
                {volume}
              </span>
            </div>
          )}

          <button
            onClick={() => setVolumeOpen((v) => !v)}
            title={`音量 ${volume}%`}
            className="w-11 h-11 rounded-full bg-white text-[#141012] shadow-[0_10px_24px_rgba(0,0,0,0.24)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform cursor-pointer"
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
  );
};
