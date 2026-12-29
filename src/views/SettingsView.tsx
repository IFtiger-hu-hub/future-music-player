import React, { useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  THEME_PALETTES,
  CUSTOM_ACCENT_SWATCHES,
  getThemePalette,
} from '../theme/palettes';
import { EqualizerBand, StageLayoutMode } from '../types/music';

const STAGE_STYLE_OPTIONS: Array<{
  id: StageLayoutMode;
  label: string;
}> = [
  { id: 'combo', label: '默认组合' },
  { id: 'vinyl', label: '黑胶唱片' },
  { id: 'lyrics', label: '纯歌词' },
  { id: 'editorial', label: '唱片封套' },
];

function formatShortFreq(label: string): string {
  return label.replace('Hz', '');
}

/**
 * Computes a clean precision SVG frequency response spline across the 10 EQ bands (-12dB..+12dB).
 */
function buildEqSplineGeometry(bands: EqualizerBand[]) {
  const width = 680;
  const height = 160;
  const padX = 34;
  const padY = 20;
  const usableW = width - padX * 2;
  const usableH = height - padY * 2;
  const midY = padY + usableH / 2;

  if (bands.length === 0) {
    return { width, height, padX, padY, usableH, midY, points: [], linePath: '', areaPath: '' };
  }

  const points = bands.map((b, idx) => {
    const ratioX = bands.length === 1 ? 0.5 : idx / (bands.length - 1);
    const clampedGain = Math.max(-12, Math.min(12, b.gainDb));
    const x = padX + ratioX * usableW;
    const y = midY - (clampedGain / 12) * (usableH / 2);
    return { x, y, band: b };
  });

  let linePath = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cpx = ((p0.x + p1.x) / 2).toFixed(1);
    linePath += ` C ${cpx} ${p0.y.toFixed(1)}, ${cpx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }

  const first = points[0];
  const last = points[points.length - 1];
  const areaPath = `${linePath} L ${last.x.toFixed(1)} ${midY.toFixed(1)} L ${first.x.toFixed(1)} ${midY.toFixed(1)} Z`;

  return { width, height, padX, padY, usableH, midY, points, linePath, areaPath };
}

/**
 * Precision Dieter Rams / Braun Vertical Studio Fader with Pointer Drag + Accessible Range Input
 */
const StudioVerticalFader: React.FC<{
  band: EqualizerBand;
  onChange: (freqHz: number, gainDb: number) => void;
}> = ({ band, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const clamped = Math.max(-12, Math.min(12, band.gainDb));
  // normalized: +12dB -> 0% top, 0dB -> 50% top, -12dB -> 100% top
  const topPercent = ((12 - clamped) / 24) * 100;
  const fillTopPercent = clamped >= 0 ? topPercent : 50;
  const fillHeightPercent = Math.abs(clamped / 24) * 100;

  const updateFromPointerY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const rawDb = 12 - ratio * 24;
    const stepped = Math.round(rawDb * 2) / 2;
    onChange(band.freqHz, Math.max(-12, Math.min(12, stepped)));
  };

  return (
    <div
      onDoubleClick={() => onChange(band.freqHz, 0)}
      className="flex flex-col items-center gap-2.5 py-1 select-none"
    >
      {/* Tabular dB Readout (Click or Double-Click to Reset to 0.0 dB) */}
      <button
        type="button"
        onClick={() => onChange(band.freqHz, 0)}
        title="点击归零 (0.0 dB)"
        className={`text-[11px] font-mono-tabular leading-none cursor-pointer transition-colors ${
          clamped !== 0
            ? 'text-[var(--theme-text)] font-semibold'
            : 'text-[var(--theme-muted)] hover:text-[var(--theme-text)]'
        }`}
      >
        {clamped > 0 ? `+${clamped.toFixed(1)}` : clamped.toFixed(1)}
      </button>

      {/* Precision Vertical Slot & Tactile Cap */}
      <div
        ref={trackRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromPointerY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.buttons !== 1) return;
          updateFromPointerY(e.clientY);
        }}
        className="relative w-7 h-[128px] flex items-center justify-center cursor-ns-resize touch-none group"
      >
        {/* 0 dB Center Reference Tick */}
        <span className="absolute left-1 right-1 top-1/2 -translate-y-1/2 h-[1px] bg-[var(--theme-border-strong)] pointer-events-none" />

        {/* Recessed 2px Vertical Slot */}
        <div className="relative w-[2px] h-full rounded-full bg-[var(--theme-border-strong)] overflow-hidden pointer-events-none">
          {fillHeightPercent > 0 && (
            <div
              className="absolute left-0 right-0 rounded-full"
              style={{
                top: `${fillTopPercent}%`,
                height: `${fillHeightPercent}%`,
                backgroundColor: 'var(--theme-accent)',
              }}
            />
          )}
        </div>

        {/* Braun Tactile Fader Cap */}
        <div
          style={{ top: `calc(${topPercent}% - 6px)` }}
          className="absolute w-5 h-3 rounded-[3px] bg-[var(--theme-surface)] border border-[var(--theme-border-strong)] shadow-xs flex items-center justify-center pointer-events-none transition-transform group-hover:scale-105"
        >
          <span
            className="w-2.5 h-[1.5px] rounded-full"
            style={{
              backgroundColor:
                clamped !== 0 ? 'var(--theme-accent)' : 'var(--theme-muted)',
            }}
          />
        </div>

        {/* Keyboard & Screen-Reader Accessible Range Input */}
        <input
          type="range"
          min={-12}
          max={12}
          step={0.5}
          value={band.gainDb}
          aria-label={`${band.label} 增益`}
          onChange={(e) => onChange(band.freqHz, parseFloat(e.target.value))}
          className="sr-only"
        />
      </div>

      {/* Frequency Label */}
      <span className="text-[10.5px] font-mono-tabular text-[var(--theme-muted)] leading-none">
        {formatShortFreq(band.label)}
      </span>
    </div>
  );
};

export const SettingsView: React.FC = () => {
  const themeId = usePlayerStore((s) => s.themeId);
  const setThemeId = usePlayerStore((s) => s.setThemeId);
  const stageLayoutMode = usePlayerStore((s) => s.stageLayoutMode);
  const setStageLayoutMode = usePlayerStore((s) => s.setStageLayoutMode);
  const fontScale = usePlayerStore((s) => s.fontScale);
  const setFontScale = usePlayerStore((s) => s.setFontScale);
  const customAccent = usePlayerStore((s) => s.customAccent);
  const setCustomAccent = usePlayerStore((s) => s.setCustomAccent);
  const resetAppearance = usePlayerStore((s) => s.resetAppearance);

  const eqPreset = usePlayerStore((s) => s.eqPreset);
  const eqBands = usePlayerStore((s) => s.eqBands);
  const setEqBandGain = usePlayerStore((s) => s.setEqBandGain);
  const applyEqPreset = usePlayerStore((s) => s.applyEqPreset);

  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const adjustLyricOffset = usePlayerStore((s) => s.adjustLyricOffset);
  const isDesktopLyricOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const setDesktopLyricOpen = usePlayerStore((s) => s.setDesktopLyricOpen);

  const rememberPlaybackProgress = usePlayerStore(
    (s) => s.rememberPlaybackProgress
  );
  const setRememberPlaybackProgress = usePlayerStore(
    (s) => s.setRememberPlaybackProgress
  );

  const mergeAudits = usePlayerStore((s) => s.mergeAudits);
  const revokeMergeDecision = usePlayerStore((s) => s.revokeMergeDecision);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const eqGeometry = useMemo(() => buildEqSplineGeometry(eqBands), [eqBands]);
  const activePalette = getThemePalette(themeId);

  return (
    <div className="max-w-3xl space-y-8 select-none">
      <h1 className="text-[26px] font-bold tracking-[-0.025em] text-[var(--theme-text)]">
        声学与设置
      </h1>

      {/* Section 1: Vertical 10-Band Parametric Equalizer Console */}
      <section className="space-y-2.5">
        <div className="px-1 flex items-center justify-between flex-wrap gap-2">
          <span className="text-[12px] font-medium text-[var(--theme-muted)]">均衡器</span>

          {/* Clean Segmented Preset Switcher */}
          <div className="inline-flex items-center p-0.5 rounded-[10px] segment-track">
            {(
              [
                { id: 'harman', label: 'Harman' },
                { id: 'flat', label: '原音' },
                { id: 'vocal', label: '人声' },
                { id: 'bass', label: '低频' },
              ] as const
            ).map((preset) => {
              const active = eqPreset === preset.id;
              return (
                <button
                  type="button"
                  key={preset.id}
                  onClick={() => applyEqPreset(preset.id)}
                  className={`px-3 py-1 rounded-[7px] text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--theme-surface)] text-[var(--theme-text)] font-semibold shadow-2xs border border-[var(--theme-border)]'
                      : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] font-medium'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {eqPreset === 'custom' && (
              <span className="px-3 py-1 rounded-[7px] text-[12px] bg-[var(--theme-surface)] text-[var(--theme-text)] font-semibold border border-[var(--theme-border)]">
                自定义
              </span>
            )}
          </div>
        </div>

        <div className="inset-group p-5 space-y-5">
          {/* Hairline-Framed 160px Precision Frequency Graph */}
          <div className="rounded-xl bg-[var(--theme-subtle)] border border-[var(--theme-border)] px-2 py-2 relative">
            <svg
              viewBox={`0 0 ${eqGeometry.width} ${eqGeometry.height}`}
              className="w-full h-[160px] overflow-visible"
              role="img"
              aria-label="10段均衡器频响曲线"
            >
              {/* dB Scale Labels */}
              <text
                x={8}
                y={eqGeometry.padY + 4}
                fill="var(--theme-muted)"
                className="text-[9.5px] font-mono-tabular"
              >
                +12
              </text>
              <text
                x={14}
                y={eqGeometry.midY + 3}
                fill="var(--theme-secondary)"
                className="text-[9.5px] font-mono-tabular"
              >
                0
              </text>
              <text
                x={8}
                y={eqGeometry.height - eqGeometry.padY + 3}
                fill="var(--theme-muted)"
                className="text-[9.5px] font-mono-tabular"
              >
                -12
              </text>

              {/* +6 dB / 0 dB / -6 dB Reference Hairlines */}
              <line
                x1={eqGeometry.padX}
                x2={eqGeometry.width - eqGeometry.padX}
                y1={eqGeometry.midY - eqGeometry.usableH / 4}
                y2={eqGeometry.midY - eqGeometry.usableH / 4}
                stroke="var(--theme-border)"
                strokeDasharray="2 4"
              />
              <line
                x1={eqGeometry.padX}
                x2={eqGeometry.width - eqGeometry.padX}
                y1={eqGeometry.midY}
                y2={eqGeometry.midY}
                stroke="var(--theme-border-strong)"
                strokeWidth="1"
              />
              <line
                x1={eqGeometry.padX}
                x2={eqGeometry.width - eqGeometry.padX}
                y1={eqGeometry.midY + eqGeometry.usableH / 4}
                y2={eqGeometry.midY + eqGeometry.usableH / 4}
                stroke="var(--theme-border)"
                strokeDasharray="2 4"
              />

              {/* Vertical Alignment Guides matching the 10 Faders */}
              {eqGeometry.points.map((pt) => (
                <line
                  key={`v-${pt.band.freqHz}`}
                  x1={pt.x}
                  x2={pt.x}
                  y1={eqGeometry.padY}
                  y2={eqGeometry.height - eqGeometry.padY}
                  stroke="var(--theme-border)"
                  strokeOpacity="0.6"
                />
              ))}

              {eqGeometry.areaPath && (
                <path
                  d={eqGeometry.areaPath}
                  fill="var(--theme-accent)"
                  fillOpacity="0.08"
                />
              )}
              {eqGeometry.linePath && (
                <path
                  d={eqGeometry.linePath}
                  fill="none"
                  stroke="var(--theme-accent)"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              )}

              {eqGeometry.points.map((pt) => (
                <circle
                  key={pt.band.freqHz}
                  cx={pt.x}
                  cy={pt.y}
                  r="3"
                  fill="var(--theme-surface)"
                  stroke="var(--theme-accent)"
                  strokeWidth="1.75"
                />
              ))}
            </svg>
          </div>

          {/* Unified 10-Band Vertical Studio Fader Strip (Zero Separate Mini-Cards) */}
          <div className="grid grid-cols-5 sm:grid-cols-10 gap-1 pt-1 border-t border-[var(--theme-border)]">
            {eqBands.map((band) => (
              <StudioVerticalFader
                key={band.freqHz}
                band={band}
                onChange={setEqBandGain}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Section 2: Flat Hairline Playback & Stage Preferences */}
      <section className="space-y-2.5">
        <div className="px-1 text-[12px] font-medium text-[var(--theme-muted)]">
          播放与歌词
        </div>

        <div className="inset-group p-1.5 space-y-1">
          {/* Lyric Offset Row */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4 flex-wrap">
            <div>
              <div className="text-[13.5px] font-medium text-[var(--theme-text)]">
                歌词时间轴偏移
              </div>
              <div className="text-[11.5px] text-[var(--theme-muted)]">
                校准前奏差异，单位毫秒
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => adjustLyricOffset(-200)}
                aria-label="歌词延后 200ms"
                className="w-7.5 h-7.5 rounded-md btn-harmony-secondary flex items-center justify-center cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  lyricOffsetMs !== 0 && adjustLyricOffset(-lyricOffsetMs)
                }
                title="点击归零"
                className="min-w-[68px] h-7.5 px-2.5 rounded-md bg-[var(--theme-subtle)] text-[12px] font-mono-tabular text-[var(--theme-text)] cursor-pointer"
              >
                {lyricOffsetMs > 0
                  ? `+${lyricOffsetMs} ms`
                  : `${lyricOffsetMs} ms`}
              </button>
              <button
                type="button"
                onClick={() => adjustLyricOffset(200)}
                aria-label="歌词提前 200ms"
                className="w-7.5 h-7.5 rounded-md btn-harmony-secondary flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Desktop Floating Lyric Switch */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[13.5px] font-medium text-[var(--theme-text)]">
                桌面悬浮歌词
              </div>
              <div className="text-[11.5px] text-[var(--theme-muted)]">
                在桌面顶层显示实时歌词浮窗
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={isDesktopLyricOpen}
              aria-label="桌面悬浮歌词"
              onClick={() => setDesktopLyricOpen(!isDesktopLyricOpen)}
              style={{
                backgroundColor: isDesktopLyricOpen
                  ? 'var(--theme-accent)'
                  : 'rgba(128,128,128,0.28)',
              }}
              className="relative w-10 h-6 rounded-full transition-colors cursor-pointer shrink-0 p-0.5 flex items-center"
            >
              <span
                className={`w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                  isDesktopLyricOpen ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Playback Resume Switch */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[13.5px] font-medium text-[var(--theme-text)]">
                记住播放进度
              </div>
              <div className="text-[11.5px] text-[var(--theme-muted)]">
                下次启动时恢复上次播放曲目与位置
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={rememberPlaybackProgress}
              aria-label="记住播放进度"
              onClick={() =>
                setRememberPlaybackProgress(!rememberPlaybackProgress)
              }
              style={{
                backgroundColor: rememberPlaybackProgress
                  ? 'var(--theme-accent)'
                  : 'rgba(128,128,128,0.28)',
              }}
              className="relative w-10 h-6 rounded-full transition-colors cursor-pointer shrink-0 p-0.5 flex items-center"
            >
              <span
                className={`w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                  rememberPlaybackProgress ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Fullscreen Stage Mode Segmented Control */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4 flex-wrap">
            <div>
              <div className="text-[13.5px] font-medium text-[var(--theme-text)]">
                全屏舞台版式
              </div>
              <div className="text-[11.5px] text-[var(--theme-muted)]">
                播放页中也可用数字键 1-4 切换
              </div>
            </div>

            <div className="inline-flex items-center p-0.5 rounded-[10px] segment-track flex-wrap">
              {STAGE_STYLE_OPTIONS.map((opt) => {
                const selected = stageLayoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStageLayoutMode(opt.id)}
                    className={`px-3 py-1 rounded-[7px] text-[12px] transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--theme-surface)] text-[var(--theme-text)] font-semibold shadow-2xs border border-[var(--theme-border)]'
                        : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Appearance */}
      <section className="space-y-2.5">
        <div className="px-1 flex items-center justify-between">
          <span className="text-[12px] font-medium text-[var(--theme-muted)]">外观</span>
          <button
            type="button"
            onClick={() => resetAppearance('light')}
            className="text-[11.5px] text-[var(--theme-muted)] hover:text-[var(--theme-text)] flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>恢复默认</span>
          </button>
        </div>

        <div className="inset-group p-1.5 space-y-1">
          {/* Theme Swatches Row */}
          <div className="px-5 py-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-medium text-[var(--theme-text)]">主题</span>
              <span className="text-[12px] text-[var(--theme-secondary)]">
                {activePalette.label}
              </span>
            </div>

            <div className="flex items-center gap-4 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {THEME_PALETTES.filter((t) => !t.dark).map((p) => {
                  const selected = themeId === p.id;
                  return (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => setThemeId(p.id)}
                      title={p.label}
                      aria-label={p.label}
                      style={{
                        backgroundColor: p.base,
                        borderColor: selected
                          ? p.accent
                          : 'rgba(15,23,42,0.16)',
                      }}
                      className="w-6.5 h-6.5 rounded-full border-2 flex items-center justify-center cursor-pointer transition-transform hover:scale-110"
                    >
                      {selected ? (
                        <Check
                          className="w-3 h-3"
                          style={{ color: p.accent }}
                        />
                      ) : (
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: p.accent }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <span className="w-[1px] h-4 bg-[var(--theme-border)]" />

              <div className="flex items-center gap-2 flex-wrap">
                {THEME_PALETTES.filter((t) => t.dark).map((p) => {
                  const selected = themeId === p.id;
                  return (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => setThemeId(p.id)}
                      title={p.label}
                      aria-label={p.label}
                      style={{
                        backgroundColor: p.base,
                        borderColor: selected
                          ? p.accent
                          : 'rgba(255,255,255,0.2)',
                      }}
                      className="w-6.5 h-6.5 rounded-full border-2 flex items-center justify-center cursor-pointer transition-transform hover:scale-110"
                    >
                      {selected ? (
                        <Check
                          className="w-3 h-3"
                          style={{ color: p.accent }}
                        />
                      ) : (
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: p.accent }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Custom Accent Row */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4 flex-wrap">
            <span className="text-[13.5px] font-medium text-[var(--theme-text)]">强调色</span>

            <div className="flex items-center gap-2.5">
              {CUSTOM_ACCENT_SWATCHES.map((hex) => (
                <button
                  type="button"
                  key={hex}
                  onClick={() => setCustomAccent(hex)}
                  style={{ backgroundColor: hex }}
                  aria-label={`强调色 ${hex}`}
                  className={`w-4.5 h-4.5 rounded-full cursor-pointer transition-transform hover:scale-110 ${
                    customAccent === hex
                      ? 'ring-2 ring-[var(--theme-text)] ring-offset-2 ring-offset-[var(--theme-surface)]'
                      : ''
                  }`}
                />
              ))}
              {customAccent && (
                <button
                  type="button"
                  onClick={() => setCustomAccent(null)}
                  className="text-[11.5px] text-[var(--theme-secondary)] hover:text-[var(--theme-text)] ml-1 cursor-pointer"
                >
                  跟随主题
                </button>
              )}
            </div>
          </div>

          {/* Font Scale Row */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4">
            <label
              htmlFor="settings-font-scale"
              className="text-[13.5px] font-medium text-[var(--theme-text)]"
            >
              界面缩放
            </label>

            <div className="flex items-center gap-3 w-48">
              <input
                id="settings-font-scale"
                type="range"
                min={0.85}
                max={1.15}
                step={0.05}
                value={fontScale}
                onChange={(e) => setFontScale(parseFloat(e.target.value))}
                className="flex-1 cursor-pointer"
                style={{ accentColor: 'var(--theme-accent)' }}
              />
              <span className="text-[12px] font-mono-tabular text-[var(--theme-secondary)] w-10 text-right">
                {Math.round(fontScale * 100)}%
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Section 4: Reversible Merge Records (Quiet Inset List) */}
      {mergeAudits.length > 0 && (
        <section className="space-y-2.5">
          <div className="px-1 text-[12px] font-medium text-[var(--theme-muted)]">
            同名曲目合并
          </div>

          <div className="inset-group p-1.5 space-y-1">
            {mergeAudits.map((audit) => (
              <div
                key={audit.id}
                className="px-5 py-3.5 flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <div className="text-[13px] text-[var(--theme-text)] truncate">
                    <span className="font-medium">{audit.winnerTitle}</span>
                    <span className="text-[var(--theme-muted)] mx-1.5">←</span>
                    <span className="text-[var(--theme-secondary)]">{audit.loserTitle}</span>
                  </div>
                </div>

                {audit.revoked ? (
                  <span className="text-[11.5px] text-[var(--theme-muted)] shrink-0">
                    已拆分
                  </span>
                ) : confirmRevokeId === audit.id ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        revokeMergeDecision(audit.id);
                        setConfirmRevokeId(null);
                      }}
                      className="h-7 px-2.5 rounded-md bg-red-500 hover:bg-red-600 !text-white text-[11.5px] font-medium cursor-pointer"
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeId(null)}
                      className="h-7 px-2.5 rounded-md btn-harmony-secondary text-[11.5px] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmRevokeId(audit.id)}
                    className="h-7 px-3 rounded-md btn-harmony-secondary text-[12px] font-medium cursor-pointer shrink-0"
                  >
                    拆分
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
