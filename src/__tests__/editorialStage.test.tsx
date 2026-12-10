import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { computeSimilarTracks } from '../components/EditorialStageView';
import { AmbientLyricStage } from '../components/AmbientLyricStage';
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

describe('Editorial Stage View & Settings Sync', () => {
  beforeEach(() => {
    if (typeof HTMLElement !== 'undefined') {
      HTMLElement.prototype.scrollTo = vi.fn();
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

  it('renders EditorialStageView when stageLayoutMode is editorial and switches sub-tabs', () => {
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

    // Switch to Queue tab
    fireEvent.click(screen.getByRole('button', { name: /播放队列/ }));
    expect(screen.getByText(/待播队列/)).toBeTruthy();

    // Switch to Similar tab
    fireEvent.click(screen.getByRole('button', { name: '相似歌曲' }));
    expect(screen.getByText(/根据歌手、歌单与专辑关联推荐/)).toBeTruthy();

    // Switch back to combo mode (existing mode stays intact)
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
});
