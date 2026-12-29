export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function relativeLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

/**
 * WCAG 2.x relative luminance (linearized sRGB) for contrast checks against pure white type.
 */
export function wcagLuminance({ r, g, b }: Rgb): number {
  const toLinear = (channel: number) => {
    const s = clampByte(channel) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Contrast ratio of white (#FFFFFF) foreground text over the given RGB backdrop.
 */
export function contrastRatioAgainstWhite(bg: Rgb): number {
  const bgLum = wcagLuminance(bg);
  return 1.05 / (bgLum + 0.05);
}

/**
 * Format an RGB color as an `rgba(r, g, b, alpha)` CSS string with clamped alpha.
 */
export function formatRgbAlpha(rgb: Rgb, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha)
    ? Math.max(0, Math.min(1, Number(alpha.toFixed(3))))
    : 1;
  return `rgba(${clampByte(rgb.r)}, ${clampByte(rgb.g)}, ${clampByte(rgb.b)}, ${safeAlpha})`;
}

/**
 * Dominant vibrant hue swatch, weighted against single-pixel compression fringes
 * when analyzing full cover samples while preserving direct max-chroma behavior for small sets.
 */
export function pickAccent(pixels: Rgb[]): Rgb {
  let maxSat = -1;
  let best: Rgb = { r: 220, g: 80, b: 100 };
  const buckets = Array.from({ length: 12 }, () => ({
    count: 0,
    sumChroma: 0,
    bestChroma: -1,
    bestRgb: best,
  }));
  let chromaticCount = 0;

  for (const { r, g, b } of pixels) {
    const luma = relativeLuma(r, g, b);
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (luma > 24 && luma < 252) {
      if (sat > maxSat) {
        maxSat = sat;
        best = { r, g, b };
      }
      if (sat > 20) {
        chromaticCount++;
        const { h } = rgbToHsl({ r, g, b });
        const bucketIdx = Math.min(11, Math.floor(h * 12));
        const bucket = buckets[bucketIdx];
        bucket.count += 1;
        bucket.sumChroma += sat;
        if (sat > bucket.bestChroma) {
          bucket.bestChroma = sat;
          bucket.bestRgb = { r, g, b };
        }
      }
    }
  }

  if (chromaticCount < 12) {
    return best;
  }

  let bestScore = -1;
  let winner = best;
  for (const bucket of buckets) {
    if (bucket.count === 0) continue;
    const avgChroma = bucket.sumChroma / bucket.count;
    const score = Math.pow(bucket.count, 0.55) * avgChroma;
    if (score > bestScore) {
      bestScore = score;
      winner = bucket.bestRgb;
    }
  }
  return winner;
}

/**
 * Mid-tone the blurred cover so white type stays readable, and lend neutral
 * pixels the cover accent so a small motif on white does not blur into gray.
 */
export function shadeBackdropPixel(
  r: number,
  g: number,
  b: number,
  accent: Rgb
): Rgb {
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  const neutral = sat < 46 ? 1 - sat / 46 : 0;
  const mix = neutral * 0.55;
  const r1 = r + (accent.r - r) * mix;
  const g1 = g + (accent.g - g) * mix;
  const b1 = b + (accent.b - b) * mix;
  const luma1 = relativeLuma(r1, g1, b1);
  const chroma = 1.45;
  const gain = 0.66;
  const bias = 4;
  return {
    r: clampByte((luma1 + (r1 - luma1) * chroma) * gain + bias),
    g: clampByte((luma1 + (g1 - luma1) * chroma) * gain + bias),
    b: clampByte((luma1 + (b1 - luma1) * chroma) * gain + bias),
  };
}

export function glowCss(accent: Rgb): string {
  return `rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.42)`;
}

export interface SleevePalette {
  baseHex: string;
  deepHex: string;
  accentHex: string;
}

/** Parse `#RGB` or `#RRGGBB` hex colors into an RGB triplet. */
export function parseHexRgb(hex: string): Rgb | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  return null;
}

function rgbToHex({ r, g, b }: Rgb): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  h /= 6;
  return { h, s, l };
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s <= 0) {
    const v = clampByte(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    g: clampByte(hue2rgb(p, q, h) * 255),
    b: clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  };
}

/**
 * Derive a deep matte record-sleeve palette from an album cover's accent color,
 * keeping luminance inside a dark, high-contrast band for crisp white display lyrics.
 */
export function deriveSleevePalette(accent: Rgb): SleevePalette {
  const { h, s } = rgbToHsl(accent);
  if (s < 0.1) {
    return {
      baseHex: '#23242A',
      deepHex: '#15161B',
      accentHex: '#E5E7EB',
    };
  }

  const sat = Math.min(0.72, Math.max(0.45, s));
  let baseLightness = 0.24;
  let baseRgb = hslToRgb(h, sat, baseLightness);

  // Keep base luminance inside [34, 86] across perceptual hues (e.g. bright yellow/cyan vs deep blue).
  for (let iter = 0; iter < 6; iter++) {
    const luma = relativeLuma(baseRgb.r, baseRgb.g, baseRgb.b);
    if (luma >= 34 && luma <= 86) break;
    baseLightness += luma < 34 ? 0.04 : -0.04;
    baseLightness = Math.max(0.12, Math.min(0.42, baseLightness));
    baseRgb = hslToRgb(h, sat, baseLightness);
  }

  const deepRgb = hslToRgb(h, Math.min(0.75, sat * 1.05), Math.max(0.09, baseLightness - 0.1));
  const accentRgb = hslToRgb(h, Math.min(0.82, sat * 1.1), 0.58);

  return {
    baseHex: rgbToHex(baseRgb),
    deepHex: rgbToHex(deepRgb),
    accentHex: rgbToHex(accentRgb),
  };
}
