import { StoreApi } from 'zustand';
import {
  AudioQuality,
  CanonicalTrack,
  FallbackResolutionInfo,
  LyricLine,
  SourceBinding,
  SourceId,
} from '../../types/music';
import {
  musicGateway,
  ResolvedStreamResult,
  rewriteBridgeUrl,
} from '../../services/musicGateway';
import { savePersistedUiPrefs } from '../storage';
import { resolvedStreamCache } from '../streamCache';
import {
  findAuthorizedFallbackInLibrary,
  getTrackByIdO1,
  updateTrackInListO1,
} from '../trackIndex';
import { PlayerState } from './types';

export const SOURCE_LABELS: Record<SourceId, string> = {
  local: '本地母带曲库',
  webdav: 'WebDAV 私有云',
  huawei: '华为音乐 VIP',
  netease: '网易云音乐',
};

let resolveSeq = 0;

function hasWordLevelLyrics(lyrics?: readonly LyricLine[]): boolean {
  if (!lyrics || lyrics.length === 0) return false;
  return lyrics.some((l) => Array.isArray(l.words) && l.words.length > 0);
}

export function selectBestMergedLyrics(
  primary?: LyricLine[],
  secondary?: LyricLine[],
  existing?: LyricLine[]
): LyricLine[] {
  if (hasWordLevelLyrics(primary)) return primary!;
  if (hasWordLevelLyrics(secondary)) return secondary!;
  if (primary && primary.length > 1) return primary;
  if (secondary && secondary.length > 1) return secondary;
  if (existing && existing.length > 1) return existing;
  if (primary && primary.length > 0) return primary;
  if (secondary && secondary.length > 0) return secondary;
  return existing || [];
}

export function upsertBindingForSource(
  bindings: readonly SourceBinding[],
  source: SourceId,
  patch: Partial<SourceBinding> & { sourceTrackId: string }
): SourceBinding[] {
  const hasExisting = bindings.some((b) => b.source === source);
  if (hasExisting) {
    return bindings.map((b) =>
      b.source === source
        ? {
            ...b,
            ...patch,
            source,
            sourceTrackId: patch.sourceTrackId || b.sourceTrackId,
          }
        : b
    );
  }
  return [
    ...bindings,
    {
      source,
      sourceTrackId: patch.sourceTrackId,
      access: patch.access || 'full',
      quality: patch.quality || 'lossless',
      formatLabel: patch.formatLabel || '无损 FLAC',
      streamUrl: patch.streamUrl,
      isVip: patch.isVip,
      isTrial: patch.isTrial,
    },
  ];
}

