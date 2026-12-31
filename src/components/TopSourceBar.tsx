import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { Search, X, ChevronDown, Check, Menu } from 'lucide-react';
import { SourceId } from '../types/music';
import { usePlayerStore } from '../store/usePlayerStore';
import { ThemePopover } from './shell/ThemePopover';
import { setMobileSidebarOpen } from './shell/libraryViewTab';
import {
  ElasticLiquidPopover,
  PRISM_SPRINGS,
} from './ui/ElasticLiquidMenu';

const SOURCE_FILTERS: Array<{ id: SourceId | 'all'; label: string }> = [
  { id: 'all', label: '全部音源' },
  { id: 'huawei', label: '华为音乐' },
  { id: 'netease', label: '网易云' },
  { id: 'webdav', label: 'WebDAV' },
  { id: 'local', label: '本地曲库' },
];

export const TopSourceBar: React.FC = () => {
  const activeNav = usePlayerStore((s) => s.activeNav);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const activeSourceFilter = usePlayerStore((s) => s.activeSourceFilter);
  const setActiveSourceFilter = usePlayerStore((s) => s.setActiveSourceFilter);
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const searchHuaweiCatalog = usePlayerStore((s) => s.searchHuaweiCatalog);
  const addSearchHistory = usePlayerStore((s) => s.addSearchHistory);
  const setCommandPaletteOpen = usePlayerStore((s) => s.setCommandPaletteOpen);

  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [hoveredFilterId, setHoveredFilterId] = useState<string | null>(null);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number }>({
    top: 52,
    left: 0,
  });
  const sourceBtnRef = useRef<HTMLButtonElement | null>(null);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  const activeFilterLabel =
    SOURCE_FILTERS.find((f) => f.id === activeSourceFilter)?.label || '全部音源';

  const updateMenuCoords = () => {
    const btn = sourceBtnRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const menuW = 156;
    const left = Math.max(
      10,
      Math.min(window.innerWidth - menuW - 10, rect.right - menuW)
    );
    setMenuCoords({ top: rect.bottom + 6, left });
  };

  useEffect(() => {
    if (!sourceMenuOpen) return;
    updateMenuCoords();

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        sourceBtnRef.current?.contains(target) ||
        sourceMenuRef.current?.contains(target)
      ) {
        return;
      }
      setSourceMenuOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSourceMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onEsc);
    window.addEventListener('resize', updateMenuCoords);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('resize', updateMenuCoords);
    };
  }, [sourceMenuOpen]);

  const handleHeaderSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    addSearchHistory(trimmed);
    if (activeNav !== 'search') {
      setActiveNav('search');
    }
    void searchHuaweiCatalog(trimmed);
  };

  return (
    <header
      data-tauri-drag-region
      className="shrink-0 h-[52px] sm:h-[54px] px-3.5 sm:px-6 lg:px-10 app-utility-bar flex items-center z-20 select-none"
    >
      <div
        data-tauri-drag-region
        className="w-full max-w-[1320px] mx-auto flex items-center justify-between gap-2.5 sm:gap-4"
      >
        {/* Left: Mobile Sidebar Trigger + Adaptive Search Pill (Flush Left with Content) */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 max-w-md">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="打开导航侧栏"
            className="md:hidden w-8 h-8 rounded-lg flex items-center justify-center text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] cursor-pointer shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>

          {/* Quiet Adaptive Search Pill */}
          <form
            onSubmit={handleHeaderSearch}
            className="flex-1 min-w-0 max-w-[290px] h-[34px] px-2.5 sm:px-3 rounded-[10px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] focus-within:border-[var(--theme-border-strong)] focus-within:bg-[var(--theme-surface)] flex items-center gap-2 transition-all"
          >
          <Search className="w-3.5 h-3.5 text-[var(--theme-muted)] shrink-0" />
          <input
            aria-label="搜索曲库"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索歌曲、歌手或专辑"
            className="w-full bg-transparent text-[12.5px] text-[var(--theme-text)] placeholder:text-[var(--theme-muted)] focus:outline-none min-w-0"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="清空搜索"
              className="text-[var(--theme-muted)] hover:text-[var(--theme-text)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              title="快速检索 (Ctrl+K)"
              aria-label="打开快速检索面板"
              className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-[5px] bg-[var(--theme-surface)] border border-[var(--theme-border)] text-[10px] font-mono-tabular text-[var(--theme-muted)] hover:text-[var(--theme-text)] shrink-0 cursor-pointer"
            >
              ⌘K
            </button>
          )}
        </form>
      </div>

      {/* Right: Clean Source Filter Menu + Theme Popover */}
      <div className="flex items-center gap-2 shrink-0">

        {/* Source Scope Selector */}
        <div className="relative shrink-0">
          <button
            ref={sourceBtnRef}
            type="button"
            onClick={() => setSourceMenuOpen((v) => !v)}
            aria-label="音源筛选范围"
            aria-expanded={sourceMenuOpen}
            className={`h-8 px-3 rounded-[9px] text-[12px] font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
              activeSourceFilter !== 'all'
                ? 'border-[var(--theme-accent)]/30 bg-[var(--theme-accent)]/10 text-[var(--theme-accent)] font-semibold'
                : 'border-[var(--theme-border)] bg-[var(--theme-subtle)] text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-hover)]'
            }`}
          >
            <span>{activeFilterLabel}</span>
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>

          {typeof document !== 'undefined' &&
            createPortal(
              <ElasticLiquidPopover
                open={sourceMenuOpen}
                popoverRef={sourceMenuRef}
                role="menu"
                ariaLabel="选择音源范围"
                origin="top right"
                outerRadius={22}
                style={{
                  top: `${menuCoords.top}px`,
                  left: `${menuCoords.left}px`,
                }}
                className="fixed w-[164px] p-1.5 z-[75]"
              >
                <div
                  className="space-y-0.5"
                  onMouseLeave={() => setHoveredFilterId(null)}
                >
                  {SOURCE_FILTERS.map((filter) => {
                    const selected = activeSourceFilter === filter.id;
                    const highlighted =
                      hoveredFilterId === filter.id ||
                      (hoveredFilterId === null && selected);
                    return (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        key={filter.id}
                        onMouseEnter={() => setHoveredFilterId(filter.id)}
                        onClick={() => {
                          setActiveSourceFilter(filter.id);
                          setSourceMenuOpen(false);
                        }}
                        className={`relative w-full px-3 py-1.5 rounded-[16px] text-[12.5px] flex items-center justify-between cursor-pointer transition-colors ${
                          selected
                            ? 'text-[var(--theme-text)] font-semibold'
                            : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)]'
                        }`}
                      >
                        {highlighted && (
                          <motion.span
                            layoutId="source-filter-glide"
                            transition={PRISM_SPRINGS.highlightGlide}
                            className="absolute inset-0 rounded-[16px] bg-[var(--theme-hover)] pointer-events-none"
                          />
                        )}
                        <span className="relative z-10">{filter.label}</span>
                        {selected && (
                          <Check
                            className="relative z-10 w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--theme-accent)' }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </ElasticLiquidPopover>,
              document.body
            )}
        </div>

        {/* Theme & Appearance Toggle */}
        <ThemePopover />
        </div>
      </div>
    </header>
  );
};
