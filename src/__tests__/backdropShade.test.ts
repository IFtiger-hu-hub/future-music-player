import { describe, expect, it } from 'vitest';
import {
  deriveSleevePalette,
  parseHexRgb,
  pickAccent,
  relativeLuma,
  shadeBackdropPixel,
} from '../components/backdropShade';

const teal = { r: 72, g: 214, b: 196 };

describe('backdrop shade', () => {
  it('keeps a white field tinted by a teal accent instead of neutral gray', () => {
    const shaded = shadeBackdropPixel(248, 248, 248, teal);
    const luma = relativeLuma(shaded.r, shaded.g, shaded.b);
    expect(shaded.g).toBeGreaterThan(shaded.r + 28);
    expect(shaded.b).toBeGreaterThan(shaded.r + 18);
    expect(luma).toBeGreaterThan(110);
    expect(luma).toBeLessThan(175);
  });

  it('does not lift a dark cover into a bright fog', () => {
    const shaded = shadeBackdropPixel(42, 74, 36, { r: 90, g: 120, b: 40 });
    const luma = relativeLuma(shaded.r, shaded.g, shaded.b);
    expect(luma).toBeLessThan(95);
    expect(shaded.g).toBeGreaterThan(shaded.r);
  });

  it('picks the saturated motif rather than the white field', () => {
    const accent = pickAccent([
      { r: 250, g: 250, b: 250 },
      { r: 248, g: 246, b: 247 },
      teal,
    ]);
    expect(accent).toEqual(teal);
  });

  it('parses 3-digit and 6-digit hex colors', () => {
    expect(parseHexRgb('#f0a')).toEqual({ r: 255, g: 0, b: 170 });
    expect(parseHexRgb('#3F1D2B')).toEqual({ r: 63, g: 29, b: 43 });
    expect(parseHexRgb('invalid')).toBeNull();
  });

  it('derives a rich dark sleeve palette with high white-text contrast from chromatic covers', () => {
    const crimsonSleeve = deriveSleevePalette({ r: 230, g: 35, b: 68 });
    const crimsonBase = parseHexRgb(crimsonSleeve.baseHex)!;
    const crimsonLuma = relativeLuma(crimsonBase.r, crimsonBase.g, crimsonBase.b);
    expect(crimsonBase.r).toBeGreaterThan(crimsonBase.g + 25);
    expect(crimsonLuma).toBeGreaterThanOrEqual(34);
    expect(crimsonLuma).toBeLessThanOrEqual(86);

    const tealSleeve = deriveSleevePalette(teal);
    const tealBase = parseHexRgb(tealSleeve.baseHex)!;
    const tealLuma = relativeLuma(tealBase.r, tealBase.g, tealBase.b);
    expect(tealBase.g).toBeGreaterThan(tealBase.r + 20);
    expect(tealLuma).toBeGreaterThanOrEqual(34);
    expect(tealLuma).toBeLessThanOrEqual(86);
  });

  it('falls back to a matte charcoal sleeve for near-grayscale covers', () => {
    expect(deriveSleevePalette({ r: 210, g: 210, b: 210 })).toEqual({
      baseHex: '#23242A',
      deepHex: '#15161B',
      accentHex: '#E5E7EB',
    });
  });
});
