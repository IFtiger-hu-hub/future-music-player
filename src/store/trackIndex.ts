import { CanonicalTrack, PlaylistItem, SourceBinding, SourceId } from '../types/music';
import {
  AuthorizedFallbackMatch,
  computeTitleKey,
  selectBestAuthorizedMatch,
} from '../utils/trackMatcher';

export interface TrackLibraryIndex {
  readonly byId: Map<string, CanonicalTrack>;
  readonly posById: Map<string, number>;
  readonly byTitleKey: Map<string, CanonicalTrack[]>;
  readonly favoriteCount: number;
}

const trackIndexCache = new WeakMap<readonly CanonicalTrack[], TrackLibraryIndex>();
const playlistIndexCache = new WeakMap<
  readonly PlaylistItem[],
  Map<string, PlaylistItem>
>();

/**
 * Builds or retrieves a WeakMap-memoized O(1) index for any `CanonicalTrack[]` snapshot.
 * Automatically stays consistent even if `usePlayerStore.setState({ tracks })` is called externally,
 * and costs 0 allocations on repeated lookups while `tracks` reference is unchanged.
 */
export function getTrackIndex(tracks: readonly CanonicalTrack[]): TrackLibraryIndex {
  const cached = trackIndexCache.get(tracks);
  if (cached) return cached;

  const byId = new Map<string, CanonicalTrack>();
  const posById = new Map<string, number>();
  const byTitleKey = new Map<string, CanonicalTrack[]>();
  let favoriteCount = 0;

  for (let i = 0; i < tracks.length; i++) {
    const trk = tracks[i];
    byId.set(trk.id, trk);
    posById.set(trk.id, i);
    if (trk.isFavorite) favoriteCount += 1;

    const tKey = computeTitleKey(trk.title);
    if (tKey) {
      const bucket = byTitleKey.get(tKey);
      if (bucket) {
        bucket.push(trk);
      } else {
        byTitleKey.set(tKey, [trk]);
      }
    }
  }

  const index: TrackLibraryIndex = {
    byId,
    posById,
    byTitleKey,
    favoriteCount,
  };
  trackIndexCache.set(tracks, index);
  return index;
}

export function getPlaylistIndex(
  playlists: readonly PlaylistItem[]
): Map<string, PlaylistItem> {
  const cached = playlistIndexCache.get(playlists);
  if (cached) return cached;
  const map = new Map<string, PlaylistItem>();
  for (const pl of playlists) {
    map.set(pl.id, pl);
  }
  playlistIndexCache.set(playlists, map);
  return map;
}

/**
 * O(1) lookup of a track by ID.
 */
export function getTrackByIdO1(
  tracks: readonly CanonicalTrack[],
  trackId: string
): CanonicalTrack | undefined {
  if (!trackId || tracks.length === 0) return undefined;
  return getTrackIndex(tracks).byId.get(trackId);
}

/**
 * Resolves an array of `trackIds` into `CanonicalTrack[]` in O(K) using the O(1) Map index
 * instead of O(K * N) nested `.find()` scans.
 */
export function resolveTracksByIdsO1(
  tracks: readonly CanonicalTrack[],
  trackIds: readonly string[]
): CanonicalTrack[] {
  if (trackIds.length === 0 || tracks.length === 0) return [];
  const { byId } = getTrackIndex(tracks);
  const resolved: CanonicalTrack[] = [];
  for (const id of trackIds) {
    const trk = byId.get(id);
    if (trk) resolved.push(trk);
  }
  return resolved;
}

/**
 * Updates a single track in `tracks` by `trackId` in O(1) lookup + single-slot copy-on-write,
 * returning the original `tracks` reference if `trackId` is absent or `updater` returns the same object.
 * Also pre-seeds the `WeakMap` index incrementally when title is unchanged so 10,000+ track libraries
 * don't re-hash all titles on favorite toggle or stream URL resolution!
 */
export function updateTrackInListO1(
  tracks: CanonicalTrack[],
  trackId: string,
  updater: (existing: CanonicalTrack) => CanonicalTrack
): CanonicalTrack[] {
  const prevIndex = getTrackIndex(tracks);
  const pos = prevIndex.posById.get(trackId);
  if (pos === undefined) return tracks;

  const prevTrack = tracks[pos];
  const nextTrack = updater(prevTrack);
  if (nextTrack === prevTrack) return tracks;

  const nextTracks = tracks.slice();
  nextTracks[pos] = nextTrack;

  // Incremental O(1) index propagation when title key is unchanged
  if (prevTrack.title === nextTrack.title) {
    const nextById = new Map(prevIndex.byId);
    nextById.set(trackId, nextTrack);

    const tKey = computeTitleKey(nextTrack.title);
    const nextByTitleKey = new Map(prevIndex.byTitleKey);
    if (tKey) {
      const prevBucket = nextByTitleKey.get(tKey);
      if (prevBucket) {
        nextByTitleKey.set(
          tKey,
          prevBucket.map((item) => (item.id === trackId ? nextTrack : item))
        );
      }
    }

    const favDelta =
      (nextTrack.isFavorite ? 1 : 0) - (prevTrack.isFavorite ? 1 : 0);

    trackIndexCache.set(nextTracks, {
      byId: nextById,
      posById: prevIndex.posById,
      byTitleKey: nextByTitleKey,
      favoriteCount: Math.max(0, prevIndex.favoriteCount + favDelta),
    });
  }

  return nextTracks;
}

