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
  resolvedUrlLruCache,
} from './requestOrchestrator';
import { COLORS_LOCAL, mapQuality, mapRawTracks } from './trackMapper';
import {
  LocalScanResult,
  ResolvedStreamResult,
  SyncedWebdavLibrary,
  WebdavSessionStatus,
} from './types';

export const localWebdavGatewayMethods = {
  async scanLocalDirectory(folderPath?: string): Promise<LocalScanResult | null> {
    return dedupeInflightRequest(`scan:local:${folderPath || ''}`, async () => {
      try {
        if (isTauriRuntime()) {
          const target = folderPath?.trim() || '~/Music';
          const resolvedFolder = target === '~/Music' ? '' : target;
          const summary = await invoke<any>('scan_music_folder', {
            folderPath:
              resolvedFolder ||
              (await (async () => {
                const res = await fetch(apiUrl('/api/local/scan'), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ folderPath: target }),
                }).catch(() => null);
                if (res && res.ok) {
                  const d = await res.json();
                  return d.scannedDir || target;
                }
                return target;
              })()),
          });
          const tracks: CanonicalTrack[] = (summary?.imported_tracks || []).map(
            (item: any): CanonicalTrack => {
              const artists =
                Array.isArray(item.artists) && item.artists.length > 0
                  ? item.artists.map((a: any) =>
                      typeof a === 'string' ? a : a.name
                    )
                  : ['本地音乐人'];
              const streamUrl = apiUrl(
                `/api/local/stream?path=${encodeURIComponent(item.source_track_id)}`
              );
              return {
                id: `local_${item.source_track_id}`,
                title: item.title,
                artists,
                album: item.album?.title || '本地无损专辑',
                durationSeconds:
                  typeof item.duration_ms === 'number' && item.duration_ms > 0
                    ? Math.round(item.duration_ms / 1000)
                    : 220,
                coverUrl: item.cover_url || '',
                dominantColors: COLORS_LOCAL,
                isFavorite: false,
                audioUrl: streamUrl,
                bindings: [
                  {
                    source: 'local',
                    sourceTrackId: item.source_track_id,
                    access: 'full',
                    quality: mapQuality(item.quality || 'lossless'),
                    formatLabel:
                      item.quality === 'hires'
                        ? '本地 Hi-Res'
                        : item.quality === 'lossless'
                          ? '本地无损'
                          : '本地音频',
                    streamUrl,
                  },
                ],
                lyrics:
                  Array.isArray(item.lyrics) && item.lyrics.length > 0
                    ? item.lyrics
                    : [
                        {
                          timeMs: 0,
                          endMs: 12000,
                          text: `${item.title} — ${artists.join(' / ')}`,
                          translation: `本地音频文件 · ${item.source_track_id}`,
                        },
                      ],
              };
            }
          );
          return {
            ok: true,
            scannedDir: folderPath || '~/Music',
            tracks,
          };
        }

        const res = await fetch(apiUrl('/api/local/scan'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(folderPath ? { folderPath } : {}),
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (!data?.ok) return null;

        const tracks: CanonicalTrack[] = (data.tracks || []).map(
          (item: any): CanonicalTrack => {
            const artists: string[] =
              Array.isArray(item.artists) && item.artists.length > 0
                ? item.artists
                : ['本地音乐人'];
            const streamUrl = rewriteBridgeUrl(item.streamUrl);
            return {
              id: item.id,
              title: item.title,
              artists,
              album: item.album || '本地无损专辑',
              durationSeconds: item.durationSeconds || 240,
              coverUrl: item.coverUrl || '',
              dominantColors: COLORS_LOCAL,
              isFavorite: false,
              audioUrl: streamUrl,
              bindings: [
                {
                  source: 'local',
                  sourceTrackId: item.sourceTrackId,
                  access: 'full',
                  quality: mapQuality(item.quality || 'lossless'),
                  formatLabel: item.formatLabel || '本地 FLAC',
                  streamUrl,
                },
              ],
              lyrics:
                Array.isArray(item.lyrics) && item.lyrics.length > 0
                  ? item.lyrics
                  : [
                      {
                        timeMs: 0,
                        endMs: 12000,
                        text: `${item.title} — ${artists.join(' / ')}`,
                        translation: `本地音频文件 · ${item.sourceTrackId}`,
                      },
                    ],
            };
          }
        );

        return {
          ok: true,
          scannedDir: data.scannedDir || '~/Music',
          tracks,
        };
      } catch {
        return null;
      }
    });
  },

  async fetchLibrarySnapshot(): Promise<{
    tracks: CanonicalTrack[];
    playlists: PlaylistItem[];
  } | null> {
    return dedupeInflightRequest('library:snapshot', async () => {
      try {
        let data: any = null;
        if (isTauriRuntime()) {
          data = await invoke<any>('get_library_snapshot');
        } else {
          const res = await fetch(apiUrl('/api/library/snapshot'));
          if (res.ok) data = await res.json();
        }
        if (!data?.ok) return null;

        const tracks = mapRawTracks(data.tracks || []);
        const playlists: PlaylistItem[] = (data.playlists || []).map(
          (p: any): PlaylistItem => {
            const isLocalKind = p.kind === 'local';
            return {
              id: p.id,
              kind: isLocalKind ? 'local' : 'imported',
              source: isLocalKind
                ? undefined
                : p.source === 'webdav'
                  ? 'webdav'
                  : p.source === 'netease'
                    ? 'netease'
                    : p.source === 'local'
                      ? 'local'
                      : 'huawei',
              name: p.name,
              description: p.description || '本地持久化歌单',
              coverUrl:
                p.coverUrl || tracks[0]?.coverUrl || INITIAL_TRACKS[0].coverUrl,
              trackCount: p.trackCount ?? (p.trackIds?.length || 0),
              updatedAt: p.updatedAt || '本地数据库',
              trackIds: Array.isArray(p.trackIds) ? p.trackIds : [],
            };
          }
        );
        return { tracks, playlists };
      } catch {
        return null;
      }
    });
  },

  async saveLocalPlaylist(playlist: {
    id: string;
    name: string;
    description: string;
    trackIds: string[];
  }): Promise<void> {
    if (isTestMode()) return;
    try {
      if (isTauriRuntime()) {
        await invoke('save_local_playlist', { args: playlist });
        return;
      }
      await fetch(apiUrl('/api/library/playlist'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(playlist),
      });
    } catch {
      // ignore offline error
    }
  },

  async renameLocalPlaylist(
    id: string,
    name: string,
    description: string
  ): Promise<void> {
    if (isTestMode()) return;
    try {
      if (isTauriRuntime()) {
        await invoke('rename_local_playlist', { id, name, description });
        return;
      }
      await fetch(apiUrl('/api/library/playlist/rename'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, name, description }),
      });
    } catch {
      // ignore
    }
  },

  async deleteLocalPlaylist(id: string): Promise<void> {
    if (isTestMode()) return;
    try {
      if (isTauriRuntime()) {
        await invoke('delete_local_playlist', { id });
        return;
      }
      await fetch(apiUrl('/api/library/playlist/delete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    } catch {
      // ignore
    }
  },

  async fetchWebdavStatus(): Promise<WebdavSessionStatus | null> {
    return dedupeInflightRequest('status:webdav', async () => {
      if (isTauriRuntime()) {
        try {
          return await invoke<WebdavSessionStatus>('get_webdav_status');
        } catch {
          return null;
        }
      }
      const { signal, release } = acquireChannelAbortSignal('status:webdav', {
        supersedePrevious: false,
        timeoutMs: 8000,
      });
      try {
        const res = await fetch(apiUrl('/api/webdav/status'), { signal });
        if (res.ok) return await res.json();
      } catch {
        // ignore
      } finally {
        release();
      }
      return null;
    });
  },

  async syncWebdavLibrary(params: {
    endpoint: string;
    username?: string;
    password?: string;
  }): Promise<SyncedWebdavLibrary> {
    return dedupeInflightRequest(`sync:webdav:${params.endpoint}`, async () => {
      let data: any = null;
      if (isTauriRuntime()) {
        data = await invoke<any>('sync_webdav_library', { params });
      } else {
        const res = await fetch(apiUrl('/api/webdav/sync'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error || 'WebDAV 目录扫描同步失败');
        }
        data = json;
      }

      if (!data?.ok) {
        throw new Error(data?.error || 'WebDAV 目录扫描同步失败');
      }

      const tracks = mapRawTracks(data.tracks || []).map((t) => ({
        ...t,
        isFavorite: false,
      }));
      const playlists: PlaylistItem[] = (data.playlists || []).map(
        (p: any): PlaylistItem => ({
          id: p.id || 'pl_webdav_root',
          kind: 'imported',
          source: 'webdav',
          name: p.name || 'WebDAV · 云盘无损曲库',
          description: p.description || `来自 WebDAV (${data.endpoint}) 扫描曲库`,
          coverUrl: p.coverUrl || tracks[0]?.coverUrl || '',
          trackCount: p.trackCount || p.trackIds?.length || tracks.length,
          updatedAt: '刚刚同步 · WebDAV',
          trackIds: Array.isArray(p.trackIds)
            ? p.trackIds
            : tracks.map((t) => t.id),
        })
      );

      return {
        endpoint: data.endpoint,
        username: data.username || '匿名访问',
        tracks,
        playlists,
      };
    });
  },

  async resolveWebdavTrack(params: {
    contentCode: string;
    title: string;
    artist: string;
    quality: 'lossless' | 'hires' | 'standard';
  }): Promise<ResolvedStreamResult> {
    const cacheKey = `${params.contentCode || ''}|${params.title}`;
    const lyricKey = `webdav:${params.contentCode || params.title}`;

    if (!isTestMode()) {
      const cached = resolvedUrlLruCache.get(`webdav:${cacheKey}`);
      if (cached && cached.streamUrl) {
        return {
          ...cached,
          streamUrl: rewriteBridgeUrl(cached.streamUrl),
        };
      }
    }

    return dedupeInflightRequest(`resolve:webdav:${cacheKey}`, async () => {
      if (isTauriRuntime()) {
        try {
          const res = await invoke<any>('resolve_webdav_track', { params });
          return hydrateAndCacheResolvedStream('webdav', cacheKey, lyricKey, {
            ok: Boolean(res?.ok && res.streamUrl),
            status: 200,
            contentCode: res.contentCode,
            streamUrl: rewriteBridgeUrl(res.streamUrl),
            quality: mapQuality(res.quality),
            formatLabel: res.formatLabel || 'WebDAV FLAC',
            isPreview: false,
            resolvedBy: 'webdav',
            durationSeconds: res.durationSeconds,
            lyrics: Array.isArray(res.lyrics) ? res.lyrics : undefined,
          });
        } catch (err) {
          return {
            ok: false,
            status: 404,
            error: String(err || '当前 WebDAV 音频流无法连接'),
          };
        }
      }

      const { signal, release } = acquireChannelAbortSignal('resolve:webdav', {
        supersedePrevious: true,
      });
      try {
        const resp = await fetch(apiUrl('/api/webdav/resolve'), {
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
            error: errData.error || '当前 WebDAV 音频流无法连接',
          };
        }
        const res = await resp.json();
        return hydrateAndCacheResolvedStream('webdav', cacheKey, lyricKey, {
          ok: Boolean(res?.ok && res.streamUrl),
          status: 200,
          contentCode: res.contentCode,
          streamUrl: rewriteBridgeUrl(res.streamUrl),
          quality: mapQuality(res.quality),
          formatLabel: res.formatLabel || 'WebDAV FLAC',
          isPreview: false,
          resolvedBy: 'webdav',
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

  async logoutWebdavSession(): Promise<void> {
    resolvedUrlLruCache.clear();
    if (isTauriRuntime()) {
      await invoke('logout_webdav_session').catch(() => {});
      return;
    }
    await fetch(apiUrl('/api/webdav/logout'), { method: 'POST' }).catch(() => {});
  },
};
