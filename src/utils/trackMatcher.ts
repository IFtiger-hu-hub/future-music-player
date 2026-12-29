import { CanonicalTrack, SourceBinding, SourceId } from '../types/music';

export interface TrackVersionSignature {
  live: boolean;
  remix: boolean;
  acoustic: boolean;
  instrumental: boolean;
  cover: boolean;
  demo: boolean;
  edition: string;
}

const GENERAL_PUNCT_RE =
  /[\s!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~（）【】《》「」『』、，。：；！？·・—～‘’“”…]/g;

const ASCII_VERSION_MARKERS = [
  'live',
  'remix',
  'acoustic',
  'unplugged',
  'instrumental',
  'offvocal',
  'cover',
  'demo',
  'remaster',
  'remastered',
] as const;

const CJK_VERSION_MARKERS = [
  '现场版',
  '现场',
  '演唱会',
  '混音版',
  '混音',
  '不插电',
  '伴奏',
  '纯音乐',
  '翻唱',
  '小样',
  '合唱版',
  '合唱',
  '重生版',
  '重制版',
  '重置版',
  '加速版',
  '慢速版',
  'dj版',
] as const;

/**
 * Normalizes full-width ASCII to half-width, lowercases, and strips punctuation/whitespace.
 * Mirrors `matcher.rs::fold`.
 */
export function foldTrackText(text: string): string {
  if (!text) return '';
  let normalized = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xff01 && code <= 0xff5e) {
      normalized += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      normalized += ' ';
    } else {
      normalized += text[i];
    }
  }
  return normalized.toLowerCase().replace(GENERAL_PUNCT_RE, '');
}

