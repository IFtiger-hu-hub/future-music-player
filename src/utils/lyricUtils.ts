import { LyricLine, LyricWord } from '../types/music';

export interface RenderGlyph {
  text: string;
  startMs: number;
  endMs: number;
}

export type RenderSegment =
  | {
      kind: 'space';
      text: string;
    }
  | {
      kind: 'word';
      nowrap: boolean;
      glyphs: RenderGlyph[];
    };

export interface FlattenedLyricGlyph {
  glyphIndex: number;
  segmentIndex: number;
  glyphInSegmentIndex: number;
  text: string;
  startMs: number;
  endMs: number;
}

export interface ActiveGlyphLookupResult {
  glyphIndex: number;
  segmentIndex: number;
  glyphInSegmentIndex: number;
  glyph: FlattenedLyricGlyph;
  state: 'passed' | 'active' | 'upcoming';
  progress: number;
}

export interface ActiveLyricLookupResult {
  lineIndex: number;
  line: LyricLine | null;
  activeGlyph: ActiveGlyphLookupResult | null;
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const renderSegmentsCache = new WeakMap<LyricLine, RenderSegment[]>();
const flattenedGlyphsCache = new WeakMap<LyricLine, FlattenedLyricGlyph[]>();

/**
 * Finds the active lyric line index for the given playback timestamp using O(log N) binary search.
 * Keeps the current line active during instrumental breaths/gaps between lines
 * instead of jumping back to line 0 when `effectiveTimeMs >= line.endMs`.
 */
export function findActiveLyricIndex(
  lyrics: readonly LyricLine[],
  effectiveTimeMs: number
): number {
  if (!lyrics || lyrics.length === 0) return -1;
  let lo = 0;
  let hi = lyrics.length - 1;
  let activeIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lyrics[mid].timeMs <= effectiveTimeMs) {
      activeIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return activeIdx;
}

/**
 * Finds the active word/token index within a sorted `LyricWord[]` array using O(log M) binary search.
 * Returns -1 if `words` is empty or `effectiveTimeMs` precedes the first word's `startMs`.
 */
export function findActiveWordIndex(
  words: readonly Pick<LyricWord, 'startMs' | 'endMs'>[],
  effectiveTimeMs: number
): number {
  if (!words || words.length === 0) return -1;
  if (effectiveTimeMs < words[0].startMs) return -1;

  let lo = 0;
  let hi = words.length - 1;
  let candidate = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (words[mid].startMs <= effectiveTimeMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return candidate;
}

/**
 * Computes smooth karaoke sweep state & progress (0..1) for a single glyph/word token.
 * Uses a smootherstep curve so intra-word sweeps feel fluid at 60fps.
 */
export function computeGlyphKaraokeState(
  startMs: number,
  endMs: number,
  effectiveTimeMs: number
): {
  state: 'passed' | 'active' | 'upcoming';
  progress: number;
} {
  if (effectiveTimeMs >= endMs) {
    return { state: 'passed', progress: 1 };
  }
  if (effectiveTimeMs <= startMs) {
    return { state: 'upcoming', progress: 0 };
  }
  const duration = Math.max(1, endMs - startMs);
  const t = Math.max(0, Math.min(1, (effectiveTimeMs - startMs) / duration));
  const smooth = t * t * t * (t * (t * 6 - 15) + 10);
  return { state: 'active', progress: smooth };
}

/**
 * Normalizes and groups a line's word/syllable/character tokens into render segments (memoized per LyricLine).
 * 1. Preserves exact spaces from HMRC (`" "` tokens or leading/trailing spaces).
 * 2. Reconstructs spaces from `line.text` ONLY if all tokens lack whitespace (e.g. trimmed TTML).
 * 3. Clamps overlapping `endMs` against the next spoken token (skipping space-only tokens) so
 *    multiple glyphs never highlight simultaneously and space tokens never prematurely clip words.
 * 4. Groups contiguous Latin/non-CJK sub-word tokens into `nowrap` word units, splitting multi-word
 *    phrase tokens at internal whitespace so lines wrap cleanly.
 */
export function buildLyricRenderSegments(line: LyricLine): RenderSegment[] {
  const cached = renderSegmentsCache.get(line);
  if (cached) return cached;

  const rawWords = line.words;
  if (!rawWords || rawWords.length === 0) {
    return [];
  }

  // Step 1: If no token contains whitespace but `line.text` has spaces, restore spaces by aligning with `line.text`
  const hasAnyWhitespace = rawWords.some((w) => /\s/.test(w.text));
  const alignedWords: LyricWord[] = [];

  if (!hasAnyWhitespace && /\s/.test(line.text)) {
    let cursor = 0;
    for (const w of rawWords) {
      if (!w.text) continue;
      const foundIdx = line.text.indexOf(w.text, cursor);
      let prefixSpace = '';
      if (foundIdx > cursor && /\s/.test(line.text.slice(cursor, foundIdx))) {
        prefixSpace = ' ';
      }
      alignedWords.push({
        text: prefixSpace + w.text,
        startMs: w.startMs,
        endMs: w.endMs,
      });
      if (foundIdx >= 0) {
        cursor = foundIdx + w.text.length;
      }
    }
  } else {
    for (const w of rawWords) {
      if (!w.text) continue;
      alignedWords.push({ ...w });
    }
  }

  // Step 2: Clamp sequential `endMs` against next non-whitespace token so fast tokens never overlap
  const normalizedWords: LyricWord[] = alignedWords.map((w, i) => {
    const startMs = w.startMs;
    if (/^\s+$/.test(w.text)) {
      return { text: w.text, startMs, endMs: Math.max(startMs + 1, w.endMs) };
    }
    let nextSpoken: LyricWord | undefined;
    for (let j = i + 1; j < alignedWords.length; j++) {
      if (!/^\s+$/.test(alignedWords[j].text)) {
        nextSpoken = alignedWords[j];
        break;
      }
    }
    let endMs = Math.max(startMs + 10, w.endMs);
    if (nextSpoken && endMs > nextSpoken.startMs) {
      endMs = nextSpoken.startMs > startMs ? nextSpoken.startMs : startMs + 1;
    }
    return {
      text: w.text,
      startMs,
      endMs,
    };
  });

  // Step 3: Split tokens into atomic pieces (whitespace vs glyphs) and group contiguous Latin sub-words
  const segments: RenderSegment[] = [];
  let currentWordGlyphs: RenderGlyph[] = [];

  const flushWordGroup = () => {
    if (currentWordGlyphs.length > 0) {
      segments.push({
        kind: 'word',
        nowrap: true,
        glyphs: currentWordGlyphs,
      });
      currentWordGlyphs = [];
    }
  };

  const pushSpace = () => {
    flushWordGroup();
    const last = segments[segments.length - 1];
    if (!last || last.kind !== 'space') {
      segments.push({ kind: 'space', text: ' ' });
    }
  };

  const pushNonCjkPiece = (piece: string, startMs: number, endMs: number) => {
    if (!piece) return;
    if (piece.includes('/') && piece.length > 1) {
      const parts = piece.split('/');
      parts.forEach((part, idx) => {
        const isLast = idx === parts.length - 1;
        const pieceText = isLast ? part : `${part}/`;
        if (!pieceText) return;
        currentWordGlyphs.push({
          text: pieceText,
          startMs,
          endMs,
        });
        if (!isLast) {
          flushWordGroup();
        }
      });
    } else {
      currentWordGlyphs.push({
        text: piece,
        startMs,
        endMs,
      });
      if (piece.endsWith('/')) {
        flushWordGroup();
      }
    }
  };

  for (const token of normalizedWords) {
    const raw = token.text;
    if (/^\s+$/.test(raw)) {
      pushSpace();
      continue;
    }

    const leadingSpace = /^\s/.test(raw);
    const trailingSpace = /\s$/.test(raw);
    const core = raw.trim();

    if (leadingSpace) {
      pushSpace();
    }

    if (core) {
      if (CJK_CHAR_RE.test(core)) {
        flushWordGroup();
        segments.push({
          kind: 'word',
          nowrap: false,
          glyphs: [
            {
              text: core,
              startMs: token.startMs,
              endMs: token.endMs,
            },
          ],
        });
      } else if (/\s/.test(core)) {
        // Multi-word phrase token: split internal spaces so words wrap cleanly
        const subParts = core.split(/(\s+)/);
        for (const sp of subParts) {
          if (!sp) continue;
          if (/^\s+$/.test(sp)) {
            pushSpace();
          } else {
            pushNonCjkPiece(sp, token.startMs, token.endMs);
          }
        }
      } else {
        pushNonCjkPiece(core, token.startMs, token.endMs);
      }
    }

    if (trailingSpace) {
      pushSpace();
    }
  }

  flushWordGroup();

  // Trim leading/trailing space segments
  while (segments.length > 0 && segments[0].kind === 'space') {
    segments.shift();
  }
  while (segments.length > 0 && segments[segments.length - 1].kind === 'space') {
    segments.pop();
  }

  renderSegmentsCache.set(line, segments);
  return segments;
}

/**
 * Returns a WeakMap-memoized flat monotonic index of all non-space glyphs in `line`
 * so word-level HMRC/TTML/YRC karaoke sweep lookups run in O(log M) via binary search.
 */
export function flattenLineGlyphs(line: LyricLine): FlattenedLyricGlyph[] {
  const cached = flattenedGlyphsCache.get(line);
  if (cached) return cached;

  const segments = buildLyricRenderSegments(line);
  if (segments.length === 0) return [];

  const flat: FlattenedLyricGlyph[] = [];
  segments.forEach((seg, segmentIndex) => {
    if (seg.kind !== 'word') return;
    seg.glyphs.forEach((g, glyphInSegmentIndex) => {
      flat.push({
        glyphIndex: flat.length,
        segmentIndex,
        glyphInSegmentIndex,
        text: g.text,
        startMs: g.startMs,
        endMs: g.endMs,
      });
    });
  });

  flattenedGlyphsCache.set(line, flat);
  return flat;
}

/**
 * O(log M) binary search for the active word/glyph within a `LyricLine` (HMRC / TTML / YRC / ELRC).
 * Because `buildLyricRenderSegments` clamps sequential `endMs` monotonically, every glyph before
 * `glyphIndex` is guaranteed `'passed'` (progress = 1) and every glyph after is `'upcoming'` (progress = 0).
 */
export function findActiveGlyphAtTime(
  line: LyricLine,
  effectiveTimeMs: number
): ActiveGlyphLookupResult | null {
  const glyphs = flattenLineGlyphs(line);
  if (glyphs.length === 0) return null;

  if (effectiveTimeMs <= glyphs[0].startMs) {
    return {
      glyphIndex: 0,
      segmentIndex: glyphs[0].segmentIndex,
      glyphInSegmentIndex: glyphs[0].glyphInSegmentIndex,
      glyph: glyphs[0],
      state: 'upcoming',
      progress: 0,
    };
  }

  const idx = findActiveWordIndex(glyphs, effectiveTimeMs);
  const safeIdx = Math.max(0, idx);
  const target = glyphs[safeIdx];
  const { state, progress } = computeGlyphKaraokeState(
    target.startMs,
    target.endMs,
    effectiveTimeMs
  );

  return {
    glyphIndex: safeIdx,
    segmentIndex: target.segmentIndex,
    glyphInSegmentIndex: target.glyphInSegmentIndex,
    glyph: target,
    state,
    progress,
  };
}

/**
 * Combined O(log N + log M) lookup returning both the active line and active intra-line word/glyph state.
 */
export function lookupActiveLyricState(
  lyrics: readonly LyricLine[],
  effectiveTimeMs: number
): ActiveLyricLookupResult {
  const lineIndex = findActiveLyricIndex(lyrics, effectiveTimeMs);
  if (lineIndex < 0 || lineIndex >= lyrics.length) {
    return { lineIndex: -1, line: null, activeGlyph: null };
  }
  const line = lyrics[lineIndex];
  const activeGlyph =
    line.words && line.words.length > 0
      ? findActiveGlyphAtTime(line, effectiveTimeMs)
      : null;
  return {
    lineIndex,
    line,
    activeGlyph,
  };
}

const LRC_LINE_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const ELRC_WORD_TAG_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>([^<]*)/g;

function parseTimestampToMs(minStr: string, secStr: string, fracStr?: string): number {
  const mins = Number.parseInt(minStr, 10) || 0;
  const secs = Number.parseInt(secStr, 10) || 0;
  let ms = 0;
  if (fracStr) {
    if (fracStr.length === 1) ms = Number.parseInt(fracStr, 10) * 100;
    else if (fracStr.length === 2) ms = Number.parseInt(fracStr, 10) * 10;
    else ms = Number.parseInt(fracStr.slice(0, 3), 10);
  }
  return mins * 60_000 + secs * 1000 + ms;
}

/**
 * Parses standard LRC and Enhanced LRC (`<mm:ss.xx>word`) with optional translation LRC,
 * aligning bilingual lines via O(log N) binary search within a +/- 450ms tolerance window.
 */
export function parseLrcLyrics(
  rawLrc: string,
  rawTranslationLrc?: string
): LyricLine[] {
  if (!rawLrc || !rawLrc.trim()) return [];

  const entries: Array<{
    timeMs: number;
    text: string;
    words?: LyricWord[];
  }> = [];

  for (const rawRow of rawLrc.split(/\r?\n/)) {
    const row = rawRow.trim();
    if (!row) continue;

    LRC_LINE_TAG_RE.lastIndex = 0;
    const lineTimes: number[] = [];
    let lastTagEnd = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_LINE_TAG_RE.exec(row)) !== null) {
      if (match.index > lastTagEnd && row.slice(lastTagEnd, match.index).trim() !== '') {
        break;
      }
      lineTimes.push(parseTimestampToMs(match[1], match[2], match[3]));
      lastTagEnd = LRC_LINE_TAG_RE.lastIndex;
    }

    if (lineTimes.length === 0) continue;
    const body = row.slice(lastTagEnd).trim();
    if (!body) continue;

    ELRC_WORD_TAG_RE.lastIndex = 0;
    const rawWordTokens: Array<{ startMs: number; text: string }> = [];
    let wordMatch: RegExpExecArray | null;
    while ((wordMatch = ELRC_WORD_TAG_RE.exec(body)) !== null) {
      const tokenText = wordMatch[4];
      if (tokenText) {
        rawWordTokens.push({
          startMs: parseTimestampToMs(wordMatch[1], wordMatch[2], wordMatch[3]),
          text: tokenText,
        });
      }
    }

    const plainText =
      rawWordTokens.length > 0
        ? rawWordTokens.map((w) => w.text).join('').trim()
        : body;

    if (!plainText) continue;

    for (const timeMs of lineTimes) {
      const words: LyricWord[] | undefined =
        rawWordTokens.length > 0
          ? rawWordTokens.map((w, idx) => ({
              text: w.text,
              startMs: w.startMs,
              endMs:
                idx + 1 < rawWordTokens.length
                  ? Math.max(w.startMs + 20, rawWordTokens[idx + 1].startMs)
                  : w.startMs + 400,
            }))
          : undefined;
      entries.push({ timeMs, text: plainText, words });
    }
  }

