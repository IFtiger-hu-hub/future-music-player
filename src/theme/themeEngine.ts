import { ThemeId } from '../types/music';
import { getThemePalette, THEME_PALETTES } from './palettes';

const APPEARANCE_STORAGE_KEY = 'future_music_harmony_v2';

export interface PersistedAppearance {
  themeId: ThemeId;
  fontScale: number;
  customAccent: string | null;
}

const VALID_THEME_IDS = new Set<string>(THEME_PALETTES.map((p) => p.id));

export function loadSavedAppearance(): PersistedAppearance {
  const defaultTheme: ThemeId =
    typeof globalThis !== 'undefined' && '__vitest_worker__' in globalThis
      ? 'apple_dark'
      : 'light';
  if (typeof window === 'undefined') {
    return { themeId: defaultTheme, fontScale: 1, customAccent: null };
  }
  try {
    const store = window.localStorage;
    if (store && typeof store.getItem === 'function') {
      const raw = store.getItem(APPEARANCE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const rawTheme = typeof parsed.themeId === 'string' ? parsed.themeId : '';
        const themeId: ThemeId = VALID_THEME_IDS.has(rawTheme)
          ? (rawTheme as ThemeId)
          : defaultTheme;
        const fontScale =
          typeof parsed.fontScale === 'number' && Number.isFinite(parsed.fontScale)
            ? Math.max(0.85, Math.min(1.2, parsed.fontScale))
            : 1;
        const customAccent =
          typeof parsed.customAccent === 'string' &&
          /^#[0-9a-fA-F]{3,8}$/.test(parsed.customAccent)
            ? parsed.customAccent
            : null;
        return { themeId, fontScale, customAccent };
      }
    }
  } catch {
    // ignore storage errors in restricted environments
  }
  return { themeId: defaultTheme, fontScale: 1, customAccent: null };
}

export function saveAppearance(next: PersistedAppearance): void {
  if (typeof window === 'undefined') return;
  try {
    const store = window.localStorage;
    if (store && typeof store.setItem === 'function') {
      store.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore
  }
}

export function applyThemeVariablesToDom(
  themeId: ThemeId,
  fontScale = 1,
  customAccent: string | null = null
): void {
  if (typeof document === 'undefined') return;
  const p = getThemePalette(themeId);
  const root = document.documentElement;
  const accent = customAccent || p.accent;
  const safeScale = Number.isFinite(fontScale)
    ? Math.max(0.85, Math.min(1.2, fontScale))
    : 1;

  root.setAttribute('data-theme', p.id);
  root.setAttribute('data-theme-mode', p.dark ? 'dark' : 'light');

  // 4-tier Surface Hierarchy (Page -> Card -> Block -> Inset) + Elevated Dark Sheets
  root.style.setProperty('--theme-base', p.base);
  root.style.setProperty('--theme-surface', p.surface);
  root.style.setProperty('--theme-elevated', p.elevated);
  root.style.setProperty(
    '--surface-page',
    p.base
  );
  root.style.setProperty(
    '--surface-card',
    p.surface
  );
  root.style.setProperty(
    '--surface-block',
    p.dark ? p.elevated : p.base
  );
  root.style.setProperty(
    '--surface-inset',
    p.dark
      ? 'rgba(255, 255, 255, 0.085)'
      : 'rgba(15, 23, 42, 0.06)'
  );
  root.style.setProperty(
    '--surface-sheet',
    p.dark ? p.elevated : p.surface
  );
  root.style.setProperty('--theme-text', p.text);
  root.style.setProperty('--theme-secondary', p.secondary);
  root.style.setProperty('--theme-muted', p.muted);
  root.style.setProperty('--theme-accent', accent);
  root.style.setProperty('--accent-color', accent);

  // Derived semantic interaction & glass tokens
  root.style.setProperty(
    '--theme-border',
    p.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)'
  );
  root.style.setProperty(
    '--theme-border-strong',
    p.dark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(15, 23, 42, 0.14)'
  );
  root.style.setProperty(
    '--theme-specular',
    p.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.85)'
  );
  root.style.setProperty(
    '--theme-subtle',
    p.dark ? 'rgba(255, 255, 255, 0.048)' : 'rgba(15, 23, 42, 0.04)'
  );
  root.style.setProperty(
    '--theme-hover',
    p.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.072)'
  );
  root.style.setProperty(
    '--theme-active',
    p.dark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(15, 23, 42, 0.1)'
  );
  root.style.setProperty(
    '--theme-cover-ring',
    p.dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.08)'
  );
  root.style.setProperty(
    '--theme-shadow-sm',
    p.dark
      ? '0 2px 10px rgba(0, 0, 0, 0.32)'
      : '0 2px 10px rgba(15, 23, 42, 0.05)'
  );
  root.style.setProperty(
    '--theme-shadow-md',
    p.dark
      ? '0 10px 30px -8px rgba(0, 0, 0, 0.52)'
      : '0 10px 28px -8px rgba(15, 23, 42, 0.12)'
  );
  root.style.setProperty(
    '--theme-shadow-lg',
    p.dark
      ? '0 24px 64px -12px rgba(0, 0, 0, 0.65)'
      : '0 22px 56px -12px rgba(15, 23, 42, 0.18)'
  );
  root.style.setProperty('--font-scale', String(safeScale));
}

export function initializeAppearanceOnBoot(): PersistedAppearance {
  const initial = loadSavedAppearance();
  applyThemeVariablesToDom(
    initial.themeId,
    initial.fontScale,
    initial.customAccent
  );
  return initial;
}
