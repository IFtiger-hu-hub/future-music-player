import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Plus,
  RefreshCw,
  Play,
  Shuffle,
  Disc3,
  Loader2,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { CanonicalTrack, PlaylistItem } from '../types/music';
import {
  TrackTable,
  toThumbnailCoverUrl,
  formatDuration,
} from '../components/TrackTable';

type PlaylistCategory = 'all' | 'local' | 'huawei' | 'netease' | 'webdav';

export const PlaylistsView: React.FC = () => {
  const activeSourceFilter = usePlayerStore((s) => s.activeSourceFilter);
  const playlists = usePlayerStore((s) => s.playlists);
  const selectedPlaylistId = usePlayerStore((s) => s.selectedPlaylistId);
  const setSelectedPlaylistId = usePlayerStore((s) => s.setSelectedPlaylistId);
  const openCuratedPlaylist = usePlayerStore((s) => s.openCuratedPlaylist);
  const tracks = usePlayerStore((s) => s.tracks);
  const sources = usePlayerStore((s) => s.sources);
  const createLocalPlaylist = usePlayerStore((s) => s.createLocalPlaylist);
  const triggerHuaweiSync = usePlayerStore((s) => s.triggerHuaweiSync);
  const setHuaweiAuthModalOpen = usePlayerStore((s) => s.setHuaweiAuthModalOpen);
  const setNeteaseModalOpen = usePlayerStore((s) => s.setNeteaseModalOpen);
  const isSyncingNetease = usePlayerStore((s) => s.isSyncingNetease);
  const isSyncingHuawei = usePlayerStore((s) => s.isSyncingHuawei);
  const isLoadingPlaylistDetail = usePlayerStore(
    (s) => s.isLoadingPlaylistDetail
  );
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const renameLocalPlaylist = usePlayerStore((s) => s.renameLocalPlaylist);
  const deleteLocalPlaylist = usePlayerStore((s) => s.deleteLocalPlaylist);
  const removeTrackFromLocalPlaylist = usePlayerStore(
    (s) => s.removeTrackFromLocalPlaylist
  );

  const [category, setCategory] = useState<PlaylistCategory>(() =>
    activeSourceFilter !== 'all' ? activeSourceFilter : 'all'
  );
  const [isEditingLocal, setIsEditingLocal] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newPlName, setNewPlName] = useState('');
  const [newPlDesc, setNewPlDesc] = useState('');

  useEffect(() => {
    if (activeSourceFilter !== 'all') {
      setCategory(activeSourceFilter);
    }
  }, [activeSourceFilter]);

  const huaweiSource = sources.find((s) => s.id === 'huawei');

  const visiblePlaylists = useMemo(() => {
    if (category === 'all') return playlists;
    if (category === 'local') return playlists.filter((p) => p.kind === 'local');
    return playlists.filter((p) => p.source === category);
  }, [playlists, category]);

  const activePl: PlaylistItem | undefined =
    visiblePlaylists.find((p) => p.id === selectedPlaylistId) ||
    visiblePlaylists[0] ||
    playlists.find((p) => p.id === selectedPlaylistId) ||
    playlists[0];

  useEffect(() => {
    setIsEditingLocal(false);
    setConfirmDeleteId(null);
  }, [activePl?.id]);

  const trackMap = useMemo(
    () => new Map(tracks.map((t) => [t.id, t])),
    [tracks]
  );
  const activeTracks = useMemo(
    () =>
      activePl
        ? activePl.trackIds
            .map((id) => trackMap.get(id))
            .filter((t): t is CanonicalTrack => Boolean(t))
        : [],
    [activePl, trackMap]
  );

  const totalDurationSec = useMemo(
    () => activeTracks.reduce((acc, t) => acc + (t.durationSeconds || 0), 0),
    [activeTracks]
  );

  const handleSelectPlaylist = (pl: PlaylistItem) => {
    setSelectedPlaylistId(pl.id);
    if (pl.trackIds.length === 0) {
      if (pl.source === 'netease' && pl.id.startsWith('pl_ncm_')) {
        void openCuratedPlaylist({
          id: pl.id,
          sourcePlaylistId: pl.id.replace('pl_ncm_', ''),
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          trackIds: [],
          kind: 'imported',
        });
      } else if (pl.source === 'huawei' && pl.id.startsWith('pl_hw_')) {
        void openCuratedPlaylist({
          id: pl.id,
          sourcePlaylistId: pl.id.replace('pl_hw_', ''),
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          trackIds: [],
          kind: 'imported',
        });
      }
    }
  };

  const TABS: Array<{ id: PlaylistCategory; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'local', label: '自建' },
    { id: 'huawei', label: '华为音乐' },
    { id: 'netease', label: '网易云' },
    { id: 'webdav', label: 'WebDAV' },
  ];

  return (
    <div className="space-y-6 select-none">
      {/* Borderless Pill Category Bar (Scrollable on narrow viewports) */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
          {TABS.map((tab) => {
            const active = category === tab.id;
            return (
              <button
                type="button"
                key={tab.id}
                onClick={() => setCategory(tab.id)}
                className={`px-3.5 py-1.5 rounded-full text-[13px] transition-colors cursor-pointer ${
                  active
                    ? 'font-semibold bg-[var(--theme-text)] text-[var(--theme-surface)]'
                    : 'font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="h-7.5 px-3 rounded-lg btn-harmony-secondary text-[12px] font-medium flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建歌单</span>
          </button>

          <button
            type="button"
            disabled={isSyncingHuawei}
            onClick={() =>
              huaweiSource?.loggedIn
                ? void triggerHuaweiSync()
                : setHuaweiAuthModalOpen(true)
            }
            className="h-7.5 px-3 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw
              className={`w-3 h-3 ${isSyncingHuawei ? 'animate-spin' : ''}`}
            />
            <span>华为同步</span>
          </button>

          <button
            type="button"
            onClick={() => setNeteaseModalOpen(true)}
            className="h-7.5 px-3 rounded-lg btn-harmony-secondary text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw
              className={`w-3 h-3 ${isSyncingNetease ? 'animate-spin' : ''}`}
            />
            <span>网易同步</span>
          </button>
        </div>
      </div>

      {/* Create Playlist Form */}
      {showCreateForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const title = newPlName.trim() || `自建歌单 #${playlists.length + 1}`;
            createLocalPlaylist(title, newPlDesc.trim());
            setNewPlName('');
            setNewPlDesc('');
            setShowCreateForm(false);
            setCategory('local');
          }}
          className="p-4 rounded-xl inset-group flex flex-wrap items-end gap-3"
        >
          <div className="flex-1 min-w-[180px] space-y-1">
            <label
              htmlFor="new-pl-name"
              className="block text-[11.5px] font-medium text-[var(--theme-secondary)]"
            >
              名称
            </label>
            <input
              id="new-pl-name"
              autoFocus
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              placeholder="输入歌单名称"
              className="w-full h-9 px-3 rounded-[9px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[13px] text-[var(--theme-text)] placeholder:text-[var(--theme-muted)] focus:outline-none focus:border-[var(--theme-border-strong)]"
            />
          </div>
          <div className="flex-1 min-w-[180px] space-y-1">
            <label
              htmlFor="new-pl-desc"
              className="block text-[11.5px] font-medium text-[var(--theme-secondary)]"
            >
              简介
            </label>
            <input
              id="new-pl-desc"
              value={newPlDesc}
              onChange={(e) => setNewPlDesc(e.target.value)}
              placeholder="可选"
              className="w-full h-9 px-3 rounded-[9px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[13px] text-[var(--theme-text)] placeholder:text-[var(--theme-muted)] focus:outline-none focus:border-[var(--theme-border-strong)]"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="h-8.5 px-3.5 rounded-lg btn-harmony-primary text-[12px] font-medium cursor-pointer"
            >
              创建
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="h-8.5 px-3 rounded-lg btn-harmony-secondary text-[12px] cursor-pointer"
            >
              取消
            </button>
          </div>
        </form>
      )}

      {/* Horizontal Cover Strip for quick switching */}
      {visiblePlaylists.length > 1 && (
        <div className="flex items-center gap-4 overflow-x-auto no-scrollbar pb-1">
          {visiblePlaylists.map((pl) => {
            const selected = activePl?.id === pl.id;
            return (
              <button
                type="button"
                key={pl.id}
                onClick={() => handleSelectPlaylist(pl)}
                className="group shrink-0 w-24 text-left space-y-1.5 cursor-pointer"
              >
                <div
                  className={`w-24 h-24 rounded-xl overflow-hidden bg-[var(--theme-subtle)] transition-all ${
                    selected
                      ? 'ring-2 ring-[var(--theme-accent)] opacity-100 shadow-sm'
                      : 'ring-1 ring-[var(--theme-cover-ring)] opacity-75 group-hover:opacity-100'
                  }`}
                >
                  {pl.coverUrl ? (
                    <img
                      src={toThumbnailCoverUrl(pl.coverUrl)}
                      alt={pl.name}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <Disc3 className="w-6 h-6 text-[var(--theme-muted)]" />
                    </div>
                  )}
                </div>
                <div
                  className={`text-[12px] truncate ${
                    selected
                      ? 'font-semibold text-[var(--theme-text)]'
                      : 'text-[var(--theme-secondary)]'
                  }`}
                >
                  {pl.name}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Open-Canvas Album / Playlist Detail with fluid transition */}
      <AnimatePresence mode="wait">
        {activePl ? (
          <motion.div
            key={activePl.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-6 pt-1"
          >
          <div className="flex flex-col sm:flex-row items-start sm:items-end gap-6">
            <div className="w-40 h-40 sm:w-48 sm:h-48 rounded-2xl overflow-hidden artwork-frame shrink-0 bg-[var(--theme-subtle)] flex items-center justify-center">
              {activePl.coverUrl || activeTracks[0]?.coverUrl ? (
                <img
                  src={activePl.coverUrl || activeTracks[0]?.coverUrl}
                  alt={activePl.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 className="w-12 h-12 text-[var(--theme-muted)]" />
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-2.5">
              {isEditingLocal ? (
                <div className="space-y-2 max-w-md">
                  <input
                    aria-label="歌单名称"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full h-9 px-3 rounded-[9px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[13.5px] text-[var(--theme-text)] focus:outline-none focus:border-[var(--theme-border-strong)]"
                  />
                  <input
                    aria-label="歌单简介"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="歌单简介"
                    className="w-full h-9 px-3 rounded-[9px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12.5px] text-[var(--theme-secondary)] focus:outline-none focus:border-[var(--theme-border-strong)]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (editName.trim()) {
                          renameLocalPlaylist(activePl.id, editName, editDesc);
                          setIsEditingLocal(false);
                        }
                      }}
                      className="h-8 px-3.5 rounded-[9px] btn-harmony-primary text-[12px] font-medium cursor-pointer"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingLocal(false)}
                      className="h-8 px-3 rounded-[9px] btn-harmony-secondary text-[12px] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <h1 className="text-2xl sm:text-[28px] font-bold tracking-[-0.025em] text-[var(--theme-text)]">
                    {activePl.name}
                  </h1>
                  {activePl.description && (
                    <p className="text-[13px] text-[var(--theme-secondary)] line-clamp-2 max-w-2xl leading-relaxed">
                      {activePl.description}
                    </p>
                  )}
                  <div className="text-[12px] font-mono-tabular text-[var(--theme-muted)]">
                    {activeTracks.length} 首 · {formatDuration(totalDurationSec)}
                  </div>
                </>
              )}

              <div className="flex items-center gap-2.5 pt-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={activeTracks.length === 0}
                  onClick={() => playTrackList(activeTracks, 0, false)}
                  className="h-9 px-5 rounded-[10px] btn-harmony-primary disabled:opacity-40 text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>播放</span>
                </button>
                <button
                  type="button"
                  disabled={activeTracks.length === 0}
                  onClick={() => playTrackList(activeTracks, 0, true)}
                  className="h-9 px-4 rounded-[10px] btn-harmony-secondary disabled:opacity-40 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>随机播放</span>
                </button>

                {activePl.kind === 'local' && !isEditingLocal && (
                  <div className="flex items-center gap-3 pl-2 text-[12px]">
                    <button
                      type="button"
                      onClick={() => {
                        setEditName(activePl.name);
                        setEditDesc(activePl.description);
                        setIsEditingLocal(true);
                      }}
                      className="text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                    >
                      编辑
                    </button>
                    {confirmDeleteId === activePl.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            deleteLocalPlaylist(activePl.id);
                            setConfirmDeleteId(null);
                          }}
                          className="text-red-500 font-semibold cursor-pointer"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(activePl.id)}
                        className="text-[var(--theme-secondary)] hover:text-red-500 cursor-pointer"
                      >
                        删除
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {(isLoadingPlaylistDetail || isSyncingNetease || isSyncingHuawei) && (
            <div className="py-2 text-[12.5px] text-[var(--theme-secondary)] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>正在加载曲目...</span>
            </div>
          )}

          <TrackTable
            tracks={activeTracks}
            onRemoveTrack={
              activePl.kind === 'local'
                ? (tid) => removeTrackFromLocalPlaylist(activePl.id, tid)
                : undefined
            }
          />
          </motion.div>
        ) : (
          <motion.div
            key="empty-pl"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="py-16 text-center text-[13px] text-[var(--theme-muted)]"
          >
            暂无歌单
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
