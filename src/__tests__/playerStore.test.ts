import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findAuthorizedFallbackInLibrary,
  getTrackByIdO1,
  resolveTracksByIdsO1,
  usePlayerStore,
} from '../store/usePlayerStore';
import { subscribePlaybackClock } from '../store/streamCache';
import { musicGateway } from '../services/musicGateway';
import { INITIAL_PLAYLISTS, INITIAL_SOURCES, INITIAL_TRACKS } from '../data/mockMusicData';
import { CanonicalTrack } from '../types/music';
import {
  buildLyricRenderSegments,
  computeGlyphKaraokeState,
  findActiveLyricIndex,
} from '../utils/lyricUtils';

describe('Future Music Player Multi-Source Store & Huawei Sync Engine', () => {
  beforeEach(() => {
    // Reset core store fields before each test
    usePlayerStore.setState({
      activeNav: 'favorites',
      activeSourceFilter: 'all',
      sources: INITIAL_SOURCES,
      tracks: INITIAL_TRACKS,
      playlists: INITIAL_PLAYLISTS,
      currentTrack: INITIAL_TRACKS[0],
      activeSourceForPlayback: 'huawei',
      activeFallback: null,
      isPlaying: true,
      currentTimeMs: 0,
      lyricOffsetMs: 0,
      isDesktopLyricOpen: false,
      isDesktopLyricLocked: false,
      jevEnabled: false,
      playMode: 'sequential',
      playQueue: [],
    });
  });

  it('switches navigation and top source filter pills smoothly', () => {
    const store = usePlayerStore.getState();
    store.setActiveNav('sources');
    store.setActiveSourceFilter('huawei');

    const updated = usePlayerStore.getState();
    expect(updated.activeNav).toBe('sources');
    expect(updated.activeSourceFilter).toBe('huawei');
  });

  it('executes Smart Fallback when a preferred source only has a 45s preview stream', () => {
    // Track 1 (富士山下) has huawei=full, netease=preview
    const fushishan = INITIAL_TRACKS.find((t) => t.id === 'trk_fushishan')!;
    usePlayerStore.getState().playTrack(fushishan, 'netease');

    const updated = usePlayerStore.getState();
    expect(updated.currentTrack.id).toBe('trk_fushishan');
    // Should automatically fall back from 'netease' (preview) to 'huawei' (full)
    expect(updated.activeSourceForPlayback).toBe('huawei');
    expect(updated.activeFallback?.fromSource).toBe('netease');
    expect(updated.activeFallback?.toSource).toBe('huawei');
  });

  it('supports the 4 real audio sources (huawei, local, netease, webdav) and modals', () => {
    const store = usePlayerStore.getState();
    expect(store.sources.map((s) => s.id)).toEqual([
      'huawei',
      'local',
      'netease',
      'webdav',
    ]);
    expect(store.fallbackPriority).toEqual([
      'local',
      'webdav',
      'huawei',
      'netease',
    ]);

    store.setNeteaseModalOpen(true);
    expect(usePlayerStore.getState().isNeteaseModalOpen).toBe(true);
    store.setNeteaseModalOpen(false);
    expect(usePlayerStore.getState().isNeteaseModalOpen).toBe(false);

    store.setWebdavModalOpen(true);
    expect(usePlayerStore.getState().isWebdavModalOpen).toBe(true);
    store.setWebdavModalOpen(false);
    expect(usePlayerStore.getState().isWebdavModalOpen).toBe(false);
  });

  it('preserves local favorites when signing out of a third-party source', () => {
    const beforeFavCount = usePlayerStore
      .getState()
      .tracks.filter((t) => t.isFavorite).length;

    // Disconnect NetEase source
    usePlayerStore.getState().toggleSourceLogin('netease');

    const afterState = usePlayerStore.getState();
    const neteaseMeta = afterState.sources.find((s) => s.id === 'netease')!;
    expect(neteaseMeta.loggedIn).toBe(false);

    // Local favorites must remain 100% intact
    const afterFavCount = afterState.tracks.filter((t) => t.isFavorite).length;
    expect(afterFavCount).toBe(beforeFavCount);
  });

  it('completes Huawei OAuth PKCE + loginex session re-authentication', () => {
    usePlayerStore
      .getState()
      .completeHuaweiReauth('HUAWEI ID · DemoUser (SVIP Verified)');

    const hw = usePlayerStore.getState().sources.find((s) => s.id === 'huawei')!;
    expect(hw.loggedIn).toBe(true);
    expect(hw.accountName).toContain('SVIP Verified');
    expect(hw.syncStatus).toBe('updated');
  });

  it('supports 10-band parametric EQ presets, lyric offset calibration, and merge undo', () => {
    const store = usePlayerStore.getState();
    store.applyEqPreset('vocal');
    store.adjustLyricOffset(400);

    const targetMergeId = store.mergeAudits[0].id;
    store.revokeMergeDecision(targetMergeId);

    const updated = usePlayerStore.getState();
    expect(updated.eqPreset).toBe('vocal');
    expect(updated.lyricOffsetMs).toBe(400);
    expect(
      updated.mergeAudits.find((m) => m.id === targetMergeId)?.revoked
    ).toBe(true);
  });

  it('creates a new local multi-source playlist and appends tracks', () => {
    const prevCount = usePlayerStore.getState().playlists.length;
    usePlayerStore
      .getState()
      .createLocalPlaylist('测试跨源歌单', '混装华为与本地无损');

    const stateAfterCreate = usePlayerStore.getState();
    expect(stateAfterCreate.playlists.length).toBe(prevCount + 1);

    const newPlaylist = stateAfterCreate.playlists[0];
    expect(newPlaylist.kind).toBe('local');
    expect(newPlaylist.name).toBe('测试跨源歌单');

    stateAfterCreate.addTrackToLocalPlaylist(newPlaylist.id, 'trk_fushishan');
    const updatedPl = usePlayerStore
      .getState()
      .playlists.find((p) => p.id === newPlaylist.id)!;
    expect(updatedPl.trackIds).toContain('trk_fushishan');
  });

  it('switches across the 13 light/dark themes, updates DOM CSS variables, and resets cleanly', () => {
    const store = usePlayerStore.getState();

    // Switch to a Light theme ('ocean' / 晴海)
    store.setThemeId('ocean');
    store.setFontScale(1.1);
    store.setCustomAccent('#1A6FA3');

    const afterLight = usePlayerStore.getState();
    expect(afterLight.themeId).toBe('ocean');
    expect(afterLight.fontScale).toBe(1.1);
    expect(afterLight.customAccent).toBe('#1A6FA3');
    expect(document.documentElement.getAttribute('data-theme')).toBe('ocean');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('light');

    // Reset appearance back to default ('apple_dark')
    afterLight.resetAppearance();
    const afterReset = usePlayerStore.getState();
    expect(afterReset.themeId).toBe('apple_dark');
    expect(afterReset.fontScale).toBe(1);
    expect(afterReset.customAccent).toBeNull();
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('dark');
  });

  it('keeps active lyric line during inter-sentence pauses without jumping back to line 0', () => {
    const sampleLyrics = [
      { timeMs: 0, endMs: 1200, text: 'Beauty And A Beat - Justin Bieber' },
      { timeMs: 2500, endMs: 3700, text: 'Written by : Nicki Minaj/Max Martin' },
      { timeMs: 7490, endMs: 8060, text: 'Yeah, Young Money' },
    ];

    expect(findActiveLyricIndex(sampleLyrics, 500)).toBe(0);
    // In the pause between line 0 (ends 1200ms) and line 1 (starts 2500ms), stay on line 0
    expect(findActiveLyricIndex(sampleLyrics, 1800)).toBe(0);
    // In the pause between line 1 (ends 3700ms) and line 2 (starts 7490ms), stay on line 1 (do NOT jump back to 0!)
    expect(findActiveLyricIndex(sampleLyrics, 5200)).toBe(1);
    expect(findActiveLyricIndex(sampleLyrics, 7600)).toBe(2);
  });

  it('groups character-by-character HMRC credits into unbreakable words while preserving exact inter-word spaces', () => {
    const rawChars = 'Written by :Max Martin';
    const words = Array.from(rawChars).map((ch, idx) => ({
      text: ch,
      startMs: 1000 + idx * 22,
      endMs: 1000 + idx * 22 + 50,
    }));

    const segments = buildLyricRenderSegments({
      timeMs: 1000,
      endMs: 2000,
      text: rawChars,
      words,
    });

    const fullText = segments
      .map((s) =>
        s.kind === 'space' ? s.text : s.glyphs.map((g) => g.text).join('')
      )
      .join('');
    expect(fullText).toBe('Written by :Max Martin');

    const nowrapTexts = segments
      .filter((s): s is Extract<typeof s, { kind: 'word' }> => s.kind === 'word' && s.nowrap)
      .map((s) => s.glyphs.map((g) => g.text).join(''));
    expect(nowrapTexts).toContain('Written');
    expect(nowrapTexts).toContain('Martin');

    const allGlyphs = segments.flatMap((s) => (s.kind === 'word' ? s.glyphs : []));
    const activeAt1030 = allGlyphs.filter(
      (g) => computeGlyphKaraokeState(g.startMs, g.endMs, 1030).state === 'active'
    );
    expect(activeAt1030.length).toBe(1);
  });

  it('opens a curated playlist detail page when clicking a hero or recommendation cover', () => {
    usePlayerStore.getState().openCuratedPlaylist({
      id: 'pl_hero_daily_30',
      name: '每日 30 首 · 专属定制歌单',
      description: '每日清晨为您更新 30 首跨音源无损精选单曲',
      coverUrl: 'https://example.com/cover.jpg',
      trackIds: ['trk_wanfeng', 'trk_fushishan'],
    });

    const state = usePlayerStore.getState();
    expect(state.activeNav).toBe('local_playlists');
    expect(state.selectedPlaylistId).toBe('pl_hero_daily_30');
    const created = state.playlists.find((p) => p.id === 'pl_hero_daily_30');
    expect(created).toBeDefined();
    expect(created?.trackIds).toEqual(['trk_wanfeng', 'trk_fushishan']);
  });

  it('resets currentTimeMs to 0 when switching tracks (playTrack, nextTrack, prevTrack)', () => {
    const store = usePlayerStore.getState();
    store.setCurrentTimeMs(55000);
    expect(usePlayerStore.getState().currentTimeMs).toBe(55000);

    const track2 = INITIAL_TRACKS[1];
    store.playTrack(track2);
    expect(usePlayerStore.getState().currentTrack.id).toBe(track2.id);
    expect(usePlayerStore.getState().currentTimeMs).toBe(0);

    usePlayerStore.getState().setCurrentTimeMs(30000);
    expect(usePlayerStore.getState().currentTimeMs).toBe(30000);

    usePlayerStore.getState().nextTrack();
    expect(usePlayerStore.getState().currentTimeMs).toBe(0);

    const track1 = INITIAL_TRACKS[0];
    usePlayerStore.getState().playTrack(track1);
    expect(usePlayerStore.getState().currentTrack.id).toBe(track1.id);
    expect(usePlayerStore.getState().currentTimeMs).toBe(0);
  });

  it('cycles play modes and executes shuffle and playQueue consumption', () => {
    const store = usePlayerStore.getState();
    expect(store.playMode).toBe('sequential');

    store.cyclePlayMode();
    expect(usePlayerStore.getState().playMode).toBe('repeat_one');
    store.cyclePlayMode();
    expect(usePlayerStore.getState().playMode).toBe('shuffle');
    store.cyclePlayMode();
    expect(usePlayerStore.getState().playMode).toBe('sequential');

    const queueTrack = INITIAL_TRACKS[3];
    store.playNextInQueue(queueTrack);
    expect(usePlayerStore.getState().playQueue[0].id).toBe(queueTrack.id);

    usePlayerStore.getState().nextTrack();
    expect(usePlayerStore.getState().currentTrack.id).toBe(queueTrack.id);
    expect(usePlayerStore.getState().playQueue.length).toBe(0);

    store.setIsBuffering(true);
    expect(usePlayerStore.getState().isBuffering).toBe(true);
    store.setIsBuffering(false);
    expect(usePlayerStore.getState().isBuffering).toBe(false);
  });

  it('resets appearance to default apple_dark with no args and supports target light reset', () => {
    const store = usePlayerStore.getState();
    store.setThemeId('midnight');
    store.setFontScale(1.1);
    store.setCustomAccent('#2563EB');

    store.resetAppearance();
    expect(usePlayerStore.getState().themeId).toBe('apple_dark');
    expect(usePlayerStore.getState().fontScale).toBe(1);
    expect(usePlayerStore.getState().customAccent).toBeNull();

    store.setThemeId('obsidian');
    store.resetAppearance('light');
    expect(usePlayerStore.getState().themeId).toBe('light');
  });

  it('creates empty local playlist and supports rename, add/remove track, and delete', () => {
    const store = usePlayerStore.getState();
    store.createLocalPlaylist('夜色歌单', '深夜测试');
    const created = usePlayerStore
      .getState()
      .playlists.find((p) => p.name === '夜色歌单');
    expect(created).toBeDefined();
    expect(created?.kind).toBe('local');
    expect(created?.trackIds).toEqual([]);

    const sampleTrack = usePlayerStore.getState().tracks[0];
    store.addTrackToLocalPlaylist(created!.id, sampleTrack.id);
    expect(
      usePlayerStore
        .getState()
        .playlists.find((p) => p.id === created!.id)
        ?.trackIds
    ).toEqual([sampleTrack.id]);

    store.renameLocalPlaylist(created!.id, '晨曦歌单', '新描述');
    const renamed = usePlayerStore
      .getState()
      .playlists.find((p) => p.id === created!.id);
    expect(renamed?.name).toBe('晨曦歌单');
    expect(renamed?.description).toBe('新描述');

    store.removeTrackFromLocalPlaylist(created!.id, sampleTrack.id);
    expect(
      usePlayerStore
        .getState()
        .playlists.find((p) => p.id === created!.id)
        ?.trackIds
    ).toEqual([]);

    store.deleteLocalPlaylist(created!.id);
    expect(
      usePlayerStore.getState().playlists.some((p) => p.id === created!.id)
    ).toBe(false);
  });

  it('handles prevTrack safely when currentTrack is missing and walks shuffle history', () => {
    const store = usePlayerStore.getState();
    const list = store.tracks.slice(0, 3);
    store.playTrackList(list, 0, false);
    expect(usePlayerStore.getState().playbackContextTrackIds).toEqual(
      list.map((t) => t.id)
    );

    usePlayerStore.setState({
      currentTrack: {
        ...list[0],
        id: 'orphan_missing_id',
      },
      playMode: 'sequential',
    });
    store.prevTrack();
    expect(usePlayerStore.getState().currentTrack.id).toBe(list[0].id);

    store.playTrackList(list, 0, false);
    store.playTrack(list[1]);
    usePlayerStore.setState({ playMode: 'shuffle' });
    store.prevTrack();
    expect(usePlayerStore.getState().currentTrack.id).toBe(list[0].id);
  });

  it('ignores stale resolveTrackStream responses from superseded track switches', async () => {
    const store = usePlayerStore.getState();
    const [t1, t2] = store.tracks;
    let resolveFirst!: (val: any) => void;
    const spy = vi
      .spyOn(musicGateway, 'resolveTrackStream')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r;
          })
      )
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        streamUrl: 'https://example.com/fresh-t2.flac',
      });

    usePlayerStore.setState({ currentTrack: t1, isPlaying: true });
    const p1 = store.resolveTrackStream(t1, 'huawei', true);
    usePlayerStore.setState({ currentTrack: t2, isPlaying: true });
    const p2 = store.resolveTrackStream(t2, 'huawei', true);

    await p2;
    resolveFirst({
      ok: true,
      status: 200,
      streamUrl: 'https://example.com/stale-t1.flac',
    });
    await p1;

    expect(usePlayerStore.getState().currentTrack.id).toBe(t2.id);
    expect(usePlayerStore.getState().currentTrack.audioUrl).toBe(
      'https://example.com/fresh-t2.flac'
    );
    spy.mockRestore();
  });

  it('resolves O(1) track lookups and decouples playback progress ticks from library references', () => {
    const store = usePlayerStore.getState();
    const beforeTracksRef = store.tracks;
    const beforePlaylistsRef = store.playlists;
    const beforeSourcesRef = store.sources;

    // O(1) lookup helpers
    expect(getTrackByIdO1(store.tracks, 'trk_qilixiang')?.title).toBe('七里香');
    expect(
      resolveTracksByIdsO1(store.tracks, ['trk_yeqv', 'missing', 'trk_tashuo']).map(
        (t) => t.id
      )
    ).toEqual(['trk_yeqv', 'trk_tashuo']);

    // High-frequency playback clock updates must never mutate or reallocate library references
    const clockTicks: number[] = [];
    const unsub = subscribePlaybackClock((ms) => clockTicks.push(ms));
    store.setCurrentTimeMs(1250);
    store.setCurrentTimeMs(1250); // duplicate tick should short-circuit store mutation
    store.tickProgress(250);
    unsub();

    const after = usePlayerStore.getState();
    expect(after.currentTimeMs).toBe(1500);
    expect(clockTicks).toEqual([1250, 1250, 1500]);
    expect(after.tracks).toBe(beforeTracksRef);
    expect(after.playlists).toBe(beforePlaylistsRef);
    expect(after.sources).toBe(beforeSourcesRef);
  });

  it('automatically resolves policy-compliant NetEase Guest VIP/trial tracks to authorized Huawei VIP / Local lossless sources', async () => {
    // Standalone NetEase Guest track discovered via zero-login public playlist/search
    const ncmGuestVipTrack: CanonicalTrack = {
      id: 'ncm_998877',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationSeconds: 269,
      coverUrl: 'https://example.com/qingtian.jpg',
      dominantColors: ['#7F1D1D', '#18181B', '#09090B'],
      isFavorite: false,
      bindings: [
        {
          source: 'netease',
          sourceTrackId: '998877',
          access: 'full',
          quality: 'standard',
          formatLabel: '网易云 320k',
        },
      ],
      lyrics: [],
    };

    // NetEase official endpoint returns a 30s freeTrial preview (`isPreview: true`) + bilingual lyrics
    const ncmSpy = vi
      .spyOn(musicGateway, 'resolveNeteaseTrack')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        streamUrl: 'https://music.163.com/trial-30s.mp3',
        isPreview: true,
        isTrial: true,
        quality: 'standard',
        formatLabel: '网易云 30s 试听',
        lyrics: [
          {
            timeMs: 0,
            endMs: 5000,
            text: '故事的小黄花 从出生那年就飘着',
            translation: 'The little yellow flowers of the story',
          },
        ],
      });

    // User's authorized Huawei Music VIP session resolves the full 24-bit FLAC stream
    const hwSpy = vi
      .spyOn(musicGateway, 'resolveTrackStream')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        contentCode: 'hw_qingtian_flac',
        streamUrl: 'http://127.0.0.1:19420/api/huawei/stream?id=hw_qingtian_flac',
        isPreview: false,
        quality: 'lossless',
        formatLabel: '华为音乐 VIP 无损 FLAC',
      });

    usePlayerStore.setState({
      tracks: [ncmGuestVipTrack, ...INITIAL_TRACKS],
      currentTrack: ncmGuestVipTrack,
      activeSourceForPlayback: 'netease',
    });

    await usePlayerStore
      .getState()
      .resolveTrackStream(ncmGuestVipTrack, 'netease', true);

    const updated = usePlayerStore.getState();
    expect(updated.activeSourceForPlayback).toBe('huawei');
    expect(updated.activeFallback?.fromSource).toBe('netease');
    expect(updated.activeFallback?.toSource).toBe('huawei');
    expect(updated.activeFallback?.reason).toBe('trial_preview');
    expect(updated.currentTrack.audioUrl).toContain('hw_qingtian_flac');
    // Bilingual lyrics fetched from NetEase Guest are preserved seamlessly!
    expect(updated.currentTrack.lyrics[0]?.translation).toBe(
      'The little yellow flowers of the story'
    );

    // Also verify O(1) library matcher prefers Local > WebDAV > Huawei and rejects Live vs Studio mismatch
    const liveVariant: CanonicalTrack = {
      ...ncmGuestVipTrack,
      id: 'local_qingtian_live',
      title: '晴天 (Live)',
      bindings: [
        {
          source: 'local',
          sourceTrackId: '/music/qingtian_live.flac',
          access: 'full',
          quality: 'hires',
          formatLabel: '本地 Hi-Res',
          streamUrl: 'http://127.0.0.1:19420/api/local/stream?path=live',
        },
      ],
    };
    const studioLocalMaster: CanonicalTrack = {
      ...ncmGuestVipTrack,
      id: 'local_qingtian_studio',
      title: '晴天',
      bindings: [
        {
          source: 'local',
          sourceTrackId: '/music/qingtian.flac',
          access: 'full',
          quality: 'hires',
          formatLabel: '本地 Hi-Res FLAC',
          streamUrl: 'http://127.0.0.1:19420/api/local/stream?path=studio',
        },
      ],
    };

    const match = findAuthorizedFallbackInLibrary(
      [liveVariant, studioLocalMaster],
      ncmGuestVipTrack,
      ['local', 'webdav', 'huawei', 'netease']
    );
    expect(match?.track.id).toBe('local_qingtian_studio');
    expect(match?.binding.source).toBe('local');

    ncmSpy.mockRestore();
    hwSpy.mockRestore();
  });
});
