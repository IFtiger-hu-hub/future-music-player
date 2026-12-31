import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  X,
  Trash2,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  ArrowUp,
  ArrowDown,
  Crosshair,
  Search,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { CanonicalTrack, SourceId } from '../types/music';
import { formatTransportTime } from './FloatingPlayerBar';
import { PRISM_SPRINGS } from './ui/ElasticLiquidMenu';

const QUEUE_ROW_HEIGHT = 56;
const QUEUE_OVERSCAN = 8;
const DEFAULT_VIEWPORT_HEIGHT = 420;

const SOURCE_BADGES: Record<SourceId, string> = {
  huawei: '华为',
  local: '本地',
  netease: '网易',
  webdav: 'WebDAV',
};

function toQueueThumbUrl(url: string): string {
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

interface QueueVirtualRowProps {
  track: CanonicalTrack;
  actualIndex: number;
  virtualTopPx: number;
  totalCount: number;
  isCurrent: boolean;
  isPlaying: boolean;
  isCustomQueue: boolean;
  canReorder: boolean;
  onActivate: (track: CanonicalTrack, isCurrent: boolean) => void;
  onMoveUp: (idx: number) => void;
  onMoveDown: (idx: number) => void;
  onRemove: (trackId: string) => void;
}

const QueueVirtualRow: React.FC<QueueVirtualRowProps> = memo(
  ({
    track,
    actualIndex,
    virtualTopPx,
    totalCount,
    isCurrent,
    isPlaying,
    isCustomQueue,
    canReorder,
    onActivate,
    onMoveUp,
    onMoveDown,
    onRemove,
  }) => {
    const primarySource = track.bindings[0]?.source;

    return (
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: `${QUEUE_ROW_HEIGHT - 4}px`,
          transform: `translate3d(0, ${virtualTopPx}px, 0)`,
          willChange: 'transform',
          contain: 'layout style paint',
        }}
        onClick={() => onActivate(track, isCurrent)}
        className={`group px-3 rounded-[16px] flex items-center gap-3 transition-colors cursor-pointer select-none ${
          isCurrent
            ? 'bg-[var(--theme-subtle)]'
            : 'hover:bg-[var(--theme-subtle)]'
        }`}
      >
        {/* Tabular Index / Live Acoustic Indicator */}
        <div className="w-7 flex items-center justify-center shrink-0">
          {isCurrent && isPlaying ? (
            <div className="flex items-end gap-[2px] h-3.5" aria-label="正在播放">
              <span
                className="w-[2.5px] h-3.5 rounded-full eq-bar-1"
                style={{ backgroundColor: 'var(--theme-accent)' }}
              />
              <span
                className="w-[2.5px] h-3.5 rounded-full eq-bar-2"
                style={{ backgroundColor: 'var(--theme-accent)' }}
              />
              <span
                className="w-[2.5px] h-3.5 rounded-full eq-bar-3"
                style={{ backgroundColor: 'var(--theme-accent)' }}
              />
            </div>
          ) : (
            <span
              className={`text-[11.5px] font-mono-tabular tabular-nums ${
                isCurrent ? 'font-bold' : 'text-[var(--theme-muted)] group-hover:hidden'
              }`}
              style={isCurrent ? { color: 'var(--theme-accent)' } : undefined}
            >
              {String(actualIndex + 1).padStart(2, '0')}
            </span>
          )}
          {!isCurrent && (
            <Play className="w-3 h-3 text-[var(--theme-text)] fill-current hidden group-hover:block ml-0.5" />
          )}
        </div>

        {/* Cover Thumbnail */}
        <div className="w-9 h-9 rounded-[8px] overflow-hidden shrink-0 bg-[var(--theme-subtle)] ring-1 ring-[var(--theme-cover-ring)]">
          <img
            src={toQueueThumbUrl(track.coverUrl)}
            alt={track.title}
            width={36}
            height={36}
            decoding="async"
            className="w-full h-full object-cover"
            loading="lazy"
          />
        </div>

        {/* Track Title & Artist */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`text-[13px] font-semibold truncate ${
                isCurrent ? '' : 'text-[var(--theme-text)]'
              }`}
              style={isCurrent ? { color: 'var(--theme-accent)' } : undefined}
            >
              {track.title}
            </span>
            {primarySource && (
              <span className="text-[10.5px] text-[var(--theme-muted)] shrink-0">
                · {SOURCE_BADGES[primarySource]}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[var(--theme-secondary)] truncate">
            {track.artists.join(' / ')}
          </div>
        </div>

        {/* Hover Reorder / Remove + Tabular Duration */}
        <div className="flex items-center gap-1 shrink-0">
          {isCustomQueue && (
            <>
              {canReorder && actualIndex > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveUp(actualIndex);
                  }}
                  title="上移"
                  aria-label="上移"
                  className="w-6 h-6 rounded-full hover:bg-[var(--theme-hover)] flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
              )}
              {canReorder && actualIndex < totalCount - 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveDown(actualIndex);
                  }}
                  title="下移"
                  aria-label="下移"
                  className="w-6 h-6 rounded-full hover:bg-[var(--theme-hover)] flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(track.id);
                }}
                title="移出队列"
                aria-label="移出队列"
                className="w-6 h-6 rounded-full hover:bg-[var(--theme-hover)] flex items-center justify-center text-[var(--theme-muted)] hover:text-red-500 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <X className="w-3 h-3" />
              </button>
            </>
          )}

          <span className="text-[11px] font-mono-tabular tabular-nums text-[var(--theme-muted)] pl-1">
            {formatTransportTime(track.durationSeconds)}
          </span>
        </div>
      </div>
    );
  }
);

