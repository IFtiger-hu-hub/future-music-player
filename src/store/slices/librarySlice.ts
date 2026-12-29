import {
  CanonicalTrack,
  NavSection,
  PlaylistItem,
  SourceId,
} from '../../types/music';
import {
  INITIAL_PLAYLISTS,
  INITIAL_TRACKS,
} from '../../data/mockMusicData';
import { musicGateway, rewriteBridgeUrl } from '../../services/musicGateway';
import {
  initialRestoredTrack,
  initialUiPrefs,
  savePersistedUiPrefs,
} from '../storage';
import {
  getPlaylistIndex,
  getTrackByIdO1,
  updateTrackInListO1,
  upsertTracksDeduplicated,
} from '../trackIndex';
import { LibrarySlice, PlayerSliceCreator } from './types';

let playlistDetailSeq = 0;

const restoredBootTrack = initialRestoredTrack;

export const createLibrarySlice: PlayerSliceCreator<LibrarySlice> = (
  set,
  get
) => ({
  tracks:
    restoredBootTrack &&
    !INITIAL_TRACKS.some((t) => t.id === restoredBootTrack.id)
      ? [restoredBootTrack, ...INITIAL_TRACKS]
      : INITIAL_TRACKS,
  playlists: INITIAL_PLAYLISTS,
  historyTrackIds: initialUiPrefs.historyTrackIds ?? [
    'trk_wanfeng',
    'trk_fushishan',
    'trk_qilixiang',
    'trk_yeqv',
  ],

  createLocalPlaylist: (name, description) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const newPl: PlaylistItem = {
      id: `pl_local_${Date.now()}`,
      kind: 'local',
      name: trimmed,
      description: description.trim() || '本地新建跨平台混排歌单',
      coverUrl: '',
      trackCount: 0,
      updatedAt: '刚刚创建',
      trackIds: [],
    };
    set((state) => ({
      playlists: [newPl, ...state.playlists],
      selectedPlaylistId: newPl.id,
    }));
    void musicGateway.saveLocalPlaylist({
      id: newPl.id,
      name: newPl.name,
      description: newPl.description,
      trackIds: newPl.trackIds,
    });
    get().pushToast(
      '本地歌单已创建',
      `《${trimmed}》已持久化写入本地 SQLite 数据库`,
      'success'
    );
  },

  renameLocalPlaylist: (id, name, description) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    let nextDesc = description?.trim();
    set((state) => ({
      playlists: state.playlists.map((p) => {
        if (p.id !== id || p.kind !== 'local') return p;
        nextDesc = nextDesc ?? p.description;
        return {
          ...p,
          name: trimmed,
          description: nextDesc,
          updatedAt: '刚刚重命名',
        };
      }),
    }));
    if (nextDesc !== undefined) {
      void musicGateway.renameLocalPlaylist(id, trimmed, nextDesc);
      get().pushToast('歌单信息已更新', `已更名为《${trimmed}》`, 'success');
    }
  },

  deleteLocalPlaylist: (id) => {
    const target = getPlaylistIndex(get().playlists).get(id);
    if (!target || target.kind !== 'local') return;
    set((state) => {
      const remaining = state.playlists.filter((p) => p.id !== id);
      return {
        playlists: remaining,
        selectedPlaylistId:
          state.selectedPlaylistId === id
            ? remaining[0]?.id ?? null
            : state.selectedPlaylistId,
      };
    });
    void musicGateway.deleteLocalPlaylist(id);
    get().pushToast(
      '已删除本地歌单',
      `《${target.name}》已从本地库移除`,
      'default'
    );
  },

  addTrackToLocalPlaylist: (playlistId, trackId) => {
    let updatedPlaylist: PlaylistItem | null = null;
    set((state) => ({
      playlists: state.playlists.map((p) => {
        if (p.id !== playlistId || p.kind !== 'local') return p;
        if (p.trackIds.includes(trackId)) return p;
        const nextIds = [...p.trackIds, trackId];
        const firstTrackCover =
          p.coverUrl ||
          getTrackByIdO1(state.tracks, nextIds[0])?.coverUrl ||
          '';
        updatedPlaylist = {
          ...p,
          coverUrl: firstTrackCover,
          trackIds: nextIds,
          trackCount: nextIds.length,
          updatedAt: '刚刚更新',
        };
        return updatedPlaylist;
      }),
    }));
    if (updatedPlaylist) {
      const pl = updatedPlaylist as PlaylistItem;
      void musicGateway.saveLocalPlaylist({
        id: pl.id,
        name: pl.name,
        description: pl.description,
        trackIds: pl.trackIds,
      });
    }
  },

  removeTrackFromLocalPlaylist: (playlistId, trackId) => {
    let updatedPlaylist: PlaylistItem | null = null;
    set((state) => ({
      playlists: state.playlists.map((p) => {
        if (p.id !== playlistId || p.kind !== 'local') return p;
        if (!p.trackIds.includes(trackId)) return p;
        const nextIds = p.trackIds.filter((id) => id !== trackId);
        updatedPlaylist = {
          ...p,
          trackIds: nextIds,
          trackCount: nextIds.length,
          updatedAt: '刚刚更新',
        };
        return updatedPlaylist;
      }),
    }));
    if (updatedPlaylist) {
      const pl = updatedPlaylist as PlaylistItem;
      void musicGateway.saveLocalPlaylist({
        id: pl.id,
        name: pl.name,
        description: pl.description,
        trackIds: pl.trackIds,
      });
    }
  },

  openCuratedPlaylist: async (spec) => {
    const reqSeq = ++playlistDetailSeq;
    const kind = spec.kind || 'local';
    const targetNav: NavSection =
      kind === 'imported' ? 'imported_playlists' : 'local_playlists';
    const shouldFetchRemote = Boolean(spec.sourcePlaylistId);
    const isNeteasePlaylist =
      spec.id.startsWith('pl_ncm_') ||
      String(spec.sourcePlaylistId || '').startsWith('pl_ncm_');
    const remoteSource: SourceId = isNeteasePlaylist ? 'netease' : 'huawei';
    const resolvedTag = isNeteasePlaylist
      ? '网易云真实曲目'
      : '华为云端真实曲目';

    if (!spec.autoPlayFirst) {
      set((state) => {
        const existing = getPlaylistIndex(state.playlists).get(spec.id);
        const initialTrackIds =
          existing && existing.trackIds.length > 0 && !shouldFetchRemote
            ? existing.trackIds
            : spec.trackIds.length > 0
              ? spec.trackIds
              : existing?.trackIds || [];

        const nextPlaylist: PlaylistItem = existing
          ? {
              ...existing,
              name: spec.name || existing.name,
              description: spec.description || existing.description,
              coverUrl: spec.coverUrl || existing.coverUrl,
              trackIds: initialTrackIds,
              trackCount: initialTrackIds.length || existing.trackCount,
            }
          : {
              id: spec.id,
              kind,
              source:
                kind === 'imported' || shouldFetchRemote
                  ? remoteSource
                  : 'local',
              name: spec.name,
              description: spec.description,
              coverUrl:
                spec.coverUrl ||
                state.tracks[0]?.coverUrl ||
                INITIAL_TRACKS[0].coverUrl,
              trackCount: initialTrackIds.length,
              updatedAt: shouldFetchRemote
                ? isNeteasePlaylist
                  ? '网易云实时歌单'
                  : '华为音乐实时歌单'
                : '精选推荐',
              trackIds: initialTrackIds,
            };

        const nextPlaylists = existing
          ? state.playlists.map((p) => (p.id === spec.id ? nextPlaylist : p))
          : [nextPlaylist, ...state.playlists];

        const hasCached = Boolean(
          existing &&
            (existing.updatedAt === '华为云端真实曲目' ||
              existing.updatedAt === '网易云真实曲目' ||
              existing.updatedAt.includes('刚刚同步')) &&
            existing.trackIds.length > 0
        );
        const needsNetworkLoad = shouldFetchRemote && !hasCached;

        return {
          playlists: nextPlaylists,
          selectedPlaylistId: spec.id,
          activeNav: targetNav,
          isLoadingPlaylistDetail: needsNetworkLoad,
        };
      });
    }

    if (spec.sourcePlaylistId) {
      const existing = getPlaylistIndex(get().playlists).get(spec.id);
      if (
        existing &&
        (existing.updatedAt === '华为云端真实曲目' ||
          existing.updatedAt === '网易云真实曲目' ||
          existing.updatedAt.includes('刚刚同步')) &&
        existing.trackIds.length > 0
      ) {
        set({ isLoadingPlaylistDetail: false });
        if (spec.autoPlayFirst) {
          const firstTrack = getTrackByIdO1(get().tracks, existing.trackIds[0]);
          if (firstTrack) {
            get().playTrack(firstTrack);
          }
        }
        return;
      }

      const detail = isNeteasePlaylist
        ? await musicGateway.fetchNeteasePlaylistDetail(spec.sourcePlaylistId)
        : await musicGateway.fetchHuaweiPlaylistDetail(spec.sourcePlaylistId);

      if (reqSeq !== playlistDetailSeq) return;

      if (detail && detail.tracks.length > 0) {
        const fetchedIds = detail.tracks.map((t) => t.id);
        set((state) => {
          const mergedTracks = upsertTracksDeduplicated(
            state.tracks,
            detail.tracks,
            { prependFresh: false, overwriteExisting: true }
          );

          const updatedPl: PlaylistItem = {
            id: spec.id,
            kind,
            source: remoteSource,
            name:
              spec.name ||
              detail.name ||
              (isNeteasePlaylist ? '网易云精选歌单' : '华为音乐精选歌单'),
            description:
              detail.description ||
              spec.description ||
              (isNeteasePlaylist
                ? '来自网易云音乐公开歌单'
                : '华为音乐官方无损歌单'),
            coverUrl: spec.coverUrl || detail.coverUrl,
            trackCount: fetchedIds.length,
            updatedAt: resolvedTag,
            trackIds: fetchedIds,
          };

          const hasPl = getPlaylistIndex(state.playlists).has(spec.id);
          const nextPlaylists = hasPl
            ? state.playlists.map((p) => (p.id === spec.id ? updatedPl : p))
            : [updatedPl, ...state.playlists];

          return {
            tracks: mergedTracks,
            playlists: nextPlaylists,
            isLoadingPlaylistDetail: false,
          };
        });

        if (spec.autoPlayFirst) {
          const first =
            getTrackByIdO1(get().tracks, fetchedIds[0]) || detail.tracks[0];
          if (first) {
            get().playTrack(first);
          }
        }
        return;
      }
      set({ isLoadingPlaylistDetail: false });
    }

    if (spec.autoPlayFirst && spec.trackIds.length > 0) {
      const first = getTrackByIdO1(get().tracks, spec.trackIds[0]);
      if (first) {
        get().playTrack(first);
      }
    }
  },

  toggleFavorite: (trackId) => {
    const state = get();
    const targetTrack =
      getTrackByIdO1(state.tracks, trackId) ||
      (state.currentTrack.id === trackId ? state.currentTrack : undefined);
    const nextFav = targetTrack ? !targetTrack.isFavorite : true;

    set((s) => ({
      tracks: updateTrackInListO1(s.tracks, trackId, (t) =>
        t.isFavorite === nextFav ? t : { ...t, isFavorite: nextFav }
      ),
      playQueue: s.playQueue.some((t) => t.id === trackId)
        ? s.playQueue.map((t) =>
            t.id === trackId ? { ...t, isFavorite: nextFav } : t
          )
        : s.playQueue,
      currentTrack:
        s.currentTrack.id === trackId
          ? { ...s.currentTrack, isFavorite: nextFav }
          : s.currentTrack,
    }));

    const hwBinding = targetTrack?.bindings.find((b) => b.source === 'huawei');
    if (hwBinding?.sourceTrackId) {
      void musicGateway.setHuaweiFavorite(hwBinding.sourceTrackId, nextFav);
    }
  },

  clearHistory: () => {
    savePersistedUiPrefs({ historyTrackIds: [] });
    set({ historyTrackIds: [] });
    get().pushToast('播放历史已清空', undefined, 'default');
  },

  hydrateLibraryFromSqlite: async () => {
    const snap = await musicGateway.fetchLibrarySnapshot();
    if (!snap || (snap.tracks.length === 0 && snap.playlists.length === 0)) {
      return;
    }
    const rewriteTrackUrls = (trk: CanonicalTrack): CanonicalTrack => ({
      ...trk,
      audioUrl: rewriteBridgeUrl(trk.audioUrl),
      bindings: trk.bindings.map((b) => ({
        ...b,
        streamUrl: rewriteBridgeUrl(b.streamUrl),
      })),
    });

    set((state) => {
      const snapTracks = snap.tracks.map(rewriteTrackUrls);
      const mergedTrackMap = new Map<string, CanonicalTrack>();
      for (const t of snapTracks) {
        mergedTrackMap.set(t.id, t);
      }
      for (const existing of state.tracks) {
        if (!mergedTrackMap.has(existing.id)) {
          mergedTrackMap.set(existing.id, rewriteTrackUrls(existing));
        }
      }
      const nextTracks = Array.from(mergedTrackMap.values());

      const mergedPlaylistMap = new Map<string, PlaylistItem>();
      for (const pl of snap.playlists) {
        mergedPlaylistMap.set(pl.id, pl);
      }
      for (const existingPl of state.playlists) {
        if (!mergedPlaylistMap.has(existingPl.id)) {
          mergedPlaylistMap.set(existingPl.id, existingPl);
        }
      }
      const nextPlaylists = Array.from(mergedPlaylistMap.values());

      const hasRestoredTrack =
        state.rememberPlaybackProgress && Boolean(initialRestoredTrack);
      const matchedInSnap = mergedTrackMap.get(state.currentTrack.id);

      let nextCurrent = rewriteTrackUrls(state.currentTrack);
      if (matchedInSnap) {
        nextCurrent = {
          ...matchedInSnap,
          audioUrl: nextCurrent.audioUrl || matchedInSnap.audioUrl,
          lyrics:
            nextCurrent.lyrics.length > 1
              ? nextCurrent.lyrics
              : matchedInSnap.lyrics,
        };
      } else if (
        !state.isPlaying &&
        !hasRestoredTrack &&
        nextTracks.length > 0
      ) {
        nextCurrent = nextTracks[0];
      }

      return {
        tracks: nextTracks,
        playlists: nextPlaylists,
        selectedPlaylistId:
          state.selectedPlaylistId || nextPlaylists[0]?.id || null,
        currentTrack: nextCurrent,
      };
    });
  },
});
