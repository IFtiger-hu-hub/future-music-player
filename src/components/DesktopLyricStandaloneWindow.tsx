import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import {
  Lock,
  Unlock,
  X,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Palette,
  Type,
  GripHorizontal,
} from 'lucide-react';
import { CanonicalTrack } from '../types/music';
import {
  buildLyricRenderSegments,
  computeGlyphKaraokeState,
  findActiveLyricIndex,
} from '../utils/lyricUtils';

export interface LyricPalette {
  id: string;
  label: string;
  sungColor: string;
  glowColor: string;
  upcomingColor: string;
}

export const LYRIC_PALETTES: LyricPalette[] = [
  {
    id: 'gold',
    label: '流光金',
    sungColor: '#FCE3B4',
    glowColor: 'rgba(245, 208, 138, 0.52)',
    upcomingColor: 'rgba(255, 255, 255, 0.56)',
  },
  {
    id: 'crimson',
    label: '鸿蒙红',
    sungColor: '#FF5E69',
    glowColor: 'rgba(250, 45, 72, 0.52)',
    upcomingColor: 'rgba(255, 255, 255, 0.56)',
  },
  {
    id: 'cyan',
    label: '极光青',
    sungColor: '#67E8F9',
    glowColor: 'rgba(34, 211, 238, 0.52)',
    upcomingColor: 'rgba(255, 255, 255, 0.56)',
  },
  {
    id: 'emerald',
    label: '翡翠绿',
    sungColor: '#6EE7B7',
    glowColor: 'rgba(16, 185, 129, 0.5)',
    upcomingColor: 'rgba(255, 255, 255, 0.56)',
  },
  {
    id: 'pure',
    label: '纯臻白',
    sungColor: '#FFFFFF',
    glowColor: 'rgba(255, 255, 255, 0.48)',
    upcomingColor: 'rgba(255, 255, 255, 0.48)',
  },
];

export const FONT_SIZES = [20, 24, 28, 32] as const;
export const LYRIC_CHANNEL_NAME = 'future_music_desktop_lyric_v1';
const DESKTOP_LYRIC_PREFS_KEY = 'future_music_desktop_lyric_prefs_v1';

function loadDesktopLyricPrefs(): { paletteIdx: number; fontSizeIdx: number } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { paletteIdx: 0, fontSizeIdx: 1 };
    }
    const raw = window.localStorage.getItem(DESKTOP_LYRIC_PREFS_KEY);
    if (!raw) return { paletteIdx: 0, fontSizeIdx: 1 };
    const parsed = JSON.parse(raw) as {
      paletteIdx?: number;
      fontSizeIdx?: number;
    };
    const pIdx =
      typeof parsed.paletteIdx === 'number' &&
      parsed.paletteIdx >= 0 &&
      parsed.paletteIdx < LYRIC_PALETTES.length
        ? parsed.paletteIdx
        : 0;
    const fIdx =
      typeof parsed.fontSizeIdx === 'number' &&
      parsed.fontSizeIdx >= 0 &&
      parsed.fontSizeIdx < FONT_SIZES.length
        ? parsed.fontSizeIdx
        : 1;
    return { paletteIdx: pIdx, fontSizeIdx: fIdx };
  } catch {
    return { paletteIdx: 0, fontSizeIdx: 1 };
  }
}

function saveDesktopLyricPrefs(paletteIdx: number, fontSizeIdx: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      DESKTOP_LYRIC_PREFS_KEY,
      JSON.stringify({ paletteIdx, fontSizeIdx })
    );
  } catch {
    // ignore
  }
}

export interface LyricSyncFullPayload {
  kind: 'full';
  track: CanonicalTrack;
  currentTimeMs: number;
  lyricOffsetMs: number;
  isPlaying: boolean;
  isLocked: boolean;
}

export interface LyricSyncTickPayload {
  kind: 'tick';
  currentTimeMs: number;
  lyricOffsetMs: number;
  isPlaying: boolean;
  isLocked: boolean;
}

