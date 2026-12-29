import {
  CanonicalTrack,
  EqualizerBand,
  PlayMode,
  SourceId,
  StageLayoutMode,
} from '../types/music';
import { initializeAppearanceOnBoot } from '../theme/themeEngine';
import { rewriteBridgeUrl } from '../services/musicGateway';

export const UI_PREFS_STORAGE_KEY = 'future_music_ui_prefs_v1';
export const STAGE_LAYOUT_STORAGE_KEY = 'future_music_stage_layout_mode';

export interface PersistedUiPrefs {
  volume?: number;
  playMode?: PlayMode;
  eqPreset?: 'harman' | 'flat' | 'vocal' | 'bass' | 'custom';
  eqBands?: EqualizerBand[];
  lyricOffsetMs?: number;
  jevEnabled?: boolean;
  historyTrackIds?: string[];
  rememberPlaybackProgress?: boolean;
  lastTrackSnapshot?: CanonicalTrack;
  lastPlaybackSource?: SourceId;
  lastPlaybackTimeMs?: number;
}

export function loadSavedStageLayoutMode(): StageLayoutMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'combo';
    const saved = window.localStorage.getItem(STAGE_LAYOUT_STORAGE_KEY);
    if (
      saved === 'combo' ||
      saved === 'vinyl' ||
      saved === 'lyrics' ||
      saved === 'editorial'
    ) {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'combo';
}

export function saveSavedStageLayoutMode(mode: StageLayoutMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STAGE_LAYOUT_STORAGE_KEY, mode);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadPersistedUiPrefs(): PersistedUiPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as PersistedUiPrefs;
  } catch {
    return {};
  }
}

let cachedUiPrefs: PersistedUiPrefs | null = null;
let uiPrefsFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleListenersRegistered = false;

function sanitizeUiPrefsPatch(partial: PersistedUiPrefs): PersistedUiPrefs {
  if (!partial.lastTrackSnapshot) return partial;
  return {
    ...partial,
    lastTrackSnapshot: {
      ...partial.lastTrackSnapshot,
      // Strip potentially large word-level lyric arrays from localStorage snapshot
      lyrics: [],
    },
  };
}

export function flushPersistedUiPrefs(): void {
  if (uiPrefsFlushTimer !== null) {
    clearTimeout(uiPrefsFlushTimer);
    uiPrefsFlushTimer = null;
  }
  if (!cachedUiPrefs || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(
      UI_PREFS_STORAGE_KEY,
      JSON.stringify(cachedUiPrefs)
    );
  } catch {
    // ignore storage errors
  }
}

function ensureLifecycleFlushListeners(): void {
  if (lifecycleListenersRegistered || typeof window === 'undefined') return;
  lifecycleListenersRegistered = true;
  window.addEventListener('pagehide', flushPersistedUiPrefs);
  window.addEventListener('beforeunload', flushPersistedUiPrefs);
}

ensureLifecycleFlushListeners();

export function savePersistedUiPrefs(
  partial: PersistedUiPrefs,
  debounceMs = 350
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const base = cachedUiPrefs ?? loadPersistedUiPrefs();
    cachedUiPrefs = { ...base, ...sanitizeUiPrefsPatch(partial) };
    if (uiPrefsFlushTimer !== null) return;
    uiPrefsFlushTimer = setTimeout(() => {
      uiPrefsFlushTimer = null;
      flushPersistedUiPrefs();
    }, debounceMs);
  } catch {
    // ignore storage errors
  }
}

export const initialAppearance = initializeAppearanceOnBoot();
export const initialUiPrefs = loadPersistedUiPrefs();
export const initialRememberPlayback =
  initialUiPrefs.rememberPlaybackProgress ?? true;

export const initialRestoredTrack: CanonicalTrack | null =
  initialRememberPlayback &&
  initialUiPrefs.lastTrackSnapshot &&
  initialUiPrefs.lastTrackSnapshot.id
    ? {
        ...initialUiPrefs.lastTrackSnapshot,
        audioUrl:
          initialUiPrefs.lastTrackSnapshot.audioUrl?.includes(
            '/api/local/stream'
          ) ||
          initialUiPrefs.lastTrackSnapshot.audioUrl?.includes(
            '/api/webdav/stream'
          )
            ? rewriteBridgeUrl(initialUiPrefs.lastTrackSnapshot.audioUrl)
            : undefined,
      }
    : null;
