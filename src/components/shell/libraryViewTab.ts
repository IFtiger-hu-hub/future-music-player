import { useSyncExternalStore } from 'react';

export type LibrarySubTab = 'favorites' | 'recent';

const SIDEBAR_COLLAPSED_KEY = 'future_music_sidebar_collapsed_v1';

function loadInitialCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

let currentTab: LibrarySubTab = 'favorites';
let mobileSidebarOpen = false;
let sidebarCollapsed = loadInitialCollapsed();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function setLibrarySubTab(next: LibrarySubTab): void {
  if (currentTab === next) return;
  currentTab = next;
  emit();
}

export function useLibrarySubTab(): LibrarySubTab {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => currentTab,
    () => 'favorites'
  );
}

export function setMobileSidebarOpen(open: boolean): void {
  if (mobileSidebarOpen === open) return;
  mobileSidebarOpen = open;
  emit();
}

export function useMobileSidebarOpen(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => mobileSidebarOpen,
    () => false
  );
}

export function setSidebarCollapsed(collapsed: boolean): void {
  if (sidebarCollapsed === collapsed) return;
  sidebarCollapsed = collapsed;
  try {
    window.localStorage?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  emit();
}

export function toggleSidebarCollapsed(): void {
  setSidebarCollapsed(!sidebarCollapsed);
}

export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => sidebarCollapsed,
    () => false
  );
}
