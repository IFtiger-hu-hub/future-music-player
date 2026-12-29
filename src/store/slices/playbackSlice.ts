import {
  CanonicalTrack,
  FallbackResolutionInfo,
  PlayMode,
  SourceId,
} from '../../types/music';
import { INITIAL_TRACKS } from '../../data/mockMusicData';
import { rewriteBridgeUrl } from '../../services/musicGateway';
import { dispatchAudioSeek } from '../../services/audioEngine';
import {
  initialRememberPlayback,
  initialRestoredTrack,
  initialUiPrefs,
  savePersistedUiPrefs,
} from '../storage';
import { emitPlaybackClock, resolvedStreamCache } from '../streamCache';
import {
  findAuthorizedFallbackInLibrary,
  getTrackByIdO1,
  mergeTrackBindings,
  resolveTracksByIdsO1,
  updateTrackInListO1,
} from '../trackIndex';
import {
  createResolveTrackStreamAction,
  SOURCE_LABELS,
} from './streamResolver';
import { PlaybackSlice, PlayerSliceCreator } from './types';

let lastPlaybackPersistWallMs = 0;

const initialCurrentTimeMs = initialRememberPlayback
  ? Math.max(0, initialUiPrefs.lastPlaybackTimeMs ?? 0)
  : 0;
emitPlaybackClock(initialCurrentTimeMs);