const PlayQueueDrawerBody: React.FC = () => {
  const setOpen = usePlayerStore((s) => s.setPlayQueueOpen);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const tracks = usePlayerStore((s) => s.tracks);
  const currentTrackId = usePlayerStore((s) => s.currentTrack.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playFromQueue = usePlayerStore((s) => s.playFromQueue);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);

  const isCustomQueue = playQueue.length > 0;
  const baseList = isCustomQueue ? playQueue : tracks;

  const [filterText, setFilterText] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);

  const normalizedFilter = filterText.trim().toLowerCase();

  const indexedRows = useMemo(() => {
    if (!normalizedFilter) {
      return baseList.map((track, index) => ({ track, actualIndex: index }));
    }
    const matched: Array<{ track: CanonicalTrack; actualIndex: number }> = [];
    for (let i = 0; i < baseList.length; i++) {
      const t = baseList[i];
      if (
        t.title.toLowerCase().includes(normalizedFilter) ||
        t.album.toLowerCase().includes(normalizedFilter) ||
        t.artists.some((a) => a.toLowerCase().includes(normalizedFilter))
      ) {
        matched.push({ track: t, actualIndex: i });
      }
    }
    return matched;
  }, [baseList, normalizedFilter]);

  const currentVirtualIndex = useMemo(
    () => indexedRows.findIndex((item) => item.track.id === currentTrackId),
    [indexedRows, currentTrackId]
  );

  const scrollToCurrentTrack = useCallback(
    (smooth = false) => {
      const el = scrollViewportRef.current;
      if (!el || currentVirtualIndex < 0) return;
      const vh = el.clientHeight || DEFAULT_VIEWPORT_HEIGHT;
      const target = Math.max(
        0,
        currentVirtualIndex * QUEUE_ROW_HEIGHT - vh / 2 + QUEUE_ROW_HEIGHT / 2
      );
      if (smooth && typeof el.scrollTo === 'function') {
        el.scrollTo({ top: target, behavior: 'smooth' });
      } else {
        el.scrollTop = target;
      }
      setScrollTop(target);
    },
    [currentVirtualIndex]
  );

  // Measure viewport via ResizeObserver & jump O(1) directly to active track on open
  useEffect(() => {
    const el = scrollViewportRef.current;
    if (!el) return;
    if (el.clientHeight > 0) {
      setViewportHeight(el.clientHeight);
    }
    scrollToCurrentTrack(false);

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const nextH = entries[0]?.contentRect.height;
      if (nextH && nextH > 0) {
        setViewportHeight(nextH);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
    // Jump once on initial drawer open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleActivateRow = useCallback(
    (track: CanonicalTrack, isCurrent: boolean) => {
      if (isCurrent) {
        togglePlay();
      } else if (isCustomQueue) {
        playFromQueue(track.id);
      } else {
        playTrack(track);
      }
    },
    [togglePlay, isCustomQueue, playFromQueue, playTrack]
  );

  const handleMoveUp = useCallback(
    (idx: number) => reorderQueue(idx, idx - 1),
    [reorderQueue]
  );
  const handleMoveDown = useCallback(
    (idx: number) => reorderQueue(idx, idx + 1),
    [reorderQueue]
  );

  // Zero-dependency O(1) viewport windowing math
  const totalContentHeight = indexedRows.length * QUEUE_ROW_HEIGHT;
  const startIndex = Math.max(
    0,
    Math.floor(scrollTop / QUEUE_ROW_HEIGHT) - QUEUE_OVERSCAN
  );
  const endIndex = Math.min(
    indexedRows.length,
    Math.ceil((scrollTop + viewportHeight) / QUEUE_ROW_HEIGHT) + QUEUE_OVERSCAN
  );
  const visibleSlice = indexedRows.slice(startIndex, endIndex);

  return (
    <>
      {/* Backdrop above AmbientLyricStage (z-50) */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        onClick={() => setOpen(false)}
        className="fixed inset-0 z-[60] modal-backdrop bg-black/45 backdrop-blur-xs"
      />

      {/* Right Inspector Floating Liquid Glass Queue Sheet (Concentric R_outer=26, p=8 -> R_inner=18) */}
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="播放队列"
        initial={{ opacity: 0, x: 28, scale: 0.97 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={{ opacity: 0, x: 24, scale: 0.97, transition: { duration: 0.16 } }}
        transition={PRISM_SPRINGS.stageExpand}
        style={{ borderRadius: 26 }}
        className="fixed top-3 bottom-3 right-3 z-[61] w-[min(92vw,384px)] liquid-glass-surface squircle flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div
          style={{ borderBottomColor: 'var(--theme-border)' }}
          className="px-4 pt-3.5 pb-3 border-b space-y-2.5 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-[14.5px] font-semibold text-[var(--theme-text)] flex items-center gap-2">
                <span>播放队列</span>
                <span className="text-[11.5px] font-mono-tabular tabular-nums font-normal text-[var(--theme-muted)]">
                  {isCustomQueue ? playQueue.length : tracks.length}
                </span>
              </h3>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {currentVirtualIndex >= 0 && baseList.length > 8 && (
                <button
                  type="button"
                  onClick={() => scrollToCurrentTrack(true)}
                  title="定位到当前播放歌曲"
                  aria-label="定位到当前播放歌曲"
                  className="w-7 h-7 rounded-lg hover:bg-[var(--theme-subtle)] flex items-center justify-center cursor-pointer text-[var(--theme-secondary)] hover:text-[var(--theme-text)]"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
              )}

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
                className="h-7 px-2 rounded-lg hover:bg-[var(--theme-subtle)] text-[11.5px] font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] flex items-center gap-1 cursor-pointer"
              >
                {playMode === 'shuffle' ? (
                  <Shuffle className="w-3.5 h-3.5" />
                ) : playMode === 'repeat_one' ? (
                  <Repeat1
                    className="w-3.5 h-3.5"
                    style={{ color: 'var(--theme-accent)' }}
                  />
                ) : (
                  <Repeat className="w-3.5 h-3.5" />
                )}
              </button>

              {isCustomQueue && (
                <button
                  type="button"
                  onClick={clearQueue}
                  title="清空插队队列"
                  aria-label="清空插队队列"
                  className="w-7 h-7 rounded-lg hover:bg-[var(--theme-subtle)] flex items-center justify-center cursor-pointer text-[var(--theme-secondary)] hover:text-[var(--theme-text)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setOpen(false)}
                className="w-7 h-7 rounded-lg hover:bg-[var(--theme-subtle)] flex items-center justify-center cursor-pointer text-[var(--theme-secondary)] hover:text-[var(--theme-text)]"
                title="关闭队列 (ESC)"
                aria-label="关闭队列"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Instant Filter Input for Large Queues */}
          {baseList.length > 12 && (
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[var(--theme-muted)] absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => {
                  setFilterText(e.target.value);
                  if (scrollViewportRef.current) {
                    scrollViewportRef.current.scrollTop = 0;
                  }
                  setScrollTop(0);
                }}
                placeholder="筛选待播曲目..."
                aria-label="筛选播放队列"
                style={{ borderColor: 'var(--theme-border)' }}
                className="w-full h-8 pl-8 pr-7 rounded-lg bg-[var(--theme-subtle)] border text-[12px] text-[var(--theme-text)] placeholder-[var(--theme-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--theme-accent)]"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  aria-label="清除筛选"
                  className="absolute right-2.5 text-[var(--theme-muted)] hover:text-[var(--theme-text)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Viewport-Virtualized Scroll Container with smooth top & bottom fade */}
        <div
          ref={scrollViewportRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="flex-1 min-h-0 overflow-y-auto scroll-fade-y px-2 py-4 no-scrollbar"
        >
          {baseList.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center py-14 text-center space-y-1.5">
              <p className="text-[13.5px] font-medium text-[var(--theme-secondary)]">
                播放队列为空
              </p>
              <p className="text-[11.5px] text-[var(--theme-muted)]">
                从曲库、歌单或本地母带目录点播歌曲即可开始播放
              </p>
            </div>
          ) : indexedRows.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center py-14 text-center space-y-1.5">
              <p className="text-[13px] font-medium text-[var(--theme-secondary)]">
                未找到匹配“{filterText}”的队列曲目
              </p>
            </div>
          ) : (
            <div
              style={{
                height: `${totalContentHeight}px`,
                position: 'relative',
              }}
            >
              {visibleSlice.map((entry, idxOffset) => {
                const virtualIdx = startIndex + idxOffset;
                const { track, actualIndex } = entry;
                return (
                  <QueueVirtualRow
                    key={`${track.id}-${actualIndex}`}
                    track={track}
                    actualIndex={actualIndex}
                    virtualTopPx={virtualIdx * QUEUE_ROW_HEIGHT}
                    totalCount={baseList.length}
                    isCurrent={currentTrackId === track.id}
                    isPlaying={isPlaying}
                    isCustomQueue={isCustomQueue}
                    canReorder={!normalizedFilter}
                    onActivate={handleActivateRow}
                    onMoveUp={handleMoveUp}
                    onMoveDown={handleMoveDown}
                    onRemove={removeFromQueue}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Tip */}
        <div className="px-4 py-2.5 bg-[var(--theme-subtle)] border-t border-[var(--theme-border)] flex items-center justify-between text-[11px] text-[var(--theme-muted)] shrink-0">
          <span>
            {isCustomQueue
              ? '插队队列播放完毕后自动衔接曲库列表'
              : '点击任意曲目立即切换播放'}
          </span>
          <span className="font-mono-tabular tabular-nums">
            {indexedRows.length} 首
          </span>
        </div>
      </motion.div>
    </>
  );
};

export const PlayQueueDrawer: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isPlayQueueOpen);
  return <AnimatePresence>{isOpen && <PlayQueueDrawerBody />}</AnimatePresence>;
};
