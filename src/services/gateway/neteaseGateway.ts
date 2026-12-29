import { invoke } from '@tauri-apps/api/core';
import { CanonicalTrack, PlaylistItem } from '../../types/music';
import { INITIAL_TRACKS } from '../../data/mockMusicData';
import {
  apiUrl,
  isTauriRuntime,
  isTestMode,
  rewriteBridgeUrl,
} from './bridgeRuntime';
import {
  acquireChannelAbortSignal,
  dedupeInflightRequest,
  hydrateAndCacheResolvedStream,
  playlistDetailLruCache,
  recommendationsLruCache,
  resolvedUrlLruCache,
} from './requestOrchestrator';
import { DEFAULT_HUAWEI_COVER, mapQuality, mapRawTracks } from './trackMapper';
import {
  HuaweiPlaylistDetailResult,
  HuaweiRecommendedPlaylistCard,
  NeteaseSessionStatus,
  ResolvedStreamResult,
  SyncedNeteaseLibrary,
} from './types';

export const neteaseGatewayMethods = {
  async fetchNeteaseStatus(): Promise<NeteaseSessionStatus | null> {
    return dedupeInflightRequest('status:netease', async () => {
      if (isTauriRuntime()) {
        try {
          return await invoke<NeteaseSessionStatus>('get_netease_status');
        } catch {
          return null;
        }
      }
      const { signal, release } = acquireChannelAbortSignal('status:netease', {
        supersedePrevious: false,
        timeoutMs: 8000,
      });
      try {
        const res = await fetch(apiUrl('/api/netease/status'), { signal });
        if (res.ok) return await res.json();
      } catch {
        // ignore
      } finally {
        release();
      }
      return null;
    });
  },

  async syncNeteaseLibrary(params: {
    uid?: string;
    cookie?: string;
  }): Promise<SyncedNeteaseLibrary> {
    return dedupeInflightRequest(`sync:netease:${params.uid || ''}`, async () => {
      let data: any = null;
      if (isTauriRuntime()) {
        data = await invoke<any>('sync_netease_library', { params });
      } else {
        const res = await fetch(apiUrl('/api/netease/sync'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error || '网易云歌单同步失败');
        }
        data = json;
      }

      if (!data?.ok) {
        throw new Error(data?.error || '网易云歌单同步失败');
      }

      const favTracks = mapRawTracks(data.tracks || []).map((t) => ({
        ...t,
        isFavorite: true,
      }));
      const allTrackMap = new Map<string, CanonicalTrack>();
      for (const t of favTracks) {
        allTrackMap.set(t.id, t);
      }

      const playlists: PlaylistItem[] = (data.playlists || []).map(
        (p: any): PlaylistItem => {
          if (Array.isArray(p.tracks)) {
            for (const mapped of mapRawTracks(p.tracks)) {
              if (!allTrackMap.has(mapped.id)) {
                allTrackMap.set(mapped.id, { ...mapped, isFavorite: false });
              }
            }
          }
          return {
            id: p.id,
            kind: 'imported',
            source: 'netease',
            name: p.name,
            description: p.description || '来自网易云音乐公开歌单',
            coverUrl:
              p.coverUrl || favTracks[0]?.coverUrl || INITIAL_TRACKS[0].coverUrl,
            trackCount: p.trackCount || p.trackIds?.length || 0,
            updatedAt: '刚刚同步 · 网易云',
            trackIds: Array.isArray(p.trackIds) ? p.trackIds : [],
          };
        }
      );

      return {
        uid: data.uid,
        nickname: data.nickname || `UID ${data.uid}`,
        avatarUrl: data.avatarUrl,
        tracks: Array.from(allTrackMap.values()),
        playlists,
      };
    });
  },

  async logoutNeteaseSession(): Promise<void> {
    resolvedUrlLruCache.clear();
    if (isTauriRuntime()) {
      await invoke('logout_netease_session').catch(() => {});
      return;
    }
    await fetch(apiUrl('/api/netease/logout'), { method: 'POST' }).catch(() => {});
  },

  async searchNeteaseCatalog(query: string): Promise<CanonicalTrack[]> {
    const q = query.trim();
    if (!q) return [];

    return dedupeInflightRequest(`search:netease:${q}`, async () => {
      let data: any = null;
      if (isTauriRuntime()) {
        try {
          data = await invoke('search_netease_catalog', { query: q });
        } catch {
          return [];
        }
      } else {
        const { signal, release } = acquireChannelAbortSignal('search:netease', {
          supersedePrevious: true,
        });
        try {
          const res = await fetch(apiUrl('/api/netease/search'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: q }),
            signal,
          });
          if (!res.ok) return [];
          data = await res.json();
        } catch {
          return [];
        } finally {
          release();
        }
      }
      if (!Array.isArray(data?.tracks)) return [];
      return mapRawTracks(data.tracks).map((t) => ({ ...t, isFavorite: false }));
    });
  },

  async fetchNeteaseRecommendations(): Promise<HuaweiRecommendedPlaylistCard[]> {
    const cacheKey = 'ncm:default';
    if (!isTestMode()) {
      const cached = recommendationsLruCache.get(cacheKey);
      if (cached) return cached;
    }

    return dedupeInflightRequest(`recs:${cacheKey}`, async () => {
      try {
        let data: any = null;
        if (isTauriRuntime()) {
          data = await invoke('fetch_netease_recommendations');
        } else {
          const { signal, release } = acquireChannelAbortSignal(`recs:${cacheKey}`, {
            supersedePrevious: false,
          });
          try {
            const res = await fetch(apiUrl('/api/netease/recommendations'), {
              method: 'POST',
              signal,
            });
            if (res.ok) data = await res.json();
          } finally {
            release();
          }
        }
        if (!Array.isArray(data?.playlists)) return [];
        const cards = data.playlists.map(
          (p: any): HuaweiRecommendedPlaylistCard => ({
            id: p.id || `pl_ncm_${p.sourcePlaylistId}`,
            sourcePlaylistId: p.sourcePlaylistId || p.id,
            title: p.title || p.name || '网易云音乐精选歌单',
            description: p.description || '来自网易云音乐公开推荐歌单',
            coverUrl: p.coverUrl || DEFAULT_HUAWEI_COVER,
            trackCount: Number(p.trackCount) || 30,
            playCount: p.playCount || '热门',
          })
        );
        if (cards.length > 0 && !isTestMode()) {
          recommendationsLruCache.set(cacheKey, cards);
        }
        return cards;
      } catch {
        return [];
      }
    });
  },

  async fetchNeteasePlaylistDetail(
    playlistId: string
  ): Promise<HuaweiPlaylistDetailResult | null> {
    if (!playlistId) return null;
    const cleanId = playlistId.replace(/^pl_ncm_/, '');
    const cacheKey = `ncm:${cleanId}`;
    if (!isTestMode()) {
      const cached = playlistDetailLruCache.get(cacheKey);
      if (cached) return cached;
    }

    return dedupeInflightRequest(`playlist:${cacheKey}`, async () => {
      try {
        let data: any = null;
        if (isTauriRuntime()) {
          data = await invoke('fetch_netease_playlist_detail', {
            playlistId: cleanId,
          });
        } else {
          const { signal, release } = acquireChannelAbortSignal(
            `playlist:${cacheKey}`,
            { supersedePrevious: false }
          );
          try {
            const res = await fetch(apiUrl('/api/netease/playlist/detail'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ playlistId: cleanId }),
              signal,
            });
            if (res.ok) data = await res.json();
          } finally {
            release();
          }
        }
        if (!data?.ok || !Array.isArray(data.tracks)) return null;
        const tracks = mapRawTracks(data.tracks).map((t) => ({
          ...t,
          isFavorite: false,
        }));
        const result: HuaweiPlaylistDetailResult = {
          ok: true,
          playlistId: data.playlistId || `pl_ncm_${cleanId}`,
          sourcePlaylistId: data.sourcePlaylistId || cleanId,
          name: data.name || '网易云歌单',
          description: data.description || '来自网易云音乐公开歌单',
          coverUrl: data.coverUrl || tracks[0]?.coverUrl || DEFAULT_HUAWEI_COVER,
          tracks,
        };
        if (!isTestMode()) {
          playlistDetailLruCache.set(cacheKey, result);
        }
        return result;
      } catch {
        return null;
      }
    });
  },

  async resolveNeteaseTrack(params: {
    contentCode: string;
    title: string;
    artist: string;
    quality: 'lossless' | 'hires' | 'standard';
  }): Promise<ResolvedStreamResult> {
    const cacheKey = `${params.contentCode || ''}|${params.title}|${params.artist}|${params.quality}`;
    const lyricKey = `netease:${params.contentCode || `${params.title}:${params.artist}`}`;

    if (!isTestMode()) {
      const cached = resolvedUrlLruCache.get(`netease:${cacheKey}`);
      if (cached && cached.streamUrl) {
        return {
          ...cached,
          streamUrl: rewriteBridgeUrl(cached.streamUrl),
        };
      }
    }

    return dedupeInflightRequest(`resolve:netease:${cacheKey}`, async () => {
      if (isTauriRuntime()) {
        try {
          const res = await invoke<any>('resolve_netease_track', { params });
          const isTrial = Boolean(res?.isPreview || res?.isTrial);
          return hydrateAndCacheResolvedStream('netease', cacheKey, lyricKey, {
            ok: Boolean(res?.ok && res.streamUrl),
            status: 200,
            contentCode: res.contentCode,
            streamUrl: rewriteBridgeUrl(res.streamUrl),
            quality: mapQuality(res.quality),
            formatLabel: res.formatLabel,
            isPreview: isTrial,
            isVip: Boolean(res.isVip),
            isTrial,
            resolvedBy: res.resolvedBy || 'netease',
            durationSeconds: res.durationSeconds,
            lyrics: Array.isArray(res.lyrics) ? res.lyrics : undefined,
          });
        } catch (err) {
          return {
            ok: false,
            status: 404,
            error: String(err || '当前网易云曲目暂无可播音源'),
          };
        }
      }

      const { signal, release } = acquireChannelAbortSignal('resolve:netease', {
        supersedePrevious: true,
      });
      try {
        const resp = await fetch(apiUrl('/api/netease/resolve'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal,
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          return {
            ok: false,
            status: resp.status,
            error: errData.error || '当前网易云曲目暂无可播音源',
          };
        }
        const res = await resp.json();
        const isTrial = Boolean(res?.isPreview || res?.isTrial);
        return hydrateAndCacheResolvedStream('netease', cacheKey, lyricKey, {
          ok: Boolean(res?.ok && res.streamUrl),
          status: 200,
          contentCode: res.contentCode,
          streamUrl: rewriteBridgeUrl(res.streamUrl),
          quality: mapQuality(res.quality),
          formatLabel: res.formatLabel,
          isPreview: isTrial,
          isVip: Boolean(res.isVip),
          isTrial,
          resolvedBy: res.resolvedBy || 'netease',
          durationSeconds: res.durationSeconds,
          lyrics: Array.isArray(res.lyrics) ? res.lyrics : undefined,
        });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return { ok: false, status: 499, error: '请求已取消' };
        }
        return { ok: false, status: 500, error: '网络连接失败' };
      } finally {
        release();
      }
    });
  },

  async createNeteaseQr(): Promise<{
    ok: boolean;
    unikey: string;
    qrSvg: string;
    qrUrl: string;
  } | null> {
    if (isTauriRuntime()) {
      try {
        return await invoke<any>('create_netease_qr');
      } catch {
        return null;
      }
    }
    try {
      const res = await fetch(apiUrl('/api/netease/qr/create'), {
        method: 'POST',
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return null;
  },

  async pollNeteaseQr(params: {
    unikey: string;
    nickname?: string;
  }): Promise<{
    ok: boolean;
    code: number;
    message?: string;
    uid?: string;
    nickname?: string;
    avatarUrl?: string;
    hasCookie?: boolean;
  } | null> {
    if (isTauriRuntime()) {
      try {
        return await invoke<any>('poll_netease_qr', { params });
      } catch {
        return null;
      }
    }
    try {
      const res = await fetch(apiUrl('/api/netease/qr/poll'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return null;
  },
};
