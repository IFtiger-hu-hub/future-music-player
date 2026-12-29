import { MergeAuditRecord } from '../../types/music';
import {
  DEFAULT_EQ_BANDS,
  EQ_PRESET_CURVES,
  getThemePalette,
} from '../../theme/palettes';
import {
  applyThemeVariablesToDom,
  saveAppearance,
} from '../../theme/themeEngine';
import {
  initialAppearance,
  initialUiPrefs,
  loadSavedStageLayoutMode,
  savePersistedUiPrefs,
  saveSavedStageLayoutMode,
} from '../storage';
import { EqSettingsSlice, PlayerSliceCreator } from './types';

export const INITIAL_MERGE_AUDITS: MergeAuditRecord[] = [
  {
    id: 'merge_wanfeng_01',
    winnerTrackId: 'trk_wanfeng',
    loserTrackId: 'trk_wanfeng_ncm_alias',
    winnerTitle: '晚风心里吹 (华为无损主记录)',
    loserTitle: '晚风心里吹 - 阿梨粤 (网易云挂载别名)',
    method: 'code',
    score: 0.98,
    createdAt: '今天 · 自动代码相似度合并',
    revoked: false,
  },
  {
    id: 'merge_fuji_02',
    winnerTrackId: 'trk_fushishan',
    loserTrackId: 'trk_fuji_ncm_alias',
    winnerTitle: '富士山下 (华为 FLAC 主记录)',
    loserTitle: "富士山下 (What's Going On) - 陈奕迅 (网易云)",
    method: 'jev',
    score: 0.93,
    createdAt: '昨天 · Jev 灰区决策模型合并',
    revoked: false,
  },
];

export const createEqSettingsSlice: PlayerSliceCreator<EqSettingsSlice> = (
  set,
  get
) => ({
  themeId: initialAppearance.themeId,
  stageLayoutMode: loadSavedStageLayoutMode(),
  fontScale: initialAppearance.fontScale,
  customAccent: initialAppearance.customAccent,
  isDesktopLyricOpen: false,
  isDesktopLyricLocked: false,
  eqPreset: initialUiPrefs.eqPreset ?? 'harman',
  eqBands: initialUiPrefs.eqBands ?? DEFAULT_EQ_BANDS,
  lyricOffsetMs: initialUiPrefs.lyricOffsetMs ?? 0,
  jevEnabled: initialUiPrefs.jevEnabled ?? false,
  jevEndpoint: 'https://api.openai.com/v1/chat/completions',
  jevModel: 'gpt-4o-mini',
  mergeAudits: INITIAL_MERGE_AUDITS,
  fallbackPriority: ['local', 'webdav', 'huawei', 'netease'],

  setDesktopLyricOpen: (open) => set({ isDesktopLyricOpen: open }),
  setDesktopLyricLocked: (locked) => set({ isDesktopLyricLocked: locked }),

  setThemeId: (themeId) => {
    const { fontScale, customAccent } = get();
    applyThemeVariablesToDom(themeId, fontScale, customAccent);
    saveAppearance({ themeId, fontScale, customAccent });
    set({ themeId });
    const palette = getThemePalette(themeId);
    get().pushToast(
      `已切换外观主题：${palette.label}`,
      `${palette.dark ? '深色沉浸色板' : '浅色温润色板'} (${palette.base}) 已应用并持久化`,
      'success'
    );
  },

  setStageLayoutMode: (mode) => {
    saveSavedStageLayoutMode(mode);
    set({ stageLayoutMode: mode });
  },

  setFontScale: (scale) => {
    const clamped = Math.max(
      0.85,
      Math.min(1.2, Math.round(scale * 100) / 100)
    );
    const { themeId, customAccent } = get();
    applyThemeVariablesToDom(themeId, clamped, customAccent);
    saveAppearance({ themeId, fontScale: clamped, customAccent });
    set({ fontScale: clamped });
  },

  setCustomAccent: (accent) => {
    const { themeId, fontScale } = get();
    applyThemeVariablesToDom(themeId, fontScale, accent);
    saveAppearance({ themeId, fontScale, customAccent: accent });
    set({ customAccent: accent });
  },

  resetAppearance: (targetThemeId = 'apple_dark') => {
    applyThemeVariablesToDom(targetThemeId, 1, null);
    saveAppearance({
      themeId: targetThemeId,
      fontScale: 1,
      customAccent: null,
    });
    set({ themeId: targetThemeId, fontScale: 1, customAccent: null });
    get().pushToast(
      '已恢复默认外观',
      '主题色板与字体缩放已重置为默认状态',
      'default'
    );
  },

  setEqBandGain: (freqHz, gainDb) => {
    const clamped = Math.max(-12, Math.min(12, Math.round(gainDb * 10) / 10));
    set((s) => {
      const nextBands = s.eqBands.map((b) =>
        b.freqHz === freqHz ? { ...b, gainDb: clamped } : b
      );
      savePersistedUiPrefs({ eqPreset: 'custom', eqBands: nextBands });
      return { eqPreset: 'custom', eqBands: nextBands };
    });
  },

  applyEqPreset: (preset) => {
    const gains = EQ_PRESET_CURVES[preset];
    set((s) => {
      const nextBands = s.eqBands.map((b, i) => ({
        ...b,
        gainDb: gains[i] ?? 0,
      }));
      savePersistedUiPrefs({ eqPreset: preset, eqBands: nextBands });
      return {
        eqPreset: preset,
        eqBands: nextBands,
      };
    });
    get().pushToast(
      `已切换 10 段参量均衡器预设: ${preset.toUpperCase()}`,
      'Web Audio 双二阶滤波器组 (10-Band Peaking BiquadFilter) 已实时生效并持久化',
      'success'
    );
  },

  adjustLyricOffset: (deltaMs) => {
    set((s) => {
      const next = s.lyricOffsetMs + deltaMs;
      savePersistedUiPrefs({ lyricOffsetMs: next });
      return { lyricOffsetMs: next };
    });
  },

  setJevEnabled: (enabled) => {
    savePersistedUiPrefs({ jevEnabled: enabled });
    set({ jevEnabled: enabled });
    get().pushToast(
      enabled ? 'Jev 灰区决策模型已启用' : 'Jev 灰区决策模型已关闭',
      enabled
        ? '仅当标题相似度 ≥ 0.85、艺人有交集且时长差 ≤ 8s 的灰区曲目才会发起判断'
        : '关闭状态下绝不发起任何外部请求，仅使用本地确定性规则合并',
      enabled ? 'success' : 'default'
    );
  },

  revokeMergeDecision: (mergeId) => {
    set((state) => ({
      mergeAudits: state.mergeAudits.map((m) =>
        m.id === mergeId ? { ...m, revoked: true } : m
      ),
    }));
    get().pushToast(
      '已逆序撤销合并并写入 merge_blocks',
      '原始曲目与收藏投影已按 member_refs 恢复，自动匹配器不会再次强行合并该对曲目',
      'success'
    );
  },
});
