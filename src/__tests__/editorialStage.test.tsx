import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  buildAcousticSignalChain,
  computeSimilarTracks,
} from '../components/EditorialStageView';
import { AmbientLyricStage } from '../components/AmbientLyricStage';
import {
  FloatingPlayerBar,
  resolveTransportSignalMeta,
} from '../components/FloatingPlayerBar';
import { PlayQueueDrawer } from '../components/PlayQueueDrawer';
import { SettingsView } from '../views/SettingsView';
import { usePlayerStore } from '../store/usePlayerStore';
import { INITIAL_PLAYLISTS, INITIAL_TRACKS } from '../data/mockMusicData';
import { CanonicalTrack, PlaylistItem } from '../types/music';

function makeTrack(overrides: Partial<CanonicalTrack>): CanonicalTrack {
  return {
    id: 'trk_default',
    title: 'Default Song',
    artists: ['Artist A'],
    album: 'Album X',
    durationSeconds: 200,
    coverUrl: 'https://example.com/cover.jpg',
    dominantColors: ['#7A1C32', '#2B1018', '#10090C'],
    isFavorite: false,
    bindings: [
      {
        source: 'huawei',
        sourceTrackId: 'hw_1',
        access: 'full',
        quality: 'lossless',
        formatLabel: 'FLAC',
      },
    ],
    lyrics: [
      { timeMs: 0, endMs: 4000, text: 'First lyric line' },
      { timeMs: 4000, endMs: 8000, text: 'Second lyric line' },
    ],
    ...overrides,
  };
}

