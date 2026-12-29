import {
  AudioQuality,
  CanonicalTrack,
  LyricLine,
  PlaylistItem,
} from '../../types/music';
import { LruCacheStats } from '../../utils/lruCache';

export interface GatewayTelemetryStats {
  lyricsCache: LruCacheStats;
  resolvedUrlCache: LruCacheStats;
  playlistCache: LruCacheStats;
  recommendationsCache: LruCacheStats;
  inflightCount: number;
  activeAbortChannels: number;
}

export interface HuaweiSessionStatus {
  loggedIn: boolean;
  expired?: boolean;
  snsUserID?: string;
  snsUserId?: string;
  expireTime?: string;
}

export interface NeteaseSessionStatus {
  loggedIn: boolean;
  uid?: string;
  nickname?: string;
  avatarUrl?: string;
  hasCookie?: boolean;
}

export interface WebdavSessionStatus {
  loggedIn: boolean;
  endpoint?: string;
  username?: string;
}

export interface SyncedWebdavLibrary {
  endpoint: string;
  username: string;
  tracks: CanonicalTrack[];
  playlists: PlaylistItem[];
}

export interface SyncedNeteaseLibrary {
  uid: string;
  nickname: string;
  avatarUrl?: string;
  tracks: CanonicalTrack[];
  playlists: PlaylistItem[];
}

export interface ResolvedStreamResult {
  ok: boolean;
  status: number;
  error?: string;
  contentCode?: string;
  streamUrl?: string;
  quality?: AudioQuality;
  formatLabel?: string;
  isPreview?: boolean;
  isVip?: boolean;
  isTrial?: boolean;
  resolvedBy?: string;
  durationSeconds?: number;
  lyrics?: LyricLine[];
}

export interface SyncedHuaweiLibrary {
  snsUserId: string;
  tracks: CanonicalTrack[];
  playlists: PlaylistItem[];
}

export interface LocalScanResult {
  ok: boolean;
  scannedDir: string;
  tracks: CanonicalTrack[];
}

export interface HuaweiRecommendedPlaylistCard {
  id: string;
  sourcePlaylistId: string;
  title: string;
  description: string;
  coverUrl: string;
  trackCount: number;
  playCount: string;
}

export interface HuaweiPlaylistDetailResult {
  ok: boolean;
  playlistId: string;
  sourcePlaylistId: string;
  name: string;
  description: string;
  coverUrl: string;
  tracks: CanonicalTrack[];
}
