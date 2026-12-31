import React, { useEffect, useRef, useState, useCallback, useMemo, memo } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { invoke } from '@tauri-apps/api/core';
import { captureDockSnapshot, formatInsetClipPath } from './ui/dockRectBus';
import { PRISM_SPRINGS } from './ui/ElasticLiquidMenu';
import {
  ChevronDown,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Sliders,
  Heart,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  Volume2,
  VolumeX,
  Disc3,
  Lock,
  Unlock,
  Maximize2,
  Minimize2,
  AlignCenter,
  LayoutGrid,
  BookOpen,
  ListMusic,
  Check,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  deriveSleevePalette,
  glowCss,
  parseHexRgb,
  pickAccent,
  shadeBackdropPixel,
  type Rgb,
} from './backdropShade';
import {
  CanonicalTrack,
  SourceId,
  LyricLine,
  StageLayoutMode,
} from '../types/music';
import { EditorialStageView } from './EditorialStageView';
import {
  buildLyricRenderSegments,
  computeGlyphKaraokeState,
  findActiveLyricIndex,
} from '../utils/lyricUtils';
import {
  formatTransportTime,
  resolveTransportSignalMeta,
} from './FloatingPlayerBar';
import { useVinylSpin } from '../utils/useVinylSpin';

const MAX_PREBAKED_CACHE = 24;

const SOURCE_LABELS: Record<SourceId, string> = {
  huawei: '华为音乐 VIP',
  local: '本地曲库',
  netease: '网易云音乐',
  webdav: 'WebDAV 私有云',
};

export type { StageLayoutMode };

export const LAYOUT_MODES: Array<{
  id: StageLayoutMode;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'combo', label: '默认组合', icon: LayoutGrid },
  { id: 'vinyl', label: '黑胶唱片', icon: Disc3 },
  { id: 'lyrics', label: '纯歌词', icon: AlignCenter },
  { id: 'editorial', label: '唱片封套', icon: BookOpen },
];

/**
 * Critically-damped spring auto-scroll for lyric stage containers.
 */
function animateStageSpringScroll(
  container: HTMLElement,
  targetTop: number,
  rafRef: React.MutableRefObject<number | null>
): void {
  if (rafRef.current !== null) {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const clampedTarget = Math.max(0, Math.min(maxScroll, targetTop));

  if (
    typeof window === 'undefined' ||
    Math.abs(container.scrollTop - clampedTarget) < 1.5
  ) {
    container.scrollTop = clampedTarget;
    return;
  }

  let velocity = 0;
  let lastTs: number | null = null;
  const stiffness = 175;
  const damping = 26;

  const step = (ts: number) => {
    const dt =
      lastTs === null
        ? 1 / 60
        : Math.min(0.04, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    const curr = container.scrollTop;
    const disp = curr - clampedTarget;
    const accel = -stiffness * disp - damping * velocity;
    velocity += accel * dt;
    const next = curr + velocity * dt;

    if (Math.abs(clampedTarget - next) < 0.8 && Math.abs(velocity) < 6) {
      container.scrollTop = clampedTarget;
      rafRef.current = null;
      return;
    }
    container.scrollTop = next;
    rafRef.current = window.requestAnimationFrame(step);
  };

  rafRef.current = window.requestAnimationFrame(step);
}

/**
 * Fast 3-pass separable horizontal + vertical box blur on a 160x100 ImageData buffer.
 */
function gaussianBlurImageData(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
) {
  const tmp = new Uint8ClampedArray(data.length);
  const diam = radius * 2 + 1;

  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      const rowOffset = y * w;

      for (let ix = -radius; ix <= radius; ix++) {
        const x = Math.min(w - 1, Math.max(0, ix));
        const p = (rowOffset + x) * 4;
        rSum += data[p];
        gSum += data[p + 1];
        bSum += data[p + 2];
      }

      for (let x = 0; x < w; x++) {
        const outP = (rowOffset + x) * 4;
        tmp[outP] = rSum / diam;
        tmp[outP + 1] = gSum / diam;
        tmp[outP + 2] = bSum / diam;
        tmp[outP + 3] = 255;

        const leftX = Math.max(0, x - radius);
        const rightX = Math.min(w - 1, x + radius + 1);
        const leftP = (rowOffset + leftX) * 4;
        const rightP = (rowOffset + rightX) * 4;

        rSum += data[rightP] - data[leftP];
        gSum += data[rightP + 1] - data[leftP + 1];
        bSum += data[rightP + 2] - data[leftP + 2];
      }
    }

    for (let x = 0; x < w; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;

      for (let iy = -radius; iy <= radius; iy++) {
        const y = Math.min(h - 1, Math.max(0, iy));
        const p = (y * w + x) * 4;
        rSum += tmp[p];
        gSum += tmp[p + 1];
        bSum += tmp[p + 2];
      }

      for (let y = 0; y < h; y++) {
        const outP = (y * w + x) * 4;
        data[outP] = rSum / diam;
        data[outP + 1] = gSum / diam;
        data[outP + 2] = bSum / diam;
        data[outP + 3] = 255;

        const topY = Math.max(0, y - radius);
        const botY = Math.min(h - 1, y + radius + 1);
        const topP = (topY * w + x) * 4;
        const botP = (botY * w + x) * 4;

        rSum += tmp[botP] - tmp[topP];
        gSum += tmp[botP + 1] - tmp[topP + 1];
        bSum += tmp[botP + 2] - tmp[topP + 2];
      }
    }
  }
}

interface PrebakedCoverResult {
  baseUrl: string;
  glowColor: string;
  accentRgb: Rgb;
}

const prebakedCache = new Map<string, PrebakedCoverResult>();
const inflightPrebakeMap = new Map<string, Promise<PrebakedCoverResult | null>>();

function getPrebakedCacheEntry(key: string): PrebakedCoverResult | undefined {
  const entry = prebakedCache.get(key);
  if (!entry) return undefined;
  prebakedCache.delete(key);
  prebakedCache.set(key, entry);
  return entry;
}

function setPrebakedCacheEntry(key: string, entry: PrebakedCoverResult): void {
  if (prebakedCache.has(key)) {
    prebakedCache.delete(key);
  }
  prebakedCache.set(key, entry);
  while (prebakedCache.size > MAX_PREBAKED_CACHE) {
    const oldestKey = prebakedCache.keys().next().value;
    if (oldestKey === undefined) break;
    prebakedCache.delete(oldestKey);
  }
}

function bakeCoverFromImage(
  coverUrl: string,
  img: HTMLImageElement
): PrebakedCoverResult | null {
  try {
    const sw = img.naturalWidth || 300;
    const sh = img.naturalHeight || 300;
    const w = 160;
    const h = 100;
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = w;
    baseCanvas.height = h;
    const bctx = baseCanvas.getContext('2d');
    if (!bctx) return null;

    bctx.drawImage(
      img,
      sw * 0.08,
      sh * 0.08,
      sw * 0.84,
      sh * 0.84,
      0,
      0,
      w,
      h
    );
    const baseData = bctx.getImageData(0, 0, w, h);
    const bd = baseData.data;
    const samples: Rgb[] = [];
    for (let i = 0; i < bd.length; i += 16) {
      samples.push({ r: bd[i], g: bd[i + 1], b: bd[i + 2] });
    }
    const accent = pickAccent(samples);

    for (let i = 0; i < bd.length; i += 4) {
      const shaded = shadeBackdropPixel(bd[i], bd[i + 1], bd[i + 2], accent);
      bd[i] = shaded.r;
      bd[i + 1] = shaded.g;
      bd[i + 2] = shaded.b;
    }
    gaussianBlurImageData(bd, w, h, 9);
    bctx.putImageData(baseData, 0, 0);

    const baseUrl = baseCanvas.toDataURL('image/jpeg', 0.85);
    const glowColor = glowCss(accent);
    const entry = { baseUrl, glowColor, accentRgb: accent };
    setPrebakedCacheEntry(coverUrl, entry);
    return entry;
  } catch {
    return null;
  }
}

function prebakeCoverAsync(coverUrl: string): Promise<PrebakedCoverResult | null> {
  if (!coverUrl) return Promise.resolve(null);
  const cached = getPrebakedCacheEntry(coverUrl);
  if (cached) return Promise.resolve(cached);
  const existing = inflightPrebakeMap.get(coverUrl);
  if (existing) return existing;

  const promise = (async (): Promise<PrebakedCoverResult | null> => {
    if (
      typeof window !== 'undefined' &&
      '__TAURI_INTERNALS__' in window &&
      coverUrl.startsWith('http')
    ) {
      try {
        const dataUrl = await invoke<string>('fetch_cover_data_url', {
          url: coverUrl,
        });
        if (dataUrl) {
          const entry = await new Promise<PrebakedCoverResult | null>((resolve) => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => resolve(bakeCoverFromImage(coverUrl, img));
            img.onerror = () => resolve(null);
            img.src = dataUrl;
          });
          if (entry) return entry;
        }
      } catch {
        // fallback below
      }
    }

    return new Promise<PrebakedCoverResult | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => resolve(bakeCoverFromImage(coverUrl, img));
      img.onerror = () => resolve(null);
      img.src = coverUrl;
    });
  })().finally(() => {
    inflightPrebakeMap.delete(coverUrl);
  });

  inflightPrebakeMap.set(coverUrl, promise);
  return promise;
}

interface CrossfadingBackdropState {
  prevBaseUrl: string;
  activeBaseUrl: string;
  glowColor: string;
  accentRgb: Rgb | null;
  transitionKey: number;
  isCrossfading: boolean;
}

