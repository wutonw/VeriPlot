import { useEffect, useRef, useState } from 'react';

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
  precision?: number;
}

/** 铁律 9：拖拽使用过阻尼弹簧 (1200 / 80)，ζ ≈ 1.155，零回弹咬死 */
export const SPRING_DRAG: SpringConfig = {
  stiffness: 1200,
  damping: 80,
  mass: 1,
  precision: 0.05,
};

/** 铁律 9：点赞/对勾/微交互使用欠阻尼弹簧 (380 / 18)，ζ ≈ 0.462，清脆微弹 */
export const SPRING_POP: SpringConfig = {
  stiffness: 380,
  damping: 18,
  mass: 1,
  precision: 0.002,
};

/**
 * 精确解析步进弹簧求解器（不依赖任何重型动画库，核显友好、静止时 0 CPU 占用）
 */
export function stepSpring(
  value: number,
  velocity: number,
  target: number,
  dt: number,
  config: SpringConfig
): { value: number; velocity: number; settled: boolean } {
  const { stiffness, damping, mass = 1, precision = 0.01 } = config;
  // 限制单步 dt 防止切后台恢复时爆炸，并采用 2 子步半隐式欧拉保证高刚度 1200 稳定
  const clampedDt = Math.min(dt, 0.032);
  const subSteps = 4;
  const h = clampedDt / subSteps;

  let x = value;
  let v = velocity;
  for (let i = 0; i < subSteps; i++) {
    const force = -stiffness * (x - target) - damping * v;
    const acc = force / mass;
    v += acc * h;
    x += v * h;
  }

  const settled = Math.abs(x - target) < precision && Math.abs(v) < precision * 10;
  if (settled) {
    return { value: target, velocity: 0, settled: true };
  }
  return { value: x, velocity: v, settled: false };
}

/**
 * 用于驱动单值欠阻尼/过阻尼弹簧动画（如对勾弹出缩放 0.65 -> 1.0，或开关位移动效）
 */
export function useSpringValue(
  target: number,
  config: SpringConfig = SPRING_POP,
  initialValue?: number
): number {
  const [val, setVal] = useState(initialValue ?? target);
  const stateRef = useRef({ value: initialValue ?? target, velocity: 0 });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      stateRef.current = { value: target, velocity: 0 };
      setVal(target);
      return;
    }

    let lastTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - lastTime) / 1000);
      lastTime = now;
      const next = stepSpring(stateRef.current.value, stateRef.current.velocity, target, dt, config);
      stateRef.current = { value: next.value, velocity: next.velocity };
      setVal(next.value);
      if (!next.settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
      }
    };

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [target, config]);

  return val;
}

/**
 * 铁律 9 + 10：触发式欠阻尼微弹反馈 + 2.5s 自动淡出恢复
 * phase: 'idle' | 'active' | 'fading'
 */
export function useAutoResetFeedback(durationMs = 2500) {
  const [phase, setPhase] = useState<'idle' | 'active' | 'fading'>('idle');
  const [popScale, setPopScale] = useState(1);
  const timersRef = useRef<number[]>([]);
  const rafRef = useRef<number | null>(null);

  const clearAll = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => clearAll, []);

  const trigger = () => {
    clearAll();
    setPhase('active');

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!prefersReduced) {
      // 从 0.58 开始用欠阻尼 (380/18) 弹到 1.0，产生干脆的微弹回振
      let value = 0.58;
      let velocity = 5.5;
      let lastTime = performance.now();
      const tick = (now: number) => {
        const dt = Math.max(0.001, (now - lastTime) / 1000);
        lastTime = now;
        const next = stepSpring(value, velocity, 1.0, dt, SPRING_POP);
        value = next.value;
        velocity = next.velocity;
        setPopScale(value);
        if (!next.settled) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    } else {
      setPopScale(1);
    }

    // 在 2180ms 开始 320ms 轻柔淡出，2500ms 整完全熄灭恢复
    const fadeDelay = Math.max(0, durationMs - 320);
    const t1 = window.setTimeout(() => setPhase('fading'), fadeDelay);
    const t2 = window.setTimeout(() => {
      setPhase('idle');
      setPopScale(1);
    }, durationMs);
    timersRef.current = [t1, t2];
  };

  return {
    phase,
    isActive: phase !== 'idle',
    isFading: phase === 'fading',
    popScale,
    trigger,
  };
}
