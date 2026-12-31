import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Compass,
  Search,
  Radio,
  Heart,
  Clock,
  ListMusic,
  SlidersHorizontal,
  Disc3,
  X,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { PlaylistItem, ThemeId } from '../../types/music';
import { getThemePalette } from '../../theme/palettes';
import { toThumbnailCoverUrl } from '../TrackTable';
import {
  setLibrarySubTab,
  setMobileSidebarOpen,
  toggleSidebarCollapsed,
  useLibrarySubTab,
  useMobileSidebarOpen,
  useSidebarCollapsed,
} from './libraryViewTab';

interface NavRowProps {
  active: boolean;
  collapsed: boolean;
  icon: React.ReactNode;
  label: string;
  trailing?: React.ReactNode;
  onClick: () => void;
}

const SidebarNavRow: React.FC<NavRowProps> = ({
  active,
  collapsed,
  icon,
  label,
  trailing,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    title={collapsed ? label : undefined}
    aria-label={label}
    className={`relative w-full h-[36px] ${
      collapsed ? 'px-0 justify-center' : 'px-2.5 justify-between'
    } rounded-[10px] text-[13.5px] flex items-center gap-2.5 transition-colors cursor-pointer select-none ${
      active
        ? 'text-[var(--theme-text)] font-semibold'
        : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] font-medium'
    }`}
  >
    {active && (
      <motion.span
        layoutId="sidebar-nav-pill"
        transition={{ type: 'spring', stiffness: 460, damping: 36 }}
        className="absolute inset-0 rounded-[10px] bg-[var(--theme-hover)] pointer-events-none"
      />
    )}
    <span
      className={`relative z-10 flex items-center ${
        collapsed ? 'justify-center' : 'gap-2.5 truncate'
      }`}
    >
      <span
        className="shrink-0 flex items-center justify-center"
        style={active ? { color: 'var(--theme-text)' } : undefined}
      >
        {icon}
      </span>
      {!collapsed && <span className="truncate">{label}</span>}
    </span>
    {!collapsed && trailing && (
      <span className="relative z-10 shrink-0">{trailing}</span>
    )}
  </button>
);

export const AppSidebar: React.FC = () => {
  const activeNav = usePlayerStore((s) => s.activeNav);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const sources = usePlayerStore((s) => s.sources);
  const playlists = usePlayerStore((s) => s.playlists);
  const selectedPlaylistId = usePlayerStore((s) => s.selectedPlaylistId);
  const setSelectedPlaylistId = usePlayerStore((s) => s.setSelectedPlaylistId);
  const openCuratedPlaylist = usePlayerStore((s) => s.openCuratedPlaylist);
  const themeId = usePlayerStore((s) => s.themeId);
  const setThemeId = usePlayerStore((s) => s.setThemeId);

  const librarySubTab = useLibrarySubTab();
  const mobileOpen = useMobileSidebarOpen();
  const desktopCollapsed = useSidebarCollapsed();

  const connectedSourcesCount = sources.filter(
    (s) => s.id === 'local' || s.loggedIn
  ).length;

  const sidebarPlaylists = playlists.slice(0, 10);

  const handleOpenPlaylist = (pl: PlaylistItem) => {
    setSelectedPlaylistId(pl.id);
    setActiveNav(
      pl.kind === 'local' ? 'local_playlists' : 'imported_playlists'
    );
    setMobileSidebarOpen(false);
    if (pl.trackIds.length === 0) {
      if (pl.source === 'netease' && pl.id.startsWith('pl_ncm_')) {
        void openCuratedPlaylist({
          id: pl.id,
          sourcePlaylistId: pl.id.replace('pl_ncm_', ''),
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          trackIds: [],
          kind: 'imported',
        });
      } else if (pl.source === 'huawei' && pl.id.startsWith('pl_hw_')) {
        void openCuratedPlaylist({
          id: pl.id,
          sourcePlaylistId: pl.id.replace('pl_hw_', ''),
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          trackIds: [],
          kind: 'imported',
        });
      }
    }
  };

  const renderSidebar = (collapsed: boolean, isMobileSheet: boolean) => (
    <aside
      aria-label="主导航侧栏"
      className={`${
        collapsed ? 'w-[68px]' : isMobileSheet ? 'w-[252px]' : 'w-[220px]'
      } shrink-0 h-full flex flex-col ${
        isMobileSheet ? 'app-sidebar-drawer' : 'app-sidebar'
      } select-none relative z-20 transition-[width] duration-250 ease-out`}
    >
      {/* Top Brand Logo + Collapse Toggle (Draggable Window Region) */}
      <div
        data-tauri-drag-region
        className={`${
          collapsed
            ? 'px-2 pt-3 pb-0.5 flex-col items-center gap-2'
            : 'h-[50px] px-3.5 items-center justify-between'
        } flex shrink-0`}
      >
        <button
          type="button"
          onClick={() => {
            setActiveNav('favorites');
            setMobileSidebarOpen(false);
          }}
          title="Future Music · 回到首页"
          className="flex items-center gap-2.5 group cursor-pointer focus-visible:outline-none min-w-0"
        >
          <img
            src="/app-logo.png"
            alt="Future Music"
            width={26}
            height={26}
            className="w-[26px] h-[26px] rounded-[7px] object-cover shadow-xs shrink-0 transition-transform duration-200 group-hover:scale-106"
          />
          {!collapsed && (
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--theme-text)] truncate">
              Future Music
            </span>
          )}
        </button>

        {isMobileSheet ? (
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="收起侧栏"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title={collapsed ? '展开侧栏' : '折叠侧栏'}
            aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
            className={`${
              collapsed ? 'w-9 h-8' : 'w-7 h-7'
            } rounded-[9px] flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] transition-colors cursor-pointer shrink-0`}
          >
            {collapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        )}
      </div>

      {/* Scrollable Navigation Groups with smooth top & bottom edge fade */}
      <div
        className={`flex-1 overflow-y-auto no-scrollbar scroll-fade-y ${
          collapsed ? 'px-2' : 'px-3'
        } pt-4 pb-5 space-y-5`}
      >
        {/* Group: 发现 */}
        <div className="space-y-0.5">
          {!collapsed && (
            <div className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-[var(--theme-muted)]">
              发现
            </div>
          )}

          <SidebarNavRow
            active={activeNav === 'favorites'}
            collapsed={collapsed}
            icon={<Compass className="w-[17px] h-[17px]" />}
            label="现在就听"
            onClick={() => {
              setActiveNav('favorites');
              setMobileSidebarOpen(false);
            }}
          />

          <SidebarNavRow
            active={activeNav === 'search'}
            collapsed={collapsed}
            icon={<Search className="w-[17px] h-[17px]" />}
            label="全域检索"
            onClick={() => {
              setActiveNav('search');
              setMobileSidebarOpen(false);
            }}
          />

          <SidebarNavRow
            active={activeNav === 'sources'}
            collapsed={collapsed}
            icon={<Radio className="w-[17px] h-[17px]" />}
            label="音源管理"
            trailing={
              <span className="flex items-center gap-1.5 text-[11px] font-mono-tabular text-[var(--theme-muted)]">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                <span>{connectedSourcesCount}/4</span>
              </span>
            }
            onClick={() => {
              setActiveNav('sources');
              setMobileSidebarOpen(false);
            }}
          />
        </div>

        {/* Group: 资料库 */}
        <div className="space-y-0.5">
          {!collapsed && (
            <div className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-[var(--theme-muted)]">
              资料库
            </div>
          )}

          <SidebarNavRow
            active={activeNav === 'history' && librarySubTab === 'favorites'}
            collapsed={collapsed}
            icon={<Heart className="w-[17px] h-[17px]" />}
            label="红心收藏"
            onClick={() => {
              setLibrarySubTab('favorites');
              setActiveNav('history');
              setMobileSidebarOpen(false);
            }}
          />

          <SidebarNavRow
            active={activeNav === 'history' && librarySubTab === 'recent'}
            collapsed={collapsed}
            icon={<Clock className="w-[17px] h-[17px]" />}
            label="最近播放"
            onClick={() => {
              setLibrarySubTab('recent');
              setActiveNav('history');
              setMobileSidebarOpen(false);
            }}
          />

          <SidebarNavRow
            active={
              activeNav === 'local_playlists' ||
              activeNav === 'imported_playlists'
            }
            collapsed={collapsed}
            icon={<ListMusic className="w-[17px] h-[17px]" />}
            label="全部歌单"
            onClick={() => {
              setActiveNav('local_playlists');
              setMobileSidebarOpen(false);
            }}
          />
        </div>

        {/* Quick Playlists */}
        {sidebarPlaylists.length > 0 && (
          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-[var(--theme-muted)]">
                我的歌单
              </div>
            )}
            {sidebarPlaylists.map((pl) => {
              const isSelected =
                (activeNav === 'local_playlists' ||
                  activeNav === 'imported_playlists') &&
                selectedPlaylistId === pl.id;
              return (
                <button
                  type="button"
                  key={pl.id}
                  title={collapsed ? pl.name : undefined}
                  onClick={() => handleOpenPlaylist(pl)}
                  className={`w-full ${
                    collapsed
                      ? 'h-[38px] justify-center px-0'
                      : 'h-[34px] px-2.5 gap-2.5'
                  } rounded-[9px] text-[13px] flex items-center text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--theme-hover)] text-[var(--theme-text)] font-semibold'
                      : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                  }`}
                >
                  {pl.coverUrl ? (
                    <img
                      src={toThumbnailCoverUrl(pl.coverUrl)}
                      alt=""
                      loading="lazy"
                      className={`${
                        collapsed ? 'w-[28px] h-[28px] rounded-[7px]' : 'w-[22px] h-[22px] rounded-[5px]'
                      } object-cover shrink-0 bg-[var(--theme-subtle)] ring-1 ring-[var(--theme-cover-ring)]`}
                    />
                  ) : (
                    <span
                      className={`${
                        collapsed ? 'w-[28px] h-[28px] rounded-[7px]' : 'w-[22px] h-[22px] rounded-[5px]'
                      } bg-[var(--theme-subtle)] flex items-center justify-center shrink-0`}
                    >
                      <Disc3 className="w-3.5 h-3.5 text-[var(--theme-muted)]" />
                    </span>
                  )}
                  {!collapsed && <span className="truncate flex-1">{pl.name}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Settings & Quick Theme Swatches */}
      <div
        className={`shrink-0 ${
          collapsed
            ? 'px-2 py-3 flex flex-col items-center gap-2'
            : 'px-3 py-3 flex items-center justify-between gap-2'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setActiveNav('settings');
            setMobileSidebarOpen(false);
          }}
          title="声学与设置"
          aria-label="声学与设置"
          className={`h-8 ${
            collapsed ? 'w-9 justify-center px-0' : 'px-2.5 gap-2'
          } rounded-[9px] text-[12.5px] whitespace-nowrap shrink-0 flex items-center transition-colors cursor-pointer ${
            activeNav === 'settings'
              ? 'bg-[var(--theme-hover)] text-[var(--theme-text)] font-semibold'
              : 'text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] font-medium'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          {!collapsed && <span>声学与设置</span>}
        </button>

        {!collapsed && (
          <div className="flex items-center gap-1.5 pr-1 shrink-0">
            {(['light', 'sand', 'apple_dark'] as ThemeId[]).map((tid) => {
              const p = getThemePalette(tid);
              const active = themeId === tid;
              return (
                <button
                  type="button"
                  key={tid}
                  onClick={() => setThemeId(tid)}
                  title={`主题：${p.label}`}
                  aria-label={`切换主题 ${p.label}`}
                  style={{
                    backgroundColor: p.dark ? '#181B22' : p.elevated,
                    borderColor: active
                      ? 'var(--theme-text)'
                      : 'rgba(128,128,128,0.38)',
                  }}
                  className={`w-3.5 h-3.5 rounded-full border cursor-pointer transition-transform hover:scale-120 ${
                    active ? 'scale-115 border-[1.5px]' : ''
                  }`}
                />
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block h-full shrink-0">
        {renderSidebar(desktopCollapsed, false)}
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {mobileOpen && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => setMobileSidebarOpen(false)}
                className="fixed inset-0 z-[55] bg-black/45 backdrop-blur-xs md:hidden flex"
              >
                <motion.div
                  initial={{ x: '-100%' }}
                  animate={{ x: 0 }}
                  exit={{ x: '-100%' }}
                  transition={{ type: 'spring', stiffness: 400, damping: 36 }}
                  onClick={(e) => e.stopPropagation()}
                  className="h-full"
                >
                  {renderSidebar(false, true)}
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
};