function useCrossfadingCoverBackdrop(coverUrl: string): CrossfadingBackdropState {
  const [state, setState] = useState<CrossfadingBackdropState>(() => {
    const initial = coverUrl ? getPrebakedCacheEntry(coverUrl) : undefined;
    return {
      prevBaseUrl: '',
      activeBaseUrl: initial?.baseUrl || '',
      glowColor: initial?.glowColor || 'rgba(250,45,72,0.22)',
      accentRgb: initial?.accentRgb || null,
      transitionKey: 0,
      isCrossfading: false,
    };
  });

  useEffect(() => {
    if (!coverUrl) {
      setState((prev) =>
        prev.activeBaseUrl || prev.prevBaseUrl
          ? {
              prevBaseUrl: '',
              activeBaseUrl: '',
              glowColor: 'rgba(250,45,72,0.22)',
              accentRgb: null,
              transitionKey: prev.transitionKey + 1,
              isCrossfading: false,
            }
          : prev
      );
      return;
    }
    let cancelled = false;
    let cleanupTimer: number | null = null;

    const applyEntry = (entry: PrebakedCoverResult) => {
      if (cancelled) return;
      setState((prev) => {
        if (prev.activeBaseUrl === entry.baseUrl) return prev;
        return {
          prevBaseUrl: prev.activeBaseUrl,
          activeBaseUrl: entry.baseUrl,
          glowColor: entry.glowColor,
          accentRgb: entry.accentRgb,
          transitionKey: prev.transitionKey + 1,
          isCrossfading: true,
        };
      });
      cleanupTimer = window.setTimeout(() => {
        if (!cancelled) {
          setState((prev) =>
            prev.prevBaseUrl || prev.isCrossfading
              ? { ...prev, prevBaseUrl: '', isCrossfading: false }
              : prev
          );
        }
      }, 720);
    };

    const cached = getPrebakedCacheEntry(coverUrl);
    if (cached) {
      applyEntry(cached);
    } else {
      void prebakeCoverAsync(coverUrl).then((entry) => {
        if (cancelled) return;
        if (entry) {
          applyEntry(entry);
        } else {
          setState((prev) =>
            prev.activeBaseUrl || prev.prevBaseUrl
              ? {
                  prevBaseUrl: '',
                  activeBaseUrl: '',
                  glowColor: 'rgba(250,45,72,0.22)',
                  accentRgb: null,
                  transitionKey: prev.transitionKey + 1,
                  isCrossfading: false,
                }
              : prev
          );
        }
      });
    }

    return () => {
      cancelled = true;
      if (cleanupTimer !== null) {
        window.clearTimeout(cleanupTimer);
      }
    };
  }, [coverUrl]);

  return state;
}

/**
 * GPU-Composited Razor-Thin Slider (`3px` resting -> `5px` hover, `scaleX` fill).
 */
const SleekProgressBar: React.FC<{
  percent: number;
  onChangePercent: (pct: number) => void;
  heightClass?: string;
  ariaLabel?: string;
  formatPreviewLabel?: (pct: number) => string;
}> = memo(
  ({
    percent,
    onChangePercent,
    heightClass = 'h-[3px] group-hover/bar:h-[5px]',
    ariaLabel = '滑块',
    formatPreviewLabel,
  }) => {
    const barRef = useRef<HTMLDivElement | null>(null);
    const tooltipRef = useRef<HTMLDivElement | null>(null);
    const tooltipTextRef = useRef<HTMLSpanElement | null>(null);
    const [dragPct, setDragPct] = useState<number | null>(null);

    const calcMetrics = useCallback((clientX: number) => {
      const el = barRef.current;
      if (!el) return { pct: 0, localX: 0 };
      const rect = el.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const rawX = clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, rawX / width));
      return {
        pct: ratio * 100,
        localX: Math.max(18, Math.min(width - 18, rawX)),
      };
    }, []);

    const updatePreview = useCallback(
      (clientX: number) => {
        const { pct, localX } = calcMetrics(clientX);
        if (formatPreviewLabel && tooltipRef.current && tooltipTextRef.current) {
          tooltipRef.current.style.transform = `translate3d(${localX.toFixed(1)}px, 0, 0) translateX(-50%)`;
          tooltipTextRef.current.textContent = formatPreviewLabel(pct);
        }
        return pct;
      },
      [calcMetrics, formatPreviewLabel]
    );

    const clamped = Math.max(
      0,
      Math.min(100, dragPct !== null ? dragPct : percent)
    );
    const ratio = clamped / 100;

    return (
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        onPointerEnter={(e) => updatePreview(e.clientX)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const next = updatePreview(e.clientX);
          setDragPct(next);
          onChangePercent(next);
        }}
        onPointerMove={(e) => {
          const next = updatePreview(e.clientX);
          if (dragPct !== null) {
            setDragPct(next);
            onChangePercent(next);
          }
        }}
        onPointerUp={() => setDragPct(null)}
        onPointerCancel={() => setDragPct(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onChangePercent(Math.min(100, clamped + 2));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChangePercent(Math.max(0, clamped - 2));
          }
        }}
        className="relative w-full py-2 cursor-pointer group/bar flex items-center select-none touch-none focus-visible:outline-none"
      >
        {formatPreviewLabel && (
          <div
            ref={tooltipRef}
            aria-hidden="true"
            style={{ willChange: 'transform, opacity' }}
            className={`pointer-events-none absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-black/85 border border-white/12 text-[10px] font-mono-tabular tabular-nums !text-white leading-none transition-opacity duration-120 z-30 ${
              dragPct !== null
                ? 'opacity-100'
                : 'opacity-0 group-hover/bar:opacity-100'
            }`}
          >
            <span ref={tooltipTextRef}>0:00</span>
          </div>
        )}

        <div
          className={`relative w-full ${heightClass} rounded-full bg-white/[0.16] transition-[height] duration-150 overflow-hidden`}
        >
          <div
            style={{
              transform: `scaleX(${ratio.toFixed(4)})`,
              transformOrigin: 'left center',
              willChange: 'transform',
            }}
            className="absolute inset-0 rounded-full bg-white"
          />
        </div>
      </div>
    );
  }
);

/**
 * Isolated Scrubber Row component (5Hz quantized, quiet hairline metadata caption).
 */
const StageScrubberRow: React.FC<{
  durationSeconds: number;
  seekToMs: (ms: number) => void;
  qualityCaption?: string;
}> = memo(({ durationSeconds, seekToMs, qualityCaption }) => {
  const quantizedTick = usePlayerStore((s) =>
    Math.floor(s.currentTimeMs / 200)
  );
  const currentTimeMs = quantizedTick * 200;
  const totalMs = Math.max(1000, durationSeconds * 1000);
  const progressPercent = Math.min(100, (currentTimeMs / totalMs) * 100);

  const handleSeekPct = useCallback(
    (pct: number) => {
      seekToMs(Math.floor((pct / 100) * totalMs));
    },
    [seekToMs, totalMs]
  );

  const formatPreview = useCallback(
    (pct: number) =>
      formatTransportTime(Math.floor(((pct / 100) * totalMs) / 1000)),
    [totalMs]
  );

  return (
    <div>
      <SleekProgressBar
        percent={progressPercent}
        onChangePercent={handleSeekPct}
        ariaLabel="播放进度"
        formatPreviewLabel={formatPreview}
      />
      <div className="flex items-center justify-between -mt-0.5 text-[11px] font-mono-tabular tabular-nums !text-white/48">
        <span>{formatTransportTime(Math.floor(currentTimeMs / 1000))}</span>
        {qualityCaption && (
          <span className="text-[10.5px] !text-white/45 tracking-wide">
            {qualityCaption}
          </span>
        )}
        <span>{formatTransportTime(durationSeconds)}</span>
      </div>
    </div>
  );
});

/**
 * Isolated Word-by-Word HMRC/TTML Karaoke Sweep:
 * - Ensures the active lyric line renders in luminous pure white (`#FFFFFF`) when paused
 *   at the start of a line/track (`0:00`), eliminating the dim gray "all-upcoming" look!
 * - During active playback, sweeps smoothly from `#FFFFFF` across crisp `rgba(255,255,255,0.56)` upcoming glyphs.
 */
const ActiveWordKaraokeContent: React.FC<{
  line: LyricLine;
}> = memo(({ line }) => {
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const effectiveTimeMs = usePlayerStore((s) =>
    Math.max(0, s.currentTimeMs + s.lyricOffsetMs)
  );
  const segments = useMemo(() => buildLyricRenderSegments(line), [line]);
  const firstWordStartMs = line.words?.[0]?.startMs ?? line.timeMs;

  // When paused before the line's first word sweep begins, render crisp pure white!
  if (!isPlaying && effectiveTimeMs <= firstWordStartMs) {
    return <span className="!text-white">{line.text}</span>;
  }

  return (
    <>
      {segments.map((seg, sIdx) => {
        if (seg.kind === 'space') {
          return (
            <span key={sIdx} className="inline whitespace-pre">
              {' '}
            </span>
          );
        }
        return (
          <span
            key={sIdx}
            className={
              seg.nowrap
                ? 'inline-block whitespace-nowrap'
                : 'inline whitespace-pre-wrap'
            }
          >
            {seg.glyphs.map((glyph, gIdx) => {
              const { state, progress } = computeGlyphKaraokeState(
                glyph.startMs,
                glyph.endMs,
                effectiveTimeMs
              );

              if (state === 'passed') {
                return (
                  <span
                    key={gIdx}
                    className="inline-block !text-white"
                    style={{ transform: 'translate3d(0, -0.5px, 0)' }}
                  >
                    {glyph.text}
                  </span>
                );
              }

              if (state === 'upcoming') {
                return (
                  <span
                    key={gIdx}
                    style={{ color: 'rgba(255, 255, 255, 0.56)' }}
                  >
                    {glyph.text}
                  </span>
                );
              }

              const pct = Math.round(progress * 100);
              const featherStart = Math.max(0, pct - 14);
              const featherEnd = Math.min(100, pct + 14);

              return (
                <span
                  key={gIdx}
                  className="inline-block"
                  style={{
                    transform: `translate3d(0, ${(-1.0 * Math.sin(progress * Math.PI)).toFixed(2)}px, 0)`,
                    backgroundImage: `linear-gradient(90deg, #FFFFFF 0%, #FFFFFF ${featherStart}%, rgba(255,255,255,0.56) ${featherEnd}%, rgba(255,255,255,0.56) 100%)`,
                    WebkitBackgroundClip: 'text',
                    backgroundClip: 'text',
                    color: 'transparent',
                    willChange: 'transform',
                  }}
                >
                  {glyph.text}
                </span>
              );
            })}
          </span>
        );
      })}
    </>
  );
});

const LyricLineText: React.FC<{
  line: LyricLine;
  isActiveLine: boolean;
}> = memo(({ line, isActiveLine }) => {
  if (isActiveLine && line.words && line.words.length > 0) {
    return <ActiveWordKaraokeContent line={line} />;
  }
  return <span className="!text-white">{line.text}</span>;
});

/**
 * Photorealistic Deep Satin Vinyl LP Platter:
 * - Deep obsidian-black vinyl (`#070709` -> `#15161C`) with fine concentric micro-grooves,
 *   outer lead-in bead, track-band separators, and inner deadwax run-out mirror ring.
 * - Stationary soft anisotropic light sheen overhead while the grooved disc & pressed paper label
 *   spin beneath via `useVinylSpin` rAF kinematics.
 */
