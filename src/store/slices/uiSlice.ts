import { INITIAL_PLAYLISTS } from '../../data/mockMusicData';
import { PlayerSliceCreator, UiSlice } from './types';

const activeToastTimers = new Map<string, ReturnType<typeof setTimeout>>();
const SEARCH_HISTORY_KEY = 'future_music_search_history_v1';
const MAX_SEARCH_HISTORY = 12;

function loadSavedSearchHistory(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage?.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

function persistSearchHistory(list: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export const createUiSlice: PlayerSliceCreator<UiSlice> = (set, get) => ({
  activeNav: 'favorites',
  activeSourceFilter: 'all',
  selectedPlaylistId: INITIAL_PLAYLISTS[0]?.id ?? null,
  searchQuery: '',
  searchHistory: loadSavedSearchHistory(),

  isStageOpen: false,
  isCommandPaletteOpen: false,
  isPlayQueueOpen: false,
  isHuaweiAuthModalOpen: false,
  isNeteaseModalOpen: false,
  isWebdavModalOpen: false,
  isImportModalOpen: false,
  isSyncingHuawei: false,
  isSyncingNetease: false,
  isSyncingWebdav: false,
  isResolvingAudio: false,
  isBuffering: false,
  isLoadingPlaylistDetail: false,
  isSearchingCloud: false,
  isScanningLocal: false,

  toasts: [],

  setActiveNav: (nav) => {
    if (get().activeNav === nav) return;
    set({ activeNav: nav });
  },

  setActiveSourceFilter: (source) => {
    set((state) => {
      let nextSelected = state.selectedPlaylistId;
      if (source === 'netease') {
        const firstNcm = state.playlists.find((p) => p.source === 'netease');
        if (firstNcm) nextSelected = firstNcm.id;
      } else if (source === 'huawei') {
        const firstHw = state.playlists.find((p) => p.source === 'huawei');
        if (firstHw) nextSelected = firstHw.id;
      } else if (source === 'local') {
        const firstLocal = state.playlists.find((p) => p.kind === 'local');
        if (firstLocal) nextSelected = firstLocal.id;
      } else if (source === 'webdav') {
        const firstWebdav = state.playlists.find((p) => p.source === 'webdav');
        if (firstWebdav) nextSelected = firstWebdav.id;
      }
      return {
        activeSourceFilter: source,
        selectedPlaylistId: nextSelected,
      };
    });
    if (source === 'netease') {
      void get().ensureNeteaseContentLoaded();
    }
  },

  setSelectedPlaylistId: (id) => {
    if (get().selectedPlaylistId === id) return;
    set({ selectedPlaylistId: id });
  },

  setSearchQuery: (q) => {
    if (get().searchQuery === q) return;
    set({ searchQuery: q });
  },

  addSearchHistory: (keyword) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    set((state) => {
      const next = [
        trimmed,
        ...state.searchHistory.filter(
          (item) => item.toLowerCase() !== trimmed.toLowerCase()
        ),
      ].slice(0, MAX_SEARCH_HISTORY);
      persistSearchHistory(next);
      return { searchHistory: next };
    });
  },

  removeSearchHistory: (keyword) => {
    set((state) => {
      const next = state.searchHistory.filter((item) => item !== keyword);
      persistSearchHistory(next);
      return { searchHistory: next };
    });
  },

  clearSearchHistory: () => {
    persistSearchHistory([]);
    set({ searchHistory: [] });
  },

  setStageOpen: (open) => {
    if (get().isStageOpen === open) return;
    set({ isStageOpen: open });
  },

  setCommandPaletteOpen: (open) => {
    if (get().isCommandPaletteOpen === open) return;
    set({ isCommandPaletteOpen: open });
  },

  setPlayQueueOpen: (open) => {
    if (get().isPlayQueueOpen === open) return;
    set({ isPlayQueueOpen: open });
  },

  setHuaweiAuthModalOpen: (open) => set({ isHuaweiAuthModalOpen: open }),
  setNeteaseModalOpen: (open) => set({ isNeteaseModalOpen: open }),
  setWebdavModalOpen: (open) => set({ isWebdavModalOpen: open }),
  setImportModalOpen: (open) => set({ isImportModalOpen: open }),

  setIsBuffering: (buffering) => {
    if (get().isBuffering === buffering) return;
    set({ isBuffering: buffering });
  },

  pushToast: (title, detail, tone = 'default') => {
    const id =
      'toast_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    set((state) => {
      const evicted = state.toasts.slice(0, Math.max(0, state.toasts.length - 3));
      for (const old of evicted) {
        const prevTimer = activeToastTimers.get(old.id);
        if (prevTimer !== undefined) {
          clearTimeout(prevTimer);
          activeToastTimers.delete(old.id);
        }
      }
      return {
        toasts: [...state.toasts.slice(-3), { id, title, detail, tone }],
      };
    });

    const timer = setTimeout(() => {
      activeToastTimers.delete(id);
      get().dismissToast(id);
    }, 3800);
    activeToastTimers.set(id, timer);
  },

  dismissToast: (id) => {
    const timer = activeToastTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      activeToastTimers.delete(id);
    }
    set((state) => {
      if (!state.toasts.some((t) => t.id === id)) return state;
      return {
        toasts: state.toasts.filter((t) => t.id !== id),
      };
    });
  },
});
