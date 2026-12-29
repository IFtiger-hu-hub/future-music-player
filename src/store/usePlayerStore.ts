import { create } from 'zustand';
import { applyThemeVariablesToDom } from '../theme/themeEngine';
import { flushPersistedUiPrefs } from './storage';
import {
  findAuthorizedFallbackInLibrary,
  getPlaylistIndex,
  getTrackByIdO1,
  getTrackIndex,
  resolveTracksByIdsO1,
} from './trackIndex';
import { createUiSlice } from './slices/uiSlice';
import { createEqSettingsSlice } from './slices/eqSettingsSlice';
import { createLibrarySlice } from './slices/librarySlice';
import { createSourcesSlice } from './slices/sourcesSlice';
import { createPlaybackSlice } from './slices/playbackSlice';
import { createPlayerSelectors } from './selectors';
import type {
  PerformanceStats,
  PlayerState,
  ToastMessage,
} from './slices/types';

export {
  applyThemeVariablesToDom,
  flushPersistedUiPrefs,
  getTrackIndex,
  getPlaylistIndex,
  getTrackByIdO1,
  resolveTracksByIdsO1,
  findAuthorizedFallbackInLibrary,
};

export type { PlayerState, ToastMessage, PerformanceStats };

/**
 * Modular Multi-Source Music Player Store
 * Composed from focused domain slices (`uiSlice`, `eqSettingsSlice`, `librarySlice`,
 * `sourcesSlice`, `playbackSlice`) with O(1) WeakMap track indexing and debounced persistence.
 */
export const usePlayerStore = create<PlayerState>()((...a) => ({
  ...createUiSlice(...a),
  ...createEqSettingsSlice(...a),
  ...createLibrarySlice(...a),
  ...createSourcesSlice(...a),
  ...createPlaybackSlice(...a),
}));

export const {
  usePlaybackProgress,
  usePlaybackSeconds,
  useActiveTrack,
  usePlaybackTransport,
  useSourceStatuses,
  useLibraryTrackById,
  useFallbackStatus,
  usePerformanceStats,
} = createPlayerSelectors(usePlayerStore);