const VinylDiscPlatter: React.FC<{
  track: CanonicalTrack;
  spinActive: boolean;
  ringPaddingClass: string;
  initialAngleDeg?: number;
  sharedAngleRef?: React.MutableRefObject<number>;
}> = memo(
  ({
    track,
    spinActive,
    ringPaddingClass,
    initialAngleDeg = 0,
    sharedAngleRef,
  }) => {
    const discRef = useVinylSpin<HTMLDivElement>(spinActive, {
      durationSec: 24,
      rampSeconds: 0.35,
      initialAngleDeg,
      sharedAngleRef,
    });

    return (
      <div className="relative w-full h-full rounded-full p-[2px] bg-gradient-to-b from-white/16 via-white/[0.04] to-black/80 shadow-[0_38px_96px_rgba(0,0,0,0.85),0_12px_32px_rgba(0,0,0,0.55)]">
        {/* Rotating Satin Black Grooved LP */}
        <div
          ref={discRef}
          style={{
            willChange: 'transform',
            background:
              'repeating-radial-gradient(circle at center, rgba(255,255,255,0.018) 0px, rgba(255,255,255,0.018) 1px, transparent 1px, transparent 3.8px), conic-gradient(from 28deg, #070709 0deg, #191A22 44deg, #08080B 94deg, #15161D 180deg, #1E2029 224deg, #08080A 278deg, #111217 360deg)',
          }}
          className={`w-full h-full rounded-full ${ringPaddingClass} relative flex items-center justify-center`}
        >
          {/* Outer Lead-In Lip & Track Banding Rings */}
          <div className="absolute inset-[6px] rounded-full border border-white/[0.06] pointer-events-none" />
          <div className="absolute inset-[11%] rounded-full border border-white/[0.04] pointer-events-none" />
          <div className="absolute inset-[19%] rounded-full border border-white/[0.045] pointer-events-none" />
          {/* Inner Deadwax Run-Out Band */}
          <div className="absolute inset-[27.5%] rounded-full border border-white/[0.06] bg-black/25 pointer-events-none" />

          {/* Pressed Paper Center Label + Brushed Steel Spindle */}
          <div className="w-full h-full rounded-full overflow-hidden ring-[6px] ring-[#08080B] shadow-[0_0_24px_rgba(0,0,0,0.8)] relative">
            <img
              src={track.coverUrl}
              alt={track.title}
              draggable={false}
              decoding="async"
              className="w-full h-full object-cover select-none pointer-events-none"
            />
            {/* Subtle Paper Label Stamper Crease Ring */}
            <div className="absolute inset-[16%] rounded-full border border-black/22 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] pointer-events-none" />
            {/* Machined Brushed-Steel Center Spindle Pin */}
            <div className="absolute inset-0 m-auto w-7 h-7 rounded-full bg-[#09090C]/85 border border-black/60 flex items-center justify-center pointer-events-none">
              <div
                style={{
                  background:
                    'radial-gradient(circle at 35% 32%, #F8FAFC 0%, #94A3B8 45%, #334155 82%, #0F172A 100%)',
                }}
                className="w-3.5 h-3.5 rounded-full ring-1 ring-black/70 shadow-[0_1px_3px_rgba(0,0,0,0.8)]"
              />
            </div>
          </div>
        </div>

        {/* Stationary Soft Anisotropic Specular Sheen */}
        <div
          aria-hidden="true"
          style={{
            background:
              'conic-gradient(from 208deg at 50% 50%, transparent 0deg, rgba(255,255,255,0.075) 26deg, transparent 58deg, transparent 180deg, rgba(255,255,255,0.06) 208deg, transparent 242deg)',
          }}
          className="absolute inset-[2px] rounded-full pointer-events-none mix-blend-screen"
        />
      </div>
    );
  }
);

const SpinningCoverImage: React.FC<{
  src: string;
  alt: string;
  isPlaying: boolean;
  className?: string;
}> = memo(({ src, alt, isPlaying, className }) => {
  const imgRef = useVinylSpin<HTMLImageElement>(isPlaying, {
    durationSec: 24,
    rampSeconds: 0.3,
  });

  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      decoding="async"
      style={{ willChange: 'transform' }}
      className={className}
    />
  );
});

/**
 * High-Craft Direct-Drive Turntable with Precision S-Shaped Metallic Tonearm:
 * - Brushed titanium/aluminum concentric gimbal bearing assembly + anti-skate dial
 * - Cylindrical rear steel counterweight with knurled gauge band
 * - Curved 3D cylindrical S-shaped aluminum arm tube with upper specular highlight & cast drop shadow
 * - Bayonet locking collar, finger-lift wire, angled matte-obsidian headshell, cartridge & stylus tip
 */
