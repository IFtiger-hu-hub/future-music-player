import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Play, Heart, ListPlus, FolderPlus, Trash2 } from 'lucide-react';
import { CanonicalTrack, PlaylistItem, SourceId } from '../types/music';
import { usePlayerStore } from '../store/usePlayerStore';
import { ElasticLiquidPopover } from './ui/ElasticLiquidMenu';

const SOURCE_LABELS: Record<SourceId, string> = {
  huawei: '华为',
  local: '本地',
  netease: '网易',
  webdav: '云盘',
};

const ROW_HEIGHT = 56;
const OVERSCAN_ROWS = 8;
const FALLBACK_VIEWPORT_HEIGHT = 720;

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function toThumbnailCoverUrl(url: string): string {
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

const COVER_FALLBACK_DATA_URI =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='80' height='80' viewBox='0 0 80 80'><rect width='80' height='80' fill='%2320222a'/><circle cx='40' cy='40' r='18' fill='none' stroke='%23525866' stroke-width='1.5'/><circle cx='40' cy='40' r='4' fill='%23525866'/></svg>";

interface TrackRowProps {
  track: CanonicalTrack;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  activeSourceForPlayback: SourceId;
  localPlaylists: PlaylistItem[];
  onPlayTrack: (track: CanonicalTrack, source?: SourceId) => void;
  onTogglePlay: () => void;
  onToggleFavorite: (trackId: string) => void;
  onPlayNextInQueue: (track: CanonicalTrack) => void;
  onAddToPlaylist: (playlistId: string, trackId: string) => void;
  onPushToast: (
    title: string,
    detail?: string,
    tone?: 'default' | 'success' | 'warning'
  ) => void;
  onRemoveTrack?: (trackId: string) => void;
  removeLabel?: string;
}

const TrackRow: React.FC<TrackRowProps> = memo(
  ({
    track,
    index,
    isCurrent,
    isPlaying,
    activeSourceForPlayback,
    localPlaylists,
    onPlayTrack,
    onTogglePlay,
    onToggleFavorite,
    onPlayNextInQueue,
    onAddToPlaylist,
    onPushToast,
    onRemoveTrack,
    removeLabel = '移除',
  }) => {
    const [menuOpen, setMenuOpen] = useState(false);

    const bestLosslessBinding = track.bindings.find(
      (b) => b.quality === 'hires' || b.quality === 'lossless'
    );
    const qualityTag =
      bestLosslessBinding?.quality === 'hires'
        ? 'Hi-Res'
        : bestLosslessBinding
          ? 'FLAC'
          : null;

    return (
      <div
        role="row"
        aria-rowindex={index + 1}
        onClick={() => (isCurrent ? onTogglePlay() : onPlayTrack(track))}
        style={{ height: `${ROW_HEIGHT}px`, contain: 'layout style paint' }}
        className={`group grid grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[36px_minmax(0,1fr)_112px_92px] lg:grid-cols-[38px_2.2fr_1.15fr_132px_104px] gap-2.5 sm:gap-3 lg:gap-4 items-center px-2 sm:px-3.5 rounded-xl transition-colors duration-120 cursor-pointer relative ${
          isCurrent
            ? 'bg-[var(--theme-hover)]'
            : 'hover:bg-[var(--theme-subtle)]'
        }`}
      >
        {/* Index / Play Indicator */}
        <div className="flex items-center justify-center">
          {isCurrent && isPlaying ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlay();
              }}
              aria-label="暂停"
              className="flex items-end gap-[2px] h-3.5 cursor-pointer"
            >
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
            </button>
          ) : (
            <>
              <span
                className={`text-[12px] font-mono-tabular group-hover:hidden ${
                  isCurrent ? 'font-semibold' : 'text-[var(--theme-muted)]'
                }`}
                style={isCurrent ? { color: 'var(--theme-accent)' } : undefined}
              >
                {index + 1}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isCurrent) {
                    onTogglePlay();
                  } else {
                    onPlayTrack(track);
                  }
                }}
                aria-label={`播放 ${track.title}`}
                className="hidden group-hover:flex w-6 h-6 rounded-md items-center justify-center text-[var(--theme-text)] cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
              </button>
            </>
          )}
        </div>

        {/* Cover + Title + Quiet Quality Tag + Artist */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--theme-subtle)] ring-1 ring-[var(--theme-cover-ring)]">
            <img
              src={toThumbnailCoverUrl(track.coverUrl) || COVER_FALLBACK_DATA_URI}
              alt={track.title}
              width={40}
              height={40}
              loading="lazy"
              decoding="async"
              onError={(e) => {
                const img = e.currentTarget;
                if (!img.dataset.fallback) {
                  img.dataset.fallback = '1';
                  img.src = COVER_FALLBACK_DATA_URI;
                }
              }}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span
                className={`text-[13.5px] font-medium truncate ${
                  isCurrent ? 'font-semibold' : 'text-[var(--theme-text)]'
                }`}
                style={isCurrent ? { color: 'var(--theme-accent)' } : undefined}
              >
                {track.title}
              </span>
              {qualityTag && (
                <span className="badge-lossless shrink-0">{qualityTag}</span>
              )}
            </div>
            <div className="text-[12px] text-[var(--theme-secondary)] truncate">
              {track.artists.join(' / ')}
              <span className="lg:hidden text-[var(--theme-muted)]"> · {track.album}</span>
            </div>
          </div>
        </div>

        {/* Album */}
        <div className="hidden lg:block text-[12.5px] text-[var(--theme-secondary)] truncate pr-2">
          {track.album}
        </div>

        {/* Quiet Inline Source Switcher */}
        <div className="hidden sm:flex items-center gap-1 flex-wrap">
          {track.bindings.map((b) => {
            const isActiveSource =
              isCurrent && activeSourceForPlayback === b.source;
            const isPreviewWithFallback =
              b.access === 'preview' &&
              track.bindings.some((other) => other.access === 'full');
            const tooltip = isPreviewWithFallback
              ? `${SOURCE_LABELS[b.source]}试听源，自动回退无损音源 (${b.formatLabel})`
              : `${SOURCE_LABELS[b.source]} (${b.formatLabel})`;
            return (
              <button
                type="button"
                key={b.source}
                onClick={(e) => {
                  e.stopPropagation();
                  onPlayTrack(track, b.source);
                }}
                title={tooltip}
                className={`source-chip cursor-pointer ${
                  isActiveSource ? 'source-chip-active' : ''
                }`}
              >
                {SOURCE_LABELS[b.source]}
              </button>
            );
          })}
        </div>

        {/* Actions + Tabular Duration */}
        <div className="flex items-center justify-end gap-1 relative">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPlayNextInQueue(track);
            }}
            title="下一首播放"
            aria-label="下一首播放"
            className="w-6.5 h-6.5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer text-[var(--theme-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-hover)]"
          >
            <ListPlus className="w-3.5 h-3.5" />
          </button>

          {localPlaylists.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((v) => !v);
                }}
                title="添加到歌单"
                aria-label="添加到歌单"
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer text-[var(--theme-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-hover)]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
              <ElasticLiquidPopover
                open={menuOpen}
                origin="bottom right"
                outerRadius={20}
                className="absolute right-0 bottom-8 z-40 w-44 p-1.5"
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  onMouseLeave={() => setMenuOpen(false)}
                  className="space-y-0.5"
                >
                  {localPlaylists.map((pl) => (
                    <button
                      type="button"
                      key={pl.id}
                      onClick={() => {
                        onAddToPlaylist(pl.id, track.id);
                        onPushToast(
                          '已添加',
                          `《${track.title}》已加入《${pl.name}》`,
                          'success'
                        );
                        setMenuOpen(false);
                      }}
                      className="w-full text-left px-3 py-1.5 rounded-[14px] text-[12px] text-[var(--theme-text)] hover:bg-[var(--theme-hover)] truncate cursor-pointer transition-colors"
                    >
                      {pl.name}
                    </button>
                  ))}
                </div>
              </ElasticLiquidPopover>
            </div>
          )}

          {onRemoveTrack && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveTrack(track.id);
              }}
              title={removeLabel}
              aria-label={removeLabel}
              className="w-6.5 h-6.5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer text-[var(--theme-muted)] hover:text-red-500 hover:bg-[var(--theme-hover)]"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(track.id);
            }}
            title={track.isFavorite ? '取消喜欢' : '喜欢'}
            aria-label={track.isFavorite ? '取消喜欢' : '喜欢'}
            className={`w-6.5 h-6.5 rounded-md flex items-center justify-center transition-opacity cursor-pointer ${
              track.isFavorite
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[var(--theme-muted)] hover:text-[var(--theme-text)]'
            }`}
          >
            <Heart
              className={`w-3.5 h-3.5 ${
                track.isFavorite ? 'fill-current text-[#E11D48]' : ''
              }`}
            />
          </button>

          <span className="text-[12px] font-mono-tabular text-[var(--theme-muted)] w-10 text-right">
            {formatDuration(track.durationSeconds)}
          </span>
        </div>
      </div>
    );
  }
);