  if (entries.length === 0) return [];
  entries.sort((a, b) => a.timeMs - b.timeMs);

  const lines: LyricLine[] = entries.map((entry, idx) => {
    const nextStart =
      idx + 1 < entries.length ? entries[idx + 1].timeMs : entry.timeMs + 5000;
    const endMs = Math.max(entry.timeMs + 200, nextStart);
    if (entry.words && entry.words.length > 0) {
      const lastWord = entry.words[entry.words.length - 1];
      lastWord.endMs = Math.min(Math.max(lastWord.startMs + 50, lastWord.endMs), endMs);
    }
    return {
      timeMs: entry.timeMs,
      endMs,
      text: entry.text,
      words: entry.words,
    };
  });

  if (rawTranslationLrc && rawTranslationLrc.trim()) {
    for (const rawRow of rawTranslationLrc.split(/\r?\n/)) {
      const row = rawRow.trim();
      if (!row) continue;
      LRC_LINE_TAG_RE.lastIndex = 0;
      const transTimes: number[] = [];
      let lastTagEnd = 0;
      let m: RegExpExecArray | null;
      while ((m = LRC_LINE_TAG_RE.exec(row)) !== null) {
        transTimes.push(parseTimestampToMs(m[1], m[2], m[3]));
        lastTagEnd = LRC_LINE_TAG_RE.lastIndex;
      }
      const transText = row.slice(lastTagEnd).trim();
      if (!transText || transText === '//') continue;

      for (const tMs of transTimes) {
        const idx = findActiveLyricIndex(lines, tMs + 200);
        if (idx >= 0 && Math.abs(lines[idx].timeMs - tMs) <= 450) {
          lines[idx].translation = transText;
        }
      }
    }
  }

  return lines;
}