export interface LyricActionPayload {
  action:
    | 'request-sync'
    | 'toggle-play'
    | 'prev'
    | 'next'
    | 'offset'
    | 'lock'
    | 'close';
  value?: number | boolean;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const DesktopLyricStageContent: React.FC<{
  track: CanonicalTrack | null;
  currentTimeMs: number;
  lyricOffsetMs: number;
  isPlaying: boolean;
  isLocked: boolean;
  isStandaloneWindow: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onAdjustOffset: (deltaMs: number) => void;
  onToggleLock: (locked: boolean) => void;
  onClose: () => void;
  onStartWindowDrag?: (e: React.MouseEvent) => void;
}> = memo(
  ({
    track,
    currentTimeMs,
    lyricOffsetMs,
    isPlaying,
    isLocked,
    isStandaloneWindow,
    onTogglePlay,
    onPrev,
    onNext,
    onAdjustOffset,
    onToggleLock,
    onClose,
    onStartWindowDrag,
  }) => {
    const initialPrefs = useMemo(() => loadDesktopLyricPrefs(), []);
    const [paletteIdx, setPaletteIdx] = useState(initialPrefs.paletteIdx);
    const [fontSizeIdx, setFontSizeIdx] = useState(initialPrefs.fontSizeIdx);

    const palette = LYRIC_PALETTES[paletteIdx] || LYRIC_PALETTES[0];
    const mainFontSize = FONT_SIZES[fontSizeIdx] || 24;

    const lyrics = track?.lyrics || [];
    const effectiveTimeMs = Math.max(0, currentTimeMs + lyricOffsetMs);
    const activeIdx = findActiveLyricIndex(lyrics, effectiveTimeMs);
    const activeLine =
      activeIdx >= 0
        ? lyrics[activeIdx]
        : lyrics[0] || {
            timeMs: 0,
            endMs: 5000,
            text: track
              ? `${track.title} · ${track.artists.join(' / ')}`
              : 'Future Music · 桌面悬浮歌词',
          };
    const nextLine =
      activeIdx >= 0 && activeIdx + 1 < lyrics.length
        ? lyrics[activeIdx + 1]
        : undefined;

    const segments = useMemo(
      () => (activeLine ? buildLyricRenderSegments(activeLine) : []),
      [activeLine]
    );

    return (
      <div
        onMouseDown={(e) => {
          if (isLocked) return;
          const target = e.target as HTMLElement;
          if (target.closest('button')) return;
          onStartWindowDrag?.(e);
        }}
        className={`relative w-full max-w-[840px] px-7 py-3.5 rounded-[24px] transition-colors duration-150 select-none group ${
          isLocked
            ? 'bg-transparent border border-transparent pointer-events-none'
            : isStandaloneWindow
            ? 'bg-black/10 hover:bg-[#101117]/88 border border-transparent hover:border-white/15 hover:shadow-[0_18px_48px_rgba(0,0,0,0.5)] cursor-move pointer-events-auto'
            : 'bg-[#12131A]/92 backdrop-blur-xl border border-white/16 shadow-[0_20px_56px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.12)] cursor-move pointer-events-auto'
        }`}
      >
        {/* Top Floating Tactile Controls Bar (reveals on hover) */}
        <div
          className={`absolute -top-4 left-1/2 -translate-x-1/2 flex items-center gap-1 px-3 py-1 rounded-full bg-[#101116]/95 backdrop-blur-xl border border-white/16 shadow-[0_10px_28px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.1)] transition-opacity duration-150 z-20 ${
            isLocked
              ? isStandaloneWindow
                ? 'opacity-0 pointer-events-none'
                : 'pointer-events-auto opacity-35 hover:opacity-100'
              : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          }`}
        >
          {!isLocked && (
            <>
              <span
                className="flex items-center text-[10px] !text-white/45 pr-1 cursor-grab"
                title="按住歌词区域即可自由拖拽位置"
              >
                <GripHorizontal className="w-3.5 h-3.5" />
              </span>

              <button
                type="button"
                onClick={onPrev}
                title="上一首"
                className="p-1 rounded-full hover:bg-white/15 !text-white/80 hover:!text-white cursor-pointer"
              >
                <SkipBack className="w-3 h-3 fill-current" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                title={isPlaying ? '暂停' : '播放'}
                className="p-1 rounded-full bg-white/16 hover:bg-white/26 !text-white cursor-pointer"
              >
                {isPlaying ? (
                  <Pause className="w-3 h-3 fill-current" />
                ) : (
                  <Play className="w-3 h-3 fill-current" />
                )}
              </button>
              <button
                type="button"
                onClick={onNext}
                title="下一首"
                className="p-1 rounded-full hover:bg-white/15 !text-white/80 hover:!text-white cursor-pointer"
              >
                <SkipForward className="w-3 h-3 fill-current" />
              </button>

              <span className="w-px h-3 bg-white/15 mx-0.5" />

              <button
                type="button"
                onClick={() => onAdjustOffset(-200)}
                title="歌词提前 0.2s"
                className="px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10px] font-mono-tabular tabular-nums !text-white/75 hover:!text-white cursor-pointer"
              >
                -0.2s
              </button>
              <span className="px-1 text-[10px] font-mono-tabular tabular-nums !text-white/60">
                {lyricOffsetMs === 0
                  ? '0.0s'
                  : `${lyricOffsetMs > 0 ? '+' : ''}${(
                      lyricOffsetMs / 1000
                    ).toFixed(1)}s`}
              </span>
              <button
                type="button"
                onClick={() => onAdjustOffset(200)}
                title="歌词延后 0.2s"
                className="px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10px] font-mono-tabular tabular-nums !text-white/75 hover:!text-white cursor-pointer"
              >
                +0.2s
              </button>

              <span className="w-px h-3 bg-white/15 mx-0.5" />

              <button
                type="button"
                onClick={() =>
                  setPaletteIdx((i) => {
                    const next = (i + 1) % LYRIC_PALETTES.length;
                    saveDesktopLyricPrefs(next, fontSizeIdx);
                    return next;
                  })
                }
                title={`切换歌词配色 (${palette.label})`}
                className="px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10px] !text-white/85 flex items-center gap-1 cursor-pointer"
              >
                <Palette
                  className="w-3 h-3"
                  style={{ color: palette.sungColor }}
                />
                <span>{palette.label}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setFontSizeIdx((i) => {
                    const next = (i + 1) % FONT_SIZES.length;
                    saveDesktopLyricPrefs(paletteIdx, next);
                    return next;
                  })
                }
                title={`切换桌面歌词字号 (${mainFontSize}px)`}
                className="px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10px] font-mono-tabular tabular-nums !text-white/80 hover:!text-white flex items-center gap-0.5 cursor-pointer"
              >
                <Type className="w-3 h-3" />
                <span>{mainFontSize}</span>
              </button>

              <span className="w-px h-3 bg-white/15 mx-0.5" />
            </>
          )}

          <button
            type="button"
            onClick={() => onToggleLock(!isLocked)}
            title={
              isLocked
                ? '解锁桌面歌词'
                : '锁定并开启鼠标穿透（可通过托盘或播放器底栏解锁）'
            }
            className="px-2 py-0.5 rounded-full hover:bg-white/15 text-[10px] !text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            {isLocked ? (
              <>
                <Lock className="w-3 h-3 text-amber-400" />
                <span>已锁定 · 解锁</span>
              </>
            ) : (
              <>
                <Unlock className="w-3 h-3 text-emerald-400" />
                <span>锁定穿透</span>
              </>
            )}
          </button>

