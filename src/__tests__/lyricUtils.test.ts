import { describe, expect, it } from 'vitest';
import {
  buildLyricRenderSegments,
  findActiveGlyphAtTime,
  findActiveLyricIndex,
  findActiveWordIndex,
  flattenLineGlyphs,
  lookupActiveLyricState,
  parseLrcLyrics,
} from '../utils/lyricUtils';
import { LyricLine } from '../types/music';

describe('lyricUtils O(log N) line & word binary search and segment builder', () => {
  it('finds active line index accurately across boundary timestamps via binary search', () => {
    const lines: LyricLine[] = [
      { timeMs: 1000, endMs: 3400, text: 'Line 1' },
      { timeMs: 3500, endMs: 7900, text: 'Line 2' },
      { timeMs: 8000, endMs: 11900, text: 'Line 3' },
      { timeMs: 12000, endMs: 15000, text: 'Line 4' },
    ];

    expect(findActiveLyricIndex([], 2000)).toBe(-1);
    expect(findActiveLyricIndex(lines, 500)).toBe(0);
    expect(findActiveLyricIndex(lines, 1000)).toBe(0);
    expect(findActiveLyricIndex(lines, 3499)).toBe(0);
    expect(findActiveLyricIndex(lines, 3500)).toBe(1);
    expect(findActiveLyricIndex(lines, 7999)).toBe(1);
    expect(findActiveLyricIndex(lines, 8000)).toBe(2);
    expect(findActiveLyricIndex(lines, 99999)).toBe(3);
  });

  it('memoizes segments per LyricLine and splits multi-word English tokens at whitespace', () => {
    const line: LyricLine = {
      timeMs: 1000,
      endMs: 4000,
      text: 'Hello world',
      words: [
        { text: 'Hello world', startMs: 1000, endMs: 2500 },
        { text: ' ', startMs: 2500, endMs: 2550 },
        { text: 'again', startMs: 2600, endMs: 3400 },
      ],
    };

    const segs1 = buildLyricRenderSegments(line);
    const segs2 = buildLyricRenderSegments(line);
    expect(segs1).toBe(segs2);

    const words = segs1.filter((s) => s.kind === 'word');
    expect(words.map((w) => w.glyphs.map((g) => g.text).join(''))).toEqual([
      'Hello',
      'world',
      'again',
    ]);
  });

  it('performs O(log M) word-level HMRC/TTML glyph binary search and combined lookup', () => {
    const line: LyricLine = {
      timeMs: 2000,
      endMs: 5000,
      text: '愿晚风吹进你心内',
      words: [
        { text: '愿', startMs: 2000, endMs: 2400 },
        { text: '晚风', startMs: 2400, endMs: 3100 },
        { text: '吹进', startMs: 3100, endMs: 3900 },
        { text: '你心内', startMs: 3900, endMs: 4800 },
      ],
    };

    const flat1 = flattenLineGlyphs(line);
    const flat2 = flattenLineGlyphs(line);
    expect(flat1).toBe(flat2);
    expect(flat1.length).toBe(4);

    expect(findActiveWordIndex(line.words!, 1800)).toBe(-1);
    expect(findActiveWordIndex(line.words!, 2000)).toBe(0);
    expect(findActiveWordIndex(line.words!, 2750)).toBe(1);
    expect(findActiveWordIndex(line.words!, 4100)).toBe(3);

    const beforeStart = findActiveGlyphAtTime(line, 1900);
    expect(beforeStart?.state).toBe('upcoming');
    expect(beforeStart?.progress).toBe(0);

    const midSecondGlyph = findActiveGlyphAtTime(line, 2750);
    expect(midSecondGlyph?.glyphIndex).toBe(1);
    expect(midSecondGlyph?.glyph.text).toBe('晚风');
    expect(midSecondGlyph?.state).toBe('active');
    expect(midSecondGlyph!.progress).toBeGreaterThan(0.4);
    expect(midSecondGlyph!.progress).toBeLessThan(0.6);

    const combined = lookupActiveLyricState(
      [{ timeMs: 0, endMs: 1800, text: 'Intro' }, line],
      3500
    );
    expect(combined.lineIndex).toBe(1);
    expect(combined.activeGlyph?.glyph.text).toBe('吹进');
    expect(combined.activeGlyph?.state).toBe('active');
  });

  it('parses standard & enhanced LRC with bilingual O(log N) timestamp alignment', () => {
    const rawLrc = [
      '[00:01.00]<00:01.00>拦路雨<00:02.20>偏似雪花',
      '[00:04.50]这风褛我给你磨到有襟花',
    ].join('\n');
    const rawTrans = [
      '[00:01.10]拦路的雨水偏偏像雪花一样飘落',
      '[00:04.50]这件风衣陪你走过太多岁月',
    ].join('\n');

    const parsed = parseLrcLyrics(rawLrc, rawTrans);
    expect(parsed.length).toBe(2);
    expect(parsed[0].words?.length).toBe(2);
    expect(parsed[0].translation).toBe('拦路的雨水偏偏像雪花一样飘落');
    expect(parsed[1].translation).toBe('这件风衣陪你走过太多岁月');
  });
});
