import React, { useCallback, useRef } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useSpring,
  useReducedMotion,
} from 'motion/react';

/**
 * Prism Liquid UI — Second-Order Spring Physics Constants
 * Aligned with prism-liquid-ui/references/liquid-glass-and-goo-menu.md
 */
export const PRISM_SPRINGS = {
  /** Menu expand: k=400, zeta~0.725 (crisp underdamped overshoot) */
  menuOpen: {
    type: 'spring' as const,
    stiffness: 400,
    damping: 29,
    mass: 0.92,
  },
  /** Menu return/absorb back to anchor */
  menuReturn: {
    type: 'spring' as const,
    stiffness: 260,
    damping: 28,
    mass: 0.85,
  },
  /** Alert / Modal enter: k=522.35, c=45.71 (critically damped, zero wobble) */
  alertEnter: {
    type: 'spring' as const,
    stiffness: 522,
    damping: 45,
    mass: 1,
  },
  /** Highlight capsule glide across menu rows */
  highlightGlide: {
    type: 'spring' as const,
    stiffness: 700,
    damping: 42,
    mass: 0.7,
  },
  /** Fullscreen stage smooth geometric expand/collapse */
  stageExpand: {
    type: 'spring' as const,
    stiffness: 340,
    damping: 34,
    mass: 0.92,
  },
} as const;

/**
 * Logarithmic rubber-band pull function for pullPastEdges interaction:
 * sgn(d) * (1 - 1 / (0.045 * |d| + 1)) * 22
 */
function rubberBandOffset(delta: number): number {
  const abs = Math.abs(delta);
  if (abs < 0.5) return 0;
  return Math.sign(delta) * (1 - 1 / (0.045 * abs + 1)) * 22;
}

export interface ElasticLiquidPopoverProps {
  open: boolean;
  /** CSS transform-origin matching anchor direction, e.g. 'top right', 'bottom left' */
  origin?: string;
  className?: string;
  style?: React.CSSProperties;
  role?: string;
  ariaLabel?: string;
  popoverRef?: React.Ref<HTMLDivElement>;
  /** Outer radius in px (inner padding = 6px -> inner item radius = outerRadius - 6px) */
  outerRadius?: number;
  children: React.ReactNode;
}

/**
 * iOS 26 Liquid Glass Anchored Popup Surface:
 * - Concentric superellipse corners (R_outer = R_inner + inset)
 * - Underdamped spring expansion (k=400, zeta~0.725) with anchor return/absorb
 * - Zero-re-render ElasticPress + pullPastEdges logarithmic rubber-band stretch
 * - Content fades out in 90ms on exit so the liquid glass shell absorbs cleanly
 */
export const ElasticLiquidPopover: React.FC<ElasticLiquidPopoverProps> = ({
  open,
  origin = 'top right',
  className = '',
  style,
  role,
  ariaLabel,
  popoverRef,
  outerRadius = 22,
  children,
}) => {
  const reduceMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const startPosRef = useRef({ x: 0, y: 0 });

  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const rawScale = useMotionValue(1);

  const springCfg = { stiffness: 552, damping: 31, mass: 0.85 };
  const elasticX = useSpring(rawX, springCfg);
  const elasticY = useSpring(rawY, springCfg);
  const elasticScale = useSpring(rawScale, springCfg);

  const setMergedRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      if (typeof popoverRef === 'function') {
        popoverRef(node);
      } else if (popoverRef && 'current' in popoverRef) {
        (popoverRef as React.MutableRefObject<HTMLDivElement | null>).current =
          node;
      }
    },
    [popoverRef]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (reduceMotion || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select')) return;
      draggingRef.current = true;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      rawScale.set(1.016);
    },
    [reduceMotion, rawScale]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current || reduceMotion) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      let overX = 0;
      let overY = 0;
      if (e.clientX < rect.left) overX = e.clientX - rect.left;
      else if (e.clientX > rect.right) overX = e.clientX - rect.right;
      if (e.clientY < rect.top) overY = e.clientY - rect.top;
      else if (e.clientY > rect.bottom) overY = e.clientY - rect.bottom;

      if (overX !== 0 || overY !== 0) {
        rawX.set(rubberBandOffset(overX));
        rawY.set(rubberBandOffset(overY));
        rawScale.set(1.028);
      } else {
        const dx = (e.clientX - startPosRef.current.x) * 0.04;
        const dy = (e.clientY - startPosRef.current.y) * 0.04;
        rawX.set(Math.max(-4, Math.min(4, dx)));
        rawY.set(Math.max(-4, Math.min(4, dy)));
      }
    },
    [reduceMotion, rawX, rawY, rawScale]
  );

  const resetElastic = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    rawX.set(0);
    rawY.set(0);
    rawScale.set(1);
  }, [rawX, rawY, rawScale]);

  const initialY = origin.startsWith('bottom') ? 8 : -8;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={setMergedRef}
          role={role}
          aria-label={ariaLabel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={resetElastic}
          onPointerCancel={resetElastic}
          onPointerLeave={resetElastic}
          initial={
            reduceMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.72, y: initialY }
          }
          animate={
            reduceMotion
              ? { opacity: 1 }
              : { opacity: 1, scale: 1, y: 0 }
          }
          exit={
            reduceMotion
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  scale: 0.68,
                  y: initialY,
                  transition: { duration: 0.16, ease: [0.32, 0, 0.67, 0] },
                }
          }
          transition={PRISM_SPRINGS.menuOpen}
          style={{
            transformOrigin: origin,
            borderRadius: `${outerRadius}px`,
            x: elasticX,
            y: elasticY,
            scale: elasticScale,
            ...style,
          }}
          className={`liquid-glass-surface squircle select-none ${className}`}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.09 } }}
            transition={{ duration: 0.16, delay: 0.03 }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