export function createResolveTrackStreamAction(
  set: StoreApi<PlayerState>['setState'],
  get: StoreApi<PlayerState>['getState']
) {
  const applyResolvedStreamToState = (params: {
    track: CanonicalTrack;
    resolvedSource: SourceId;
    streamUrl: string;
    res: ResolvedStreamResult;
    mergedLyrics?: LyricLine[];
    fallbackInfo?: FallbackResolutionInfo | null;
    autoPlay: boolean;
  }) => {
    const {
      track,
      resolvedSource,
      streamUrl,
      res,
      mergedLyrics,
      fallbackInfo,
      autoPlay,
    } = params;

    const rewrittenUrl = rewriteBridgeUrl(streamUrl) || streamUrl;
    const effectiveQuality: AudioQuality = res.quality || 'lossless';

    resolvedStreamCache.set(`${track.id}:${resolvedSource}`, {
      url: rewrittenUrl,
      durationSeconds: res.durationSeconds,
      lyrics: mergedLyrics || res.lyrics,
      contentCode: res.contentCode,
      isPreview: res.isPreview,
      quality: effectiveQuality,
      formatLabel: res.formatLabel,
      ts: Date.now(),
    });

    set((state) => {
      const latest =
        getTrackByIdO1(state.tracks, track.id) ||
        (state.currentTrack.id === track.id ? state.currentTrack : track);

      const finalLyrics = selectBestMergedLyrics(
        mergedLyrics,
        res.lyrics,
        latest.lyrics
      );

      const updatedTrack: CanonicalTrack = {
        ...latest,
        audioUrl: rewrittenUrl,
        durationSeconds: res.durationSeconds || latest.durationSeconds,
        lyrics: finalLyrics,
        bindings: upsertBindingForSource(latest.bindings, resolvedSource, {
          sourceTrackId:
            res.contentCode ||
            latest.bindings.find((b) => b.source === resolvedSource)
              ?.sourceTrackId ||
            latest.id,
          access: res.isPreview ? 'preview' : 'full',
          quality: effectiveQuality,
          formatLabel:
            res.formatLabel ||
            latest.bindings.find((b) => b.source === resolvedSource)
              ?.formatLabel ||
            '无损 FLAC',
          streamUrl: rewrittenUrl,
        }),
      };

      const isCurrent = state.currentTrack.id === track.id;

      if (state.rememberPlaybackProgress && isCurrent) {
        savePersistedUiPrefs({
          lastTrackSnapshot: updatedTrack,
          lastPlaybackSource: resolvedSource,
        });
      }

      return {
        isResolvingAudio: false,
        isPlaying: autoPlay ? true : state.isPlaying,
        activeSourceForPlayback: isCurrent
          ? resolvedSource
          : state.activeSourceForPlayback,
        activeFallback:
          isCurrent && fallbackInfo !== undefined
            ? fallbackInfo
            : state.activeFallback,
        currentTrack: isCurrent ? updatedTrack : state.currentTrack,
        tracks: updateTrackInListO1(state.tracks, track.id, () => updatedTrack),
        playQueue: state.playQueue.some((t) => t.id === track.id)
          ? state.playQueue.map((t) => (t.id === track.id ? updatedTrack : t))
          : state.playQueue,
      };
    });
  };

  return async (
    track: CanonicalTrack,
    source?: SourceId,
    autoPlay = true
  ): Promise<void> => {
    const seq = ++resolveSeq;
    const activeSrc = source || get().activeSourceForPlayback;
    const binding =
      track.bindings.find((b) => b.source === activeSrc) || track.bindings[0];

    // 1. Direct Local Master Audio Stream Path
    if (
      activeSrc === 'local' ||
      binding?.source === 'local' ||
      binding?.streamUrl?.includes('/api/local/stream')
    ) {
      const localBinding =
        track.bindings.find((b) => b.source === 'local') || binding;
      const rewritten = rewriteBridgeUrl(localBinding?.streamUrl);
      if (rewritten) {
        set((state) => {
          const latest =
            getTrackByIdO1(state.tracks, track.id) ||
            (state.currentTrack.id === track.id ? state.currentTrack : track);
          const updatedTrack: CanonicalTrack = {
            ...latest,
            audioUrl: rewritten,
          };
          return {
            isResolvingAudio: false,
            currentTrack:
              state.currentTrack.id === track.id
                ? updatedTrack
                : state.currentTrack,
            tracks: updateTrackInListO1(
              state.tracks,
              track.id,
              () => updatedTrack
            ),
            isPlaying: autoPlay ? true : state.isPlaying,
          };
        });
      } else {
        set((state) => ({
          isResolvingAudio: false,
          isPlaying: autoPlay ? false : state.isPlaying,
        }));
        if (autoPlay) {
          get().pushToast(
            `《${track.title}》本地文件流不可用`,
            '请重新扫描本地音乐文件夹以刷新路径',
            'warning'
          );
        }
      }
      return;
    }

    const useWebdav =
      activeSrc === 'webdav' ||
      (binding?.source === 'webdav' &&
        !track.bindings.some((b) => b.source === 'huawei'));
    const useNetease =
      !useWebdav &&
      (activeSrc === 'netease' ||
        (binding?.source === 'netease' &&
          !track.bindings.some((b) => b.source === 'huawei')));

    const targetBinding = useWebdav
      ? track.bindings.find((b) => b.source === 'webdav') || binding
      : useNetease
        ? track.bindings.find((b) => b.source === 'netease') || binding
        : track.bindings.find((b) => b.source === 'huawei') || binding;
    const targetSource: SourceId = useWebdav
      ? 'webdav'
      : useNetease
        ? 'netease'
        : 'huawei';
    const contentCode = targetBinding?.sourceTrackId || '';

    set({ isResolvingAudio: true });
    try {
      const qualityPref = get().qualityPreference;
      const artistStr = track.artists.join(' ');

      const res = useWebdav
        ? await musicGateway.resolveWebdavTrack({
            contentCode,
            title: track.title,
            artist: artistStr,
            quality: qualityPref,
          })
        : useNetease
          ? await musicGateway.resolveNeteaseTrack({
              contentCode,
              title: track.title,
              artist: artistStr,
              quality: qualityPref,
            })
          : await musicGateway.resolveTrackStream({
              contentCode,
              title: track.title,
              artist: artistStr,
              quality: qualityPref,
            });

      if (seq !== resolveSeq) return;

      // 2. Policy-Compliant NetEase Guest Smart Cross-Source Fallback Orchestration
      if (useNetease) {
        const resolvedViaBridgeHuawei = Boolean(
          res.ok &&
            res.streamUrl &&
            (res.resolvedBy?.startsWith('huawei') ||
              res.formatLabel?.includes('华为'))
        );

        if (resolvedViaBridgeHuawei && res.streamUrl) {
          const fallbackInfo: FallbackResolutionInfo = {
            trackId: track.id,
            fromSource: 'netease',
            toSource: 'huawei',
            reason: 'vip_restricted',
            formatLabel: res.formatLabel || '华为音乐 VIP 无损 FLAC',
            quality: res.quality || 'lossless',
            resolvedAt: Date.now(),
          };
          applyResolvedStreamToState({
            track,
            resolvedSource: 'huawei',
            streamUrl: res.streamUrl,
            res,
            fallbackInfo,
            autoPlay,
          });
          if (autoPlay && !res.isPreview) {
            get().pushToast(
              '智能音源授权回退 (Smart Fallback)',
              `网易云受限曲目《${track.title}》已自动切换至 [${SOURCE_LABELS.huawei}] (${fallbackInfo.formatLabel})`,
              'success'
            );
          }
          return;
        }

        if (!res.ok || !res.streamUrl || res.isPreview) {
          const ncmLyrics = res.lyrics;
          const fallbackReason: FallbackResolutionInfo['reason'] = res.isPreview
            ? 'trial_preview'
            : targetBinding?.isVip
              ? 'vip_restricted'
              : 'stream_unavailable';

          const libMatch = findAuthorizedFallbackInLibrary(
            get().tracks,
            track,
            get().fallbackPriority
          );

          if (libMatch) {
            const fbSource = libMatch.binding.source;
            if (fbSource === 'local' && libMatch.binding.streamUrl) {
              const localUrl = rewriteBridgeUrl(libMatch.binding.streamUrl);
              if (localUrl) {
                const fallbackInfo: FallbackResolutionInfo = {
                  trackId: track.id,
                  fromSource: 'netease',
                  toSource: 'local',
                  reason: fallbackReason,
                  formatLabel: libMatch.binding.formatLabel || '本地无损 FLAC',
                  quality: libMatch.binding.quality,
                  matchScore: libMatch.score,
                  resolvedAt: Date.now(),
                };
                applyResolvedStreamToState({
                  track,
                  resolvedSource: 'local',
                  streamUrl: localUrl,
                  res: {
                    ok: true,
                    status: 200,
                    contentCode: libMatch.binding.sourceTrackId,
                    streamUrl: localUrl,
                    quality: libMatch.binding.quality,
                    formatLabel: libMatch.binding.formatLabel,
                    isPreview: false,
                    durationSeconds: libMatch.track.durationSeconds,
                  },
                  mergedLyrics: selectBestMergedLyrics(
                    ncmLyrics,
                    libMatch.track.lyrics,
                    track.lyrics
                  ),
                  fallbackInfo,
                  autoPlay,
                });
                if (autoPlay) {
                  get().pushToast(
                    '智能音源授权回退 (Smart Fallback)',
                    `网易云受限曲目已自动匹配 [${SOURCE_LABELS.local}] (${fallbackInfo.formatLabel})`,
                    'success'
                  );
                }
                return;
              }
            } else if (fbSource === 'webdav') {
              const davRes = await musicGateway.resolveWebdavTrack({
                contentCode: libMatch.binding.sourceTrackId,
                title: libMatch.track.title,
                artist: libMatch.track.artists.join(' '),
                quality: qualityPref,
              });
              if (seq !== resolveSeq) return;
              if (davRes.ok && davRes.streamUrl) {
                const fallbackInfo: FallbackResolutionInfo = {
                  trackId: track.id,
                  fromSource: 'netease',
                  toSource: 'webdav',
                  reason: fallbackReason,
                  formatLabel: davRes.formatLabel || 'WebDAV 无损 FLAC',
                  quality: davRes.quality || 'lossless',
                  matchScore: libMatch.score,
                  resolvedAt: Date.now(),
                };
                applyResolvedStreamToState({
                  track,
                  resolvedSource: 'webdav',
                  streamUrl: davRes.streamUrl,
                  res: davRes,
                  mergedLyrics: selectBestMergedLyrics(
                    davRes.lyrics,
                    ncmLyrics,
                    track.lyrics
                  ),
                  fallbackInfo,
                  autoPlay,
                });
                if (autoPlay) {
                  get().pushToast(
                    '智能音源授权回退 (Smart Fallback)',
                    `网易云受限曲目已自动匹配 [${SOURCE_LABELS.webdav}] (${fallbackInfo.formatLabel})`,
                    'success'
                  );
                }
                return;
              }
            }
          }

          const hwCandidateCode =
            track.bindings.find((b) => b.source === 'huawei')?.sourceTrackId ||
            (libMatch?.binding.source === 'huawei'
              ? libMatch.binding.sourceTrackId
              : '');
          const hwRes = await musicGateway.resolveTrackStream({
            contentCode: hwCandidateCode,
            title: track.title,
            artist: artistStr,
            quality: qualityPref,
          });

          if (seq !== resolveSeq) return;

          if (hwRes.ok && hwRes.streamUrl && !hwRes.isPreview) {
            const fallbackInfo: FallbackResolutionInfo = {
              trackId: track.id,
              fromSource: 'netease',
              toSource: 'huawei',
              reason: fallbackReason,
              formatLabel: hwRes.formatLabel || '华为音乐 VIP 无损 FLAC',
              quality: hwRes.quality || 'lossless',
              matchScore: libMatch?.score,
              resolvedAt: Date.now(),
            };
            applyResolvedStreamToState({
              track,
              resolvedSource: 'huawei',
              streamUrl: hwRes.streamUrl,
              res: hwRes,
              mergedLyrics: selectBestMergedLyrics(
                hwRes.lyrics,
                ncmLyrics,
                track.lyrics
              ),
              fallbackInfo,
              autoPlay,
            });
            if (autoPlay) {
              get().pushToast(
                '智能音源授权回退 (Smart Fallback)',
                `网易云受限曲目《${track.title}》已自动切换至 [${SOURCE_LABELS.huawei}] (${fallbackInfo.formatLabel})`,
                'success'
              );
            }
            return;
          }

          if (res.ok && res.streamUrl && res.isPreview) {
            applyResolvedStreamToState({
              track,
              resolvedSource: 'netease',
              streamUrl: res.streamUrl,
              res,
              fallbackInfo: null,
              autoPlay,
            });
            if (autoPlay) {
              get().pushToast(
                '正在播放网易云官方试听片段',
                '连接华为音乐 VIP、WebDAV 云盘或导入本地母带后可自动回退完整无损音源',
                'warning'
              );
            }
            return;
          }
        }
      }

      if (!res.ok || !res.streamUrl) {
        set((state) => ({
          isResolvingAudio: false,
          isPlaying: autoPlay ? false : state.isPlaying,
        }));
        if (res.status === 401) {
          get().pushToast(
            '请先连接华为音乐账号',
            '需要有效的华为音乐会话以解析真实无损音频流',
            'warning'
          );
        } else if (autoPlay && res.error && res.status !== 499) {
          get().pushToast(`《${track.title}》流解析失败`, res.error, 'warning');
        }
        return;
      }

      applyResolvedStreamToState({
        track,
        resolvedSource: targetSource,
        streamUrl: res.streamUrl,
        res,
        autoPlay,
      });
    } catch {
      if (seq !== resolveSeq) return;
      set((state) => ({
        isResolvingAudio: false,
        isPlaying: autoPlay ? false : state.isPlaying,
      }));
    }
  };
}