describe('Editorial Stage View, Transport Signal Path & Virtualized Queue', () => {
  beforeEach(() => {
    if (typeof HTMLElement !== 'undefined') {
      HTMLElement.prototype.scrollTo = vi.fn();
    }
    if (typeof HTMLMediaElement !== 'undefined') {
      HTMLMediaElement.prototype.pause = vi.fn();
    }
    const storeMap = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
        setItem: (k: string, v: string) => storeMap.set(k, String(v)),
        removeItem: (k: string) => storeMap.delete(k),
        clear: () => storeMap.clear(),
      },
    });
    usePlayerStore.setState({
      isStageOpen: false,
      isPlayQueueOpen: false,
      stageLayoutMode: 'combo',
      currentTrack: INITIAL_TRACKS[0],
      tracks: INITIAL_TRACKS,
      playlists: INITIAL_PLAYLISTS,
      playQueue: [],
      isPlaying: false,
      currentTimeMs: 0,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ranks same-artist and same-playlist tracks ahead of unrelated tracks in computeSimilarTracks', () => {
    const current = makeTrack({
      id: 'trk_curr',
      artists: ['Frank Ocean'],
      album: 'Neon Nights',
      bindings: [
        {
          source: 'netease',
          sourceTrackId: 'ncm_curr',
          access: 'full',
          quality: 'lossless',
          formatLabel: 'FLAC',
        },
      ],
    });
    const sameArtist = makeTrack({
      id: 'trk_same_artist',
      title: 'Same Artist Song',
      artists: ['Frank Ocean'],
      album: 'Other Album',
    });
    const samePlaylist = makeTrack({
      id: 'trk_same_playlist',
      title: 'Same Playlist Song',
      artists: ['SZA'],
      album: 'Other Album',
    });
    const unrelated = makeTrack({
      id: 'trk_unrelated',
      title: 'Unrelated Song',
      artists: ['Someone Else'],
      album: 'Different Album',
      bindings: [
        {
          source: 'local',
          sourceTrackId: 'loc_1',
          access: 'full',
          quality: 'lossless',
          formatLabel: 'FLAC',
        },
      ],
    });

    const playlists: PlaylistItem[] = [
      {
        id: 'pl_1',
        kind: 'local',
        name: 'Late Night',
        description: '',
        coverUrl: '',
        trackCount: 2,
        updatedAt: '2026-12-10',
        trackIds: ['trk_curr', 'trk_same_playlist'],
      },
    ];

    const results = computeSimilarTracks(
      current,
      [current, unrelated, samePlaylist, sameArtist],
      playlists
    );

    expect(results.some((r) => r.track.id === 'trk_curr')).toBe(false);
    expect(results.map((r) => r.track.id)).toEqual([
      'trk_same_artist',
      'trk_same_playlist',
      'trk_unrelated',
    ]);
    expect(results[0].reason).toBe('同歌手');
    expect(results[1].reason).toBe('同歌单');
  });

  it('resolves codec & authorized NetEase fallback signal badges accurately', () => {
    const fallbackTrack = makeTrack({
      id: 'ncm_vip_song',
      bindings: [
        {
          source: 'netease',
          sourceTrackId: '19001',
          access: 'preview',
          quality: 'standard',
          formatLabel: '30s 试听',
        },
        {
          source: 'huawei',
          sourceTrackId: 'hw_lossless_1',
          access: 'full',
          quality: 'hires',
          formatLabel: 'FLAC 24-bit',
        },
      ],
    });

    const resolved = resolveTransportSignalMeta(fallbackTrack, 'huawei');
    expect(resolved.isFallback).toBe(true);
    expect(resolved.isLossless).toBe(true);
    expect(resolved.codecLabel).toBe('FLAC 24-bit');
    expect(resolved.sourceBadge).toContain('网易云·音源回退');
    expect(resolved.sourceBadge).toContain('华为VIP');

    const chain = buildAcousticSignalChain(fallbackTrack, 'huawei', 'harman');
    expect(chain.bitrateNode).toBe('FLAC 24-bit');
    expect(chain.eqNode).toContain('10-Band EQ');
    expect(chain.outputNode).toContain('32-bit Float');
  });

  it('renders EditorialStageView with acoustic signal path badge and switches sub-tabs', () => {
    const queuedTrack = INITIAL_TRACKS[1] || INITIAL_TRACKS[0];
    usePlayerStore.setState({
      isStageOpen: true,
      stageLayoutMode: 'editorial',
      playQueue: [queuedTrack],
    });

    render(<AmbientLyricStage />);

    expect(screen.getByRole('button', { name: '正在播放' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /播放队列/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '相似歌曲' })).toBeTruthy();
    expect(screen.getByText(/10-Band EQ/)).toBeTruthy();

    // Switch to Queue tab
    fireEvent.click(screen.getByRole('button', { name: /播放队列/ }));
    expect(screen.getByText(/待播队列/)).toBeTruthy();

    // Switch to Similar tab
    fireEvent.click(screen.getByRole('button', { name: '相似歌曲' }));
    expect(screen.getByText(/根据歌手、歌单与专辑关联推荐/)).toBeTruthy();

    // Switch back to combo mode
    fireEvent.click(screen.getByRole('button', { name: '默认组合' }));
    expect(usePlayerStore.getState().stageLayoutMode).toBe('combo');
    expect(screen.queryByRole('button', { name: '相似歌曲' })).toBeNull();
  });

  it('syncs stageLayoutMode changes between SettingsView and usePlayerStore', () => {
    render(<SettingsView />);

    const editorialBtn = screen.getByRole('button', { name: /唱片封套/ });
    fireEvent.click(editorialBtn);

    expect(usePlayerStore.getState().stageLayoutMode).toBe('editorial');
    expect(
      window.localStorage?.getItem('future_music_stage_layout_mode')
    ).toBe('editorial');

    const vinylBtn = screen.getByRole('button', { name: /黑胶唱片/ });
    fireEvent.click(vinylBtn);

    expect(usePlayerStore.getState().stageLayoutMode).toBe('vinyl');
  });

  it('virtualizes PlayQueueDrawer so a 1,200-track queue mounts only a bounded window of DOM rows', () => {
    const bigQueue: CanonicalTrack[] = Array.from({ length: 1200 }, (_, i) =>
      makeTrack({
        id: `trk_q_${i}`,
        title: `Virtualized Track #${i + 1}`,
      })
    );
    usePlayerStore.setState({
      isPlayQueueOpen: true,
      playQueue: bigQueue,
      currentTrack: bigQueue[0],
    });

    const { container } = render(<PlayQueueDrawer />);
    expect(screen.getByRole('dialog', { name: '播放队列' })).toBeTruthy();
    expect(screen.getByText('Virtualized Track #1')).toBeTruthy();
    expect(screen.queryByText('Virtualized Track #900')).toBeNull();

    // Verify rendered virtual rows stay strictly bounded (< 35 rows out of 1,200)
    const renderedImages = container.querySelectorAll('img');
    expect(renderedImages.length).toBeGreaterThan(5);
    expect(renderedImages.length).toBeLessThan(35);
  });

  it('renders tactile FloatingPlayerBar with GPU scaleX progress rail and quick toggles', () => {
    usePlayerStore.setState({
      isStageOpen: false,
      currentTimeMs: 60000,
    });

    render(<FloatingPlayerBar />);
    expect(screen.getByRole('region', { name: '播放控制坞' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '10 段参量均衡器' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '播放队列' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '桌面歌词' })).toBeTruthy();
  });

  it('keeps the active word-timed lyric line luminous pure white when paused at 0:00', () => {
    usePlayerStore.setState({
      isStageOpen: true,
      stageLayoutMode: 'combo',
      isPlaying: false,
      currentTimeMs: 0,
      currentTrack: INITIAL_TRACKS[0],
    });

    render(<AmbientLyricStage />);
    const activeEl = screen.getByText(INITIAL_TRACKS[0].lyrics[0].text);
    expect(activeEl.className).toContain('!text-white');
  });
});
