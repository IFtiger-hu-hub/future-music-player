import { Suspense, lazy, memo, useEffect } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { listen } from '@tauri-apps/api/event';
import { usePlayerStore } from './store/usePlayerStore';
import { initBridgePort, musicGateway } from './services/musicGateway';
import { AppSidebar } from './components/shell/AppSidebar';
import { TopSourceBar } from './components/TopSourceBar';
import { FloatingPlayerBar } from './components/FloatingPlayerBar';
import { AmbientLyricStage } from './components/AmbientLyricStage';
import { PlayQueueDrawer } from './components/PlayQueueDrawer';
import { DesktopLyricOverlay } from './components/DesktopLyricOverlay';
import { setupMediaSessionActionHandlers } from './services/audioEngine';
import {
  HuaweiAuthModal,
  NeteaseConnectModal,
  WebdavConnectModal,
  ImportAssetsModal,
  CommandPaletteModal,
} from './components/Modals';
import { FavoritesView } from './views/FavoritesView';

const PlaylistsView = lazy(() =>
  import('./views/PlaylistsView').then((m) => ({ default: m.PlaylistsView }))
);
const SearchView = lazy(() =>
  import('./views/SearchView').then((m) => ({ default: m.SearchView }))
);
const HistoryView = lazy(() =>
  import('./views/HistoryView').then((m) => ({ default: m.HistoryView }))
);
const SourcesView = lazy(() =>
  import('./views/SourcesView').then((m) => ({ default: m.SourcesView }))
);
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((m) => ({ default: m.SettingsView }))
);

/**
 * Full-window immersive artwork atmospheric wash that softly tints the entire shell
 * (including behind the translucent sidebar) based on the active track's cover.
 */
const AmbientCanvasWash = memo(function AmbientCanvasWash() {
  const coverUrl = usePlayerStore((s) => s.currentTrack.coverUrl);
  const dominantColors = usePlayerStore((s) => s.currentTrack.dominantColors);
  const primaryGlow = dominantColors?.[0] || 'var(--theme-accent)';
  const secondaryGlow = dominantColors?.[1] || 'var(--theme-accent)';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden z-0"
    >
      {coverUrl && (
        <img
          src={coverUrl}
          alt=""
          className="w-full h-full object-cover scale-125 blur-[96px] saturate-150 opacity-[0.11] dark:opacity-[0.22] transition-opacity duration-700 transform-gpu"
        />
      )}
      <div
        style={{
          background: `radial-gradient(68% 58% at 15% 0%, ${primaryGlow} 0%, transparent 72%), radial-gradient(56% 52% at 88% 12%, ${secondaryGlow} 0%, transparent 74%)`,
          transition: 'background 900ms ease',
        }}
        className="absolute inset-0 opacity-[0.09] dark:opacity-[0.16] blur-3xl transform-gpu"
      />
    </div>
  );
});

function ViewSkeleton() {
  return (
    <div className="max-w-6xl space-y-6 pt-2 animate-pulse">
      <div className="h-8 w-40 rounded-lg bg-[var(--theme-subtle)]" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
        <div className="aspect-square rounded-2xl bg-[var(--theme-subtle)]" />
        <div className="aspect-square rounded-2xl bg-[var(--theme-subtle)]" />
        <div className="aspect-square rounded-2xl bg-[var(--theme-subtle)]" />
        <div className="aspect-square rounded-2xl bg-[var(--theme-subtle)]" />
      </div>
    </div>
  );
}

