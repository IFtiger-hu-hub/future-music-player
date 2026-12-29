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
  HuaweiSessionStatus,
  ResolvedStreamResult,
  SyncedHuaweiLibrary,
} from './types';

export const huaweiGatewayMethods = {
  async fetchHuaweiStatus(): Promise<HuaweiSessionStatus | null> {
    return dedupeInflightRequest('status:huawei', async () => {
      if (isTauriRuntime()) {
        try {
          return await invoke<HuaweiSessionStatus>('get_huawei_status');
        } catch {
          return null;
        }
      }
      const { signal, release } = acquireChannelAbortSignal('status:huawei', {
        supersedePrevious: false,
        timeoutMs: 8000,
      });
      try {
        const res = await fetch(apiUrl('/api/huawei/status'), { signal });
        if (res.ok) return await res.json();
      } catch {
        // ignore
      } finally {
        release();
      }
      return null;
    });
  },

  async logoutHuaweiSession(): Promise<void> {
    resolvedUrlLruCache.clear();
    if (isTauriRuntime()) {
      await invoke('logout_huawei_session').catch(() => {});
      return;
    }
    await fetch(apiUrl('/api/huawei/logout'), { method: 'POST' }).catch(() => {});
  },

  async launchHuaweiPopupLogin(): Promise<{
    ok: boolean;
    snsUserID?: string;
    snsUserId?: string;
    error?: string;
  }> {
    const res = await fetch(apiUrl('/api/huawei/login-popup'), { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return { ok: Boolean(data?.ok), ...data };
  },

  async searchHuaweiCatalog(query: string): Promise<CanonicalTrack[]> {
    const q = query.trim();
    if (!q) return [];

    return dedupeInflightRequest(`search:huawei:${q}`, async () => {
      let data: any = null;
      if (isTauriRuntime()) {
        try {
          data = await invoke('search_huawei_catalog', { query: q });
        } catch {
          return [];
        }
      } else {
        const { signal, release } = acquireChannelAbortSignal('search:huawei', {
          supersedePrevious: true,
        });
        try {
          const res = await fetch(apiUrl('/api/huawei/search'), {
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

  async fetchHuaweiRecommendations(
    query = '华语精选'
  ): Promise<HuaweiRecommendedPlaylistCard[]> {
    const cacheKey = `hw:${query}`;
    if (!isTestMode()) {
      const cached = recommendationsLruCache.get(cacheKey);
      if (cached) return cached;
    }

    return dedupeInflightRequest(`recs:${cacheKey}`, async () => {
      try {
        let data: any = null;
        if (isTauriRuntime()) {
          data = await invoke('fetch_huawei_recommendations', { query });
        } else {
          const { signal, release } = acquireChannelAbortSignal(`recs:${cacheKey}`, {
            supersedePrevious: false,
          });
          try {
            const res = await fetch(apiUrl('/api/huawei/recommendations'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ query }),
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
            id: p.id || `pl_hw_${p.sourcePlaylistId}`,
            sourcePlaylistId: p.sourcePlaylistId || p.id,
            title: p.title || p.name || '华为音乐精选歌单',
            description: p.description || '来自华为音乐官方曲库',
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

  async fetchHuaweiPlaylistDetail(
    playlistId: string
  ): Promise<HuaweiPlaylistDetailResult | null> {
    if (!playlistId) return null;
    const cacheKey = `hw:${playlistId}`;
    if (!isTestMode()) {
      const cached = playlistDetailLruCache.get(cacheKey);
      if (cached) return cached;
    }

    return dedupeInflightRequest(`playlist:${cacheKey}`, async () => {
      try {
        let data: any = null;
        if (isTauriRuntime()) {
          data = await invoke('fetch_huawei_playlist_detail', { playlistId });
        } else {
          const { signal, release } = acquireChannelAbortSignal('playlist:detail', {
            supersedePrevious: false,
          });
          try {
            const res = await fetch(apiUrl('/api/huawei/playlist/detail'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ playlistId }),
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
          playlistId: data.playlistId || `pl_hw_${playlistId}`,
          sourcePlaylistId: data.sourcePlaylistId || playlistId,
          name: data.name || '',
          description: data.description || '',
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

  async resolveTrackStream(params: {
    contentCode: string;
    title: string;
    artist: string;
    quality: 'lossless' | 'hires' | 'standard';
  }): Promise<ResolvedStreamResult> {
    const cacheKey = `${params.contentCode || ''}|${params.title}|${params.artist}|${params.quality}`;
    const lyricKey = `huawei:${params.contentCode || `${params.title}:${params.artist}`}`;

    if (!isTestMode()) {
      const cached = resolvedUrlLruCache.get(`huawei:${cacheKey}`);
      if (cached && cached.streamUrl) {
        return {
          ...cached,
          streamUrl: rewriteBridgeUrl(cached.streamUrl),
        };
      }
    }

    return dedupeInflightRequest(`resolve:huawei:${cacheKey}`, async () => {
      if (isTauriRuntime()) {
        try {
          const res = await invoke<any>('resolve_huawei_track', { params });
          return hydrateAndCacheResolvedStream('huawei', cacheKey, lyricKey, {
            ok: Boolean(res?.ok && res.streamUrl),
            status: 200,
            contentCode: res.contentCode,
            streamUrl: rewriteBridgeUrl(res.streamUrl),
            quality: mapQuality(res.quality),
            formatLabel: res.formatLabel,
            isPreview: Boolean(res.isPreview),
            resolvedBy: res.resolvedBy || 'huawei',
            durationSeconds: res.durationSeconds,
            lyrics: Array.isArray(res.lyrics) ? res.lyrics : undefined,
          });
        } catch (err) {
          const msg = String(err || '当前曲目暂无可播音源');
          return {
            ok: false,
            status: msg.includes('尚未登录') || msg.includes('过期') ? 401 : 404,
            error: msg,
          };
        }
      }

      const { signal, release } = acquireChannelAbortSignal('resolve:huawei', {
        supersedePrevious: true,
      });
      try {
        const resp = await fetch(apiUrl('/api/huawei/resolve'), {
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
            error: errData.error || '当前曲目暂无可播音源',
          };
        }

        const res = await resp.json();
        return hydrateAndCacheResolvedStream('huawei', cacheKey, lyricKey, {
          ok: Boolean(res?.ok && res.streamUrl),
          status: 200,
          contentCode: res.contentCode,
          streamUrl: rewriteBridgeUrl(res.streamUrl),
          quality: mapQuality(res.quality),
          formatLabel: res.formatLabel,
          isPreview: Boolean(res.isPreview),
          resolvedBy: res.resolvedBy || 'huawei',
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

  async syncHuaweiLibrary(): Promise<SyncedHuaweiLibrary> {
    return dedupeInflightRequest('sync:huawei', async () => {
      let data: any = null;
      if (isTauriRuntime()) {
        data = await invoke<any>('sync_huawei_library');
      } else {
        const res = await fetch(apiUrl('/api/huawei/sync'), { method: 'POST' });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            res.status === 401
              ? json?.error || '华为会话已过期，请重新登录'
              : json?.error || '华为曲库同步失败'
          );
        }
        data = json;
      }

      if (!data?.ok) throw new Error(data?.error || 'Bridge sync failed');

      const tracks = mapRawTracks(data.tracks || []).map((t) => ({
        ...t,
        isFavorite: true,
      }));
      const playlists: PlaylistItem[] = (data.playlists || []).map(
        (p: any): PlaylistItem => {
          const hasIds = Array.isArray(p.trackIds) && p.trackIds.length > 0;
          return {
            id: p.id,
            kind: 'imported',
            source: 'huawei',
            name: p.name,
            description: p.description || '来自华为音乐账号云端歌单',
            coverUrl: p.coverUrl || tracks[0]?.coverUrl || INITIAL_TRACKS[0].coverUrl,
            trackCount: p.trackCount || p.trackIds?.length || 0,
            updatedAt: hasIds ? '刚刚同步' : '待加载',
            trackIds: hasIds ? p.trackIds : [],
          };
        }
      );

      return {
        snsUserId: data.snsUserID || data.snsUserId || '华为用户',
        tracks,
        playlists,
      };
    });
  },

  async setHuaweiFavorite(contentCode: string, favorite: boolean): Promise<void> {
    if (!contentCode || isTestMode()) return;
    if (isTauriRuntime()) {
      await invoke('set_favorite_track', {
        trackId: contentCode,
        isFavorite: favorite,
      }).catch(() => {});
      return;
    }
    await fetch(apiUrl('/api/huawei/favorite'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentCode, favorite }),
    }).catch(() => {});
  },
};
