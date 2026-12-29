import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';

export interface VinylSpinPhysicsState {
  angleDeg: number;
  velocityDegPerSec: number;
}

export interface VinylSpinConfig {
  /** Steady-state angular velocity in degrees/sec (default: 15 deg/s = 24s per revolution). */
  targetSpeedDegPerSec?: number;
  /** Seconds to ramp between 0 and steady-state speed (default: 0.35s). */
  rampSeconds?: number;
}

export interface UseVinylSpinOptions {
  /** Seconds per full 360-degree revolution at steady state (default: 24). */
  durationSec?: number;
  /** Seconds to smoothly spin up or coast down (default: 0.35). */
  rampSeconds?: number;
  /** Initial angle in degrees when mounting (default: 0). */
  initialAngleDeg?: number;
  /** Optional mutable ref mirrored with the live angle for handoff on track switch. */
  sharedAngleRef?: MutableRefObject<number>;
}

const DEFAULT_TARGET_SPEED = 15; // 360 / 24
const DEFAULT_RAMP_SECONDS = 0.35;
const MAX_DT_SEC = 0.05;
const STOP_EPSILON = 0.001;

function normalizeAngle(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * Advance vinyl rotation physics by one frame with gentle turntable spin-up and coast-down.
 */
export function stepVinylSpin(
  state: VinylSpinPhysicsState,
  active: boolean,
  dtSec: number,
  config?: VinylSpinConfig
): VinylSpinPhysicsState {
  const safeAngle = Number.isFinite(state.angleDeg) ? state.angleDeg : 0;
  const safeVelocity = Number.isFinite(state.velocityDegPerSec)
    ? state.velocityDegPerSec
    : 0;
  const targetSpeed =
    typeof config?.targetSpeedDegPerSec === 'number' &&
    Number.isFinite(config.targetSpeedDegPerSec)
      ? config.targetSpeedDegPerSec
      : DEFAULT_TARGET_SPEED;
  const rampSeconds = Math.max(0.05, config?.rampSeconds ?? DEFAULT_RAMP_SECONDS);
  const dt = Number.isFinite(dtSec) ? Math.max(0, Math.min(MAX_DT_SEC, dtSec)) : 0;

  if (dt === 0) {
    return { angleDeg: normalizeAngle(safeAngle), velocityDegPerSec: safeVelocity };
  }

  const accelMag = Math.max(0.001, Math.abs(targetSpeed) / rampSeconds);
  const desired = active ? targetSpeed : 0;
  let nextVelocity: number;

  if (safeVelocity < desired) {
    nextVelocity = Math.min(desired, safeVelocity + accelMag * dt);
  } else if (safeVelocity > desired) {
    nextVelocity = Math.max(desired, safeVelocity - accelMag * dt);
  } else {
    nextVelocity = desired;
  }

  const nextAngle = normalizeAngle(safeAngle + nextVelocity * dt);
  return {
    angleDeg: nextAngle,
    velocityDegPerSec: nextVelocity,
  };
}

/**
 * Drives smooth GPU-composited `transform: rotate(...)` directly on a DOM ref via
 * `requestAnimationFrame` without React re-renders or CSS `animation-play-state` bugs.
 */
export function useVinylSpin<T extends HTMLElement>(
  active: boolean,
  options?: UseVinylSpinOptions
): RefObject<T | null> {
  const durationSec = options?.durationSec ?? 24;
  const rampSeconds = options?.rampSeconds ?? DEFAULT_RAMP_SECONDS;
  const initialAngleDeg = options?.initialAngleDeg ?? 0;
  const sharedAngleRef = options?.sharedAngleRef;

  const elRef = useRef<T | null>(null);
  const physicsRef = useRef<VinylSpinPhysicsState>({
    angleDeg: normalizeAngle(initialAngleDeg),
    velocityDegPerSec: 0,
  });
  const activeRef = useRef(active);
  activeRef.current = active;

  const durationSecRef = useRef(durationSec);
  durationSecRef.current = durationSec;

  const rampSecondsRef = useRef(rampSeconds);
  rampSecondsRef.current = rampSeconds;

  const sharedAngleMirrorRef = useRef(sharedAngleRef);
  sharedAngleMirrorRef.current = sharedAngleRef;

  const rafIdRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);

  const applyAngle = (deg: number) => {
    const normalized = normalizeAngle(deg);
    if (elRef.current) {
      elRef.current.style.transform = `rotate(${normalized.toFixed(3)}deg)`;
    }
    if (sharedAngleMirrorRef.current) {
      sharedAngleMirrorRef.current.current = normalized;
    }
  };

  useEffect(() => {
    if (!activeRef.current && Math.abs(physicsRef.current.velocityDegPerSec) <= STOP_EPSILON) {
      physicsRef.current = {
        angleDeg: normalizeAngle(initialAngleDeg),
        velocityDegPerSec: 0,
      };
    }
    applyAngle(physicsRef.current.angleDeg);
  }, [initialAngleDeg]);

  const stopLoop = () => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastTsRef.current = null;
  };

  const ensureLoopRunning = () => {
    if (rafIdRef.current !== null) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const tick = (ts: number) => {
      rafIdRef.current = null;
      if (typeof document !== 'undefined' && document.hidden) {
        lastTsRef.current = null;
        return;
      }
      const dtSec =
        lastTsRef.current === null ? 1 / 60 : (ts - lastTsRef.current) / 1000;
      lastTsRef.current = ts;

      const targetSpeedDegPerSec = 360 / Math.max(1, durationSecRef.current);
      const next = stepVinylSpin(physicsRef.current, activeRef.current, dtSec, {
        targetSpeedDegPerSec,
        rampSeconds: rampSecondsRef.current,
      });
      physicsRef.current = next;
      applyAngle(next.angleDeg);

      if (activeRef.current || Math.abs(next.velocityDegPerSec) > STOP_EPSILON) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        physicsRef.current = {
          angleDeg: next.angleDeg,
          velocityDegPerSec: 0,
        };
        lastTsRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => {
    if (active || Math.abs(physicsRef.current.velocityDegPerSec) > STOP_EPSILON) {
      ensureLoopRunning();
    } else {
      applyAngle(physicsRef.current.angleDeg);
    }
  }, [active, durationSec, rampSeconds]);

  useEffect(() => {
    if (typeof document === 'undefined') return () => stopLoop();
    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else if (activeRef.current || Math.abs(physicsRef.current.velocityDegPerSec) > STOP_EPSILON) {
        ensureLoopRunning();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopLoop();
    };
  }, []);

  return elRef;
}