const NeteaseVinylTurntable: React.FC<{
  track: CanonicalTrack;
  isPlaying: boolean;
  variant: 'combo' | 'vinyl';
  vinylPlatterStyle?: boolean;
  onTogglePlatterStyle?: () => void;
  onNextTrack: () => void;
  onPrevTrack: () => void;
}> = memo(
  ({
    track,
    isPlaying,
    variant,
    vinylPlatterStyle = true,
    onTogglePlatterStyle,
    onNextTrack,
    onPrevTrack,
  }) => {
    const prevTrackRef = useRef<CanonicalTrack>(track);
    const activeAngleRef = useRef(0);
    const [outgoingTrack, setOutgoingTrack] = useState<CanonicalTrack | null>(
      null
    );
    const [outgoingAngle, setOutgoingAngle] = useState(0);
    const [slideDir, setSlideDir] = useState<'next' | 'prev'>('next');
    const [isSwitching, setIsSwitching] = useState(false);
    const [tonearmLiftedForSwitch, setTonearmLiftedForSwitch] = useState(false);

    const pointerStartXRef = useRef<number | null>(null);
    const [dragOffsetX, setDragOffsetX] = useState(0);

    useEffect(() => {
      if (prevTrackRef.current.id === track.id) {
        prevTrackRef.current = track;
        return;
      }
      const dir = usePlayerStore.getState().lastSwitchDirection || 'next';
      setSlideDir(dir);
      setOutgoingAngle(activeAngleRef.current);
      activeAngleRef.current = 0;
      setOutgoingTrack(prevTrackRef.current);
      setIsSwitching(true);
      setTonearmLiftedForSwitch(true);
      prevTrackRef.current = track;

      const armTimer = window.setTimeout(() => {
        setTonearmLiftedForSwitch(false);
      }, 360);
      const doneTimer = window.setTimeout(() => {
        setIsSwitching(false);
        setOutgoingTrack(null);
      }, 520);

      return () => {
        window.clearTimeout(armTimer);
        window.clearTimeout(doneTimer);
      };
    }, [track.id]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      pointerStartXRef.current = e.clientX;
      e.currentTarget.setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerStartXRef.current === null) return;
      const dx = e.clientX - pointerStartXRef.current;
      setDragOffsetX(Math.max(-160, Math.min(160, dx)));
    };

    const cancelPointerGesture = () => {
      pointerStartXRef.current = null;
      setDragOffsetX(0);
    };

    const finishPointerGesture = (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerStartXRef.current === null) return;
      const dx = e.clientX - pointerStartXRef.current;
      pointerStartXRef.current = null;
      setDragOffsetX(0);

      if (dx <= -48) {
        onNextTrack();
      } else if (dx >= 48) {
        onPrevTrack();
      } else if (Math.abs(dx) < 6 && onTogglePlatterStyle) {
        onTogglePlatterStyle();
      }
    };

    const isDragging = Math.abs(dragOffsetX) > 8;
    const isTonearmDown =
      isPlaying && !tonearmLiftedForSwitch && !isDragging;

    const sizeClass =
      variant === 'vinyl'
        ? 'w-[336px] h-[336px] sm:w-[404px] sm:h-[404px] lg:w-[452px] lg:h-[452px] xl:w-[488px] xl:h-[488px] 2xl:w-[520px] 2xl:h-[520px]'
        : 'w-[332px] h-[332px] xl:w-[400px] xl:h-[400px] 2xl:w-[440px] 2xl:h-[440px]';

    const ringPaddingClass =
      variant === 'vinyl'
        ? 'p-[64px] sm:p-[76px] lg:p-[86px] xl:p-[94px] 2xl:p-[100px]'
        : 'p-[62px] xl:p-[76px] 2xl:p-[84px]';

    if (!vinylPlatterStyle) {
      return (
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointerGesture}
          onPointerCancel={cancelPointerGesture}
          style={{
            transform: isDragging
              ? `translate3d(${dragOffsetX}px, 0, 0) scale(0.97)`
              : undefined,
          }}
          title="左右滑动切歌 · 点击切换黑胶唱盘"
          className={`${sizeClass} relative rounded-2xl overflow-hidden shadow-[0_34px_84px_rgba(0,0,0,0.72)] ring-1 ring-white/15 transition-transform duration-500 ease-out cursor-grab active:cursor-grabbing ${
            isPlaying ? 'scale-100' : 'scale-[0.96]'
          }`}
        >
          <img
            src={track.coverUrl}
            alt={track.title}
            draggable={false}
            decoding="async"
            className="w-full h-full object-cover select-none pointer-events-none"
          />
        </div>
      );
    }

    const incomingAnim = isSwitching
      ? slideDir === 'next'
        ? 'vinylSlideInRight 500ms cubic-bezier(0.22, 1, 0.36, 1) forwards'
        : 'vinylSlideInLeft 500ms cubic-bezier(0.22, 1, 0.36, 1) forwards'
      : undefined;

    const outgoingAnim =
      slideDir === 'next'
        ? 'vinylSlideOutLeft 500ms cubic-bezier(0.22, 1, 0.36, 1) forwards'
        : 'vinylSlideOutRight 500ms cubic-bezier(0.22, 1, 0.36, 1) forwards';

    return (
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointerGesture}
        onPointerCancel={cancelPointerGesture}
        title="左右滑动黑胶唱片切歌 · 点击切换唱片/封面视图"
        className={`relative ${sizeClass} flex items-center justify-center cursor-grab active:cursor-grabbing select-none touch-pan-y`}
      >
        {/* Precision Metallic S-Shaped Tonearm Assembly (Pivot at 132,48 inside 180x260 viewBox = 73.33% 18.46%) */}
        <div
          style={{
            transformOrigin: '73.33% 18.46%',
            transform: isTonearmDown ? 'rotate(3deg)' : 'rotate(-23deg)',
            transition: 'transform 560ms cubic-bezier(0.22, 1, 0.36, 1)',
            willChange: 'transform',
          }}
          className={`absolute -top-7 -right-6 sm:-right-8 z-30 ${
            variant === 'vinyl'
              ? 'w-44 h-64 sm:w-48 sm:h-70 xl:w-52 xl:h-76'
              : 'w-40 h-58 xl:w-46 xl:h-66'
          } pointer-events-none`}
        >
          <div
            style={{
              animation: isTonearmDown
                ? 'stageTonearmSway 7s ease-in-out infinite'
                : 'none',
              transformOrigin: '73.33% 18.46%',
            }}
            className="w-full h-full"
          >
            <svg viewBox="0 0 180 260" className="w-full h-full overflow-visible">
              <defs>
                <linearGradient id="gimbalOuterMetal" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#E4E7EE" />
                  <stop offset="32%" stopColor="#7A7F8D" />
                  <stop offset="62%" stopColor="#C8CDD8" />
                  <stop offset="100%" stopColor="#2A2D35" />
                </linearGradient>
                <linearGradient id="gimbalCapMetal" x1="15%" y1="10%" x2="85%" y2="90%">
                  <stop offset="0%" stopColor="#F8FAFC" />
                  <stop offset="50%" stopColor="#949BA8" />
                  <stop offset="100%" stopColor="#3B3F4A" />
                </linearGradient>
                <linearGradient id="counterweightMetal" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#353842" />
                  <stop offset="38%" stopColor="#D5D9E2" />
                  <stop offset="68%" stopColor="#8B919E" />
                  <stop offset="100%" stopColor="#23252C" />
                </linearGradient>
                <linearGradient id="tonearmTubeGrad" x1="0%" y1="0%" x2="100%" y2="15%">
                  <stop offset="0%" stopColor="#525764" />
                  <stop offset="45%" stopColor="#E2E6EE" />
                  <stop offset="78%" stopColor="#9399A6" />
                  <stop offset="100%" stopColor="#2D3039" />
                </linearGradient>
              </defs>

              {/* Soft Cast Drop Shadow onto Vinyl & Plinth */}
              <path
                d="M 132 52 C 140 98, 108 136, 102 174 C 98 200, 82 218, 60 236"
                fill="none"
                stroke="rgba(0, 0, 0, 0.52)"
                strokeWidth="7.5"
                strokeLinecap="round"
                transform="translate(-4, 9)"
                style={{ filter: 'blur(3.5px)' }}
              />

              {/* Stationary Gimbal Mounting Base Plate & Anti-Skate Dial */}
              <circle
                cx="132"
                cy="48"
                r="24"
                fill="url(#gimbalOuterMetal)"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="0.8"
              />
              <circle
                cx="132"
                cy="48"
                r="18.5"
                fill="#111217"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="0.7"
              />
              {/* Precision Anti-Skate Bias Dial */}
              <circle
                cx="159"
                cy="55"
                r="5.2"
                fill="url(#gimbalCapMetal)"
                stroke="#181920"
                strokeWidth="1"
              />
              <circle cx="159" cy="55" r="2" fill="#1F2129" />

              {/* Rear Counterweight Shaft & Cylindrical Brushed-Steel Barrel */}
              <path
                d="M 132 48 L 143 16"
                fill="none"
                stroke="url(#tonearmTubeGrad)"
                strokeWidth="4.6"
                strokeLinecap="round"
              />
              <g transform="rotate(20 141 21)">
                <rect
                  x="131"
                  y="10"
                  width="20"
                  height="21"
                  rx="3.2"
                  fill="url(#counterweightMetal)"
                  stroke="rgba(255,255,255,0.22)"
                  strokeWidth="0.7"
                />
                {/* Knurled Tracking-Force Scale Ring */}
                <rect
                  x="131"
                  y="24"
                  width="20"
                  height="3.2"
                  fill="#17181E"
                />
              </g>

              {/* Gimbal Bearing Yoke & Center Pivot Cap */}
              <rect
                x="120"
                y="43"
                width="24"
                height="10"
                rx="3"
                fill="#22242D"
                stroke="rgba(255,255,255,0.18)"
                strokeWidth="0.7"
              />
              <circle
                cx="132"
                cy="48"
                r="9.5"
                fill="url(#gimbalCapMetal)"
                stroke="rgba(0,0,0,0.55)"
                strokeWidth="0.9"
              />
              <circle cx="132" cy="48" r="2.2" fill="#2A2D36" />

              {/* 3D Cylindrical S-Shaped Metallic Arm Tube */}
              <path
                d="M 132 48 C 138 94, 108 132, 102 170 C 98 196, 82 214, 62 230"
                fill="none"
                stroke="url(#tonearmTubeGrad)"
                strokeWidth="4.8"
                strokeLinecap="round"
              />
              {/* Upper Metallic Specular Highlight */}
              <path
                d="M 131.3 48 C 137.3 94, 107.3 132, 101.3 170 C 97.3 196, 81.3 214, 61.3 229.4"
                fill="none"
                stroke="rgba(255, 255, 255, 0.78)"
                strokeWidth="1.15"
                strokeLinecap="round"
              />

              {/* SME Bayonet Locking Collar */}
              <g transform="translate(63, 229) rotate(40)">
                <rect
                  x="-3.6"
                  y="-4"
                  width="7.2"
                  height="5.5"
                  rx="1.2"
                  fill="url(#gimbalCapMetal)"
                  stroke="#14151A"
                  strokeWidth="0.6"
                />

                {/* Curved Metallic Finger-Lift Wire */}
                <path
                  d="M 3.5 3 C 10 4, 13 9, 12 14"
                  fill="none"
                  stroke="#D8DCE6"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />

                {/* Cartridge Body Underneath Headshell */}
                <rect
                  x="-3.8"
                  y="4"
                  width="7.6"
                  height="15"
                  rx="1.4"
                  fill="#2C303A"
                />
                {/* Fine Tapered Cantilever & Stylus Tip */}
                <line
                  x1="0"
                  y1="19"
                  x2="0"
                  y2="23.5"
                  stroke="#E2E8F0"
                  strokeWidth="1.1"
                  strokeLinecap="round"
                />
                <circle cx="0" cy="23.8" r="0.9" fill="#FFFFFF" />

                {/* Anodized Matte-Obsidian Headshell Top Plate */}
                <path
                  d="M -4.2 1.2 L 4.2 1.2 L 5.2 18.5 C 5.2 20.2, -5.2 20.2, -5.2 18.5 Z"
                  fill="#17181E"
                  stroke="#686E7C"
                  strokeWidth="0.8"
                />
                {/* Dual Brushed-Steel Cartridge Mounting Screws */}
                <circle cx="-1.8" cy="13.5" r="0.85" fill="#CBD5E1" />
                <circle cx="1.8" cy="13.5" r="0.85" fill="#CBD5E1" />
              </g>
            </svg>
          </div>
        </div>

        {/* Outgoing Disc */}
        {isSwitching && outgoingTrack && (
          <div
            key={`out-${outgoingTrack.id}`}
            style={{
              willChange: 'transform, opacity',
              animation: outgoingAnim,
            }}
            className="absolute inset-0 pointer-events-none z-10"
          >
            <VinylDiscPlatter
              track={outgoingTrack}
              spinActive={false}
              ringPaddingClass={ringPaddingClass}
              initialAngleDeg={outgoingAngle}
            />
          </div>
        )}

        {/* Current / Incoming Disc */}
        <div
          key={`in-${track.id}`}
          style={{
            willChange: 'transform, opacity',
            animation: incomingAnim,
            transform:
              !isSwitching && dragOffsetX !== 0
                ? `translate3d(${dragOffsetX}px, 0, 0) scale(${
                    1 - Math.min(0.12, Math.abs(dragOffsetX) / 900)
                  })`
                : undefined,
            transition:
              !isSwitching && dragOffsetX === 0
                ? 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)'
                : undefined,
          }}
          className="w-full h-full relative z-20"
        >
          <VinylDiscPlatter
            track={track}
            spinActive={isPlaying && !tonearmLiftedForSwitch && !isDragging}
            ringPaddingClass={ringPaddingClass}
            sharedAngleRef={activeAngleRef}
          />
        </div>
      </div>
    );
  }
);