          {!isLocked && (
            <button
              type="button"
              onClick={onClose}
              title="关闭桌面歌词"
              className="p-1 rounded-full hover:bg-white/15 !text-white/75 hover:!text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Romanization / Cantonese Jyutping */}
        {activeLine.romanization && (
          <div
            style={{
              textShadow:
                '0 1px 4px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.8)',
            }}
            className="text-center text-[12px] font-mono-tabular !text-amber-200/95 tracking-wide mb-0.5"
          >
            {activeLine.romanization}
          </div>
        )}

        {/* Word-by-Word Continuous Karaoke Sweep Line (High-Contrast Dual-Shadow Optical Stroke) */}
        <div
          style={{
            fontSize: `${mainFontSize}px`,
            WebkitTextStroke: '0.65px rgba(0, 0, 0, 0.62)',
          }}
          className="text-center font-extrabold leading-[1.34] tracking-[-0.01em]"
        >
          {segments.length > 0 ? (
            segments.map((seg, sIdx) => {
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
                    seg.nowrap ? 'inline-block whitespace-nowrap' : 'inline'
                  }
                >
                  {seg.glyphs.map((g, gIdx) => {
                    const { state, progress } = computeGlyphKaraokeState(
                      g.startMs,
                      g.endMs,
                      effectiveTimeMs
                    );

                    if (state === 'passed') {
                      return (
                        <span
                          key={gIdx}
                          style={{
                            color: palette.sungColor,
                            textShadow: `0 0 14px ${palette.glowColor}, 0 2px 7px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)`,
                          }}
                        >
                          {g.text}
                        </span>
                      );
                    }

                    if (state === 'upcoming') {
                      return (
                        <span
                          key={gIdx}
                          style={{
                            color: palette.upcomingColor,
                            textShadow:
                              '0 2px 7px rgba(0,0,0,0.95), 0 0 3px rgba(0,0,0,0.9)',
                          }}
                        >
                          {g.text}
                        </span>
                      );
                    }

                    const pct = Math.round(progress * 100);
                    const featherEnd = Math.min(100, pct + 16);
                    return (
                      <span
                        key={gIdx}
                        style={{
                          backgroundImage: `linear-gradient(90deg, ${palette.sungColor} 0%, ${palette.sungColor} ${pct}%, ${palette.upcomingColor} ${featherEnd}%, ${palette.upcomingColor} 100%)`,
                          WebkitBackgroundClip: 'text',
                          backgroundClip: 'text',
                          WebkitTextFillColor: 'transparent',
                          color: 'transparent',
                          filter: 'drop-shadow(0 2px 5px rgba(0,0,0,0.92))',
                        }}
                      >
                        {g.text}
                      </span>
                    );
                  })}
                </span>
              );
            })
          ) : (
            <span
              style={{
                color: palette.sungColor,
                textShadow: `0 0 14px ${palette.glowColor}, 0 2px 8px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)`,
              }}
            >
              {activeLine.text}
            </span>
          )}
        </div>

