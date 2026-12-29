import { invoke } from '@tauri-apps/api/core';

let dynamicBridgePort = 19420;

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isTestMode(): boolean {
  return Boolean((import.meta as any).env?.MODE === 'test');
}

export async function initBridgePort(): Promise<number> {
  if (!isTauriRuntime()) return dynamicBridgePort;
  try {
    const port = await invoke<number>('get_bridge_port');
    if (typeof port === 'number' && port > 0) {
      dynamicBridgePort = port;
    }
  } catch {
    // keep default 19420
  }
  return dynamicBridgePort;
}

export function apiUrl(path: string): string {
  if (typeof window !== 'undefined' && window.location.port === '1420') {
    return path;
  }
  return `http://127.0.0.1:${dynamicBridgePort}${path}`;
}

export function rewriteBridgeUrl(url?: string): string | undefined {
  if (!url) return url;
  if (typeof window !== 'undefined' && window.location.port === '1420') {
    return url.replace(/^http:\/\/127\.0\.0\.1:\d+\//, '/');
  }
  return url.replace(
    /^http:\/\/127\.0\.0\.1:\d+\//,
    `http://127.0.0.1:${dynamicBridgePort}/`
  );
}