interface TrackTableProps {
  tracks: CanonicalTrack[];
  onRemoveTrack?: (trackId: string) => void;
  removeLabel?: string;
}

export const TrackTable: React.FC<TrackTableProps> = ({
  tracks,
  onRemoveTrack,
  removeLabel,
}) => {
  const currentTrackId = usePlayerStore((s) => s.currentTrack.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const activeSourceForPlayback = usePlayerStore(
    (s) => s.activeSourceForPlayback
  );
  const playlists = usePlayerStore((s) => s.playlists);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleFavorite = usePlayerStore((s) => s.toggleFavorite);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const addTrackToLocalPlaylist = usePlayerStore(
    (s) => s.addTrackToLocalPlaylist
  );
  const pushToast = usePlayerStore((s) => s.pushToast);

  const localPlaylists = useMemo(
    () => playlists.filter((p) => p.kind === 'local'),
    [playlists]
  );

  const listBodyRef = useRef<HTMLDivElement | null>(null);
  const initialEnd = Math.min(
    tracks.length,
    Math.ceil(FALLBACK_VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN_ROWS * 2
  );
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(
    () => ({
      start: 0,
      end: initialEnd,
    })
  );

  const recomputeWindow = useCallback(() => {
    const bodyEl = listBodyRef.current;
    const total = tracks.length;
    if (total === 0) return;

    if (!bodyEl || typeof window === 'undefined') {
      const fallbackEnd = Math.min(
        total,
        Math.ceil(FALLBACK_VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN_ROWS * 2
      );
      setWindowRange((prev) =>
        prev.start === 0 && prev.end === fallbackEnd
          ? prev
          : { start: 0, end: fallbackEnd }
      );
      return;
    }

    const scroller =
      (bodyEl.closest('[data-scroll-container]') as HTMLElement | null) ||
      (bodyEl.closest('main') as HTMLElement | null);

    const bodyRect = bodyEl.getBoundingClientRect();
    let scrollerTop = 0;
    let viewportHeight = FALLBACK_VIEWPORT_HEIGHT;

    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      scrollerTop = scrollerRect.top;
      viewportHeight =
        scrollerRect.height > 0
          ? scrollerRect.height
          : scroller.clientHeight > 0
            ? scroller.clientHeight
            : FALLBACK_VIEWPORT_HEIGHT;
    } else if (window.innerHeight > 0) {
      viewportHeight = window.innerHeight;
    }

    const visibleTopInList = Math.max(0, scrollerTop - bodyRect.top);
    const visibleBottomInList = Math.max(
      visibleTopInList + ROW_HEIGHT,
      scrollerTop + viewportHeight - bodyRect.top
    );

    const nextStart = Math.max(
      0,
      Math.min(
        total - 1,
        Math.floor(visibleTopInList / ROW_HEIGHT) - OVERSCAN_ROWS
      )
    );
    const nextEnd = Math.max(
      nextStart + 1,
      Math.min(
        total,
        Math.ceil(visibleBottomInList / ROW_HEIGHT) + OVERSCAN_ROWS
      )
    );

    setWindowRange((prev) =>
      prev.start === nextStart && prev.end === nextEnd
        ? prev
        : { start: nextStart, end: nextEnd }
    );
  }, [tracks.length]);

  useEffect(() => {
    recomputeWindow();
  }, [recomputeWindow]);

  useEffect(() => {
    const bodyEl = listBodyRef.current;
    if (!bodyEl || typeof window === 'undefined') return;

    const scroller =
      (bodyEl.closest('[data-scroll-container]') as HTMLElement | null) ||
      (bodyEl.closest('main') as HTMLElement | null);

    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        recomputeWindow();
      });
    };

    const scrollTarget: HTMLElement | Window = scroller || window;
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      if (scroller) resizeObserver.observe(scroller);
      resizeObserver.observe(bodyEl);
    }

    scheduleMeasure();

    return () => {
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      if (resizeObserver) resizeObserver.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [recomputeWindow]);

  if (tracks.length === 0) {
    return (
      <div className="py-14 text-center">
        <p className="text-[13px] text-[var(--theme-muted)]">暂无曲目</p>
      </div>
    );
  }

  const clampedStart = Math.max(0, Math.min(tracks.length - 1, windowRange.start));
  const clampedEnd = Math.max(
    clampedStart + 1,
    Math.min(tracks.length, windowRange.end)
  );
  const windowedTracks = tracks.slice(clampedStart, clampedEnd);
  const totalHeightPx = tracks.length * ROW_HEIGHT;
  const offsetYPx = clampedStart * ROW_HEIGHT;

  return (
    <div className="w-full select-none" role="table" aria-rowcount={tracks.length}>
      {/* Borderless Column Header */}
      <div
        role="row"
        className="grid grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[36px_minmax(0,1fr)_112px_92px] lg:grid-cols-[38px_2.2fr_1.15fr_132px_104px] gap-2.5 sm:gap-3 lg:gap-4 px-2 sm:px-3.5 py-2 text-[11px] font-medium tracking-wide text-[var(--theme-muted)] opacity-75"
      >
        <div className="text-center">#</div>
        <div>标题</div>
        <div className="hidden lg:block">专辑</div>
        <div className="hidden sm:block">音源</div>
        <div className="text-right">时长</div>
      </div>

      {/* Zero-Dependency Virtualized Viewport Window */}
      <div
        ref={listBodyRef}
        role="rowgroup"
        className="relative w-full"
        style={{ height: `${totalHeightPx}px` }}
      >
        <div
          className="absolute top-0 left-0 right-0 will-change-transform"
          style={{ transform: `translate3d(0, ${offsetYPx}px, 0)` }}
        >
          {windowedTracks.map((track, localIdx) => {
            const absoluteIdx = clampedStart + localIdx;
            const isCurrent = currentTrackId === track.id;
            return (
              <TrackRow
                key={track.id}
                track={track}
                index={absoluteIdx}
                isCurrent={isCurrent}
                isPlaying={isCurrent && isPlaying}
                activeSourceForPlayback={activeSourceForPlayback}
                localPlaylists={localPlaylists}
                onPlayTrack={playTrack}
                onTogglePlay={togglePlay}
                onToggleFavorite={toggleFavorite}
                onPlayNextInQueue={playNextInQueue}
                onAddToPlaylist={addTrackToLocalPlaylist}
                onPushToast={pushToast}
                onRemoveTrack={onRemoveTrack}
                removeLabel={removeLabel}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