        {/* Secondary Line: Bilingual Translation or Next Lyric Line Preview */}
        {activeLine.translation ? (
          <div
            style={{
              textShadow:
                '0 1.5px 6px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)',
            }}
            className="text-center text-[13.5px] !text-white/92 mt-1 font-semibold truncate max-w-[760px] mx-auto"
          >
            {activeLine.translation}
          </div>
        ) : nextLine ? (
          <div
            style={{
              textShadow:
                '0 1.5px 6px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)',
            }}
            className="text-center text-[13px] !text-white/62 mt-1 font-medium truncate max-w-[720px] mx-auto"
          >
            {nextLine.text}
          </div>
        ) : null}
      </div>
    );
  }
);

export const DesktopLyricStandaloneWindow: React.FC = () => {
  const [track, setTrack] = useState<CanonicalTrack | null>(null);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [lyricOffsetMs, setLyricOffsetMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const lastSyncRef = useRef<{ baseTimeMs: number; perfNow: number }>({
    baseTimeMs: 0,
    perfNow: performance.now(),
  });

  const dispatchAction = (payload: LyricActionPayload) => {
    if (isTauriRuntime()) {
      void emit('desktop-lyric-action', payload);
      return;
    }
    try {
      channelRef.current?.postMessage(payload);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const applyFull = (data: LyricSyncFullPayload) => {
      if (data.track) setTrack(data.track);
      setCurrentTimeMs(data.currentTimeMs);
      setLyricOffsetMs(data.lyricOffsetMs);
      setIsPlaying(data.isPlaying);
      setIsLocked(data.isLocked);
      lastSyncRef.current = {
        baseTimeMs: data.currentTimeMs,
        perfNow: performance.now(),
      };
    };

    const applyTick = (data: LyricSyncTickPayload) => {
      setCurrentTimeMs(data.currentTimeMs);
      setLyricOffsetMs(data.lyricOffsetMs);
      setIsPlaying(data.isPlaying);
      setIsLocked(data.isLocked);
      lastSyncRef.current = {
        baseTimeMs: data.currentTimeMs,
        perfNow: performance.now(),
      };
    };

    const inTauri = isTauriRuntime();
    let bc: BroadcastChannel | null = null;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    if (!inTauri) {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(LYRIC_CHANNEL_NAME);
        channelRef.current = bc;
        bc.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.kind === 'full') applyFull(msg as LyricSyncFullPayload);
          else if (msg.kind === 'tick') applyTick(msg as LyricSyncTickPayload);
        };
      }
    } else {
      const register = <T,>(event: string, cb: (payload: T) => void) => {
        listen<T>(event, (ev) => cb(ev.payload))
          .then((fn) => {
            if (disposed) {
              fn();
            } else {
              unlisteners.push(fn);
            }
          })
          .catch(() => {});
      };
      register<LyricSyncFullPayload>('desktop-lyric-sync', applyFull);
      register<LyricSyncTickPayload>('desktop-lyric-tick', applyTick);
      register<boolean>('desktop-lyric-lock-changed', (locked) => {
        setIsLocked(Boolean(locked));
      });
    }

    dispatchAction({ action: 'request-sync' });
    const t1 = window.setTimeout(
      () => dispatchAction({ action: 'request-sync' }),
      120
    );
    const t2 = window.setTimeout(
      () => dispatchAction({ action: 'request-sync' }),
      450
    );

    return () => {
      disposed = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      bc?.close();
      channelRef.current = null;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  /**
   * Adaptive Zero-Waste Local Clock Interpolation:
   * - 0 timers / 0 rAF when paused, hidden, or instrumental (`lyrics.length === 0`).
   * - Precision boundary `setTimeout` (~1 wakeup per line change) for standard LRC lines.
   * - Smooth 30fps `requestAnimationFrame` ONLY during active word-by-word HMRC/TTML karaoke lines.
   */
  useEffect(() => {
    const lyrics = track?.lyrics || [];
    if (!isPlaying || lyrics.length === 0) return;

    let rafId: number | null = null;
    let timerId: number | null = null;
    let lastUiUpdate = 0;
    const maxTrackMs =
      track?.durationSeconds && track.durationSeconds > 0
        ? track.durationSeconds * 1000
        : Number.POSITIVE_INFINITY;

    const clearSchedules = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearSchedules();
      if (typeof document !== 'undefined' && document.hidden) return;

      const now = performance.now();
      const elapsed = now - lastSyncRef.current.perfNow;
      if (elapsed < 0 || elapsed >= 30000) return;

      const estimatedMs = Math.min(
        maxTrackMs,
        Math.floor(lastSyncRef.current.baseTimeMs + elapsed)
      );
      const effMs = Math.max(0, estimatedMs + lyricOffsetMs);
      const idx = findActiveLyricIndex(lyrics, effMs);
      const hasTimedWords = Boolean(idx >= 0 && lyrics[idx]?.words?.length);

      if (hasTimedWords) {
        if (now - lastUiUpdate >= 32) {
          lastUiUpdate = now;
          setCurrentTimeMs(estimatedMs);
        }
        rafId = window.requestAnimationFrame(() => scheduleNext());
      } else {
        setCurrentTimeMs(estimatedMs);
        const nextLine =
          idx + 1 < lyrics.length ? lyrics[idx + 1] : undefined;
        const msUntilNextLine = nextLine
          ? Math.max(60, Math.min(1200, nextLine.timeMs - effMs + 12))
          : 1000;
        timerId = window.setTimeout(scheduleNext, msUntilNextLine);
      }
    };

    scheduleNext();

    const onVisChange = () => {
      if (document.hidden) {
        clearSchedules();
      } else {
        scheduleNext();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      clearSchedules();
    };
  }, [isPlaying, track, lyricOffsetMs]);

  return (
    <div className="w-screen h-screen flex flex-col items-center justify-center bg-transparent px-3 pt-7 pb-1 select-none overflow-hidden">
      <DesktopLyricStageContent
        track={track}
        currentTimeMs={currentTimeMs}
        lyricOffsetMs={lyricOffsetMs}
        isPlaying={isPlaying}
        isLocked={isLocked}
        isStandaloneWindow={true}
        onTogglePlay={() => dispatchAction({ action: 'toggle-play' })}
        onPrev={() => dispatchAction({ action: 'prev' })}
        onNext={() => dispatchAction({ action: 'next' })}
        onAdjustOffset={(delta) =>
          dispatchAction({ action: 'offset', value: delta })
        }
        onToggleLock={(locked) => {
          setIsLocked(locked);
          dispatchAction({ action: 'lock', value: locked });
          if (isTauriRuntime()) {
            void invoke('set_desktop_lyric_locked', { locked });
          }
        }}
        onClose={() => {
          dispatchAction({ action: 'close' });
          if (isTauriRuntime()) {
            void invoke('set_desktop_lyric_open', {
              open: false,
              locked: isLocked,
            });
          }
        }}
        onStartWindowDrag={() => {
          if (isTauriRuntime()) {
            void invoke('start_desktop_lyric_dragging');
          }
        }}
      />
    </div>
  );
};
