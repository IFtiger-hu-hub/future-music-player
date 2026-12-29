import { StateCreator } from 'zustand';
import {
  CanonicalTrack,
  EqualizerBand,
  FallbackResolutionInfo,
  MergeAuditRecord,
  MusicSourceMeta,
  NavSection,
  PlaylistItem,
  PlayMode,
  SourceId,
  StageLayoutMode,
  ThemeId,
} from '../../types/music';

export interface ToastMessage {
  id: string;
  title: string;
  detail?: string;
  tone: 'default' | 'success' | 'warning';
}

export interface PerformanceStats {
  trackCount: number;
  playlistCount: number;
  queueCount: number;
  favoriteCount: number;
  streamCacheSize: number;
  streamCacheMax: number;
  gatewayLyricsCacheSize: number;
  gatewayUrlCacheSize: number;
  inflightRequests: number;
  estimatedTrackMemoryKb: number;
}

export interface UiSlice {
  activeNav: NavSection;
  activeSourceFilter: 'all' | SourceId;
  selectedPlaylistId: string | null;
  searchQuery: string;
  searchHistory: string[];

  isStageOpen: boolean;
  isCommandPaletteOpen: boolean;
  isPlayQueueOpen: boolean;
  isHuaweiAuthModalOpen: boolean;
  isNeteaseModalOpen: boolean;
  isWebdavModalOpen: boolean;
  isImportModalOpen: boolean;
  isSyncingHuawei: boolean;
  isSyncingNetease: boolean;
  isSyncingWebdav: boolean;
  isResolvingAudio: boolean;
  isBuffering: boolean;
  isLoadingPlaylistDetail: boolean;
  isSearchingCloud: boolean;
  isScanningLocal: boolean;

  toasts: ToastMessage[];

  setActiveNav: (nav: NavSection) => void;
  setActiveSourceFilter: (source: 'all' | SourceId) => void;
  setSelectedPlaylistId: (id: string | null) => void;
  setSearchQuery: (q: string) => void;
  addSearchHistory: (keyword: string) => void;
  removeSearchHistory: (keyword: string) => void;
  clearSearchHistory: () => void;
  setStageOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setPlayQueueOpen: (open: boolean) => void;
  setHuaweiAuthModalOpen: (open: boolean) => void;
  setNeteaseModalOpen: (open: boolean) => void;
  setWebdavModalOpen: (open: boolean) => void;
  setImportModalOpen: (open: boolean) => void;
  setIsBuffering: (buffering: boolean) => void;
  pushToast: (
    title: string,
    detail?: string,
    tone?: 'default' | 'success' | 'warning'
  ) => void;
  dismissToast: (id: string) => void;
}

export interface EqSettingsSlice {
  themeId: ThemeId;
  stageLayoutMode: StageLayoutMode;
  fontScale: number;
  customAccent: string | null;
  isDesktopLyricOpen: boolean;
  isDesktopLyricLocked: boolean;
  eqPreset: 'harman' | 'flat' | 'vocal' | 'bass' | 'custom';
  eqBands: EqualizerBand[];
  lyricOffsetMs: number;
  jevEnabled: boolean;
  jevEndpoint: string;
  jevModel: string;
  mergeAudits: MergeAuditRecord[];
  fallbackPriority: SourceId[];

  setDesktopLyricOpen: (open: boolean) => void;
  setDesktopLyricLocked: (locked: boolean) => void;
  setThemeId: (themeId: ThemeId) => void;
  setStageLayoutMode: (mode: StageLayoutMode) => void;
  setFontScale: (scale: number) => void;
  setCustomAccent: (accent: string | null) => void;
  resetAppearance: (targetThemeId?: ThemeId) => void;
  setEqBandGain: (freqHz: number, gainDb: number) => void;
  applyEqPreset: (preset: 'harman' | 'flat' | 'vocal' | 'bass') => void;
  adjustLyricOffset: (deltaMs: number) => void;
  setJevEnabled: (enabled: boolean) => void;
  revokeMergeDecision: (mergeId: string) => void;
}

export interface LibrarySlice {
  tracks: CanonicalTrack[];
  playlists: PlaylistItem[];
  historyTrackIds: string[];

  createLocalPlaylist: (name: string, description: string) => void;
  renameLocalPlaylist: (id: string, name: string, description?: string) => void;
  deleteLocalPlaylist: (id: string) => void;
  addTrackToLocalPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackFromLocalPlaylist: (playlistId: string, trackId: string) => void;
  openCuratedPlaylist: (spec: {
    id: string;
    sourcePlaylistId?: string;
    name: string;
    description: string;
    coverUrl: string;
    trackIds: string[];
    kind?: 'local' | 'imported';
    autoPlayFirst?: boolean;
  }) => Promise<void>;
  toggleFavorite: (trackId: string) => void;
  clearHistory: () => void;
  hydrateLibraryFromSqlite: () => Promise<void>;
}

export interface SourcesSlice {
  sources: MusicSourceMeta[];

  searchHuaweiCatalog: (query: string) => Promise<void>;
  triggerHuaweiSync: () => Promise<void>;
  completeHuaweiReauth: (accountLabel: string) => void;
  syncNeteaseByUid: (uid: string, cookie?: string) => Promise<void>;
  syncNeteasePublicPlaylist: (playlistIdOrUrl: string) => Promise<void>;
  syncWebdavLibrary: (
    endpoint: string,
    username?: string,
    password?: string
  ) => Promise<void>;
  ensureNeteaseContentLoaded: () => Promise<void>;
  toggleSourceLogin: (sourceId: SourceId) => void;
  scanLocalFolder: () => void;
}

export interface PlaybackSlice {
  currentTrack: CanonicalTrack;
  activeSourceForPlayback: SourceId;
  activeFallback: FallbackResolutionInfo | null;
  isPlaying: boolean;
  currentTimeMs: number;
  volume: number;
  qualityPreference: 'lossless' | 'hires' | 'standard';
  rememberPlaybackProgress: boolean;
  lastSwitchDirection: 'next' | 'prev';
  playMode: PlayMode;
  playQueue: CanonicalTrack[];
  pendingResumeMs: number | null;
  playbackContextTrackIds: string[] | null;

  setRememberPlaybackProgress: (enabled: boolean) => void;
  setVolume: (vol: number) => void;
  resolveTrackStream: (
    track: CanonicalTrack,
    source?: SourceId,
    autoPlay?: boolean
  ) => Promise<void>;
  playTrack: (track: CanonicalTrack, preferredSource?: SourceId) => void;
  playTrackList: (
    tracks: CanonicalTrack[],
    startIndex?: number,
    shuffle?: boolean
  ) => void;
  playFromQueue: (trackId: string) => void;
  consumePendingResumeMs: () => number | null;
  setPendingResumeMs: (ms: number | null) => void;
  togglePlay: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  setCurrentTimeMs: (ms: number) => void;
  setTrackDurationSeconds: (trackId: string, seconds: number) => void;
  seekToMs: (ms: number) => void;
  tickProgress: (deltaMs: number) => void;
  switchPlaybackSource: (source: SourceId) => void;
  setPlayMode: (mode: PlayMode) => void;
  cyclePlayMode: () => void;
  addToQueue: (track: CanonicalTrack) => void;
  playNextInQueue: (track: CanonicalTrack) => void;
  removeFromQueue: (trackId: string) => void;
  clearQueue: () => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
}

export type PlayerState = UiSlice &
  EqSettingsSlice &
  LibrarySlice &
  SourcesSlice &
  PlaybackSlice;

export type PlayerSliceCreator<T> = StateCreator<PlayerState, [], [], T>;