function hasAsciiWord(haystackLower: string, word: string): boolean {
  const re = new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`);
  return re.test(haystackLower);
}

export function detectTrackVersion(
  title: string,
  album?: string,
  explicitVersion?: string
): string {
  const parts = [title, album || '', explicitVersion || ''];
  let live = false;
  let remix = false;
  let acoustic = false;
  let instrumental = false;
  let cover = false;
  let demo = false;
  let edition = '';

  parts.forEach((raw, idx) => {
    const lower = raw.toLowerCase();
    const isPrimary = idx === 0;
    if (
      hasAsciiWord(lower, 'live') ||
      lower.includes('现场') ||
      (isPrimary && lower.includes('演唱会'))
    ) {
      live = true;
    }
    if (
      hasAsciiWord(lower, 'remix') ||
      lower.includes('混音') ||
      lower.includes('dj版')
    ) {
      remix = true;
    }
    if (
      hasAsciiWord(lower, 'acoustic') ||
      hasAsciiWord(lower, 'unplugged') ||
      lower.includes('不插电')
    ) {
      acoustic = true;
    }
    if (
      hasAsciiWord(lower, 'instrumental') ||
      hasAsciiWord(lower, 'offvocal') ||
      lower.includes('伴奏') ||
      lower.includes('纯音乐')
    ) {
      instrumental = true;
    }
    if (hasAsciiWord(lower, 'cover') || lower.includes('翻唱')) {
      cover = true;
    }
    if (hasAsciiWord(lower, 'demo') || lower.includes('小样')) {
      demo = true;
    }
    if (!edition) {
      if (lower.includes('合唱版') || (isPrimary && lower.includes('合唱'))) {
        edition = 'chorus';
      } else if (lower.includes('重生版')) {
        edition = 'reborn';
      } else if (
        lower.includes('重制版') ||
        lower.includes('重置版') ||
        hasAsciiWord(lower, 'remaster') ||
        hasAsciiWord(lower, 'remastered')
      ) {
        edition = 'remaster';
      } else if (lower.includes('加速版')) {
        edition = 'speedup';
      } else if (lower.includes('慢速版')) {
        edition = 'slow';
      }
    }
  });

  const tags: string[] = [];
  if (live) tags.push('live');
  if (remix) tags.push('remix');
  if (acoustic) tags.push('acoustic');
  if (instrumental) tags.push('instrumental');
  if (cover) tags.push('cover');
  if (demo) tags.push('demo');
  if (edition) tags.push(edition);
  return tags.length > 0 ? tags.join('+') : 'studio';
}

export function cleanTrackTitle(title: string): string {
  if (!title) return '';
  let out = '';
  let depth = 0;
  for (const ch of title) {
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') {
      depth += 1;
    } else if (ch === ')' || ch === '）' || ch === ']' || ch === '】') {
      if (depth > 0) depth -= 1;
    } else if (depth === 0) {
      out += ch;
    }
  }
  let lower = out.trim().toLowerCase();
  if (!lower) {
    lower = title.replace(/[()（）[\]【】]/g, ' ').toLowerCase();
  }
  for (const marker of CJK_VERSION_MARKERS) {
    lower = lower.split(marker).join(' ');
  }
  for (const marker of ASCII_VERSION_MARKERS) {
    const re = new RegExp(`(^|[^a-z0-9])${marker}(?=[^a-z0-9]|$)`, 'g');
    lower = lower.replace(re, '$1 ');
  }
  return lower.trim().replace(/\s+/g, ' ');
}

export function computeTitleKey(title: string): string {
  return foldTrackText(cleanTrackTitle(title));
}

export function computeTitleSimilarity(keyA: string, keyB: string): number {
  if (!keyA || !keyB) return 0;
  if (keyA === keyB) return 1;
  if (keyA.length === 1 || keyB.length === 1) {
    const shorter = keyA.length <= keyB.length ? keyA : keyB;
    const longer = keyA.length <= keyB.length ? keyB : keyA;
    return longer.includes(shorter)
      ? (2 * shorter.length) / (keyA.length + keyB.length)
      : 0;
  }
  const bigramsA = new Set<string>();
  for (let i = 0; i < keyA.length - 1; i++) {
    bigramsA.add(keyA.slice(i, i + 2));
  }
  const bigramsB = new Set<string>();
  for (let i = 0; i < keyB.length - 1; i++) {
    bigramsB.add(keyB.slice(i, i + 2));
  }
  if (bigramsA.size === 0 || bigramsB.size === 0) return 0;
  let hits = 0;
  for (const bg of bigramsA) {
    if (bigramsB.has(bg)) hits += 1;
  }
  return (2 * hits) / (bigramsA.size + bigramsB.size);
}

export function extractNormalizedArtists(artists: readonly string[]): string[] {
  const set = new Set<string>();
  for (const raw of artists) {
    const cleaned = raw
      .toLowerCase()
      .replace(/\s+(featuring|feat\.?|ft\.?)\s+/g, '/');
    for (const part of cleaned.split(/[/&,，、;；+|]/)) {
      const folded = foldTrackText(part.trim());
      if (folded) set.add(folded);
    }
  }
  return Array.from(set);
}

export function computeArtistOverlap(
  artistsA: readonly string[],
  artistsB: readonly string[]
): number {
  const left = extractNormalizedArtists(artistsA);
  const right = extractNormalizedArtists(artistsB);
  if (left.length === 0 && right.length === 0) return 0.5;
  if (left.length === 0 || right.length === 0) return 0.35;
  const rightSet = new Set(right);
  let hits = 0;
  for (const a of left) {
    if (rightSet.has(a)) hits += 1;
  }
  return hits / Math.min(left.length, right.length);
}

export function computeDurationSimilarity(secA?: number, secB?: number): number {
  if (
    typeof secA === 'number' &&
    secA > 0 &&
    typeof secB === 'number' &&
    secB > 0
  ) {
    const delta = Math.abs(secA - secB);
    if (delta <= 2) return 1;
    if (delta >= 15) return 0;
    return 1 - (delta - 2) / 13;
  }
  return 0.5;
}

export function computeTrackMatchScore(
  a: CanonicalTrack,
  b: CanonicalTrack
): number {
  const verA = detectTrackVersion(a.title, a.album, a.version);
  const verB = detectTrackVersion(b.title, b.album, b.version);
  if (verA !== verB) return 0;

  const keyA = computeTitleKey(a.title);
  const keyB = computeTitleKey(b.title);
  const tSim = computeTitleSimilarity(keyA, keyB);
  if (tSim < 0.82) return 0;

  const artistSim = computeArtistOverlap(a.artists, b.artists);
  if (artistSim <= 0) return 0;

  const durSim = computeDurationSimilarity(
    a.durationSeconds,
    b.durationSeconds
  );
  const albA = foldTrackText(a.album || '');
  const albB = foldTrackText(b.album || '');
  const albSim =
    albA && albB
      ? albA === albB
        ? 1
        : computeTitleSimilarity(albA, albB) * 0.5
      : 0.5;

  return 0.5 * tSim + 0.3 * artistSim + 0.12 * durSim + 0.08 * albSim;
}

export interface AuthorizedFallbackMatch {
  track: CanonicalTrack;
  binding: SourceBinding;
  score: number;
}

/**
 * Selects the best authorized full-access binding (`local` / `webdav` / `huawei`, or full `netease`)
 * from candidate tracks according to `fallbackPriority` and match score >= 0.85.
 */
export function selectBestAuthorizedMatch(
  target: CanonicalTrack,
  candidates: readonly CanonicalTrack[],
  fallbackPriority: readonly SourceId[],
  excludeSources: ReadonlySet<SourceId> = new Set(['netease'])
): AuthorizedFallbackMatch | null {
  let best: AuthorizedFallbackMatch | null = null;

  for (const candidate of candidates) {
    if (candidate.id === target.id) continue;
    const score = computeTrackMatchScore(target, candidate);
    if (score < 0.85) continue;

    for (const binding of candidate.bindings) {
      if (binding.access !== 'full') continue;
      if (excludeSources.has(binding.source)) continue;

      if (!best) {
        best = { track: candidate, binding, score };
        continue;
      }

      const currPrio = fallbackPriority.indexOf(binding.source);
      const bestPrio = fallbackPriority.indexOf(best.binding.source);
      const safeCurrPrio = currPrio === -1 ? 999 : currPrio;
      const safeBestPrio = bestPrio === -1 ? 999 : bestPrio;

      if (
        safeCurrPrio < safeBestPrio ||
        (safeCurrPrio === safeBestPrio && score > best.score)
      ) {
        best = { track: candidate, binding, score };
      }
    }
  }

  return best;
}
