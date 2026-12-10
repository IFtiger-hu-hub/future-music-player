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
  const targetSpeed = config?.targetSpeedDegPerSec ?? DEFAULT_TARGET_SPEED;
  const rampSeconds = Math.max(0.05, config?.rampSeconds ?? DEFAULT_RAMP_SECONDS);
  const dt = Math.max(0, Math.min(MAX_DT_SEC, dtSec));

  if (dt === 0) {
    return state;
  }

  const accel = targetSpeed / rampSeconds;
  const desired = active ? targetSpeed : 0;
  let nextVelocity: number;

  if (state.velocityDegPerSec < desired) {
    nextVelocity = Math.min(desired, state.velocityDegPerSec + accel * dt);
  } else if (state.velocityDegPerSec > desired) {
    nextVelocity = Math.max(desired, state.velocityDegPerSec - accel * dt);
  } else {
    nextVelocity = desired;
  }

  const nextAngle = normalizeAngle(state.angleDeg + nextVelocity * dt);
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

  const sharedAngleMirrorRef = useRef(sharedAngleRef);
  sharedAngleMirrorRef.current = sharedAngleRef;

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
    if (!activeRef.current && physicsRef.current.velocityDegPerSec <= STOP_EPSILON) {
      physicsRef.current = {
        angleDeg: normalizeAngle(initialAngleDeg),
        velocityDegPerSec: 0,
      };
    }
    applyAngle(physicsRef.current.angleDeg);
  }, [initialAngleDeg]);

  useEffect(() => {
    const targetSpeedDegPerSec = 360 / Math.max(1, durationSec);

    if (!active && physicsRef.current.velocityDegPerSec <= STOP_EPSILON) {
      physicsRef.current = {
        angleDeg: physicsRef.current.angleDeg,
        velocityDegPerSec: 0,
      };
      applyAngle(physicsRef.current.angleDeg);
      return;
    }

    let rafId = 0;
    let lastTs: number | null = null;
    let cancelled = false;

    const tick = (ts: number) => {
      if (cancelled) return;
      const dtSec = lastTs === null ? 1 / 60 : (ts - lastTs) / 1000;
      lastTs = ts;

      const next = stepVinylSpin(physicsRef.current, activeRef.current, dtSec, {
        targetSpeedDegPerSec,
        rampSeconds,
      });
      physicsRef.current = next;
      applyAngle(next.angleDeg);

      if (activeRef.current || next.velocityDegPerSec > STOP_EPSILON) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        physicsRef.current = {
          angleDeg: next.angleDeg,
          velocityDegPerSec: 0,
        };
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [active, durationSec, rampSeconds]);

  return elRef;
}
