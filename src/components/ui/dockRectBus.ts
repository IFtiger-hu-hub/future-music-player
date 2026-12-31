export interface DockGeometrySnapshot {
  top: number;
  right: number;
  bottom: number;
  left: number;
  radius: number;
}

let dockElementRef: HTMLElement | null = null;
let lastMeasuredRect: DockGeometrySnapshot | null = null;

export function registerDockElement(el: HTMLElement | null): void {
  dockElementRef = el;
  if (el) {
    captureDockSnapshot();
  }
}

/**
 * Synchronously captures the floating dock's exact viewport inset bounds
 * so AmbientLyricStage can expand/collapse via GPU clip-path: inset(...)
 * with zero aspect-ratio stretching or layout reflow.
 */
export function captureDockSnapshot(): DockGeometrySnapshot {
  if (typeof window === 'undefined') {
    return { top: 700, right: 40, bottom: 16, left: 260, radius: 22 };
  }
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 820;

  if (dockElementRef && dockElementRef.isConnected) {
    const r = dockElementRef.getBoundingClientRect();
    if (r.width > 40 && r.height > 20) {
      lastMeasuredRect = {
        top: Math.max(0, Math.round(r.top)),
        right: Math.max(0, Math.round(vw - r.right)),
        bottom: Math.max(0, Math.round(vh - r.bottom)),
        left: Math.max(0, Math.round(r.left)),
        radius: 22,
      };
      return lastMeasuredRect;
    }
  }

  if (lastMeasuredRect) {
    return lastMeasuredRect;
  }

  const fallbackLeft = vw >= 768 ? 256 : 16;
  const fallbackRight = vw >= 768 ? 40 : 16;
  return {
    top: Math.max(0, vh - 84),
    right: fallbackRight,
    bottom: 16,
    left: fallbackLeft,
    radius: 22,
  };
}

export function formatInsetClipPath(snap: DockGeometrySnapshot): string {
  return `inset(${snap.top}px ${snap.right}px ${snap.bottom}px ${snap.left}px round ${snap.radius}px)`;
}