const ActiveStageBody: React.FC<{ isStageOpen: boolean }> = ({ isStageOpen }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const activeSourceForPlayback = usePlayerStore((s) => s.activeSourceForPlayback);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const volume = usePlayerStore((s) => s.volume);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const isDesktopLyricOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const isDesktopLyricLocked = usePlayerStore((s) => s.isDesktopLyricLocked);
  const setDesktopLyricOpen = usePlayerStore((s) => s.setDesktopLyricOpen);
  const setDesktopLyricLocked = usePlayerStore((s) => s.setDesktopLyricLocked);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seekToMs = usePlayerStore((s) => s.seekToMs);
  const switchPlaybackSource = usePlayerStore((s) => s.switchPlaybackSource);
  const adjustLyricOffset = usePlayerStore((s) => s.adjustLyricOffset);
  const toggleFavorite = usePlayerStore((s) => s.toggleFavorite);
  const setStageOpen = usePlayerStore((s) => s.setStageOpen);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const isPlayQueueOpen = usePlayerStore((s) => s.isPlayQueueOpen);
  const setPlayQueueOpen = usePlayerStore((s) => s.setPlayQueueOpen);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const tracks = usePlayerStore((s) => s.tracks);
  const playlists = usePlayerStore((s) => s.playlists);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playFromQueue = usePlayerStore((s) => s.playFromQueue);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const layoutMode = usePlayerStore((s) => s.stageLayoutMode);
  const setStageLayoutMode = usePlayerStore((s) => s.setStageLayoutMode);

  const [showTranslation, setShowTranslation] = useState(true);
  const [showRomanization, setShowRomanization] = useState(true);
  const [lyricOptionsOpen, setLyricOptionsOpen] = useState(false);
  const [sourcePopoverOpen, setSourcePopoverOpen] = useState(false);
  const lyricOptionsRef = useRef<HTMLDivElement | null>(null);
  const sourcePopoverRef = useRef<HTMLDivElement | null>(null);

  const preMuteVolRef = useRef<number>(volume > 0 ? volume : 80);
  if (volume > 0) {
    preMuteVolRef.current = volume;
  }

  useEffect(() => {
    if (!lyricOptionsOpen && !sourcePopoverOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        lyricOptionsOpen &&
        lyricOptionsRef.current &&
        !lyricOptionsRef.current.contains(target)
      ) {
        setLyricOptionsOpen(false);
      }
      if (
        sourcePopoverOpen &&
        sourcePopoverRef.current &&
        !sourcePopoverRef.current.contains(target)
      ) {
        setSourcePopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [lyricOptionsOpen, sourcePopoverOpen]);

  const activeLineIndex = usePlayerStore((s) =>
    isStageOpen
      ? findActiveLyricIndex(
          s.currentTrack.lyrics,
          Math.max(0, s.currentTimeMs + s.lyricOffsetMs)
        )
      : 0
  );

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudIdle, setHudIdle] = useState(false);
  const idleTimerRef = useRef<number | null>(null);

  const [vinylPlatterStyle, setVinylPlatterStyle] = useState(true);
  const handleTogglePlatterStyle = useCallback(
    () => setVinylPlatterStyle((v) => !v),
    []
  );

  const {
    prevBaseUrl,
    activeBaseUrl,
    glowColor,
    accentRgb,
    transitionKey,
    isCrossfading,
  } = useCrossfadingCoverBackdrop(currentTrack.coverUrl);

  const signalMeta = useMemo(
    () => resolveTransportSignalMeta(currentTrack, activeSourceForPlayback),
    [currentTrack, activeSourceForPlayback]
  );
  const qualityCaption = `${signalMeta.codecLabel} · ${signalMeta.sourceBadge}`;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const { tracks: allTracks, currentTrack: curr } = usePlayerStore.getState();
      if (allTracks.length <= 1) return;
      const idx = allTracks.findIndex((t) => t.id === curr.id);
      if (idx < 0) return;
      const nextUrl = allTracks[(idx + 1) % allTracks.length]?.coverUrl;
      const prevUrl =
        allTracks[(idx - 1 + allTracks.length) % allTracks.length]?.coverUrl;
      if (nextUrl) void prebakeCoverAsync(nextUrl);
      if (prevUrl) void prebakeCoverAsync(prevUrl);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [currentTrack.id]);

  const handleSelectLayoutMode = useCallback(
    (mode: StageLayoutMode) => {
      setStageLayoutMode(mode);
    },
    [setStageLayoutMode]
  );

  const toggleFullscreen = useCallback(async () => {
    const nextFs = !isFullscreen;
    setIsFullscreen(nextFs);
    try {
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        const actual = await invoke<boolean>('set_main_window_fullscreen', {
          fullscreen: nextFs,
        });
        setIsFullscreen(actual);
        return;
      }
    } catch {
      // fallback to browser fullscreen API
    }

    try {
      if (nextFs && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!nextFs && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
  }, [isFullscreen]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (!isStageOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.isContentEditable ||
          active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'F11') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === '1') {
        handleSelectLayoutMode('combo');
      } else if (e.key === '2') {
        handleSelectLayoutMode('vinyl');
      } else if (e.key === '3') {
        handleSelectLayoutMode('lyrics');
      } else if (e.key === '4') {
        handleSelectLayoutMode('editorial');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isStageOpen, toggleFullscreen, handleSelectLayoutMode]);

  // Auto-hide top chrome completely after 1.8s of pointer inactivity (both playing & paused)
  const resetHudIdleTimer = useCallback(() => {
    setHudIdle((prev) => (prev ? false : prev));
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
    }
    if (!lyricOptionsOpen && !sourcePopoverOpen) {
      idleTimerRef.current = window.setTimeout(() => {
        setHudIdle(true);
      }, 1800);
    }
  }, [lyricOptionsOpen, sourcePopoverOpen]);

  useEffect(() => {
    resetHudIdleTimer();
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
    };
  }, [resetHudIdleTimer]);

  const currentActiveLine =
    currentTrack.lyrics[activeLineIndex] || currentTrack.lyrics[0];

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const springScrollRafRef = useRef<number | null>(null);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const isUserScrollingRef = useRef(false);
  const userScrollTimerRef = useRef<number | null>(null);

  const handleManualScrollActivity = useCallback(() => {
    if (springScrollRafRef.current !== null) {
      window.cancelAnimationFrame(springScrollRafRef.current);
      springScrollRafRef.current = null;
    }
    isUserScrollingRef.current = true;
    setIsUserScrolling((prev) => (prev ? prev : true));
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = window.setTimeout(() => {
      isUserScrollingRef.current = false;
      setIsUserScrolling(false);
    }, 4200);
  }, []);

  const resumeLyricFollow = useCallback(() => {
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
    isUserScrollingRef.current = false;
    setIsUserScrolling(false);
  }, []);

  useEffect(() => {
    isUserScrollingRef.current = false;
    setIsUserScrolling(false);
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
  }, [currentTrack.id]);

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current !== null) {
        window.clearTimeout(userScrollTimerRef.current);
      }
      if (springScrollRafRef.current !== null) {
        window.cancelAnimationFrame(springScrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      !isStageOpen ||
      isUserScrollingRef.current ||
      layoutMode === 'vinyl' ||
      layoutMode === 'editorial'
    ) {
      return;
    }
    const container = scrollContainerRef.current;
    const targetEl = lineRefs.current[activeLineIndex];
    if (container && targetEl) {
      const targetTop =
        targetEl.offsetTop -
        container.clientHeight * 0.44 +
        targetEl.clientHeight / 2;
      animateStageSpringScroll(container, targetTop, springScrollRafRef);
    }
  }, [activeLineIndex, isStageOpen, currentTrack.id, layoutMode, isUserScrolling]);

  const [c1, c2, c3] = currentTrack.dominantColors || [
    '#3F1D2B',
    '#18181B',
    '#09090B',
  ];

  const handleVolumePct = useCallback(
    (pct: number) => setVolume(Math.round(pct)),
    [setVolume]
  );

  const handleToggleMute = useCallback(() => {
    setVolume(volume === 0 ? Math.max(10, preMuteVolRef.current) : 0);
  }, [volume, setVolume]);

  const renderEditorialLyricLine = useCallback(
    (line: LyricLine, isActiveLine: boolean) => (
      <LyricLineText line={line} isActiveLine={isActiveLine} />
    ),
    []
  );

  const handleCloseEditorialStage = useCallback(() => {
    if (isFullscreen) {
      void toggleFullscreen();
    }
    setStageOpen(false);
  }, [isFullscreen, toggleFullscreen, setStageOpen]);

  const handleEditorialPlayTrack = useCallback(
    (t: CanonicalTrack) => playTrack(t),
    [playTrack]
  );

  const handleEditorialToggleTranslation = useCallback(
    () => setShowTranslation((v) => !v),
    []
  );

  const handleEditorialToggleRomanization = useCallback(
    () => setShowRomanization((v) => !v),
    []
  );

  const handleEditorialToggleDesktopLyric = useCallback(
    () => setDesktopLyricOpen(!isDesktopLyricOpen),
    [isDesktopLyricOpen, setDesktopLyricOpen]
  );

  const handleEditorialToggleDesktopLyricLock = useCallback(
    () => setDesktopLyricLocked(!isDesktopLyricLocked),
    [isDesktopLyricLocked, setDesktopLyricLocked]
  );

  const handleEditorialToggleFullscreen = useCallback(
    () => void toggleFullscreen(),
    [toggleFullscreen]
  );

  const handleEditorialOpenEq = useCallback(() => {
    setStageOpen(false);
    setActiveNav('settings');
  }, [setStageOpen, setActiveNav]);

  const resolvedAccentRgb =
    accentRgb ||
    parseHexRgb(currentTrack.dominantColors?.[0] || '') || {
      r: 120,
      g: 32,
      b: 48,
    };
  const sleevePalette = deriveSleevePalette(resolvedAccentRgb);
  const hasMultipleSources = currentTrack.bindings.length > 1;

  return (
    <div
      onMouseMove={resetHudIdleTimer}
      className="relative w-full h-full flex flex-col justify-between overflow-hidden"
    >
      {layoutMode === 'editorial' ? (
        <motion.div
          key="editorial-stage-root"
          initial={{ opacity: 0, scale: 0.985 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="relative w-full h-full flex flex-col justify-between overflow-hidden"
        >
          <div
            className="absolute inset-0 pointer-events-none select-none z-0 transition-[background] duration-700"
            style={{
              background: `radial-gradient(circle at 72% 44%, ${sleevePalette.baseHex} 0%, ${sleevePalette.deepHex} 78%)`,
            }}
          />
          <EditorialStageView
            currentTrack={currentTrack}
            tracks={tracks}
            playlists={playlists}
            playQueue={playQueue}
            isPlaying={isPlaying}
            volume={volume}
            playMode={playMode}
            activeLineIndex={activeLineIndex}
            showTranslation={showTranslation}
            showRomanization={showRomanization}
            sleevePalette={sleevePalette}
            hudIdle={hudIdle}
            activeSourceForPlayback={activeSourceForPlayback}
            lyricOffsetMs={lyricOffsetMs}
            isDesktopLyricOpen={isDesktopLyricOpen}
            isDesktopLyricLocked={isDesktopLyricLocked}
            isFullscreen={isFullscreen}
            layoutMode={layoutMode}
            renderLyricLine={renderEditorialLyricLine}
            onSelectLayoutMode={handleSelectLayoutMode}
            onTogglePlay={togglePlay}
            onPrevTrack={prevTrack}
            onNextTrack={nextTrack}
            onSeekToMs={seekToMs}
            onToggleFavorite={toggleFavorite}
            onCyclePlayMode={cyclePlayMode}
            onVolumeChange={handleVolumePct}
            onCloseStage={handleCloseEditorialStage}
            onPlayTrack={handleEditorialPlayTrack}
            onPlayQueueTrack={playFromQueue}
            onRemoveFromQueue={removeFromQueue}
            onClearQueue={clearQueue}
            onSwitchSource={switchPlaybackSource}
            onAdjustLyricOffset={adjustLyricOffset}
            onToggleTranslation={handleEditorialToggleTranslation}
            onToggleRomanization={handleEditorialToggleRomanization}
            onToggleDesktopLyric={handleEditorialToggleDesktopLyric}
            onToggleDesktopLyricLock={handleEditorialToggleDesktopLyricLock}
            onToggleFullscreen={handleEditorialToggleFullscreen}
            onOpenEq={handleEditorialOpenEq}
          />
        </motion.div>
      ) : (
        <motion.div
          key="standard-stage-root"
          initial={{ opacity: 0, scale: 0.988 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="relative w-full h-full flex flex-col justify-between overflow-hidden"
        >
          {/* =================================================================
              DEEP MUSEUM OPTICAL BACKDROP (ENSURES LUMINOUS WHITE LYRIC CONTRAST)
             ================================================================= */}
          <div className="absolute inset-0 pointer-events-none overflow-hidden select-none z-0">
            <div
              className="absolute inset-0 transition-colors duration-700"
              style={{
                background: `radial-gradient(circle at 24% 32%, ${c1} 0%, transparent 65%), radial-gradient(circle at 76% 72%, ${c2} 0%, transparent 65%), linear-gradient(155deg, #0B0B0F 0%, ${c3} 100%)`,
              }}
            />

            {prevBaseUrl && (
              <img
                src={prevBaseUrl}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover scale-106"
              />
            )}

            {activeBaseUrl && (
              <img
                key={transitionKey}
                src={activeBaseUrl}
                alt=""
                aria-hidden="true"
                style={{
                  willChange: isCrossfading ? 'opacity, transform' : 'auto',
                  animation:
                    'bgCrossfadeIn 680ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
                }}
                className="absolute inset-0 w-full h-full object-cover"
              />
            )}

            {/* Dual Counter-Drifting Liquid Aurora Orbs (Apple Music style living backdrop) */}
            <div
              style={{
                willChange: isPlaying ? 'transform' : 'auto',
                background: `radial-gradient(circle, ${glowColor} 0%, transparent 66%)`,
                animation: 'subtleGlowDrift 20s ease-in-out infinite',
                animationPlayState: isPlaying ? 'running' : 'paused',
                transition: 'background 700ms ease',
              }}
              className="absolute top-[4%] left-[10%] w-[68vw] h-[68vw] rounded-full pointer-events-none opacity-85 mix-blend-screen"
            />
            <div
              style={{
                willChange: isPlaying ? 'transform' : 'auto',
                background: `radial-gradient(circle, ${c2} 0%, transparent 68%)`,
                animation: 'subtleGlowDrift 26s ease-in-out infinite reverse',
                animationPlayState: isPlaying ? 'running' : 'paused',
                transition: 'background 700ms ease',
              }}
              className="absolute -bottom-[18%] right-[4%] w-[62vw] h-[62vw] rounded-full pointer-events-none opacity-60 mix-blend-screen blur-2xl"
            />

            {/* Luminous Cinema Vignette (Preserves rich artwork hue while locking lyric readability) */}
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 42% 46%, rgba(8, 8, 14, 0.22) 0%, rgba(5, 5, 9, 0.54) 100%)',
              }}
            />
          </div>

          {/* =================================================================
              1. TRUE OVERLAY IMMERSIVE TOP CHROME (ABSOLUTE, AUTO-HIDES IN 1.8s)
             ================================================================= */}
          <header
            className={`absolute top-0 inset-x-0 z-30 px-6 sm:px-10 xl:px-14 pt-4 pb-3 grid grid-cols-[1fr_auto_1fr] items-center gap-3 transition-all duration-400 ease-out ${
              hudIdle
                ? 'opacity-0 -translate-y-3 pointer-events-none'
                : 'opacity-100 translate-y-0'
            }`}
          >
            {/* Left: Quiet Dismiss Chevron (Hidden while OS-fullscreen) + Inline Source Selector */}
            <div className="flex items-center gap-3 justify-start min-w-0">
              {!isFullscreen && (
                <button
                  type="button"
                  onClick={handleCloseEditorialStage}
                  className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer shrink-0"
                  title="收起播放舞台 (ESC)"
                  aria-label="收起播放舞台"
                >
                  <ChevronDown className="w-5 h-5" />
                </button>
              )}

              <div ref={sourcePopoverRef} className="relative hidden md:block">
                <button
                  type="button"
                  disabled={!hasMultipleSources}
                  onClick={() =>
                    hasMultipleSources && setSourcePopoverOpen((v) => !v)
                  }
                  className={`text-[11.5px] font-mono-tabular tabular-nums !text-white/45 transition-colors ${
                    hasMultipleSources
                      ? 'hover:!text-white/90 cursor-pointer'
                      : 'cursor-default'
                  }`}
                  title={hasMultipleSources ? '切换播放音源' : qualityCaption}
                >
                  {qualityCaption}
                </button>

                {sourcePopoverOpen && hasMultipleSources && (
                  <div className="absolute top-8 left-0 min-w-[180px] p-1.5 rounded-xl bg-[#111217]/95 backdrop-blur-2xl border border-white/12 shadow-2xl z-50">
                    {currentTrack.bindings.map((b) => {
                      const isSelected = activeSourceForPlayback === b.source;
                      return (
                        <button
                          type="button"
                          key={b.source}
                          onClick={() => {
                            switchPlaybackSource(b.source);
                            setSourcePopoverOpen(false);
                          }}
                          className="w-full px-3 py-1.5 rounded-lg text-[12px] flex items-center justify-between gap-4 !text-white/80 hover:!text-white hover:bg-white/[0.07] cursor-pointer"
                        >
                          <span>{SOURCE_LABELS[b.source]}</span>
                          <span className="flex items-center gap-1.5 text-[10.5px] font-mono-tabular !text-white/45">
                            <span>{b.formatLabel}</span>
                            {isSelected && (
                              <Check className="w-3 h-3 !text-white" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Center: Frosted Apple Music Segmented Mode Switcher */}
            <div
              role="group"
              aria-label="播放页布局模式"
              className="flex items-center gap-0.5 p-1 rounded-full bg-white/[0.08] border border-white/[0.12] backdrop-blur-xl justify-self-center shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
            >
              {LAYOUT_MODES.map((m) => {
                const Icon = m.icon;
                const active = layoutMode === m.id;
                return (
                  <button
                    type="button"
                    key={m.id}
                    onClick={() => handleSelectLayoutMode(m.id)}
                    title={m.label}
                    className={`relative px-3 py-1 rounded-full text-[12px] flex items-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? '!text-white font-semibold'
                        : '!text-white/55 hover:!text-white/90 font-medium'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="stage-layout-mode-pill"
                        transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                        className="absolute inset-0 rounded-full bg-white/[0.18] shadow-2xs pointer-events-none"
                      />
                    )}
                    <Icon className="relative z-10 w-3.5 h-3.5 sm:hidden" />
                    <span className="relative z-10 hidden sm:inline">{m.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Right: Whisper-Quiet Icon Actions + Tucked Lyric Calibration Popover */}
            <div className="flex items-center gap-1 justify-end">
              {/* Tucked Lyric Offset & Bilingual Popover */}
              <div ref={lyricOptionsRef} className="relative">
                <button
                  type="button"
                  onClick={() => setLyricOptionsOpen((v) => !v)}
                  title="歌词显示与词轴校准"
                  aria-label="歌词显示与词轴校准"
                  className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                    lyricOptionsOpen || lyricOffsetMs !== 0
                      ? '!text-white bg-white/[0.08]'
                      : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                </button>

                {lyricOptionsOpen && (
                  <div className="absolute top-10 right-0 w-56 p-3 rounded-xl bg-[#111217]/95 backdrop-blur-2xl border border-white/12 shadow-2xl space-y-3 z-50">
                    <div className="flex items-center justify-between text-[12px] !text-white/80">
                      <span>双语辅助</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setShowTranslation((v) => !v)}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                            showTranslation
                              ? 'bg-white !text-[#111217]'
                              : 'bg-white/[0.07] !text-white/55 hover:!text-white'
                          }`}
                        >
                          译文
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowRomanization((v) => !v)}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                            showRomanization
                              ? 'bg-white !text-[#111217]'
                              : 'bg-white/[0.07] !text-white/55 hover:!text-white'
                          }`}
                        >
                          注音
                        </button>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-white/[0.08] space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono-tabular !text-white/55">
                        <span>词轴偏移</span>
                        <span className="!text-white/85">
                          {lyricOffsetMs >= 0
                            ? `+${lyricOffsetMs}`
                            : lyricOffsetMs}
                          ms
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => adjustLyricOffset(-200)}
                          className="py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-mono-tabular !text-white/85 cursor-pointer"
                        >
                          -0.2s 提前
                        </button>
                        <button
                          type="button"
                          onClick={() => adjustLyricOffset(200)}
                          className="py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-mono-tabular !text-white/85 cursor-pointer"
                        >
                          +0.2s 延后
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setPlayQueueOpen(!isPlayQueueOpen)}
                title="播放队列"
                aria-label="播放队列"
                className={`relative w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isPlayQueueOpen
                    ? '!text-white bg-white/[0.1]'
                    : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
                }`}
              >
                <ListMusic className="w-4 h-4" />
                {playQueue.length > 0 && (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-white" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setDesktopLyricOpen(!isDesktopLyricOpen)}
                title="桌面歌词"
                aria-label="桌面歌词"
                className={`w-8 h-8 rounded-lg text-[11.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                  isDesktopLyricOpen
                    ? '!text-white bg-white/[0.1]'
                    : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
                }`}
              >
                词
              </button>

              {isDesktopLyricOpen && (
                <button
                  type="button"
                  onClick={() => setDesktopLyricLocked(!isDesktopLyricLocked)}
                  title={isDesktopLyricLocked ? '解锁桌面歌词' : '锁定穿透'}
                  aria-label={isDesktopLyricLocked ? '解锁桌面歌词' : '锁定穿透'}
                  className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                    isDesktopLyricLocked
                      ? '!text-amber-300 bg-amber-500/15'
                      : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
                  }`}
                >
                  {isDesktopLyricLocked ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                title={isFullscreen ? '退出全屏 (F11)' : '全屏模式 (F11)'}
                aria-label={isFullscreen ? '退出全屏' : '全屏'}
                className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isFullscreen
                    ? '!text-white bg-white/[0.12]'
                    : '!text-white/50 hover:!text-white hover:bg-white/[0.06]'
                }`}
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </header>

          {/* =================================================================
              2. STAGE BODY: VINYL / PURE LYRICS / COMBO SPLIT (SMOOTH MORPH)
             ================================================================= */}
          <motion.div
            key={layoutMode}
            initial={{ opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 flex-1 min-h-0 flex flex-col w-full overflow-hidden"
          >
          {layoutMode === 'vinyl' ? (
            /* ---------------------------------------------------------------
               MODE B: 黑胶唱片 (PHOTOREALISTIC TURNTABLE + LUMINOUS ACTIVE LYRIC)
               --------------------------------------------------------------- */
            <div className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-between px-6 pb-7 pt-2 max-w-[1440px] w-full mx-auto">
              <div className="flex-1 flex flex-col items-center justify-center relative w-full">
                <NeteaseVinylTurntable
                  track={currentTrack}
                  isPlaying={isPlaying}
                  variant="vinyl"
                  vinylPlatterStyle={vinylPlatterStyle}
                  onTogglePlatterStyle={handleTogglePlatterStyle}
                  onNextTrack={nextTrack}
                  onPrevTrack={prevTrack}
                />

                <div className="mt-7 text-center max-w-2xl space-y-1">
                  <div className="text-[22px] sm:text-[26px] font-bold !text-white tracking-tight">
                    {currentTrack.title}
                  </div>
                  <div className="text-[13px] !text-white/52 font-medium">
                    {currentTrack.artists.join(' / ')}
                    {currentTrack.album ? ` · ${currentTrack.album}` : ''}
                  </div>

                  {currentActiveLine && (
                    <div className="pt-3.5 text-[21px] sm:text-[25px] font-bold tracking-tight !text-white">
                      {currentActiveLine.romanization && showRomanization && (
                        <div className="text-[12px] font-mono-tabular !text-white/50 font-normal mb-1 tracking-wide">
                          {currentActiveLine.romanization}
                        </div>
                      )}
                      <LyricLineText
                        line={currentActiveLine}
                        isActiveLine={true}
                      />
                      {currentActiveLine.translation && showTranslation && (
                        <div className="text-[14px] !text-white/62 font-normal mt-1">
                          {currentActiveLine.translation}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="w-full max-w-[580px] space-y-2 pt-2">
                <StageScrubberRow
                  durationSeconds={currentTrack.durationSeconds}
                  seekToMs={seekToMs}
                  qualityCaption={qualityCaption}
                />

                <div className="flex items-center justify-between pt-0.5">
                  <div className="flex items-center gap-1.5 w-36">
                    <button
                      type="button"
                      onClick={() => toggleFavorite(currentTrack.id)}
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
                      title="收藏"
                    >
                      <Heart
                        className={`w-4 h-4 ${
                          currentTrack.isFavorite
                            ? 'text-[#FA2D48] fill-current'
                            : '!text-white/55 hover:!text-white'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={cyclePlayMode}
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer"
                      title="切换播放模式"
                    >
                      {playMode === 'shuffle' ? (
                        <Shuffle className="w-4 h-4" />
                      ) : playMode === 'repeat_one' ? (
                        <Repeat1 className="w-4 h-4 !text-white" />
                      ) : (
                        <Repeat className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-6">
                    <button
                      type="button"
                      onClick={prevTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipBack className="w-5 h-5 fill-current" />
                    </button>
                    <button
                      type="button"
                      onClick={togglePlay}
                      className="w-12 h-12 rounded-full bg-white text-[#0E0E12] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform cursor-pointer shadow-[0_10px_28px_rgba(0,0,0,0.4)]"
                    >
                      {isPlaying ? (
                        <Pause className="w-5 h-5 fill-current" />
                      ) : (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={nextTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipForward className="w-5 h-5 fill-current" />
                    </button>
                  </div>

                  <div className="flex items-center justify-end gap-2 w-36">
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      className="!text-white/55 hover:!text-white cursor-pointer shrink-0"
                      title={volume === 0 ? '取消静音' : '静音'}
                    >
                      {volume === 0 ? (
                        <VolumeX className="w-4 h-4" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>
                    <div className="w-20">
                      <SleekProgressBar
                        percent={volume}
                        onChangePercent={handleVolumePct}
                        heightClass="h-[3px]"
                        ariaLabel="音量"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : layoutMode === 'lyrics' ? (
            /* ---------------------------------------------------------------
               MODE C: 纯歌词 (APPLE MUSIC CONCERT HALL HIERARCHY)
               --------------------------------------------------------------- */
            <div className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-between px-4 sm:px-12 xl:px-24 pb-7 max-w-[1560px] w-full mx-auto overflow-hidden">
              {isUserScrolling && currentTrack.lyrics.length > 0 && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20">
                  <button
                    type="button"
                    onClick={resumeLyricFollow}
                    className="px-3.5 py-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/12 text-[11.5px] font-medium !text-white/90 hover:!text-white flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>恢复歌词同步</span>
                  </button>
                </div>
              )}

              <div
                ref={scrollContainerRef}
                onWheel={handleManualScrollActivity}
                onTouchMove={handleManualScrollActivity}
                style={{
                  maskImage:
                    'linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)',
                }}
                className="w-full flex-1 min-h-0 overflow-y-auto py-36 sm:py-52 px-4 sm:px-10 flex flex-col items-center text-center space-y-6 sm:space-y-7 no-scrollbar"
              >
                {currentTrack.lyrics.length === 0 ? (
                  <div className="my-auto py-16 space-y-2 text-center">
                    <div className="text-[28px] sm:text-[34px] font-bold !text-white">
                      纯音乐，敬请聆听
                    </div>
                    <div className="text-[14px] !text-white/50">
                      {currentTrack.title} · {currentTrack.artists.join(' / ')}
                    </div>
                  </div>
                ) : (
                  currentTrack.lyrics.map((line, index) => {
                    const isActiveLine = index === activeLineIndex;
                    const distance = Math.abs(index - activeLineIndex);
                    const opacityVal = isActiveLine
                      ? 1
                      : isUserScrolling
                      ? 0.68
                      : distance === 1
                      ? 0.38
                      : distance === 2
                      ? 0.28
                      : 0.2;
                    const opticalBlur =
                      !isActiveLine && !isUserScrolling && distance >= 2
                        ? `blur(${Math.min(2.2, (distance - 1) * 0.65).toFixed(2)}px)`
                        : 'none';

                    return (
                      <div
                        key={index}
                        ref={(el) => {
                          lineRefs.current[index] = el;
                        }}
                        onClick={() => {
                          resumeLyricFollow();
                          seekToMs(Math.max(0, line.timeMs - lyricOffsetMs));
                        }}
                        style={{
                          opacity: opacityVal,
                          filter: opticalBlur,
                          textShadow: isActiveLine
                            ? '0 0 28px rgba(255, 255, 255, 0.26)'
                            : undefined,
                          transform: isActiveLine
                            ? 'translate3d(0, 0, 0) scale(1)'
                            : 'translate3d(0, 0, 0) scale(0.84)',
                          transformOrigin: 'center center',
                        }}
                        className="group cursor-pointer max-w-3xl transition-[transform,opacity,filter] duration-350 ease-out hover:!opacity-95 hover:!filter-none py-1.5 px-5 rounded-xl"
                      >
                        {line.romanization && showRomanization && (
                          <div
                            className={`text-[13px] sm:text-[14px] font-mono-tabular mb-1 tracking-wide ${
                              isActiveLine ? '!text-white/75' : '!text-white/55'
                            }`}
                          >
                            {line.romanization}
                          </div>
                        )}

                        <div className="text-[28px] sm:text-[36px] xl:text-[44px] font-extrabold leading-[1.22] tracking-[-0.02em] break-words !text-white">
                          <LyricLineText line={line} isActiveLine={isActiveLine} />
                        </div>

                        {line.translation && showTranslation && (
                          <div
                            className={`text-[15px] sm:text-[17px] mt-1.5 font-normal ${
                              isActiveLine ? '!text-white/78' : '!text-white/60'
                            }`}
                          >
                            {line.translation}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="w-full max-w-[660px] space-y-2 pt-2">
                <StageScrubberRow
                  durationSeconds={currentTrack.durationSeconds}
                  seekToMs={seekToMs}
                  qualityCaption={qualityCaption}
                />

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0 w-52">
                    <img
                      src={currentTrack.coverUrl}
                      alt={currentTrack.title}
                      decoding="async"
                      className="w-10 h-10 rounded-lg object-cover ring-1 ring-white/15 shrink-0 shadow-md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-semibold !text-white truncate">
                        {currentTrack.title}
                      </div>
                      <div className="text-[11.5px] !text-white/52 truncate">
                        {currentTrack.artists.join(' / ')}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-5">
                    <button
                      type="button"
                      onClick={prevTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipBack className="w-5 h-5 fill-current" />
                    </button>
                    <button
                      type="button"
                      onClick={togglePlay}
                      className="w-12 h-12 rounded-full bg-white text-[#0E0E12] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform cursor-pointer shadow-[0_10px_28px_rgba(0,0,0,0.4)]"
                    >
                      {isPlaying ? (
                        <Pause className="w-5 h-5 fill-current" />
                      ) : (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={nextTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipForward className="w-5 h-5 fill-current" />
                    </button>
                  </div>

                  <div className="hidden sm:flex items-center justify-end gap-2.5 w-52">
                    <button
                      type="button"
                      onClick={cyclePlayMode}
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/55 hover:!text-white transition-colors cursor-pointer shrink-0"
                    >
                      {playMode === 'shuffle' ? (
                        <Shuffle className="w-4 h-4" />
                      ) : playMode === 'repeat_one' ? (
                        <Repeat1 className="w-4 h-4 !text-white" />
                      ) : (
                        <Repeat className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleFavorite(currentTrack.id)}
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <Heart
                        className={`w-4 h-4 ${
                          currentTrack.isFavorite
                            ? 'text-[#FA2D48] fill-current'
                            : '!text-white/55 hover:!text-white'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      className="!text-white/55 hover:!text-white cursor-pointer shrink-0"
                    >
                      {volume === 0 ? (
                        <VolumeX className="w-4 h-4" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>
                    <div className="w-20">
                      <SleekProgressBar
                        percent={volume}
                        onChangePercent={handleVolumePct}
                        heightClass="h-[3px]"
                        ariaLabel="音量"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* ---------------------------------------------------------------
               MODE A: 默认组合 (APPLE MUSIC SPLIT STAGE + LUMINOUS WHITE LYRICS)
               --------------------------------------------------------------- */
            <div className="relative z-10 flex-1 min-h-0 flex flex-col-reverse lg:grid lg:grid-cols-[minmax(380px,43%)_1fr] gap-6 lg:gap-20 xl:gap-28 2xl:gap-34 items-center px-6 sm:px-10 lg:px-16 xl:px-24 2xl:px-32 max-w-[1760px] w-full mx-auto overflow-hidden">
              <div className="w-full flex flex-col items-center justify-center shrink-0 pb-3 lg:pb-0">
                <div className="hidden lg:flex relative items-center justify-center pt-2 pb-2">
                  <NeteaseVinylTurntable
                    track={currentTrack}
                    isPlaying={isPlaying}
                    variant="combo"
                    vinylPlatterStyle={vinylPlatterStyle}
                    onTogglePlatterStyle={handleTogglePlatterStyle}
                    onNextTrack={nextTrack}
                    onPrevTrack={prevTrack}
                  />
                </div>

                <div className="mt-2 lg:mt-7 w-full max-w-[480px] lg:max-w-[392px] space-y-2.5 lg:space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="lg:hidden w-11 h-11 rounded-full overflow-hidden ring-1 ring-white/20 shrink-0 shadow-md">
                        <SpinningCoverImage
                          src={currentTrack.coverUrl}
                          alt={currentTrack.title}
                          isPlaying={isPlaying}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h1 className="text-[19px] sm:text-[21px] lg:text-[22px] font-bold !text-white truncate tracking-tight">
                          {currentTrack.title}
                        </h1>
                        <p className="text-[13px] !text-white/55 truncate mt-0.5">
                          {currentTrack.artists.join(' / ')}
                          {currentTrack.album ? ` · ${currentTrack.album}` : ''}
                        </p>
                        <p className="text-[11px] font-mono-tabular tabular-nums !text-white/40 truncate mt-1">
                          {qualityCaption}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleFavorite(currentTrack.id)}
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center transition-transform active:scale-90 cursor-pointer shrink-0 mt-0.5"
                      title="收藏"
                    >
                      <Heart
                        className={`w-4 h-4 ${
                          currentTrack.isFavorite
                            ? 'text-[#FA2D48] fill-current'
                            : '!text-white/55 hover:!text-white'
                        }`}
                      />
                    </button>
                  </div>

                  <StageScrubberRow
                    durationSeconds={currentTrack.durationSeconds}
                    seekToMs={seekToMs}
                  />

                  <div className="flex items-center justify-between px-0.5 pt-0.5">
                    <button
                      type="button"
                      onClick={cyclePlayMode}
                      title={
                        playMode === 'sequential'
                          ? '列表循环'
                          : playMode === 'repeat_one'
                          ? '单曲循环'
                          : '随机播放'
                      }
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/50 hover:!text-white transition-colors cursor-pointer"
                    >
                      {playMode === 'shuffle' ? (
                        <Shuffle className="w-4 h-4" />
                      ) : playMode === 'repeat_one' ? (
                        <Repeat1 className="w-4 h-4 !text-white" />
                      ) : (
                        <Repeat className="w-4 h-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={prevTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipBack className="w-5 h-5 fill-current" />
                    </button>

                    <button
                      type="button"
                      onClick={togglePlay}
                      className="w-12 h-12 lg:w-13 lg:h-13 rounded-full bg-white hover:scale-105 active:scale-95 text-[#0E0E12] shadow-[0_10px_28px_rgba(0,0,0,0.4)] flex items-center justify-center transition-transform cursor-pointer"
                    >
                      {isPlaying ? (
                        <Pause className="w-5 h-5 fill-current" />
                      ) : (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={nextTrack}
                      className="w-10 h-10 rounded-full hover:bg-white/[0.08] flex items-center justify-center !text-white/80 hover:!text-white transition-transform active:scale-90 cursor-pointer"
                    >
                      <SkipForward className="w-5 h-5 fill-current" />
                    </button>

                    <button
                      type="button"
                      onClick={handleEditorialOpenEq}
                      title="打开均衡器"
                      className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center !text-white/50 hover:!text-white transition-colors cursor-pointer"
                    >
                      <Sliders className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex items-center gap-3 px-1">
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      className="!text-white/50 hover:!text-white cursor-pointer shrink-0"
                      title={volume === 0 ? '取消静音' : '静音'}
                    >
                      {volume === 0 ? (
                        <VolumeX className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <SleekProgressBar
                      percent={volume}
                      onChangePercent={handleVolumePct}
                      heightClass="h-[3px]"
                      ariaLabel="音量"
                    />
                  </div>
                </div>
              </div>

              {/* Right Column: Apple Music-Grade Luminous White Lyrics + Depth-of-Field Recede */}
              <div className="relative w-full flex-1 min-h-0 lg:h-[610px] xl:h-[690px] flex flex-col">
                {isUserScrolling && currentTrack.lyrics.length > 0 && (
                  <div className="absolute top-2 left-0 z-20">
                    <button
                      type="button"
                      onClick={resumeLyricFollow}
                      className="px-3 py-1 rounded-full bg-black/60 backdrop-blur-md border border-white/12 text-[11px] font-medium !text-white/90 hover:!text-white flex items-center gap-1.5 shadow-lg cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>恢复歌词同步</span>
                    </button>
                  </div>
                )}

                <div
                  ref={scrollContainerRef}
                  onWheel={handleManualScrollActivity}
                  onTouchMove={handleManualScrollActivity}
                  style={{
                    maskImage:
                      'linear-gradient(to bottom, transparent 0%, black 13%, black 87%, transparent 100%)',
                    WebkitMaskImage:
                      'linear-gradient(to bottom, transparent 0%, black 13%, black 87%, transparent 100%)',
                  }}
                  className="w-full flex-1 min-h-0 overflow-y-auto pr-2 sm:pr-6 py-28 lg:py-56 flex flex-col space-y-6 lg:space-y-7 no-scrollbar relative"
                >
                  {currentTrack.lyrics.length === 0 ? (
                    <div className="my-auto py-12 space-y-2">
                      <div className="text-[28px] sm:text-[34px] font-bold !text-white">
                        纯音乐，敬请聆听
                      </div>
                      <div className="text-[14px] !text-white/50">
                        {currentTrack.title} · {currentTrack.artists.join(' / ')}
                      </div>
                    </div>
                  ) : (
                    currentTrack.lyrics.map((line, index) => {
                      const isActiveLine = index === activeLineIndex;
                      const distance = Math.abs(index - activeLineIndex);
                      const opacityVal = isActiveLine
                        ? 1
                        : isUserScrolling
                        ? 0.68
                        : distance === 1
                        ? 0.38
                        : distance === 2
                        ? 0.28
                        : 0.2;
                      const opticalBlur =
                        !isActiveLine && !isUserScrolling && distance >= 2
                          ? `blur(${Math.min(2.2, (distance - 1) * 0.65).toFixed(2)}px)`
                          : 'none';

                      return (
                        <div
                          key={index}
                          ref={(el) => {
                            lineRefs.current[index] = el;
                          }}
                          onClick={() => {
                            resumeLyricFollow();
                            seekToMs(Math.max(0, line.timeMs - lyricOffsetMs));
                          }}
                          style={{
                            opacity: opacityVal,
                            filter: opticalBlur,
                            textShadow: isActiveLine
                              ? '0 0 28px rgba(255, 255, 255, 0.26)'
                              : undefined,
                            transform: isActiveLine
                              ? 'translate3d(0, 0, 0) scale(1)'
                              : 'translate3d(0, 0, 0) scale(0.84)',
                            transformOrigin: 'left center',
                          }}
                          className="group cursor-pointer transition-[transform,opacity,filter] duration-350 ease-out hover:!opacity-95 hover:!filter-none py-1.5 px-3 -mx-3 rounded-xl flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 flex-1">
                            {line.romanization && showRomanization && (
                              <div
                                className={`text-[12.5px] font-mono-tabular mb-1 tracking-wide ${
                                  isActiveLine ? '!text-white/75' : '!text-white/55'
                                }`}
                              >
                                {line.romanization}
                              </div>
                            )}

                            <div className="text-[27px] xl:text-[33px] 2xl:text-[37px] font-extrabold leading-[1.22] tracking-[-0.02em] break-words !text-white">
                              <LyricLineText line={line} isActiveLine={isActiveLine} />
                            </div>

                            {line.translation && showTranslation && (
                              <div
                                className={`text-[14.5px] xl:text-[16px] mt-1.5 font-normal ${
                                  isActiveLine ? '!text-white/78' : '!text-white/60'
                                }`}
                              >
                                {line.translation}
                              </div>
                            )}
                          </div>

                          <span className="opacity-0 group-hover:opacity-100 text-[11px] font-mono-tabular tabular-nums !text-white/65 shrink-0 transition-opacity flex items-center gap-1">
                            <Play className="w-2.5 h-2.5 fill-current" />
                            <span>
                              {formatTransportTime(Math.floor(line.timeMs / 1000))}
                            </span>
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}
          </motion.div>

          <div className="relative z-10 pb-2" />
        </motion.div>
      )}
    </div>
  );
};

export const AmbientLyricStage: React.FC = () => {
  const isStageOpen = usePlayerStore((s) => s.isStageOpen);
  const reduceMotion = useReducedMotion();

  // Capture exact dock bounds right when stage opens/closes for zero-stretch clip-path reveal
  const dockClip = useMemo(() => {
    if (!isStageOpen) return formatInsetClipPath(captureDockSnapshot());
    return formatInsetClipPath(captureDockSnapshot());
  }, [isStageOpen]);

  return (
    <AnimatePresence>
      {isStageOpen && (
        <motion.div
          key="ambient-lyric-stage"
          initial={
            reduceMotion
              ? { opacity: 0 }
              : {
                  clipPath: dockClip,
                  opacity: 0.94,
                }
          }
          animate={
            reduceMotion
              ? { opacity: 1 }
              : {
                  clipPath: 'inset(0px 0px 0px 0px round 0px)',
                  opacity: 1,
                }
          }
          exit={
            reduceMotion
              ? { opacity: 0 }
              : {
                  clipPath: formatInsetClipPath(captureDockSnapshot()),
                  opacity: 0.72,
                  transition: {
                    clipPath: { duration: 0.3, ease: [0.32, 0.72, 0, 1] },
                    opacity: { duration: 0.24, delay: 0.06 },
                  },
                }
          }
          transition={PRISM_SPRINGS.stageExpand}
          style={{ willChange: 'clip-path, opacity' }}
          className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden select-none bg-[#09090C]"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.22, delay: 0.05 } }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            className="w-full h-full flex flex-col justify-between"
          >
            <ActiveStageBody isStageOpen={isStageOpen} />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
