import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Play, Trash2 } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { TrackTable } from '../components/TrackTable';
import {
  setLibrarySubTab,
  useLibrarySubTab,
} from '../components/shell/libraryViewTab';

export const HistoryView: React.FC = () => {
  const tracks = usePlayerStore((s) => s.tracks);
  const activeSourceFilter = usePlayerStore((s) => s.activeSourceFilter);
  const historyTrackIds = usePlayerStore((s) => s.historyTrackIds);
  const clearHistory = usePlayerStore((s) => s.clearHistory);
  const playTrackList = usePlayerStore((s) => s.playTrackList);

  const activeTab = useLibrarySubTab();
  const [confirmClear, setConfirmClear] = useState(false);

  const sourceFilteredTracks = useMemo(
    () =>
      activeSourceFilter === 'all'
        ? tracks
        : tracks.filter((t) =>
            t.bindings.some((b) => b.source === activeSourceFilter)
          ),
    [tracks, activeSourceFilter]
  );

  const favoriteTracks = useMemo(
    () => sourceFilteredTracks.filter((t) => t.isFavorite),
    [sourceFilteredTracks]
  );

  const recentTracks = useMemo(() => {
    const map = new Map(sourceFilteredTracks.map((t) => [t.id, t]));
    return historyTrackIds
      .map((id) => map.get(id))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
  }, [sourceFilteredTracks, historyTrackIds]);

  const activeList = activeTab === 'favorites' ? favoriteTracks : recentTracks;

  return (
    <div className="space-y-5 select-none">
      {/* Borderless Pill Switcher */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLibrarySubTab('favorites')}
            className={`px-4 py-1.5 rounded-full text-[14px] flex items-center gap-2 transition-colors cursor-pointer ${
              activeTab === 'favorites'
                ? 'font-semibold bg-[var(--theme-text)] text-[var(--theme-surface)]'
                : 'font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
            }`}
          >
            <span>红心收藏</span>
            <span className="text-[12px] font-mono-tabular opacity-75">
              {favoriteTracks.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setLibrarySubTab('recent')}
            className={`px-4 py-1.5 rounded-full text-[14px] flex items-center gap-2 transition-colors cursor-pointer ${
              activeTab === 'recent'
                ? 'font-semibold bg-[var(--theme-text)] text-[var(--theme-surface)]'
                : 'font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
            }`}
          >
            <span>最近播放</span>
            <span className="text-[12px] font-mono-tabular opacity-75">
              {recentTracks.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {activeTab === 'recent' && recentTracks.length > 0 && (
            <>
              {confirmClear ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      clearHistory();
                      setConfirmClear(false);
                    }}
                    className="h-8 px-3 rounded-[9px] bg-red-500 hover:bg-red-600 !text-white text-[12px] font-medium cursor-pointer"
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="h-8 px-2.5 rounded-[9px] btn-harmony-secondary text-[12px] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="h-8 px-3 rounded-[9px] btn-harmony-secondary text-[12px] font-medium flex items-center gap-1.5 text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清空记录</span>
                </button>
              )}
            </>
          )}

          <button
            type="button"
            disabled={activeList.length === 0}
            onClick={() => playTrackList(activeList, 0, false)}
            className="h-8 px-4 rounded-[9px] btn-harmony-primary disabled:opacity-40 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>播放全部</span>
          </button>
        </div>
      </div>

      <AnimatePresence mode="wait">
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        >
          <TrackTable tracks={activeList} />
        </motion.div>
      </AnimatePresence>
    </div>
  );
};
