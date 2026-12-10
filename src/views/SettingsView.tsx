import React from 'react';
import {
  Palette,
  Check,
  RotateCcw,
  Sliders,
  Disc3,
  SlidersHorizontal,
  History,
  LayoutGrid,
  AlignCenter,
  BookOpen,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { THEME_PALETTES, CUSTOM_ACCENT_SWATCHES } from '../theme/palettes';
import { formatDuration } from '../components/TrackTable';
import { StageLayoutMode } from '../types/music';

const STAGE_STYLE_OPTIONS: Array<{
  id: StageLayoutMode;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  badge?: string;
}> = [
  {
    id: 'combo',
    label: '默认组合',
    desc: '左唱盘封面 + 右滚动歌词双栏',
    icon: LayoutGrid,
  },
  {
    id: 'vinyl',
    label: '黑胶唱片',
    desc: '居中黑胶唱盘 + 拟物唱针动效',
    icon: Disc3,
  },
  {
    id: 'lyrics',
    label: '纯歌词',
    desc: '居中大字演唱会级沉浸歌词',
    icon: AlignCenter,
  },
  {
    id: 'editorial',
    label: '唱片封套',
    desc: '封面取色纯底 · 左大字歌词 · 右倾封套',
    icon: BookOpen,
    badge: '新风格',
  },
];

export const SettingsView: React.FC = () => {
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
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
  const mergeAudits = usePlayerStore((s) => s.mergeAudits);
  const revokeMergeDecision = usePlayerStore((s) => s.revokeMergeDecision);
  const rememberPlaybackProgress = usePlayerStore(
    (s) => s.rememberPlaybackProgress
  );
  const setRememberPlaybackProgress = usePlayerStore(
    (s) => s.setRememberPlaybackProgress
  );
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);

  return (
    <div className="space-y-6">
      {/* HarmonyOS Top Capsule Switcher for Cafe馆 */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setActiveNav('sources')}
            className="h-9 px-5 rounded-full btn-harmony-secondary text-[13px] font-semibold flex items-center gap-2 cursor-pointer"
          >
            <Disc3 className="w-3.5 h-3.5" />
            <span>音源与账号管理</span>
          </button>
          <button
            onClick={() => setActiveNav('settings')}
            className="h-9 px-5 rounded-full btn-harmony-active text-[13px] font-semibold flex items-center gap-2 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 !text-white" />
            <span>音效与主题外观</span>
          </button>
        </div>

        <button
          onClick={() => {
            resetAppearance();
            setThemeId('light');
          }}
          className="h-9 px-4 rounded-full btn-harmony-secondary text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>恢复鸿蒙默认浅色</span>
        </button>
      </div>

      {/* Playback Resume & Behavior Preferences Card */}
      <div className="p-6 rounded-[24px] surface-bento flex items-center justify-between gap-6 flex-wrap">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <History
              className="w-4 h-4"
              style={{ color: 'var(--theme-accent)' }}
            />
            <h3 className="text-[16px] font-bold text-white">
              退出时记录上次播放位置 (断点续播)
            </h3>
            <span className="badge-lossless">
              {rememberPlaybackProgress ? '已开启' : '已关闭'}
            </span>
          </div>
          <p className="text-[12.5px] text-white/55">
            开启后自动记录当前播放曲目、音源与时间轴进度，下次启动应用时自动恢复（当前记录：《
            {currentTrack.title}》{' '}
            {formatDuration(Math.floor(currentTimeMs / 1000))} /{' '}
            {formatDuration(currentTrack.durationSeconds)}）
          </p>
        </div>

        <button
          role="switch"
          aria-checked={rememberPlaybackProgress}
          onClick={() => setRememberPlaybackProgress(!rememberPlaybackProgress)}
          style={{
            backgroundColor: rememberPlaybackProgress
              ? 'var(--theme-accent)'
              : 'rgba(128,128,128,0.25)',
          }}
          className="relative w-12 h-7 rounded-full transition-colors cursor-pointer shrink-0 p-1 flex items-center"
        >
          <span
            className={`w-5 h-5 rounded-full bg-white shadow-md transition-transform ${
              rememberPlaybackProgress ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {/* Theme System & Appearance Card */}
      <div className="p-6 rounded-[24px] surface-bento space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Palette
              className="w-4 h-4"
              style={{ color: 'var(--theme-accent)' }}
            />
            <h3 className="text-[16px] font-bold text-white">
              鸿蒙全场景主题色板 (13 款预设)
            </h3>
          </div>
          <span className="badge-lossless">深浅色自适应</span>
        </div>

        {/* Light Themes */}
        <div className="space-y-2.5">
          <div className="text-[12px] font-medium text-white/55">
            浅色模式 (晨光 · 晴海 · 鼠尾草 · 暖砂 · 蔷薇 · 冰川)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
            {THEME_PALETTES.filter((t) => !t.dark).map((p) => {
              const selected = themeId === p.id;
              return (
                <button
                  key={p.id}
                  onClick={() => setThemeId(p.id)}
                  style={{
                    backgroundColor: p.base,
                    color: p.text,
                    borderColor: selected ? p.accent : 'rgba(0,0,0,0.1)',
                  }}
                  className={`p-3 rounded-[16px] border-2 text-left transition-all cursor-pointer flex flex-col justify-between h-20 shadow-xs hover:scale-[1.02] ${
                    selected ? 'shadow-md' : ''
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span
                      className="w-4 h-4 rounded-full shadow-xs"
                      style={{ backgroundColor: p.accent }}
                    />
                    {selected && (
                      <Check className="w-4 h-4" style={{ color: p.accent }} />
                    )}
                  </div>
                  <div>
                    <div
                      className="text-[13px] font-semibold"
                      style={{ color: p.text }}
                    >
                      {p.label}
                    </div>
                    <div
                      className="text-[10px] font-mono-tabular opacity-65"
                      style={{ color: p.secondary }}
                    >
                      {p.base}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Dark Themes */}
        <div className="space-y-2.5">
          <div className="text-[12px] font-medium text-white/55">
            深色模式 (绯红暗夜 · 午夜蓝 · 深林 · 石墨 · 夜玫瑰 · 咖啡 · 曜石)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-3">
            {THEME_PALETTES.filter((t) => t.dark).map((p) => {
              const selected = themeId === p.id;
              return (
                <button
                  key={p.id}
                  onClick={() => setThemeId(p.id)}
                  style={{
                    backgroundColor: p.base,
                    color: p.text,
                    borderColor: selected
                      ? p.accent
                      : 'rgba(255,255,255,0.12)',
                  }}
                  className={`p-3 rounded-[16px] border-2 text-left transition-all cursor-pointer flex flex-col justify-between h-20 shadow-xs hover:scale-[1.02] ${
                    selected ? 'shadow-md' : ''
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span
                      className="w-4 h-4 rounded-full shadow-xs"
                      style={{ backgroundColor: p.accent }}
                    />
                    {selected && (
                      <Check className="w-4 h-4" style={{ color: p.accent }} />
                    )}
                  </div>
                  <div>
                    <div
                      className="text-[13px] font-semibold"
                      style={{ color: p.text }}
                    >
                      {p.label}
                    </div>
                    <div
                      className="text-[10px] font-mono-tabular opacity-65"
                      style={{ color: p.secondary }}
                    >
                      {p.base}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Font Scale & Custom Accent Row */}
        <div className="pt-4 border-t border-white/[0.06] grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <span className="font-medium text-white">界面字号缩放</span>
              <span className="font-mono-tabular text-white/60">
                {Math.round(fontScale * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.85}
              max={1.15}
              step={0.05}
              value={fontScale}
              onChange={(e) => setFontScale(parseFloat(e.target.value))}
              className="w-full cursor-pointer"
              style={{ accentColor: 'var(--theme-accent)' }}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <span className="font-medium text-white">自定义品牌点缀色</span>
              <button
                onClick={() => setCustomAccent(null)}
                className="text-[11px] text-white/50 hover:text-white cursor-pointer"
              >
                跟随主题默认
              </button>
            </div>
            <div className="flex items-center gap-2.5">
              {CUSTOM_ACCENT_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  onClick={() => setCustomAccent(hex)}
                  style={{ backgroundColor: hex }}
                  className={`w-6 h-6 rounded-full cursor-pointer transition-transform hover:scale-110 ${
                    customAccent === hex ? 'ring-2 ring-[#FA2D48]' : ''
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Immersive Playback Detail Page Style Selector */}
        <div className="pt-4 border-t border-white/[0.06] space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div className="text-[13px] font-semibold text-white">
                沉浸式播放详情页风格
              </div>
              <div className="text-[11.5px] text-white/50 mt-0.5">
                保留原有三种模式，新增「唱片封套」排版（播放页顶部或数字键 1–4 也可随时切换）
              </div>
            </div>
            <span className="badge-lossless">4 种风格可选</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {STAGE_STYLE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = stageLayoutMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStageLayoutMode(opt.id)}
                  style={{
                    borderColor: selected
                      ? 'var(--theme-accent)'
                      : undefined,
                  }}
                  className={`p-3.5 rounded-[16px] border-2 text-left transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${
                    selected
                      ? 'bg-white/[0.09] shadow-sm'
                      : 'bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.07]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon
                        className="w-4 h-4"
                        style={
                          selected
                            ? { color: 'var(--theme-accent)' }
                            : undefined
                        }
                      />
                      <span className="text-[13px] font-semibold text-white">
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <span className="badge-lossless">{opt.badge}</span>
                      )}
                    </div>
                    {selected && (
                      <Check
                        className="w-4 h-4 shrink-0"
                        style={{ color: 'var(--theme-accent)' }}
                      />
                    )}
                  </div>
                  <div className="text-[11.5px] text-white/55 leading-relaxed">
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 10-Band Parametric Equalizer */}
      <div className="p-6 rounded-[24px] surface-bento space-y-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <Sliders
              className="w-4 h-4"
              style={{ color: 'var(--theme-accent)' }}
            />
            <h3 className="text-[16px] font-bold text-white">
              Audio Vivid 10 段参量均衡器
            </h3>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {(
              [
                { id: 'harman', label: 'Harman 曲线' },
                { id: 'flat', label: '原音直通' },
                { id: 'vocal', label: '清澈人声' },
                { id: 'bass', label: '超重低音' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                onClick={() => applyEqPreset(preset.id)}
                className={`px-3.5 py-1 rounded-full text-[12px] font-semibold cursor-pointer ${
                  eqPreset === preset.id
                    ? 'btn-harmony-primary'
                    : 'btn-harmony-secondary'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-5 sm:grid-cols-10 gap-2.5 pt-2">
          {eqBands.map((band) => (
            <div
              key={band.freqHz}
              className="flex flex-col items-center p-3 rounded-[16px] bg-white/[0.04] border border-white/[0.06]"
            >
              <span className="text-[11px] font-mono-tabular text-white/80 mb-2">
                {band.gainDb >= 0 ? `+${band.gainDb}` : band.gainDb}dB
              </span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={band.gainDb}
                onChange={(e) =>
                  setEqBandGain(band.freqHz, parseFloat(e.target.value))
                }
                style={{ accentColor: 'var(--theme-accent)' }}
                className="w-full cursor-pointer"
              />
              <span className="text-[10.5px] font-mono-tabular text-white/50 mt-2">
                {band.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Reversible Merge Decisions */}
      <div className="p-6 rounded-[24px] surface-bento space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-[16px] font-bold text-white">
              跨平台同名歌曲合并记录
            </h3>
            <p className="text-[12px] text-white/50 mt-0.5">
              不同平台的同名曲目已自动合并挂载，您可随时拆分还原。
            </p>
          </div>
          <span className="badge-lossless">可逆合并</span>
        </div>
        <div className="space-y-2.5">
          {mergeAudits.map((audit) => (
            <div
              key={audit.id}
              className="p-3.5 rounded-[16px] bg-white/[0.04] border border-white/[0.06] flex items-center justify-between gap-4"
            >
              <div>
                <div className="flex items-center gap-2 text-[13.5px] text-white font-medium">
                  <span>{audit.winnerTitle}</span>
                  <span className="text-white/35">←</span>
                  <span className="text-white/70">{audit.loserTitle}</span>
                </div>
                <div className="text-[11px] text-white/45 mt-1">
                  {audit.createdAt}
                </div>
              </div>

              {audit.revoked ? (
                <span className="text-xs text-white/45 px-3 py-1 rounded-full bg-white/[0.05]">
                  已拆分还原
                </span>
              ) : (
                <button
                  onClick={() => revokeMergeDecision(audit.id)}
                  className="h-8 px-4 rounded-full btn-harmony-secondary text-xs font-semibold cursor-pointer"
                >
                  拆分曲目
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
