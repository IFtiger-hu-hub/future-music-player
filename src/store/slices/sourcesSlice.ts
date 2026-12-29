import { CanonicalTrack, PlaylistItem } from '../../types/music';
import { INITIAL_SOURCES } from '../../data/mockMusicData';
import { musicGateway } from '../../services/musicGateway';
import { initialRestoredTrack } from '../storage';
import { getTrackIndex, upsertTracksDeduplicated } from '../trackIndex';
import { PlayerSliceCreator, SourcesSlice } from './types';

function extractNeteasePlaylistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/playlist(?:\?|\/)(?:.*?\bid=)?(\d{5,})/i);
  if (urlMatch) return urlMatch[1];
  return null;
}

export const createSourcesSlice: PlayerSliceCreator<SourcesSlice> = (
  set,
  get
) => ({
  sources: INITIAL_SOURCES,

  searchHuaweiCatalog: async (query) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    set({ isSearchingCloud: true });
    try {
      const filter = get().activeSourceFilter;
      let mapped: CanonicalTrack[] = [];
      if (filter === 'netease') {
        mapped = await musicGateway.searchNeteaseCatalog(trimmed);
      } else if (filter === 'huawei') {
        mapped = await musicGateway.searchHuaweiCatalog(trimmed);
      } else {
        const [hwRes, ncmRes] = await Promise.allSettled([
          musicGateway.searchHuaweiCatalog(trimmed),
          musicGateway.searchNeteaseCatalog(trimmed),
        ]);
        const hwTracks = hwRes.status === 'fulfilled' ? hwRes.value : [];
        const ncmTracks = ncmRes.status === 'fulfilled' ? ncmRes.value : [];
        mapped = [...hwTracks, ...ncmTracks];
      }
      if (mapped.length > 0) {
        set((state) => ({
          tracks: upsertTracksDeduplicated(state.tracks, mapped, {
            prependFresh: true,
            overwriteExisting: false,
          }),
        }));
        get().pushToast(
          '多音源联合检索完成',
          `已找到 ${mapped.length} 首曲目（支持华为无损与网易云免登录公开检索）`,
          'success'
        );
      }
    } catch {
      // ignore offline error
    } finally {
      set({ isSearchingCloud: false });
    }
  },

  triggerHuaweiSync: async () => {
    if (get().isSyncingHuawei) return;
    set({ isSyncingHuawei: true });

    try {
      const {
        snsUserId,
        tracks: syncedTracks,
        playlists: syncedPlaylists,
      } = await musicGateway.syncHuaweiLibrary();

      const wasPlaying = get().isPlaying;
      const hasRestoredTrack =
        get().rememberPlaybackProgress && Boolean(initialRestoredTrack);
      const currTrack = get().currentTrack;
      const syncedMap = getTrackIndex(syncedTracks).byId;
      const matchedSynced = syncedMap.get(currTrack.id);
      const nextCurrent = matchedSynced
        ? {
            ...matchedSynced,
            audioUrl: currTrack.audioUrl || matchedSynced.audioUrl,
            lyrics:
              currTrack.lyrics.length > 1
                ? currTrack.lyrics
                : matchedSynced.lyrics,
          }
        : !wasPlaying && !hasRestoredTrack && syncedTracks.length > 0
          ? syncedTracks[0]
          : currTrack;

      set((state) => {
        const preservedPlaylists = state.playlists.filter(
          (p) =>
            p.kind === 'local' ||
            p.source === 'netease' ||
            p.source === 'webdav'
        );
        const nextPlaylists = [...syncedPlaylists, ...preservedPlaylists];
        const existingOtherTracks = state.tracks.filter(
          (t) => !t.id.startsWith('hw_')
        );
        const nextTracks =
          syncedTracks.length > 0
            ? [
                ...syncedTracks,
                ...existingOtherTracks.filter((t) => !syncedMap.has(t.id)),
              ]
            : state.tracks;

        return {
          isSyncingHuawei: false,
          tracks: nextTracks,
          playlists: nextPlaylists,
          selectedPlaylistId:
            syncedPlaylists[0]?.id || state.selectedPlaylistId,
          currentTrack: nextCurrent,
          sources: state.sources.map((s) =>
            s.id === 'huawei'
              ? {
                  ...s,
                  loggedIn: true,
                  accountName: `华为账号 · ${snsUserId}`,
                  favoriteCount: syncedTracks.length,
                  playlistCount: syncedPlaylists.length,
                  lastSyncAt: '刚刚同步',
                  syncStatus: 'updated',
                }
              : s
          ),
        };
      });

      get().pushToast(
        '华为音乐云端曲库已就绪',
        `已同步 ${syncedTracks.length} 首真实收藏歌曲与 ${syncedPlaylists.length} 个云端歌单`,
        'success'
      );

      if (
        !wasPlaying &&
        nextCurrent &&
        nextCurrent.bindings.some((b) => b.source === 'huawei')
      ) {
        void get().resolveTrackStream(nextCurrent, 'huawei', false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthError =
        msg.includes('401') ||
        msg.toLowerCase().includes('auth') ||
        msg.includes('未登录') ||
        msg.includes('过期') ||
        msg.includes('cookie');
      set({
        isSyncingHuawei: false,
        isHuaweiAuthModalOpen: isAuthError,
      });
      get().pushToast(
        isAuthError ? '请先登录华为账号' : '华为音乐同步失败',
        isAuthError
          ? '扫码授权后即可同步您的云端「我喜欢」与歌单'
          : msg || '请稍后重试',
        'warning'
      );
    }
  },

  syncNeteasePublicPlaylist: async (playlistIdOrUrl) => {
    const cleanId =
      extractNeteasePlaylistId(playlistIdOrUrl) ||
      playlistIdOrUrl.trim().replace(/^pl_ncm_/, '');
    if (!cleanId) return;
    if (get().isSyncingNetease) return;

    set({ isSyncingNetease: true });
    try {
      const detail = await musicGateway.fetchNeteasePlaylistDetail(cleanId);
      if (!detail || detail.tracks.length === 0) {
        throw new Error('未能获取到该网易云公开歌单或歌单为空');
      }
      const plId = `pl_ncm_${detail.sourcePlaylistId || cleanId}`;
      const importedPl: PlaylistItem = {
        id: plId,
        kind: 'imported',
        source: 'netease',
        name: detail.name || `网易云歌单 #${cleanId}`,
        description:
          detail.description ||
          '网易云免登录公开歌单（受限曲目自动回退至已授权无损音源）',
        coverUrl: detail.coverUrl,
        trackCount: detail.tracks.length,
        updatedAt: '刚刚同步 · 免登录公开歌单',
        trackIds: detail.tracks.map((t) => t.id),
      };

      set((state) => {
        const nextTracks = upsertTracksDeduplicated(
          state.tracks,
          detail.tracks,
          { prependFresh: false, overwriteExisting: true }
        );
        const filteredPls = state.playlists.filter((p) => p.id !== plId);
        const nextPlaylists = [importedPl, ...filteredPls];
        const ncmPlCount = nextPlaylists.filter(
          (p) => p.source === 'netease'
        ).length;

        return {
          isSyncingNetease: false,
          isNeteaseModalOpen: false,
          tracks: nextTracks,
          playlists: nextPlaylists,
          selectedPlaylistId: plId,
          activeNav: 'imported_playlists',
          sources: state.sources.map((s) =>
            s.id === 'netease'
              ? {
                  ...s,
                  loggedIn: true,
                  playlistCount: ncmPlCount,
                  lastSyncAt: `刚刚导入歌单《${importedPl.name}》`,
                  syncStatus: 'updated',
                }
              : s
          ),
        };
      });

      get().pushToast(
        '网易云公开歌单已同步',
        `免登录载入《${importedPl.name}》(${detail.tracks.length} 首)，VIP 受限曲目将自动回退至已授权音源`,
        'success'
      );
    } catch (err) {
      set({ isSyncingNetease: false });
      get().pushToast(
        '网易云公开歌单同步失败',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
    }
  },

  syncNeteaseByUid: async (uid, cookie) => {
    const detectedPlaylistId = !cookie ? extractNeteasePlaylistId(uid) : null;
    if (detectedPlaylistId) {
      await get().syncNeteasePublicPlaylist(detectedPlaylistId);
      return;
    }

    if (get().isSyncingNetease) return;
    set({ isSyncingNetease: true });
    try {
      const {
        uid: syncedUid,
        nickname,
        tracks: ncmTracks,
        playlists: ncmPlaylists,
      } = await musicGateway.syncNeteaseLibrary({ uid, cookie });

      set((state) => {
        const preservedPlaylists = state.playlists.filter(
          (p) => p.source !== 'netease'
        );
        const nextPlaylists = [...ncmPlaylists, ...preservedPlaylists];
        const nextTracks = upsertTracksDeduplicated(state.tracks, ncmTracks, {
          prependFresh: false,
          overwriteExisting: true,
        });
        const favCount = ncmTracks.filter((t) => t.isFavorite).length;
        const modeTag = cookie?.trim() ? '账号连接' : '免登录 UID 直连';

        return {
          isSyncingNetease: false,
          isNeteaseModalOpen: false,
          tracks: nextTracks,
          playlists: nextPlaylists,
          selectedPlaylistId:
            ncmPlaylists[0]?.id || state.selectedPlaylistId,
          sources: state.sources.map((s) =>
            s.id === 'netease'
              ? {
                  ...s,
                  loggedIn: true,
                  accountName: `网易云 · ${nickname} (${syncedUid})`,
                  favoriteCount: favCount,
                  playlistCount: ncmPlaylists.length,
                  lastSyncAt: `刚刚同步 · ${modeTag}`,
                  syncStatus: 'updated',
                }
              : s
          ),
        };
      });

      get().pushToast(
        '网易云音乐同步成功',
        `已连接「${nickname}」，同步 ${ncmPlaylists.length} 个公开歌单（受限曲目自动回退授权无损音源）`,
        'success'
      );
    } catch (err) {
      set({ isSyncingNetease: false });
      get().pushToast(
        '网易云同步失败',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
    }
  },

  syncWebdavLibrary: async (endpoint, username, password) => {
    if (get().isSyncingWebdav) return;
    set({ isSyncingWebdav: true });
    try {
      const {
        endpoint: syncedEndpoint,
        username: syncedUser,
        tracks: webdavTracks,
        playlists: webdavPlaylists,
      } = await musicGateway.syncWebdavLibrary({
        endpoint,
        username,
        password,
      });

      set((state) => {
        const preservedPlaylists = state.playlists.filter(
          (p) => p.source !== 'webdav'
        );
        const nextPlaylists = [...webdavPlaylists, ...preservedPlaylists];
        const nextTracks = upsertTracksDeduplicated(
          state.tracks,
          webdavTracks,
          { prependFresh: false, overwriteExisting: true }
        );

        let shortHost = syncedEndpoint;
        try {
          shortHost = new URL(syncedEndpoint).host;
        } catch {
          // keep raw
        }

        return {
          isSyncingWebdav: false,
          isWebdavModalOpen: false,
          tracks: nextTracks,
          playlists: nextPlaylists,
          selectedPlaylistId:
            webdavPlaylists[0]?.id || state.selectedPlaylistId,
          sources: state.sources.map((s) =>
            s.id === 'webdav'
              ? {
                  ...s,
                  loggedIn: true,
                  accountName: `WebDAV · ${shortHost} (${syncedUser})`,
                  favoriteCount: webdavTracks.length,
                  playlistCount: webdavPlaylists.length,
                  lastSyncAt: `刚刚扫描 · ${webdavTracks.length} 首无损曲目`,
                  syncStatus: 'updated',
                }
              : s
          ),
        };
      });

      get().pushToast(
        'WebDAV 云盘无损曲库已挂载',
        `已通过 PROPFIND 扫描并导入 ${webdavTracks.length} 首云盘曲目，支持 HTTP Range 流式直出与同名 LRC 自动加载`,
        'success'
      );
    } catch (err) {
      set({ isSyncingWebdav: false });
      get().pushToast(
        'WebDAV 连接或扫描失败',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
    }
  },

  ensureNeteaseContentLoaded: async () => {
    if ((import.meta as any).env?.MODE === 'test') return;
    if (get().isSyncingNetease) return;

    const hasRealNcmTracks = get().tracks.some((t) => t.id.startsWith('ncm_'));
    const hasRealNcmPlaylists = get().playlists.some(
      (p) => p.source === 'netease'
    );
    if (hasRealNcmTracks && hasRealNcmPlaylists) {
      return;
    }

    set({ isSyncingNetease: true });
    try {
      const status = await musicGateway.fetchNeteaseStatus();
      if (status?.loggedIn && status.uid) {
        set({ isSyncingNetease: false });
        await get().syncNeteaseByUid(status.uid);
        return;
      }

      // Zero-Login NetEase Guest Mode: load public charts & recommended playlists directly
      const [hotDetail, soarDetail, recs] = await Promise.all([
        musicGateway.fetchNeteasePlaylistDetail('3778678'),
        musicGateway.fetchNeteasePlaylistDetail('19723756'),
        musicGateway.fetchNeteaseRecommendations(),
      ]);

      const newTracks: CanonicalTrack[] = [];
      const newPlaylists: PlaylistItem[] = [];

      if (hotDetail && hotDetail.tracks.length > 0) {
        newTracks.push(...hotDetail.tracks);
        newPlaylists.push({
          id: 'pl_ncm_3778678',
          kind: 'imported',
          source: 'netease',
          name: `网易云 · ${hotDetail.name || '热歌榜'}`,
          description:
            hotDetail.description ||
            '网易云免登录实时热歌榜（支持双语歌词与已授权无损音源自动回退）',
          coverUrl: hotDetail.coverUrl,
          trackCount: hotDetail.tracks.length,
          updatedAt: '网易云实时热榜',
          trackIds: hotDetail.tracks.map((t) => t.id),
        });
      }

      if (soarDetail && soarDetail.tracks.length > 0) {
        newTracks.push(...soarDetail.tracks);
        newPlaylists.push({
          id: 'pl_ncm_19723756',
          kind: 'imported',
          source: 'netease',
          name: `网易云 · ${soarDetail.name || '飙升榜'}`,
          description: soarDetail.description || '网易云免登录实时飙升榜',
          coverUrl: soarDetail.coverUrl,
          trackCount: soarDetail.tracks.length,
          updatedAt: '网易云实时飙升榜',
          trackIds: soarDetail.tracks.map((t) => t.id),
        });
      }

      for (const rec of recs.slice(0, 4)) {
        if (!newPlaylists.some((p) => p.id === rec.id)) {
          newPlaylists.push({
            id: rec.id,
            kind: 'imported',
            source: 'netease',
            name: rec.title,
            description: rec.description || '来自网易云音乐公开推荐歌单',
            coverUrl: rec.coverUrl,
            trackCount: rec.trackCount,
            updatedAt: '网易云推荐歌单',
            trackIds: [],
          });
        }
      }

      set((state) => {
        const nextTracks = upsertTracksDeduplicated(state.tracks, newTracks, {
          prependFresh: false,
          overwriteExisting: false,
        });
        const existingPlIds = new Set(state.playlists.map((p) => p.id));
        const freshPlaylists = newPlaylists.filter(
          (p) => !existingPlIds.has(p.id)
        );
        const mergedPlaylists = [...freshPlaylists, ...state.playlists];
        const nextSelected =
          state.activeSourceFilter === 'netease' && newPlaylists[0]
            ? newPlaylists[0].id
            : state.selectedPlaylistId;

        return {
          isSyncingNetease: false,
          tracks: nextTracks,
          playlists: mergedPlaylists,
          selectedPlaylistId: nextSelected,
        };
      });
    } catch {
      set({ isSyncingNetease: false });
    }
  },

  completeHuaweiReauth: (accountLabel) => {
    set((state) => ({
      isHuaweiAuthModalOpen: false,
      sources: state.sources.map((s) =>
        s.id === 'huawei'
          ? {
              ...s,
              loggedIn: true,
              accountName: accountLabel,
              syncStatus: 'updated',
              lastSyncAt: '刚刚 · 会话已连接',
            }
          : s
      ),
    }));
  },

  toggleSourceLogin: (sourceId) => {
    const existing = get().sources.find((s) => s.id === sourceId);
    if (!existing) return;

    if (sourceId === 'huawei') {
      if (!existing.loggedIn) {
        set({ isHuaweiAuthModalOpen: true });
        return;
      }
      void musicGateway.logoutHuaweiSession();
      set((state) => ({
        sources: state.sources.map((s) =>
          s.id === 'huawei'
            ? {
                ...s,
                loggedIn: false,
                accountName: '未连接',
                syncStatus: 'expired',
              }
            : s
        ),
      }));
      get().pushToast(
        `${existing.name} 已断开连接`,
        '仅停用该源在线解析，本地已收录曲目与收藏列表 100% 保留',
        'default'
      );
      return;
    }

    if (sourceId === 'netease' && !existing.loggedIn) {
      set({ isNeteaseModalOpen: true });
      return;
    }

    if (sourceId === 'webdav' && !existing.loggedIn) {
      set({ isWebdavModalOpen: true });
      return;
    }

    const nextLogged = !existing.loggedIn;
    if (!nextLogged && sourceId === 'netease') {
      void musicGateway.logoutNeteaseSession();
    }
    if (!nextLogged && sourceId === 'webdav') {
      void musicGateway.logoutWebdavSession();
    }
    set((state) => ({
      sources: state.sources.map((s) =>
        s.id === sourceId
          ? {
              ...s,
              loggedIn: nextLogged,
              accountName: nextLogged ? `${s.name} · 已授权账号` : '未连接',
              syncStatus: nextLogged ? 'updated' : 'expired',
            }
          : s
      ),
    }));
    get().pushToast(
      nextLogged ? `${existing.name} 已连接` : `${existing.name} 已断开连接`,
      nextLogged
        ? '扩展音源已挂载至多源路由表'
        : '仅停用该源在线解析，本地已收录曲目与收藏列表 100% 保留',
      nextLogged ? 'success' : 'default'
    );
  },

  scanLocalFolder: () => {
    if (get().isScanningLocal) return;
    set({ isScanningLocal: true });
    musicGateway
      .scanLocalDirectory()
      .then((result) => {
        if (!result) return;
        const { scannedDir, tracks: localMapped } = result;
        if (localMapped.length === 0) {
          get().pushToast(
            '本地目录扫描完成',
            `${scannedDir} 下暂未发现音频文件 (.flac/.mp3/.wav/.m4a/.aac/.aiff/.ape/.wv)`,
            'default'
          );
          return;
        }

        set((state) => ({
          tracks: upsertTracksDeduplicated(state.tracks, localMapped, {
            prependFresh: true,
            overwriteExisting: true,
          }),
          sources: state.sources.map((s) =>
            s.id === 'local'
              ? {
                  ...s,
                  favoriteCount: localMapped.length,
                  lastSyncAt: `已扫描 ${localMapped.length} 首本地音频`,
                }
              : s
          ),
        }));

        get().pushToast(
          '本地音频库扫描完成',
          `已在 ${scannedDir} 发现并挂载 ${localMapped.length} 首本地音频文件`,
          'success'
        );
      })
      .finally(() => {
        set({ isScanningLocal: false });
      });
  },
});
