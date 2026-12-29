import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { SunMoon, Check, RotateCcw } from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { THEME_PALETTES, CUSTOM_ACCENT_SWATCHES } from '../../theme/palettes';

export const ThemePopover: React.FC = () => {
  const themeId = usePlayerStore((s) => s.themeId);
  const setThemeId = usePlayerStore((s) => s.setThemeId);
  const fontScale = usePlayerStore((s) => s.fontScale);
  const setFontScale = usePlayerStore((s) => s.setFontScale);
  const customAccent = usePlayerStore((s) => s.customAccent);
  const setCustomAccent = usePlayerStore((s) => s.setCustomAccent);
  const resetAppearance = usePlayerStore((s) => s.resetAppearance);

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 52,
    left: 16,
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = () => {
    const btn = wrapRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const width = 288;
    const clampedLeft = Math.max(
      10,
      Math.min(window.innerWidth - width - 10, rect.right - width)
    );
    const top = Math.min(window.innerHeight - 120, rect.bottom + 8);
    setCoords({ top, left: clampedLeft });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleResize = () => updatePosition();

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', handleResize);
    };
  }, [open]);

  return (
    <div className="relative shrink-0" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="外观与主题"
        aria-label="外观与主题"
        aria-expanded={open}
        className="w-8 h-8 rounded-[9px] flex items-center justify-center text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] border border-transparent hover:border-[var(--theme-border)] transition-colors cursor-pointer"
      >
        <SunMoon className="w-4 h-4" />
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={popoverRef}
                initial={{ opacity: 0, y: 4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                transition={{ duration: 0.14 }}
                style={{
                  top: `${coords.top}px`,
                  left: `${coords.left}px`,
                  maxHeight: 'calc(100dvh - 96px)',
                }}
                className="fixed w-72 overflow-y-auto p-4 rounded-2xl theme-modal border z-[75] space-y-4 select-none"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--theme-text)]">
                    外观与主题
                  </span>
                  <button
                    type="button"
                    onClick={() => resetAppearance('light')}
                    className="text-[11px] text-[var(--theme-muted)] hover:text-[var(--theme-text)] flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>恢复默认</span>
                  </button>
                </div>

                {/* Light Swatches */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--theme-muted)]">
                    浅色外观
                  </div>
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
                          className="w-7 h-7 rounded-full border-2 flex items-center justify-center cursor-pointer transition-transform hover:scale-108"
                        >
                          {selected ? (
                            <Check
                              className="w-3.5 h-3.5"
                              style={{ color: p.accent }}
                            />
                          ) : (
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: p.accent }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Dark Swatches */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--theme-muted)]">
                    深色外观
                  </div>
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
                          className="w-7 h-7 rounded-full border-2 flex items-center justify-center cursor-pointer transition-transform hover:scale-108"
                        >
                          {selected ? (
                            <Check
                              className="w-3.5 h-3.5"
                              style={{ color: p.accent }}
                            />
                          ) : (
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: p.accent }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Accent Dots */}
                <div className="space-y-2 pt-3 border-t border-[var(--theme-border)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--theme-muted)]">
                    <span>强调色</span>
                    {customAccent && (
                      <button
                        type="button"
                        onClick={() => setCustomAccent(null)}
                        className="text-[var(--theme-secondary)] hover:text-[var(--theme-text)] cursor-pointer"
                      >
                        跟随主题
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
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
                  </div>
                </div>

                {/* Font Scale */}
                <div className="space-y-1.5 pt-3 border-t border-[var(--theme-border)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--theme-secondary)]">
                    <label htmlFor="header-font-scale">界面缩放</label>
                    <span className="font-mono-tabular">
                      {Math.round(fontScale * 100)}%
                    </span>
                  </div>
                  <input
                    id="header-font-scale"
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
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};
