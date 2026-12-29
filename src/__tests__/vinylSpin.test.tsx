import React, { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { stepVinylSpin, useVinylSpin } from '../utils/useVinylSpin';

describe('stepVinylSpin', () => {
  it('accelerates smoothly from 0 to 15 deg/s over 0.35s and maintains steady rotation', () => {
    let state = { angleDeg: 0, velocityDegPerSec: 0 };

    // 7 frames of 0.05s = 0.35s ramp-up
    for (let i = 0; i < 7; i++) {
      state = stepVinylSpin(state, true, 0.05);
    }

    expect(state.velocityDegPerSec).toBeCloseTo(15, 5);
    expect(state.angleDeg).toBeGreaterThan(0);

    // Next 1 second (20 frames * 0.05s) at steady 15 deg/s = +15 deg (24s per full turn)
    const angleBefore = state.angleDeg;
    for (let i = 0; i < 20; i++) {
      state = stepVinylSpin(state, true, 0.05);
    }
    expect(state.angleDeg - angleBefore).toBeCloseTo(15, 5);
  });

  it('wraps angleDeg cleanly within [0, 360)', () => {
    const next = stepVinylSpin(
      { angleDeg: 359.5, velocityDegPerSec: 15 },
      true,
      0.05
    );
    // 359.5 + 15 * 0.05 = 360.25 -> 0.25
    expect(next.angleDeg).toBeCloseTo(0.25, 5);
    expect(next.angleDeg).toBeGreaterThanOrEqual(0);
    expect(next.angleDeg).toBeLessThan(360);
  });

  it('clamps large dtSec spikes to 0.05s so background pauses do not jump', () => {
    const next = stepVinylSpin(
      { angleDeg: 10, velocityDegPerSec: 15 },
      true,
      5.0
    );
    // Max dt is 0.05s -> 10 + 15 * 0.05 = 10.75
    expect(next.angleDeg).toBeCloseTo(10.75, 5);
  });

  it('coasts smoothly down to 0 deg/s on pause while preserving angle', () => {
    let state = { angleDeg: 90, velocityDegPerSec: 15 };

    for (let i = 0; i < 10; i++) {
      state = stepVinylSpin(state, false, 0.05);
    }

    expect(state.velocityDegPerSec).toBe(0);
    expect(state.angleDeg).toBeGreaterThan(90);
    expect(state.angleDeg).toBeLessThan(100);
  });
});

describe('useVinylSpin', () => {
  let nextId = 1;
  let callbacks = new Map<number, FrameRequestCallback>();

  beforeEach(() => {
    nextId = 1;
    callbacks = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      callbacks.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function flushFrame(ts: number) {
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(ts);
    }
  }

  function parseRotateDeg(transform: string): number {
    const match = /rotate\(([-\d.]+)deg\)/.exec(transform);
    return match ? Number(match[1]) : NaN;
  }

  const Probe: React.FC<{
    active: boolean;
    onAngleRead?: (ref: React.MutableRefObject<number>) => void;
  }> = ({ active, onAngleRead }) => {
    const sharedAngleRef = useRef(0);
    const ref = useVinylSpin<HTMLDivElement>(active, {
      durationSec: 24,
      rampSeconds: 0.35,
      sharedAngleRef,
    });
    onAngleRead?.(sharedAngleRef);
    return <div data-testid="disc" ref={ref} />;
  };

  it('starts rotating when transitioning from paused to running, preserves angle on pause, and resumes with zero jitter', () => {
    let angleMirror: React.MutableRefObject<number> = { current: 0 };
    const { getByTestId, rerender } = render(
      <Probe active={false} onAngleRead={(r) => (angleMirror = r)} />
    );
    const disc = getByTestId('disc');

    expect(disc.style.transform).toBe('rotate(0.000deg)');
    expect(callbacks.size).toBe(0);

    // Transition paused -> running
    rerender(<Probe active={true} onAngleRead={(r) => (angleMirror = r)} />);
    expect(callbacks.size).toBe(1);

    let ts = 1000;
    for (let i = 0; i < 30; i++) {
      ts += 32;
      flushFrame(ts);
    }

    const rotatedAngle = parseRotateDeg(disc.style.transform);
    expect(rotatedAngle).toBeGreaterThan(5);
    expect(callbacks.size).toBe(1);

    // Pause: coast smoothly to 0 deg/s and stop scheduling rAF (0 idle CPU)
    rerender(<Probe active={false} onAngleRead={(r) => (angleMirror = r)} />);
    for (let i = 0; i < 20; i++) {
      if (callbacks.size === 0) break;
      ts += 32;
      flushFrame(ts);
    }

    const settledAngle = parseRotateDeg(disc.style.transform);
    expect(settledAngle).toBeGreaterThan(rotatedAngle);
    expect(callbacks.size).toBe(0);
    expect(angleMirror.current).toBeCloseTo(settledAngle, 2);

    // Resume after pause: first frame must continue forward monotonically without snapping back to 0
    rerender(<Probe active={true} onAngleRead={(r) => (angleMirror = r)} />);
    ts += 16;
    flushFrame(ts);
    const firstResumeAngle = parseRotateDeg(disc.style.transform);
    expect(firstResumeAngle).toBeGreaterThanOrEqual(settledAngle);
    expect(firstResumeAngle - settledAngle).toBeLessThan(1);
  });
});