export const createPlaybackSlice: PlayerSliceCreator<PlaybackSlice> = (
  set,
  get
) => ({
  currentTrack: initialRestoredTrack ?? INITIAL_TRACKS[0],
  activeSourceForPlayback: initialUiPrefs.lastPlaybackSource ?? 'huawei',
  activeFallback: null,
  isPlaying: false,
  currentTimeMs: initialCurrentTimeMs,
  volume: initialUiPrefs.volume ?? 82,
  qualityPreference: 'lossless',
  rememberPlaybackProgress: initialRememberPlayback,
  lastSwitchDirection: 'next',
  playMode: initialUiPrefs.playMode ?? 'sequential',
  playQueue: [],
  pendingResumeMs: null,
  playbackContextTrackIds: null,

  setRememberPlaybackProgress: (enabled) => {
    const { currentTrack, activeSourceForPlayback, currentTimeMs } = get();
    if (enabled) {
      savePersistedUiPrefs({
        rememberPlaybackProgress: true,
        lastTrackSnapshot: currentTrack,
        lastPlaybackSource: activeSourceForPlayback,
        lastPlaybackTimeMs: currentTimeMs,
      });
    } else {
      savePersistedUiPrefs({
        rememberPlaybackProgress: false,
        lastTrackSnapshot: undefined,
        lastPlaybackTimeMs: 0,
      });
    }
    set({ rememberPlaybackProgress: enabled });
    get().pushToast(
      enabled ? '已开启退出断点续播记录' : '已关闭退出断点续播记录',
      enabled
        ? '退出或重启后将自动恢复上次播放的曲目、音源与精确时间轴位置'
        : '下次启动将不再恢复上次播放进度',
      enabled ? 'success' : 'default'
    );
  },

  setVolume: (vol) => {
    const clamped = Math.max(0, Math.min(100, vol));
    if (get().volume === clamped) return;
    savePersistedUiPrefs({ volume: clamped });
    set({ volume: clamped });
  },

  resolveTrackStream: createResolveTrackStreamAction(set, get),

  consumePendingResumeMs: () => {
    const val = get().pendingResumeMs;
    if (val !== null) {
      set({ pendingResumeMs: null });
    }
    return val;
  },

  setPendingResumeMs: (ms) => set({ pendingResumeMs: ms }),

  playTrack: (track, preferredSource) => {
    const { fallbackPriority, tracks: libraryTracks } = get();

    let candidateBindings = track.bindings;
    let matchedScore: number | undefined;
    const hasAnyFullNonNetease = candidateBindings.some(
      (b) => b.access === 'full' && b.source !== 'netease'
    );
    const hasRestrictedNetease = candidateBindings.some(
      (b) =>
        b.source === 'netease' &&
        (b.access === 'preview' || b.isVip || b.isTrial)
    );

    if (hasRestrictedNetease && !hasAnyFullNonNetease) {
      const libMatch = findAuthorizedFallbackInLibrary(
        libraryTracks,
        track,
        fallbackPriority
      );
      if (libMatch) {
        candidateBindings = mergeTrackBindings(candidateBindings, [
          libMatch.binding,
        ]);
        matchedScore = libMatch.score;
      }
    }

    const fullBindings = candidateBindings.filter((b) => b.access === 'full');
    fullBindings.sort(
      (a, b) =>
        fallbackPriority.indexOf(a.source) - fallbackPriority.indexOf(b.source)
    );

    let chosenSource: SourceId =
      preferredSource ||
      fullBindings[0]?.source ||
      candidateBindings[0]?.source ||
      'huawei';
    let nextFallback: FallbackResolutionInfo | null = null;

    if (preferredSource) {
      const target = candidateBindings.find(
        (b) => b.source === preferredSource
      );
      if (target && target.access === 'preview' && fullBindings.length > 0) {
        const winner = fullBindings[0];
        chosenSource = winner.source;
        nextFallback = {
          trackId: track.id,
          fromSource: preferredSource,
          toSource: chosenSource,
          reason: target.isVip ? 'vip_restricted' : 'trial_preview',
          formatLabel: winner.formatLabel,
          quality: winner.quality,
          matchScore: matchedScore,
          resolvedAt: Date.now(),
        };
        get().pushToast(
          '智能音源无感接力 (Smart Fallback)',
          `${SOURCE_LABELS[preferredSource]} 当前为受限/试听片段，已自动切换至 [${SOURCE_LABELS[chosenSource]}] 完整无损音源`,
          'success'
        );
      }
    } else {
      const primaryOrigin = track.bindings[0];
      if (
        primaryOrigin &&
        primaryOrigin.source === 'netease' &&
        (primaryOrigin.access === 'preview' ||
          primaryOrigin.isVip ||
          primaryOrigin.isTrial) &&
        fullBindings.length > 0 &&
        fullBindings[0].source !== 'netease'
      ) {
        const winner = fullBindings[0];
        chosenSource = winner.source;
        nextFallback = {
          trackId: track.id,
          fromSource: 'netease',
          toSource: chosenSource,
          reason: primaryOrigin.isVip ? 'vip_restricted' : 'trial_preview',
          formatLabel: winner.formatLabel,
          quality: winner.quality,
          matchScore: matchedScore,
          resolvedAt: Date.now(),
        };
        get().pushToast(
          '智能音源授权回退 (Smart Fallback)',
          `网易云受限曲目已自动切换至 [${SOURCE_LABELS[chosenSource]}] (${winner.formatLabel})`,
          'success'
        );
      }
    }

    const cached = resolvedStreamCache.get(`${track.id}:${chosenSource}`);
    const freshCachedUrl = cached ? rewriteBridgeUrl(cached.url) : undefined;
    const directBridgeUrl =
      chosenSource === 'local' || chosenSource === 'webdav'
        ? rewriteBridgeUrl(
            candidateBindings.find((b) => b.source === chosenSource)
              ?.streamUrl ||
              (track.audioUrl?.includes('/api/local/stream') ||
              track.audioUrl?.includes('/api/webdav/stream')
                ? track.audioUrl
                : undefined)
          )
        : undefined;
    const immediateAudioUrl = directBridgeUrl || freshCachedUrl;

    const preparedTrack: CanonicalTrack = {
      ...track,
      bindings: candidateBindings,
      audioUrl: immediateAudioUrl,
      lyrics:
        cached?.lyrics && cached.lyrics.length > 0
          ? cached.lyrics
          : track.lyrics,
    };

    const prevHistory = get().historyTrackIds.filter((id) => id !== track.id);
    const nextHistory = [track.id, ...prevHistory].slice(0, 30);
    if (get().rememberPlaybackProgress) {
      savePersistedUiPrefs({
        historyTrackIds: nextHistory,
        lastTrackSnapshot: preparedTrack,
        lastPlaybackSource: chosenSource,
        lastPlaybackTimeMs: 0,
      });
    } else {
      savePersistedUiPrefs({ historyTrackIds: nextHistory });
    }

    emitPlaybackClock(0);
    set({
      currentTrack: preparedTrack,
      activeSourceForPlayback: chosenSource,
      activeFallback: nextFallback,
      isPlaying: true,
      currentTimeMs: 0,
      pendingResumeMs: null,
      historyTrackIds: nextHistory,
    });

    void get().resolveTrackStream(preparedTrack, chosenSource, true);
  },

  playTrackList: (list, startIndex = 0, shuffle = false) => {
    if (list.length === 0) return;
    const contextIds = list.map((t) => t.id);
    if (shuffle) {
      savePersistedUiPrefs({ playMode: 'shuffle' });
      set({ playbackContextTrackIds: contextIds, playMode: 'shuffle' });
      const randIdx = Math.floor(Math.random() * list.length);
      get().playTrack(list[randIdx]);
      return;
    }
    set({ playbackContextTrackIds: contextIds });
    const clampedIdx = Math.max(0, Math.min(list.length - 1, startIndex));
    get().playTrack(list[clampedIdx]);
  },

  playFromQueue: (trackId) => {
    const { playQueue, tracks } = get();
    const queued = playQueue.find((t) => t.id === trackId);
    if (!queued) return;
    const freshTrack = getTrackByIdO1(tracks, trackId) || queued;
    set({
      lastSwitchDirection: 'next',
      playQueue: playQueue.filter((t) => t.id !== trackId),
    });
    get().playTrack(freshTrack);
  },

  togglePlay: () => {
    const {
      isPlaying,
      currentTrack,
      activeSourceForPlayback,
      currentTimeMs,
      rememberPlaybackProgress,
    } = get();
    const nextPlaying = !isPlaying;
    if (rememberPlaybackProgress) {
      savePersistedUiPrefs({
        lastTrackSnapshot: currentTrack,
        lastPlaybackSource: activeSourceForPlayback,
        lastPlaybackTimeMs: currentTimeMs,
      });
    }
    set({ isPlaying: nextPlaying });
    if (nextPlaying && !currentTrack.audioUrl) {
      void get().resolveTrackStream(
        currentTrack,
        activeSourceForPlayback,
        true
      );
    }
  },

  nextTrack: () => {
    const {
      tracks,
      currentTrack,
      playMode,
      playQueue,
      playbackContextTrackIds,
    } = get();
    if (playQueue.length > 0) {
      const nextQueued = playQueue[0];
      const freshNext = getTrackByIdO1(tracks, nextQueued.id) || nextQueued;
      set({
        lastSwitchDirection: 'next',
        playQueue: playQueue.slice(1),
      });
      get().playTrack(freshNext);
      return;
    }

    if (tracks.length === 0) return;
    let list = tracks;
    if (playbackContextTrackIds && playbackContextTrackIds.length > 0) {
      const ctxTracks = resolveTracksByIdsO1(tracks, playbackContextTrackIds);
      if (ctxTracks.length > 0) {
        list = ctxTracks;
      }
    }

    set({ lastSwitchDirection: 'next' });

    if (playMode === 'shuffle' && list.length > 1) {
      let randIdx = Math.floor(Math.random() * (list.length - 1));
      const currIdx = list.findIndex((t) => t.id === currentTrack.id);
      if (randIdx >= currIdx && currIdx !== -1) {
        randIdx += 1;
      }
      get().playTrack(list[randIdx % list.length]);
      return;
    }

    const idx = list.findIndex((t) => t.id === currentTrack.id);
    const next = list[idx < 0 ? 0 : (idx + 1) % list.length];
    get().playTrack(next);
  },

  prevTrack: () => {
    const {
      tracks,
      currentTrack,
      playMode,
      historyTrackIds,
      playbackContextTrackIds,
    } = get();
    if (tracks.length === 0) return;
    let list = tracks;
    if (playbackContextTrackIds && playbackContextTrackIds.length > 0) {
      const ctxTracks = resolveTracksByIdsO1(tracks, playbackContextTrackIds);
      if (ctxTracks.length > 0) {
        list = ctxTracks;
      }
    }

    set({ lastSwitchDirection: 'prev' });

    if (playMode === 'shuffle' && list.length > 1) {
      const listIds = new Set(list.map((t) => t.id));
      const prevHistId = historyTrackIds.find(
        (id) => id !== currentTrack.id && listIds.has(id)
      );
      if (prevHistId) {
        const histTrack =
          getTrackByIdO1(tracks, prevHistId) ||
          list.find((t) => t.id === prevHistId);
        if (histTrack) {
          get().playTrack(histTrack);
          return;
        }
      }
      let randIdx = Math.floor(Math.random() * (list.length - 1));
      const currIdx = list.findIndex((t) => t.id === currentTrack.id);
      if (randIdx >= currIdx && currIdx !== -1) {
        randIdx += 1;
      }
      get().playTrack(list[randIdx % list.length]);
      return;
    }

    const idx = list.findIndex((t) => t.id === currentTrack.id);
    const safeIdx = idx < 0 ? 0 : (idx - 1 + list.length) % list.length;
    get().playTrack(list[safeIdx]);
  },

  setPlayMode: (mode) => {
    savePersistedUiPrefs({ playMode: mode });
    set({ playMode: mode });
  },

  cyclePlayMode: () => {
    const modes: PlayMode[] = ['sequential', 'repeat_one', 'shuffle'];
    const curr = get().playMode;
    const nextMode = modes[(modes.indexOf(curr) + 1) % modes.length];
    get().setPlayMode(nextMode);
    const labels: Record<PlayMode, string> = {
      sequential: '列表循环',
      repeat_one: '单曲循环',
      shuffle: '随机播放',
    };
    get().pushToast(`切换播放模式：${labels[nextMode]}`, undefined, 'default');
  },

  addToQueue: (track) => {
    set((state) => {
      const exists = state.playQueue.some((t) => t.id === track.id);
      if (exists) {
        return state;
      }
      return { playQueue: [...state.playQueue, track] };
    });
    get().pushToast(
      '已添加到播放队列',
      `《${track.title}》将在稍后播放`,
      'success'
    );
  },

  playNextInQueue: (track) => {
    set((state) => {
      const filtered = state.playQueue.filter((t) => t.id !== track.id);
      return { playQueue: [track, ...filtered] };
    });
    get().pushToast('已设为下一首播放', `《${track.title}》`, 'success');
  },

  removeFromQueue: (trackId) => {
    set((state) => ({
      playQueue: state.playQueue.filter((t) => t.id !== trackId),
    }));
  },

  clearQueue: () => {
    set({ playQueue: [] });
    get().pushToast('播放队列已清空', undefined, 'default');
  },

  reorderQueue: (fromIndex, toIndex) => {
    set((state) => {
      const q = [...state.playQueue];
      if (
        fromIndex < 0 ||
        fromIndex >= q.length ||
        toIndex < 0 ||
        toIndex >= q.length
      ) {
        return state;
      }
      const [item] = q.splice(fromIndex, 1);
      q.splice(toIndex, 0, item);
      return { playQueue: q };
    });
  },

  setCurrentTimeMs: (ms) => {
    const clamped = Math.max(0, ms);
    emitPlaybackClock(clamped);
    const state = get();
    if (state.currentTimeMs !== clamped) {
      set({ currentTimeMs: clamped });
    }
    if (state.rememberPlaybackProgress) {
      const now = Date.now();
      if (now - lastPlaybackPersistWallMs >= 2500) {
        lastPlaybackPersistWallMs = now;
        savePersistedUiPrefs({
          lastTrackSnapshot: state.currentTrack,
          lastPlaybackSource: state.activeSourceForPlayback,
          lastPlaybackTimeMs: clamped,
        });
      }
    }
  },

  setTrackDurationSeconds: (trackId, seconds) => {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    const rounded = Math.round(seconds);
    const state = get();
    const matchInTracks = getTrackByIdO1(state.tracks, trackId);
    if (
      (state.currentTrack.id !== trackId ||
        state.currentTrack.durationSeconds === rounded) &&
      (!matchInTracks || matchInTracks.durationSeconds === rounded)
    ) {
      return;
    }
    set((s) => ({
      currentTrack:
        s.currentTrack.id === trackId
          ? { ...s.currentTrack, durationSeconds: rounded }
          : s.currentTrack,
      tracks: updateTrackInListO1(s.tracks, trackId, (t) =>
        t.durationSeconds === rounded ? t : { ...t, durationSeconds: rounded }
      ),
    }));
  },

  seekToMs: (ms) => {
    const clamped = Math.max(0, ms);
    emitPlaybackClock(clamped);
    set({ currentTimeMs: clamped });
    const state = get();
    if (state.rememberPlaybackProgress) {
      savePersistedUiPrefs({
        lastTrackSnapshot: state.currentTrack,
        lastPlaybackSource: state.activeSourceForPlayback,
        lastPlaybackTimeMs: clamped,
      });
    }
    dispatchAudioSeek(clamped);
  },

  tickProgress: (deltaMs) => {
    const { isPlaying, currentTimeMs, currentTrack } = get();
    if (!isPlaying) return;
    const maxMs = Math.max(1000, currentTrack.durationSeconds * 1000);
    const nextMs = currentTimeMs + deltaMs;
    const resolvedMs = nextMs >= maxMs ? 0 : nextMs;
    emitPlaybackClock(resolvedMs);
    if (resolvedMs !== currentTimeMs) {
      set({ currentTimeMs: resolvedMs });
    }
  },

  switchPlaybackSource: (source) => {
    const { currentTrack, currentTimeMs, isPlaying } = get();
    const binding = currentTrack.bindings.find((b) => b.source === source);
    if (!binding) return;
    if (binding.access === 'preview') {
      get().pushToast(
        '已切换至试听流',
        `${binding.formatLabel} · 可随时切回华为音乐 VIP、WebDAV 或本地完整无损源`,
        'warning'
      );
    } else {
      get().pushToast(
        `音源已切换至 ${SOURCE_LABELS[source]}`,
        `正在输出 ${binding.formatLabel} · 播放进度无缝衔接`,
        'success'
      );
    }
    set({
      activeSourceForPlayback: source,
      activeFallback: null,
      pendingResumeMs: currentTimeMs > 0 ? currentTimeMs : null,
      currentTrack: { ...currentTrack, audioUrl: undefined },
    });
    void get().resolveTrackStream(currentTrack, source, isPlaying);
  },
});