function ToastStack() {
  const toasts = usePlayerStore((s) => s.toasts);
  const dismissToast = usePlayerStore((s) => s.dismissToast);

  return (
    <div
      className="fixed top-14 left-3 right-3 sm:left-auto sm:top-16 sm:right-6 z-[80] flex flex-col gap-2 sm:max-w-xs pointer-events-none"
      aria-live="polite"
    >
      <AnimatePresence>
        {toasts.map((t) => {
          const dotClass =
            t.tone === 'success'
              ? 'bg-emerald-500'
              : t.tone === 'warning'
                ? 'bg-amber-500'
                : 'bg-[var(--theme-accent)]';
          return (
            <motion.button
              type="button"
              key={t.id}
              onClick={() => dismissToast(t.id)}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="w-full text-left px-3.5 py-2.5 rounded-2xl theme-modal border pointer-events-auto cursor-pointer transition"
              title="点击关闭"
            >
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--theme-text)]">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                <span className="truncate">{t.title}</span>
              </div>
              {t.detail && (
                <p className="text-[11.5px] text-[var(--theme-secondary)] mt-0.5 leading-relaxed pl-3.5">
                  {t.detail}
                </p>
              )}
            </motion.button>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function App() {
  const activeNav = usePlayerStore((s) => s.activeNav);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const setDesktopLyricOpen = usePlayerStore((s) => s.setDesktopLyricOpen);
  const completeHuaweiReauth = usePlayerStore((s) => s.completeHuaweiReauth);
  const triggerHuaweiSync = usePlayerStore((s) => s.triggerHuaweiSync);

  // Listen for native system tray menu events
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = (event: string, handler: () => void) => {
      listen(event, handler)
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch(() => {});
    };

    register('tray-toggle-play', () => usePlayerStore.getState().togglePlay());
    register('tray-prev-track', () => usePlayerStore.getState().prevTrack());
    register('tray-next-track', () => usePlayerStore.getState().nextTrack());
    register('tray-toggle-desktop-lyric', () => {
      const curr = usePlayerStore.getState().isDesktopLyricOpen;
      setDesktopLyricOpen(!curr);
    });

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [setDesktopLyricOpen]);

  // Hook global Media Session action handlers
  useEffect(() => {
    return setupMediaSessionActionHandlers({
      onPlay: () => {
        if (!usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().togglePlay();
        }
      },
      onPause: () => {
        if (usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().togglePlay();
        }
      },
      onPrev: () => usePlayerStore.getState().prevTrack(),
      onNext: () => usePlayerStore.getState().nextTrack(),
      onSeekTo: (sec) =>
        usePlayerStore.getState().seekToMs(Math.floor(sec * 1000)),
      getCurrentTimeSec: () => usePlayerStore.getState().currentTimeMs / 1000,
    });
  }, []);

  // Hydrate persisted library from SQLite & discover sessions
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await initBridgePort();
      if (cancelled) return;
      await usePlayerStore.getState().hydrateLibraryFromSqlite();
      if (cancelled) return;

      const [hwRes, ncmRes, davRes] = await Promise.allSettled([
        musicGateway.fetchHuaweiStatus(),
        musicGateway.fetchNeteaseStatus(),
        musicGateway.fetchWebdavStatus(),
      ]);
      if (cancelled) return;

      if (hwRes.status === 'fulfilled' && hwRes.value) {
        const uid = hwRes.value.snsUserID || hwRes.value.snsUserId;
        if (hwRes.value.loggedIn && uid) {
          completeHuaweiReauth(`华为账号 · ${uid}`);
          void triggerHuaweiSync();
        }
      }

      if (ncmRes.status === 'fulfilled' && ncmRes.value) {
        const ncm = ncmRes.value;
        if (ncm.loggedIn && ncm.uid) {
          usePlayerStore.setState((state) => ({
            sources: state.sources.map((s) =>
              s.id === 'netease'
                ? {
                    ...s,
                    loggedIn: true,
                    accountName: `网易云 · ${ncm.nickname || ncm.uid}`,
                    syncStatus: 'updated',
                  }
                : s
            ),
          }));
        }
      }
      void usePlayerStore.getState().ensureNeteaseContentLoaded();

      if (davRes.status === 'fulfilled' && davRes.value) {
        const dav = davRes.value;
        if (dav.loggedIn && dav.endpoint) {
          let shortHost = dav.endpoint;
          try {
            shortHost = new URL(dav.endpoint).host;
          } catch {
            // keep raw
          }
          usePlayerStore.setState((state) => ({
            sources: state.sources.map((s) =>
              s.id === 'webdav'
                ? {
                    ...s,
                    loggedIn: true,
                    accountName: `WebDAV · ${shortHost} (${dav.username || '匿名'})`,
                    syncStatus: 'updated',
                  }
                : s
            ),
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [completeHuaweiReauth, triggerHuaweiSync]);

  // Global keyboard shortcuts (Ctrl+K, Esc, Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const curr = usePlayerStore.getState().isCommandPaletteOpen;
        usePlayerStore.getState().setCommandPaletteOpen(!curr);
        return;
      }

      if (e.key === 'Escape') {
        const s = usePlayerStore.getState();
        if (s.isCommandPaletteOpen) {
          s.setCommandPaletteOpen(false);
        } else if (s.isHuaweiAuthModalOpen) {
          s.setHuaweiAuthModalOpen(false);
        } else if (s.isNeteaseModalOpen) {
          s.setNeteaseModalOpen(false);
        } else if (s.isWebdavModalOpen) {
          s.setWebdavModalOpen(false);
        } else if (s.isImportModalOpen) {
          s.setImportModalOpen(false);
        } else if (s.isPlayQueueOpen) {
          s.setPlayQueueOpen(false);
        } else if (s.isStageOpen) {
          s.setStageOpen(false);
          if (typeof document !== 'undefined' && document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          }
        }
        return;
      }

      if (e.code === 'Space') {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        const active = document.activeElement as HTMLElement | null;
        if (active) {
          if (active.isContentEditable) return;
          const tag = active.tagName;
          if (
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            tag === 'BUTTON' ||
            tag === 'A'
          ) {
            return;
          }
        }
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay]);

  const viewMotionKey =
    activeNav === 'local_playlists' || activeNav === 'imported_playlists'
      ? 'playlists'
      : activeNav;

  return (
    <div className="min-h-[100dvh] w-full overflow-hidden flex app-shell-root relative">
      {/* Full-Window Seamless Immersive Ambient Backdrop */}
      <AmbientCanvasWash />

      {/* Seamless Borderless Translucent Sidebar + Open Airy Main Canvas */}
      <div className="relative z-10 flex-1 flex min-h-0 min-w-0 overflow-hidden">
        <AppSidebar />

        <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden relative">
          <TopSourceBar />

          <main
            data-scroll-container="workspace"
            className="relative z-10 flex-1 overflow-y-auto scroll-fade-main px-3.5 sm:px-6 lg:px-10 pt-4 pb-32"
          >
            <Suspense fallback={<ViewSkeleton />}>
              <AnimatePresence mode="wait">
                <motion.div
                  key={viewMotionKey}
                  initial={{ opacity: 0, y: 14, scale: 0.992 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -10, scale: 0.995 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="max-w-[1320px] mx-auto"
                >
                  {activeNav === 'favorites' && <FavoritesView />}
                  {(activeNav === 'local_playlists' ||
                    activeNav === 'imported_playlists') && <PlaylistsView />}
                  {activeNav === 'search' && <SearchView />}
                  {activeNav === 'history' && <HistoryView />}
                  {activeNav === 'sources' && <SourcesView />}
                  {activeNav === 'settings' && <SettingsView />}
                </motion.div>
              </AnimatePresence>
            </Suspense>
          </main>
        </div>
      </div>

      {/* Shared-Element Morph Group: Floating Player Bar <-> Fullscreen Stage */}
      <LayoutGroup id="player-stage-morph">
        <FloatingPlayerBar />
        <AmbientLyricStage />
      </LayoutGroup>

      {/* Desktop Floating Lyric Overlay */}
      <DesktopLyricOverlay />

      {/* Queue Drawer & Sheets */}
      <PlayQueueDrawer />
      <div className="theme-legacy-adapt">
        <HuaweiAuthModal />
        <NeteaseConnectModal />
        <WebdavConnectModal />
        <ImportAssetsModal />
        <CommandPaletteModal />
      </div>

      {/* Toast Notification Stack */}
      <ToastStack />
    </div>
  );
}

export default App;
