import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Search, Play, X, Clock } from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { formatDuration, toThumbnailCoverUrl } from '../TrackTable';
import { PRISM_SPRINGS } from '../ui/ElasticLiquidMenu';

const CommandPaletteBody: React.FC = () => {
  const setOpen = usePlayerStore((s) => s.setCommandPaletteOpen);
  const tracks = usePlayerStore((s) => s.tracks);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const searchHuaweiCatalog = usePlayerStore((s) => s.searchHuaweiCatalog);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const searchHistory = usePlayerStore((s) => s.searchHistory);
  const addSearchHistory = usePlayerStore((s) => s.addSearchHistory);
  const clearSearchHistory = usePlayerStore((s) => s.clearSearchHistory);

  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    const list = query
      ? tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(query) ||
            t.artists.join(' ').toLowerCase().includes(query) ||
            t.album.toLowerCase().includes(query)
        )
      : tracks;
    return list.slice(0, 40);
  }, [tracks, q]);

  useEffect(() => {
    setActiveIdx(0);
  }, [q]);

  const handleCloudSearchJump = () => {
    const trimmed = q.trim();
    if (!trimmed) return;
    addSearchHistory(trimmed);
    setSearchQuery(trimmed);
    setActiveNav('search');
    void searchHuaweiCatalog(trimmed);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) =>
        filtered.length === 0 ? 0 : (i + 1) % filtered.length
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) =>
        filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[activeIdx]) {
        playTrack(filtered[activeIdx]);
        setOpen(false);
      } else if (q.trim()) {
        handleCloudSearchJump();
      }
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-[70] modal-backdrop bg-black/40 backdrop-blur-xs flex items-start justify-center pt-20 p-4 select-none"
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="快速搜索"
        initial={{ scale: 1.06, opacity: 0, y: -8 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.96, opacity: 0, y: -6, transition: { duration: 0.14 } }}
        transition={PRISM_SPRINGS.alertEnter}
        onClick={(e) => e.stopPropagation()}
        style={{ borderRadius: 28 }}
        className="w-full max-w-lg liquid-glass-surface squircle overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[var(--theme-border)] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-white/45 shrink-0" />
          <input
            autoFocus
            aria-label="搜索歌曲、歌手或专辑"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索歌曲、歌手或专辑..."
            className="w-full bg-transparent text-[13.5px] text-white placeholder-white/40 focus:outline-none"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ('')}
              aria-label="清空输入"
              className="text-white/45 hover:text-white shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="text-[10.5px] font-mono-tabular text-white/40 px-1.5 py-0.5 rounded bg-[var(--theme-subtle)] shrink-0">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {!q.trim() && searchHistory.length > 0 && (
            <div className="px-2.5 pt-1.5 pb-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--theme-muted)]">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  <span>最近搜索</span>
                </span>
                <button
                  type="button"
                  onClick={clearSearchHistory}
                  className="hover:text-[var(--theme-text)] cursor-pointer"
                >
                  清空
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {searchHistory.slice(0, 8).map((kw) => (
                  <button
                    type="button"
                    key={kw}
                    onClick={() => setQ(kw)}
                    className="px-2.5 py-0.5 rounded-full bg-[var(--theme-subtle)] hover:bg-[var(--theme-hover)] text-[11.5px] text-[var(--theme-text)] cursor-pointer transition-colors"
                  >
                    {kw}
                  </button>
                ))}
              </div>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2.5">
              <p className="text-[12.5px] text-white/55">
                本地未找到「{q.trim()}」
              </p>
              {q.trim() && (
                <button
                  type="button"
                  onClick={handleCloudSearchJump}
                  className="h-8 px-3.5 rounded-lg btn-harmony-primary text-[12px] font-medium cursor-pointer"
                >
                  在线搜索「{q.trim()}」
                </button>
              )}
            </div>
          ) : (
            filtered.map((t, idx) => (
              <div
                key={t.id}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  playTrack(t);
                  setOpen(false);
                }}
                className={`px-3 py-2 rounded-lg flex items-center justify-between gap-3 cursor-pointer group transition-colors ${
                  idx === activeIdx
                    ? 'bg-[var(--theme-hover)]'
                    : 'hover:bg-[var(--theme-subtle)]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={toThumbnailCoverUrl(t.coverUrl)}
                    alt={t.title}
                    loading="lazy"
                    decoding="async"
                    className="w-8.5 h-8.5 rounded-[5px] object-cover shrink-0 bg-white/5"
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-white truncate">
                      {t.title}
                    </div>
                    <div className="text-[11.5px] text-white/50 truncate">
                      {t.artists.join(' / ')} · {t.album}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11.5px] font-mono-tabular text-white/40">
                    {formatDuration(t.durationSeconds)}
                  </span>
                  <Play className="w-3.5 h-3.5 text-white/35 group-hover:text-white fill-current shrink-0" />
                </div>
              </div>
            ))
          )}
        </div>
      </motion.div>
    </motion.div>
  );
};

export const CommandPaletteModal: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isCommandPaletteOpen);
  return <AnimatePresence>{isOpen && <CommandPaletteBody />}</AnimatePresence>;
};
