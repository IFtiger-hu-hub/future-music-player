import {
  AudioAccess,
  AudioQuality,
  CanonicalTrack,
  SourceBinding,
  SourceId,
} from '../../types/music';
import { apiUrl, rewriteBridgeUrl } from './bridgeRuntime';
import { lyricLruCache } from './requestOrchestrator';

export const DEFAULT_HUAWEI_COVER =
  'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_cover_100_1/93/v3/xM5ysS7yTcGMEt_KCRzMag/59b7193a-9f7e-4950-a6c5-ff658092a18c.jpg/music_cover_300x300.webp';

export const COLORS_LOCAL: [string, string, string] = ['#065F46', '#18181B', '#09090B'];
export const COLORS_WEBDAV: [string, string, string] = ['#0369A1', '#0F172A', '#020617'];
export const COLORS_NETEASE: [string, string, string] = ['#7F1D1D', '#18181B', '#09090B'];
export const COLORS_HUAWEI: [string, string, string] = ['#4C1D24', '#18181B', '#09090B'];

export function mapQuality(raw?: string): AudioQuality {
  if (raw === 'hires') return 'hires';
  if (raw === 'lossless') return 'lossless';
  return 'standard';
}

export function mapRawTracks(rawTracks: any[]): CanonicalTrack[] {
  return (rawTracks || []).map((t: any): CanonicalTrack => {
    const isLocal = t.source === 'local' || String(t.id || '').startsWith('local_');
    const isWebdav =
      t.source === 'webdav' || String(t.id || '').startsWith('webdav_');
    const isNetease =
      t.source === 'netease' || String(t.id || '').startsWith('ncm_');
    const source: SourceId = isLocal
      ? 'local'
      : isWebdav
        ? 'webdav'
        : isNetease
          ? 'netease'
          : 'huawei';

    const artists: string[] =
      Array.isArray(t.artists) && t.artists.length > 0 ? t.artists : ['未知艺人'];

    const rawCover = typeof t.coverUrl === 'string' ? t.coverUrl.trim() : '';
    const coverUrl =
      rawCover || (isLocal || isWebdav ? '' : DEFAULT_HUAWEI_COVER);

    const streamUrl =
      isLocal && !t.streamUrl && t.sourceTrackId
        ? apiUrl(`/api/local/stream?path=${encodeURIComponent(t.sourceTrackId)}`)
        : rewriteBridgeUrl(t.streamUrl || undefined);

    const isNeteaseVip = Boolean(
      isNetease && (t.isVip || t.fee === 1 || t.fee === 4)
    );
    const isNeteaseTrial = Boolean(
      isNetease && (t.isTrial || t.isPreview || t.freeTrialInfo)
    );
    const isNeteaseRestricted = isNeteaseVip || isNeteaseTrial;

    const bindings: SourceBinding[] =
      Array.isArray(t.bindings) && t.bindings.length > 0
        ? t.bindings.map((b: any): SourceBinding => {
            const bSource: SourceId = b.source || source;
            const bRestricted =
              bSource === 'netease' &&
              Boolean(
                b.access === 'preview' ||
                  b.isVip ||
                  b.isTrial ||
                  isNeteaseRestricted
              );
            const access: AudioAccess =
              b.access || (bRestricted ? 'preview' : 'full');
            return {
              source: bSource,
              sourceTrackId: b.sourceTrackId || t.sourceTrackId || t.id,
              access,
              quality: mapQuality(b.quality),
              formatLabel:
                b.formatLabel ||
                (bRestricted ? '网易云受限 · 智能音源回退' : 'SQ 无损'),
              streamUrl: b.streamUrl
                ? rewriteBridgeUrl(b.streamUrl)
                : bSource === 'local' && b.sourceTrackId
                  ? apiUrl(
                      `/api/local/stream?path=${encodeURIComponent(b.sourceTrackId)}`
                    )
                  : undefined,
              isVip:
                bSource === 'netease'
                  ? Boolean(b.isVip ?? isNeteaseVip)
                  : undefined,
              isTrial:
                bSource === 'netease'
                  ? Boolean(b.isTrial ?? isNeteaseTrial)
                  : undefined,
            };
          })
        : [
            {
              source,
              sourceTrackId: t.sourceTrackId || t.id,
              access: isNeteaseRestricted ? 'preview' : 'full',
              quality:
                isLocal || isWebdav
                  ? mapQuality(t.quality || 'lossless')
                  : isNetease
                    ? 'standard'
                    : 'lossless',
              formatLabel: isLocal
                ? t.formatLabel || '本地 FLAC'
                : isWebdav
                  ? t.formatLabel || 'WebDAV FLAC'
                  : isNetease
                    ? isNeteaseRestricted
                      ? '网易云 VIP · 智能音源回退'
                      : t.formatLabel || '网易云 320k'
                    : '无损 FLAC',
              streamUrl: isNeteaseRestricted ? undefined : streamUrl,
              isVip: isNetease ? isNeteaseVip : undefined,
              isTrial: isNetease ? isNeteaseTrial : undefined,
            },
          ];

    const cachedLyrics = lyricLruCache.peek(
      `${source}:${t.sourceTrackId || t.id}`
    );

    return {
      id: t.id,
      title: t.title,
      artists,
      album:
        t.album ||
        (isLocal
          ? '本地无损专辑'
          : isWebdav
            ? 'WebDAV 云盘无损'
            : isNetease
              ? '网易云音乐'
              : '华为音乐'),
      durationSeconds:
        typeof t.durationSeconds === 'number' && t.durationSeconds > 0
          ? t.durationSeconds
          : 225,
      coverUrl,
      dominantColors: isLocal
        ? COLORS_LOCAL
        : isWebdav
          ? COLORS_WEBDAV
          : isNetease
            ? COLORS_NETEASE
            : COLORS_HUAWEI,
      isFavorite: t.isFavorite !== undefined ? Boolean(t.isFavorite) : false,
      audioUrl: isNeteaseRestricted ? undefined : streamUrl,
      bindings,
      lyrics:
        cachedLyrics && cachedLyrics.length > 0
          ? cachedLyrics
          : Array.isArray(t.lyrics) && t.lyrics.length > 0
            ? t.lyrics
            : [
                {
                  timeMs: 0,
                  endMs: 12000,
                  text: `${t.title} — ${artists.join(' / ')}`,
                  translation: isLocal
                    ? `本地音频文件 · ${t.sourceTrackId || ''}`
                    : isWebdav
                      ? `WebDAV 私有云音源 · ${t.sourceTrackId || ''}`
                      : isNetease
                        ? '正在加载网易云双语 / 逐字歌词...'
                        : '正在加载华为音乐逐字 HMRC / LRC 歌词...',
                },
              ],
    };
  });
}