/**
 * Merges `SourceBinding[]` arrays without duplicates (`source` + `sourceTrackId`).
 */
export function mergeTrackBindings(
  primary: readonly SourceBinding[],
  secondary: readonly SourceBinding[]
): SourceBinding[] {
  if (secondary.length === 0) return [...primary];
  const merged = [...primary];
  const seen = new Set(primary.map((b) => `${b.source}:${b.sourceTrackId}`));
  for (const b of secondary) {
    const key = `${b.source}:${b.sourceTrackId}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(b);
    }
  }
  return merged;
}

/**
 * Deduplicates and merges incoming tracks into existing tracks in O(N + M) via `Map`,
 * preserving user favorite status, resolved audio URLs, and richer multi-line lyrics.
 */
export function upsertTracksDeduplicated(
  existingTracks: readonly CanonicalTrack[],
  incomingTracks: readonly CanonicalTrack[],
  options?: { prependFresh?: boolean; overwriteExisting?: boolean }
): CanonicalTrack[] {
  if (incomingTracks.length === 0) return existingTracks as CanonicalTrack[];

  const prependFresh = options?.prependFresh ?? false;
  const overwriteExisting = options?.overwriteExisting ?? true;
  const existingIndex = getTrackIndex(existingTracks);

  if (prependFresh && !overwriteExisting) {
    const seenFresh = new Set<string>();
    const fresh: CanonicalTrack[] = [];
    for (const trk of incomingTracks) {
      if (!existingIndex.byId.has(trk.id) && !seenFresh.has(trk.id)) {
        seenFresh.add(trk.id);
        fresh.push(trk);
      }
    }
    return fresh.length > 0
      ? [...fresh, ...existingTracks]
      : (existingTracks as CanonicalTrack[]);
  }

  const map = new Map(existingIndex.byId);
  const prependedIds: string[] = [];

  for (const trk of incomingTracks) {
    const prev = map.get(trk.id);
    if (!prev) {
      map.set(trk.id, trk);
      if (prependFresh) prependedIds.push(trk.id);
      continue;
    }
    if (!overwriteExisting) continue;

    map.set(trk.id, {
      ...trk,
      bindings: mergeTrackBindings(prev.bindings, trk.bindings),
      isFavorite: Boolean(prev.isFavorite || trk.isFavorite),
      audioUrl: prev.audioUrl || trk.audioUrl,
      lyrics: prev.lyrics.length > 1 ? prev.lyrics : trk.lyrics,
    });
  }

  if (!prependFresh || prependedIds.length === 0) {
    return Array.from(map.values());
  }

  const prependedSet = new Set(prependedIds);
  const result: CanonicalTrack[] = [];
  for (const id of prependedIds) {
    const item = map.get(id);
    if (item) result.push(item);
  }
  for (const existing of existingTracks) {
    if (!prependedSet.has(existing.id)) {
      const item = map.get(existing.id);
      if (item) result.push(item);
    }
  }
  return result;
}

/**
 * O(1) average-time cross-source authorized fallback lookup across the loaded library!
 * Uses `byTitleKey` bucket first, falling back to prefix buckets only if exact folded title key misses.
 */
export function findAuthorizedFallbackInLibrary(
  tracks: readonly CanonicalTrack[],
  targetTrack: CanonicalTrack,
  fallbackPriority: readonly SourceId[]
): AuthorizedFallbackMatch | null {
  if (tracks.length === 0) return null;
  const index = getTrackIndex(tracks);
  const tKey = computeTitleKey(targetTrack.title);
  if (!tKey) return null;

  const exactBucket = index.byTitleKey.get(tKey);
  if (exactBucket && exactBucket.length > 0) {
    const match = selectBestAuthorizedMatch(
      targetTrack,
      exactBucket,
      fallbackPriority
    );
    if (match) return match;
  }

  // Secondary check for minor title variations (e.g. subtitle suffix) bounded to matching prefix
  if (tKey.length >= 2) {
    const prefix = tKey.slice(0, 2);
    const nearCandidates: CanonicalTrack[] = [];
    for (const [candidateKey, bucket] of index.byTitleKey.entries()) {
      if (
        candidateKey !== tKey &&
        (candidateKey.startsWith(prefix) || tKey.startsWith(candidateKey.slice(0, 2)))
      ) {
        nearCandidates.push(...bucket);
        if (nearCandidates.length >= 64) break;
      }
    }
    if (nearCandidates.length > 0) {
      return selectBestAuthorizedMatch(
        targetTrack,
        nearCandidates,
        fallbackPriority
      );
    }
  }

  return null;
}
