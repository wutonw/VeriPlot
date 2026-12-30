import { plotPlan } from '../engine/plotPlan';
import React, { useEffect, useRef, useState } from 'react';
import type { MarkerShape, PlotConfig, ThemeMode, Viewport } from '../types';
import {
  type ComputedEntry,
  type PlotFontSizes,
  computeAutoViewport,
  generateLinearTicks,
  linearAxis,
  polarRadius,
  generateLogTicks,
  generateMinorLinearTicks,
  getLineDash,
  getLogBase,
  hasRightYAxis,
  mapScreenToData,
  mapXToScreen,
  mapYToScreen,
  resolvePlotColors,
} from '../engine/plotLayout';
import { fmtSci } from '../engine/math';
import {
  drawMathNodesCanvas,
  getActiveSansFont,
  getActiveTickFont,
  parseMixedLatex,
  withPlotFont,
} from '../engine/latexPlot';
import { SPRING_DRAG, SPRING_POP, stepSpring } from '../utils/spring';
import { useI18n, type Locale } from '../i18n';

interface PlotCanvasProps {
  entries: ComputedEntry[];
  config: PlotConfig;
  theme: ThemeMode;
  locale?: Locale;
  viewportOverride: Viewport | null;
  onViewportChange: (vp: Viewport | null) => void;
  onToggleOutlier: (curveId: string, pointIndex: number) => void;
  onCursorReadout?: (text: string | null) => void;
}

interface HoveredPoint {
  curveId: string;
  curveName: string;
  color: string;
  index: number;
  x: number;
  y: number;
  errY: number;
  sx: number;
  sy: number;
  excluded: boolean;
}

interface PulseRing {
  sx: number;
  sy: number;
  color: string;
  scale: number;
  velocity: number;
  alpha: number;
}

/**
 * 供实时画布与 300 DPI PNG 导出共用的纯 2D Canvas 渲染入口（保证所见即所得，零失真）
 */
export function renderPlot2DToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  entries: ComputedEntry[],
  config: PlotConfig,
  vp: Viewport,
  theme: ThemeMode,
  cursor: { x: number; y: number; inside: boolean } = { x: 0, y: 0, inside: false },
  hovered: HoveredPoint | null = null,
  pulseRings: PulseRing[] = [],
  locale: Locale = 'zh'
) {
  return withPlotFont(config.fontFamily, () => {
  const colors = resolvePlotColors(theme, config.exportStyle);
  const isPolar = config.coordMode === 'polar';
  const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
  const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
  const hasRight = !isPolar && hasRightYAxis(entries);
  const logBase = getLogBase(config);

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, width, height);

  const plan = plotPlan(width, height, entries, config, vp);
  const { main, residual, fonts } = plan;

  if (config.title.trim()) {
    const titleNodes = parseMixedLatex(config.title);
    drawMathNodesCanvas(ctx, titleNodes, width / 2, Math.round(main.top * 0.48), fonts.title, colors.textPrimary, {
      align: 'center',
      bold: true,
      mathMode: false,
    });
  }

  if (isPolar) {
    drawPolarPlot(ctx, main, vp, entries, config, colors, fonts);
  } else {
    drawCartesianPlot(
      ctx,
      main,
      residual,
      vp,
      entries,
      config,
      colors,
      fonts,
      isLogX,
      isLogY,
      hasRight,
      plan.axisWidth,
      logBase,
      cursor,
      hovered,
      locale
    );
  }

  const hasAnyPlotData = entries.some(
    (e) => e.curve.visible && (e.fit.x.length > 0 || e.fit.fitX.length > 1)
  );
  if (!hasAnyPlotData) {
    ctx.save();
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 ${Math.round(14 * fonts.scale)}px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      locale === 'en'
        ? 'Enter data on the left, paste Excel/CSV columns, or open Export → API / JSON'
        : '在左侧输入数据、直接粘贴 Excel / CSV 列，或点击「导出 → API / JSON」驱动绘图',
      main.left + main.width / 2,
      main.top + main.height / 2
    );
    ctx.restore();
  }

  for (const ring of pulseRings) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(ring.sx, ring.sy, 6 + ring.scale * 11, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.globalAlpha = Math.max(0, ring.alpha);
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  if (plan.formulas.length) {
    const { x: bx, y: by, w: boxW, h: boxH } = plan.formulaBox;
    const lineH = plan.formulaStep;
    ctx.save();
    ctx.fillStyle = colors.badgeBg;
    ctx.strokeStyle = colors.badgeBorder;
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    plan.formulas.forEach((l, idx) => {
      if (l.brace) {
        ctx.save();
        ctx.fillStyle = l.color;
        ctx.font = String(fonts.formula) + 'px serif';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.translate(bx + 11, by + 6 + lineH * (idx + l.brace / 2));
        ctx.scale(1, l.brace * 1.28);
        ctx.fillText('{', 0, 0);
        ctx.restore();
      }
      drawMathNodesCanvas(ctx, l.nodes, bx + 12 + l.indent * fonts.formula, by + 6 + lineH * (idx + 0.52), fonts.formula, l.color, {
        align: 'left',
        mathMode: true,
      });
    });
    ctx.restore();
  }

  const visibleEntries = plan.legend;
  if (visibleEntries.length) {
    const {x: bx, y: by, w: boxW, h: boxH} = plan.legendBox;
    const lineH = plan.legendStep;
    const sampleW = 34;
    ctx.save();
    const parsedNames = visibleEntries.map(entry => ({entry, nodes:parseMixedLatex(entry.curve.name)}));
    ctx.fillStyle = colors.badgeBg;
    ctx.strokeStyle = colors.badgeBorder;
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    parsedNames.forEach((item, idx) => {
      const cy = by + 6 + lineH * (idx + 0.5);
      const { curve } = item.entry;
      if (curve.fitType !== 'scatter') {
        ctx.save();
        ctx.strokeStyle = curve.color;
        ctx.lineWidth = 2.1;
        ctx.setLineDash(getLineDash(curve.lineStyle));
        ctx.beginPath();
        ctx.moveTo(bx + 10, cy);
        ctx.lineTo(bx + 10 + sampleW - 6, cy);
        ctx.stroke();
        ctx.restore();
      }
      if (curve.kind !== 'formula' && (curve.markerSize ?? 5.5) > 0) {
        drawMarker(
          ctx,
          bx + 10 + (sampleW - 6) / 2,
          cy,
          3.9,
          curve.color,
          colors.badgeBg,
          false,
          curve.markerShape ?? 'circle'
        );
      }

      drawMathNodesCanvas(ctx, item.nodes, bx + 12 + sampleW, cy, fonts.legend, colors.textPrimary, {
        align: 'left',
        mathMode: false,
      });
    });
    ctx.restore();
  }
  });
}

export const PlotCanvas: React.FC<PlotCanvasProps> = ({
  entries,
  config,
  theme,
  locale: localeProp,
  viewportOverride,
  onViewportChange,
  onToggleOutlier,
  onCursorReadout,
}) => {
  const { locale: ctxLocale, t } = useI18n();
  const locale = localeProp ?? ctxLocale;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 780, height: 540 });
  const [hovered, setHovered] = useState<HoveredPoint | null>(null);

  const cursorRef = useRef<{ x: number; y: number; inside: boolean }>({ x: 0, y: 0, inside: false });
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    startVp: Viewport;
  } | null>(null);

  // 铁律 9：过阻尼弹簧 (1200/80) 驱动平滑平移与缩放归位
  const animatedVpRef = useRef<Viewport | null>(null);
  const vpVelRef = useRef({ xMin: 0, xMax: 0, yMin: 0, yMax: 0 });
  const pulseRingsRef = useRef<PulseRing[]>([]);
  const rafRef = useRef<number | null>(null);

  const autoVp = computeAutoViewport(entries, config);
  const targetVp = viewportOverride ?? autoVp;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((list) => {
      const rect = list[0]?.contentRect;
      if (rect && rect.width > 40 && rect.height > 40) {
        setSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 主渲染函数（复用共享 renderPlot2DToCanvas，屏幕与导出 100% 一致）
  const drawFrame = (vp: Viewport) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = size;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderPlot2DToCanvas(
      ctx,
      width,
      height,
      entries,
      config,
      vp,
      theme,
      cursorRef.current,
      hovered,
      pulseRingsRef.current,
      locale
    );
    ctx.restore();
  };

  // 按需渲染循环（全部收敛后立刻停止 RAF，静止 0 CPU 占用）
  const scheduleRender = () => {
    if (rafRef.current !== null) return;
    let lastTime = performance.now();

    const loop = (now: number) => {
      const dt = Math.max(0.001, (now - lastTime) / 1000);
      lastTime = now;

      let needsMore = false;
      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      // 1. 过阻尼弹簧 (1200/80) 更新视口
      if (!animatedVpRef.current || prefersReduced || dragRef.current?.active) {
        animatedVpRef.current = { ...targetVp };
        vpVelRef.current = { xMin: 0, xMax: 0, yMin: 0, yMax: 0 };
      } else {
        const cur = animatedVpRef.current;
        const vel = vpVelRef.current;
        const scaleX = Math.max(1e-6, Math.abs(targetVp.xMax - targetVp.xMin));
        const scaleY = Math.max(1e-6, Math.abs(targetVp.yMax - targetVp.yMin));
        const cfgX = { ...SPRING_DRAG, precision: scaleX * 0.0008 };
        const cfgY = { ...SPRING_DRAG, precision: scaleY * 0.0008 };

        const sX0 = stepSpring(cur.xMin, vel.xMin, targetVp.xMin, dt, cfgX);
        const sX1 = stepSpring(cur.xMax, vel.xMax, targetVp.xMax, dt, cfgX);
        const sY0 = stepSpring(cur.yMin, vel.yMin, targetVp.yMin, dt, cfgY);
        const sY1 = stepSpring(cur.yMax, vel.yMax, targetVp.yMax, dt, cfgY);

        animatedVpRef.current = {
          xMin: sX0.value,
          xMax: sX1.value,
          yMin: sY0.value,
          yMax: sY1.value,
          rMax: targetVp.rMax,
        };
        vpVelRef.current = {
          xMin: sX0.velocity,
          xMax: sX1.velocity,
          yMin: sY0.velocity,
          yMax: sY1.velocity,
        };
        if (!sX0.settled || !sX1.settled || !sY0.settled || !sY1.settled) {
          needsMore = true;
        }
      }

      // 2. 欠阻尼弹簧 (380/18) 脉冲环
      if (pulseRingsRef.current.length > 0) {
        const alive: PulseRing[] = [];
        for (const ring of pulseRingsRef.current) {
          const next = stepSpring(ring.scale, ring.velocity, 1, dt, SPRING_POP);
          ring.scale = next.value;
          ring.velocity = next.velocity;
          ring.alpha -= dt * 2.1;
          if (ring.alpha > 0.02) alive.push(ring);
        }
        pulseRingsRef.current = alive;
        if (alive.length > 0) needsMore = true;
      }

      drawFrame(animatedVpRef.current);

      if (needsMore) {
        rafRef.current = requestAnimationFrame(loop);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(loop);
  };

  useEffect(() => {
    scheduleRender();
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  });

  const findNearestPoint = (mx: number, my: number): HoveredPoint | null => {
    const vp = animatedVpRef.current ?? targetVp;
    const isPolar = config.coordMode === 'polar';
    const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
    const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
    const invX = Boolean(config.invertX);
    const invY = Boolean(config.invertY);
    const invY2 = Boolean(config.invertY2);
    const y2Vp: Viewport = { ...vp, yMin: vp.y2Min ?? 0, yMax: vp.y2Max ?? 10 };
    const { main } = plotPlan(size.width, size.height, entries, config, animatedVpRef.current ?? targetVp);

    let best: HoveredPoint | null = null;
    let bestDistSq = 18 * 18;

    const cx = main.left + main.width / 2;
    const cy = main.top + main.height / 2 + 6;
    const radius = Math.min(main.width, main.height) * 0.42;
    const rMax = vp.rMax || 1;

    for (const { curve, fit } of entries) {
      if (!curve.visible) continue;
      const excludedSet = new Set(curve.excludedIndices);
      for (let i = 0; i < fit.x.length; i++) {
        const xv = fit.x[i];
        const yv = fit.y[i];
        let sx = 0;
        let sy = 0;
        if (isPolar) {
          const r = (polarRadius(yv, config) / rMax) * radius;
          sx = cx + Math.cos(xv) * r;
          sy = cy - Math.sin(xv) * r;
        } else {
          const isRight = curve.yAxis === 'right';
          const cVp = isRight ? y2Vp : vp;
          const cLogY = isRight ? false : isLogY;
          const cInvY = isRight ? invY2 : invY;
          if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) continue;
          sx = mapXToScreen(xv, main, vp, isLogX, invX);
          sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);
        }
        const d2 = (mx - sx) ** 2 + (my - sy) ** 2;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          best = {
            curveId: curve.id,
            curveName: curve.name,
            color: curve.color,
            index: i,
            x: xv,
            y: yv,
            errY: fit.errY[i] ?? 0,
            sx,
            sy,
            excluded: excludedSet.has(i),
          };
        }
      }
    }
    return best;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (config.coordMode === 'polar') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    dragRef.current = {
      active: true,
      moved: false,
      startX: mx,
      startY: my,
      startVp: { ...(animatedVpRef.current ?? targetVp) },
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    cursorRef.current = { x: mx, y: my, inside: true };

    const isPolar = config.coordMode === 'polar';
    const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
    const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
    const invX = Boolean(config.invertX);
    const invY = Boolean(config.invertY);
    const { main } = plotPlan(size.width, size.height, entries, config, animatedVpRef.current ?? targetVp);

    if (dragRef.current?.active && !isPolar) {
      const dxPx = (mx - dragRef.current.startX) * (invX ? -1 : 1);
      const dyPx = (my - dragRef.current.startY) * (invY ? -1 : 1);
      if (Math.hypot(dxPx, dyPx) > 4) {
        dragRef.current.moved = true;
      }
      if (dragRef.current.moved) {
        const svp = dragRef.current.startVp;
        let nextXMin = svp.xMin;
        let nextXMax = svp.xMax;
        let nextYMin = svp.yMin;
        let nextYMax = svp.yMax;

        if (isLogX) {
          const l0 = Math.log10(Math.max(1e-12, svp.xMin));
          const l1 = Math.log10(Math.max(1e-11, svp.xMax));
          const shift = -(dxPx / main.width) * (l1 - l0);
          nextXMin = Math.pow(10, l0 + shift);
          nextXMax = Math.pow(10, l1 + shift);
        } else {
          const shift = -(dxPx / main.width) * (svp.xMax - svp.xMin);
          nextXMin = svp.xMin + shift;
          nextXMax = svp.xMax + shift;
        }

        if (isLogY) {
          const l0 = Math.log10(Math.max(1e-12, svp.yMin));
          const l1 = Math.log10(Math.max(1e-11, svp.yMax));
          const shift = (dyPx / main.height) * (l1 - l0);
          nextYMin = Math.pow(10, l0 + shift);
          nextYMax = Math.pow(10, l1 + shift);
        } else {
          const shift = (dyPx / main.height) * (svp.yMax - svp.yMin);
          nextYMin = svp.yMin + shift;
          nextYMax = svp.yMax + shift;
        }

        onViewportChange({
          ...svp,
          xMin: nextXMin,
          xMax: nextXMax,
          yMin: nextYMin,
          yMax: nextYMax,
        });
        scheduleRender();
        return;
      }
    }

    const hit = findNearestPoint(mx, my);
    setHovered(hit);

    if (onCursorReadout) {
      if (hit) {
        onCursorReadout(
          `${hit.curveName} #${hit.index + 1} · (${fmtSci(hit.x, 3)}, ${fmtSci(hit.y, 3)})${hit.excluded ? t('excludedTag') : ''}`
        );
      } else if (!isPolar && mx >= main.left && mx <= main.right && my >= main.top && my <= main.bottom) {
        const pt = mapScreenToData(mx, my, main, animatedVpRef.current ?? targetVp, isLogX, isLogY, invX, invY);
        onCursorReadout(`x = ${fmtSci(pt.x, 4)},   y = ${fmtSci(pt.y, 4)}`);
      } else {
        onCursorReadout(null);
      }
    }
    scheduleRender();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasDragMoved = dragRef.current?.moved ?? false;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (!wasDragMoved) {
      const rect = e.currentTarget.getBoundingClientRect();
      const hit = findNearestPoint(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        pulseRingsRef.current.push({
          sx: hit.sx,
          sy: hit.sy,
          color: hit.color,
          scale: 0,
          velocity: 6,
          alpha: 0.9,
        });
        onToggleOutlier(hit.curveId, hit.index);
        scheduleRender();
      }
    }
  };

  const handlePointerLeave = () => {
    cursorRef.current.inside = false;
    setHovered(null);
    onCursorReadout?.(null);
    scheduleRender();
  };

  const wheelHandlerRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelHandlerRef.current = (e: WheelEvent) => {
    if (config.coordMode === 'polar') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
    const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
    const invX = Boolean(config.invertX);
    const invY = Boolean(config.invertY);
    const { main } = plotPlan(size.width, size.height, entries, config, animatedVpRef.current ?? targetVp);

    let tx = Math.min(1, Math.max(0, (mx - main.left) / main.width));
    let ty = Math.min(1, Math.max(0, (main.bottom - my) / main.height));
    if (invX) tx = 1 - tx;
    if (invY) ty = 1 - ty;
    const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    const vp = targetVp;

    let nx0 = vp.xMin;
    let nx1 = vp.xMax;
    let ny0 = vp.yMin;
    let ny1 = vp.yMax;

    if (isLogX) {
      const l0 = Math.log10(Math.max(1e-12, vp.xMin));
      const l1 = Math.log10(Math.max(1e-11, vp.xMax));
      const c = l0 + tx * (l1 - l0);
      const span = (l1 - l0) * factor;
      nx0 = Math.pow(10, c - tx * span);
      nx1 = Math.pow(10, c + (1 - tx) * span);
    } else {
      const c = vp.xMin + tx * (vp.xMax - vp.xMin);
      const span = (vp.xMax - vp.xMin) * factor;
      nx0 = c - tx * span;
      nx1 = c + (1 - tx) * span;
    }

    if (isLogY) {
      const l0 = Math.log10(Math.max(1e-12, vp.yMin));
      const l1 = Math.log10(Math.max(1e-11, vp.yMax));
      const c = l0 + ty * (l1 - l0);
      const span = (l1 - l0) * factor;
      ny0 = Math.pow(10, c - ty * span);
      ny1 = Math.pow(10, c + (1 - ty) * span);
    } else {
      const c = vp.yMin + ty * (vp.yMax - vp.yMin);
      const span = (vp.yMax - vp.yMin) * factor;
      ny0 = c - ty * span;
      ny1 = c + (1 - ty) * span;
    }

    onViewportChange({ ...vp, xMin: nx0, xMax: nx1, yMin: ny0, yMax: ny1 });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const listener = (e: WheelEvent) => wheelHandlerRef.current(e);
    canvas.addEventListener('wheel', listener, { passive: false });
    return () => canvas.removeEventListener('wheel', listener);
  }, []);

  return (
    <div ref={containerRef} className="plot-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="plot-canvas"
        style={{
          width: `${size.width}px`,
          height: `${size.height}px`,
          cursor: hovered ? 'pointer' : dragRef.current?.active ? 'grabbing' : config.coordMode === 'polar' ? 'default' : 'crosshair',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={() => onViewportChange(null)}
      />
      {hovered && (
        <div
          className="point-tooltip tnum"
          style={{
            left: Math.min(size.width - 204, Math.max(12, hovered.sx + 14)),
            top: Math.max(12, hovered.sy - 58),
          }}
        >
          <div className="point-tooltip-head">
            <span className="point-dot" style={{ background: hovered.color }} />
            <span>{hovered.curveName}</span>
            <span className="point-idx">#{hovered.index + 1}</span>
          </div>
          <div className="point-tooltip-coords">
            ({fmtSci(hovered.x, 4)}, {fmtSci(hovered.y, 4)}
            {hovered.errY > 0 ? ` ± ${fmtSci(hovered.errY, 3)}` : ''})
          </div>
          <div className="point-tooltip-hint">
            {hovered.excluded ? t('tooltipRestore') : t('tooltipExclude')}
          </div>
        </div>
      )}
    </div>
  );
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPolarPlot(
  ctx: CanvasRenderingContext2D,
  main: { left: number; top: number; width: number; height: number; right: number; bottom: number },
  vp: Viewport,
  entries: ComputedEntry[],
  config: PlotConfig,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: PlotFontSizes
) {
  const cx = main.left + main.width / 2;
  const cy = main.top + main.height / 2 + 6;
  const radius = Math.min(main.width, main.height) * 0.42;
  const rMax = vp.rMax || 1;
  const rings = generateLinearTicks(0, rMax, 4).filter((t) => t.value > 0);

  ctx.save();
  ctx.fillStyle = colors.plotBg;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;

  if (config.showGrid) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    for (const ring of rings) {
      const rPx = (ring.value / rMax) * radius;
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.fillStyle = colors.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(ring.label, cx + 6, cy - rPx + 4);
    }

    const angleLabels = ['0', 'π/6', 'π/3', 'π/2', '2π/3', '5π/6', 'π', '7π/6', '4π/3', '3π/2', '5π/3', '11π/6'];
    for (let i = 0; i < 12; i++) {
      const ang = (i * Math.PI) / 6;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * radius, cy - Math.sin(ang) * radius);
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.fillStyle = colors.textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        angleLabels[i],
        cx + Math.cos(ang) * (radius + fonts.tick * 1.55),
        cy - Math.sin(ang) * (radius + fonts.tick * 1.55)
      );
    }
    ctx.restore();
  }

  for (const { curve, fit } of entries) {
    if (!curve.visible) continue;
    const excluded = new Set(curve.excludedIndices);

    const drawPolarLine = (thetas: number[], rhos: number[]) => {
      if (thetas.length < 2) return;
      ctx.save();
      ctx.strokeStyle = curve.color;
      ctx.lineWidth = curve.lineWidth;
      ctx.setLineDash(getLineDash(curve.lineStyle));
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < thetas.length; i++) {
        if (!Number.isFinite(thetas[i]) || !Number.isFinite(rhos[i])) { pen = false; continue; }
        const r = (polarRadius(rhos[i], config) / rMax) * radius;
        const px = cx + Math.cos(thetas[i]) * r;
        const py = cy - Math.sin(thetas[i]) * r;
        if (!pen) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        pen = true;
      }
      ctx.stroke();
      ctx.restore();
    };

    if (fit.fitX.length > 1) {
      drawPolarLine(fit.fitX, fit.fitY);
    } else if (curve.fitType === 'line') {
      drawPolarLine(fit.x, fit.y);
    }

    for (let i = 0; i < fit.x.length; i++) {
      const r = (polarRadius(fit.y[i], config) / rMax) * radius;
      const px = cx + Math.cos(fit.x[i]) * r;
      const py = cy - Math.sin(fit.x[i]) * r;
      if (curve.markerSize > 0) {
        drawMarker(ctx, px, py, curve.markerSize, curve.color, colors.plotBg, excluded.has(i));
      }
    }
  }
  ctx.restore();
}

function drawCartesianPlot(
  ctx: CanvasRenderingContext2D,
  main: { left: number; top: number; width: number; height: number; right: number; bottom: number },
  residual: { left: number; top: number; width: number; height: number; right: number; bottom: number } | null,
  vp: Viewport,
  entries: ComputedEntry[],
  config: PlotConfig,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: PlotFontSizes,
  isLogX: boolean,
  isLogY: boolean,
  hasRight: boolean,
  canvasWidth: number,
  logBase: number,
  cursor: { x: number; y: number; inside: boolean },
  hovered: HoveredPoint | null,
  locale: Locale = 'zh'
) {
  const invX = Boolean(config.invertX);
  const invY = Boolean(config.invertY);
  const invY2 = Boolean(config.invertY2);
  const y2Vp: Viewport = { ...vp, yMin: vp.y2Min ?? 0, yMax: vp.y2Max ?? 10 };

  ctx.fillStyle = colors.plotBg;
  ctx.fillRect(main.left, main.top, main.width, main.height);

  const xAxis = isLogX ? {ticks: [], suffix: ''} : linearAxis(vp.xMin, vp.xMax, 7);
  const xTicks = isLogX ? generateLogTicks(vp.xMin, vp.xMax, logBase) : xAxis.ticks;
  const yAxis = isLogY ? {ticks: [], suffix: ''} : linearAxis(vp.yMin, vp.yMax, 6);
  const yTicks = isLogY ? generateLogTicks(vp.yMin, vp.yMax, logBase) : yAxis.ticks;
  const y2Axis = !hasRight ? {ticks: [], suffix: ''} : linearAxis(y2Vp.yMin, y2Vp.yMax, 6);
  const y2Ticks = hasRight ? y2Axis.ticks : [];
  const xMinors = !isLogX ? generateMinorLinearTicks(xTicks, vp.xMin, vp.xMax) : [];
  const yMinors = !isLogY ? generateMinorLinearTicks(yTicks, vp.yMin, vp.yMax) : [];

  if (config.showGrid) {
    ctx.save();
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = config.exportStyle === 'report' ? 1.4 : 1;
    ctx.setLineDash(config.exportStyle === 'report' ? [] : [4, 4]);
    ctx.beginPath();
    for (const t of xTicks) {
      const sx = Math.round(mapXToScreen(t.value, main, vp, isLogX, invX)) + 0.5;
      ctx.moveTo(sx, main.top);
      ctx.lineTo(sx, main.bottom);
    }
    for (const t of yTicks) {
      const sy = Math.round(mapYToScreen(t.value, main, vp, isLogY, invY)) + 0.5;
      ctx.moveTo(main.left, sy);
      ctx.lineTo(main.right, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  if (config.boldZeroAxis) {
    ctx.strokeStyle = colors.zeroAxis;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    if (!isLogX && vp.xMin <= 0 && vp.xMax >= 0) {
      const sx = mapXToScreen(0, main, vp, false, invX);
      ctx.moveTo(sx, main.top);
      ctx.lineTo(sx, main.bottom);
    }
    if (!isLogY && vp.yMin <= 0 && vp.yMax >= 0) {
      const sy = mapYToScreen(0, main, vp, false, invY);
      ctx.moveTo(main.left, sy);
      ctx.lineTo(main.right, sy);
    }
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(main.left, main.top, main.width, main.height);
  ctx.clip();

  if (cursor.inside && cursor.x >= main.left && cursor.x <= main.right && cursor.y >= main.top && cursor.y <= main.bottom) {
    ctx.save();
    ctx.strokeStyle = colors.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cursor.x, main.top);
    ctx.lineTo(cursor.x, main.bottom);
    ctx.moveTo(main.left, cursor.y);
    ctx.lineTo(main.right, cursor.y);
    ctx.stroke();
    ctx.restore();
  }

  for (const { curve, fit } of entries) {
    if (!curve.visible) continue;
    const excluded = new Set(curve.excludedIndices);
    const isRight = curve.yAxis === 'right';
    const cVp = isRight ? y2Vp : vp;
    const cLogY = isRight ? false : isLogY;
    const cInvY = isRight ? invY2 : invY;

    const drawCurvePath = (xs: number[], ys: number[], isStep = false) => {
      if (xs.length < 2) return;
      ctx.save();
      ctx.strokeStyle = curve.color;
      ctx.lineWidth = curve.lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(getLineDash(curve.lineStyle));
      ctx.beginPath();
      let started = false;
      let prevSy = 0;
      for (let i = 0; i < xs.length; i++) {
        const xv = xs[i];
        const yv = ys[i];
        if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) {
          started = false;
          continue;
        }
        const sx = mapXToScreen(xv, main, vp, isLogX, invX);
        const sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);
        if (!started || Math.abs(sy - prevSy) > main.height * 2.2) {
          ctx.moveTo(sx, sy);
          started = true;
        } else if (isStep) {
          ctx.lineTo(sx, prevSy);
          ctx.lineTo(sx, sy);
        } else {
          ctx.lineTo(sx, sy);
        }
        prevSy = sy;
      }
      ctx.stroke();
      ctx.restore();
    };

    if (fit.fitX.length > 1) {
      drawCurvePath(fit.fitX, fit.fitY, false);
    } else if (curve.fitType === 'line' || curve.fitType === 'step') {
      drawCurvePath(fit.x, fit.y, curve.fitType === 'step');
    }

    const shape = curve.markerShape ?? 'circle';
    for (let i = 0; i < fit.x.length; i++) {
      const xv = fit.x[i];
      const yv = fit.y[i];
      if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      const sx = mapXToScreen(xv, main, vp, isLogX, invX);
      const sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);

      const err = fit.errY[i] ?? 0;
      if (err > 0) {
        const yTop = mapYToScreen(yv + err, main, cVp, cLogY, cInvY);
        const yBot = mapYToScreen(cLogY ? Math.max(1e-9, yv - err) : yv - err, main, cVp, cLogY, cInvY);
        ctx.save();
        ctx.strokeStyle = curve.color;
        ctx.globalAlpha = excluded.has(i) ? 0.25 : 0.7;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(sx, yTop);
        ctx.lineTo(sx, yBot);
        ctx.moveTo(sx - 4, yTop);
        ctx.lineTo(sx + 4, yTop);
        ctx.moveTo(sx - 4, yBot);
        ctx.lineTo(sx + 4, yBot);
        ctx.stroke();
        ctx.restore();
      }

      const isHoverHit = hovered?.curveId === curve.id && hovered.index === i;
      if (isHoverHit) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(sx, sy, curve.markerSize + 5, 0, Math.PI * 2);
        ctx.fillStyle = curve.color;
        ctx.globalAlpha = 0.16;
        ctx.fill();
        ctx.restore();
      }
      if (curve.kind !== 'formula' && curve.markerSize > 0) {
        drawMarker(ctx, sx, sy, isHoverHit ? curve.markerSize + 1.2 : curve.markerSize, curve.color, colors.plotBg, excluded.has(i), shape);
      }

      if ((curve.showXValues || curve.showYValues) && i % curve.labelInterval === 0) {
        const lbl =
          curve.showXValues && curve.showYValues
            ? `(${fmtSci(xv, 2)}, ${fmtSci(yv, 2)})`
            : curve.showXValues
              ? fmtSci(xv, 2)
              : fmtSci(yv, 2);
        ctx.save();
        ctx.font = `400 ${fonts.pointLabel}px ${getActiveTickFont()}`;
        ctx.fillStyle = curve.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, sx, sy - curve.markerSize - 6);
        ctx.restore();
      }
    }
  }

  // 参考线与特征峰标注
  const anns = config.annotations ?? [];
  for (let idx = 0; idx < anns.length; idx++) {
    const ann = anns[idx];
    const ac = ann.color || colors.textSecondary;
    const annFs = Math.round(fonts.pointLabel * 0.96);
    ctx.save();
    ctx.strokeStyle = ac;
    ctx.lineWidth = 1.25;
    ctx.globalAlpha = 0.82;
    ctx.setLineDash([5, 4]);
    if (ann.type === 'vline' && typeof ann.x === 'number' && Number.isFinite(ann.x)) {
      if (!(isLogX && ann.x <= 0)) {
        const sx = mapXToScreen(ann.x, main, vp, isLogX, invX);
        ctx.beginPath();
        ctx.moveTo(sx, main.top);
        ctx.lineTo(sx, main.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (ann.label.trim()) {
          const ly = main.top + 16 + (idx % 3) * (annFs * 1.35);
          const nearRight = sx > main.right - 90;
          drawMathNodesCanvas(ctx, parseMixedLatex(ann.label), sx + (nearRight ? -6 : 6), ly, annFs, ac, {
            align: nearRight ? 'right' : 'left',
            mathMode: false,
          });
        }
      }
    } else if (ann.type === 'hline' && typeof ann.y === 'number' && Number.isFinite(ann.y)) {
      const useR = ann.yAxis === 'right' && hasRight;
      const cVp = useR ? y2Vp : vp;
      const cLogY = useR ? false : isLogY;
      const cInvY = useR ? invY2 : invY;
      if (!(cLogY && ann.y <= 0)) {
        const sy = mapYToScreen(ann.y, main, cVp, cLogY, cInvY);
        ctx.beginPath();
        ctx.moveTo(main.left, sy);
        ctx.lineTo(main.right, sy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (ann.label.trim()) {
          drawMathNodesCanvas(ctx, parseMixedLatex(ann.label), main.right - 8, sy - annFs * 0.65, annFs, ac, {
            align: 'right',
            mathMode: false,
          });
        }
      }
    } else if (ann.type === 'point' && typeof ann.x === 'number' && typeof ann.y === 'number') {
      const useR = ann.yAxis === 'right' && hasRight;
      const cVp = useR ? y2Vp : vp;
      const cLogY = useR ? false : isLogY;
      const cInvY = useR ? invY2 : invY;
      const sx = mapXToScreen(ann.x, main, vp, isLogX, invX);
      const sy = mapYToScreen(ann.y, main, cVp, cLogY, cInvY);
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(sx, sy, 5, 0, Math.PI * 2);
      ctx.stroke();
      if (ann.label.trim()) {
        drawMathNodesCanvas(ctx, parseMixedLatex(ann.label), sx + 8, sy - 10, annFs, ac, {
          align: 'left',
          mathMode: false,
        });
      }
    }
    ctx.restore();
  }
  ctx.restore();

  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.5;
  if (config.boxFrame || hasRight) {
    ctx.strokeRect(main.left, main.top, main.width, main.height);
  } else {
    ctx.beginPath();
    ctx.moveTo(main.left, main.top);
    ctx.lineTo(main.left, main.bottom);
    ctx.lineTo(main.right, main.bottom);
    ctx.stroke();
  }

  const majorLen = Math.round(6 * fonts.scale);
  const minorLen = Math.round(3.2 * fonts.scale);

  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const v of xMinors) {
    const sx = mapXToScreen(v, main, vp, false, invX);
    ctx.moveTo(sx, main.bottom);
    ctx.lineTo(sx, main.bottom - minorLen);
    if (config.boxFrame) {
      ctx.moveTo(sx, main.top);
      ctx.lineTo(sx, main.top + minorLen);
    }
  }
  for (const v of yMinors) {
    const sy = mapYToScreen(v, main, vp, false, invY);
    ctx.moveTo(main.left, sy);
    ctx.lineTo(main.left + minorLen, sy);
    if (config.boxFrame && !hasRight) {
      ctx.moveTo(main.right, sy);
      ctx.lineTo(main.right - minorLen, sy);
    }
  }
  ctx.stroke();

  ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
  ctx.fillStyle = colors.textPrimary;
  ctx.lineWidth = 1.35;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of xTicks) {
    const sx = mapXToScreen(t.value, main, vp, isLogX, invX);
    ctx.beginPath();
    ctx.moveTo(sx, main.bottom);
    ctx.lineTo(sx, main.bottom - majorLen);
    if (config.boxFrame) {
      ctx.moveTo(sx, main.top);
      ctx.lineTo(sx, main.top + majorLen);
    }
    ctx.stroke();
    if (!residual) {
      ctx.fillText(t.label, sx, main.bottom + 7);
    }
  }

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of yTicks) {
    const sy = mapYToScreen(t.value, main, vp, isLogY, invY);
    ctx.beginPath();
    ctx.moveTo(main.left, sy);
    ctx.lineTo(main.left + majorLen, sy);
    if (config.boxFrame && !hasRight) {
      ctx.moveTo(main.right, sy);
      ctx.lineTo(main.right - majorLen, sy);
    }
    ctx.stroke();
    ctx.fillText(t.label, main.left - 9, sy);
  }

  // 右 Y 轴
  if (hasRight) {
    const rightEntries = entries.filter((e) => e.curve.visible && e.curve.yAxis === 'right');
    const rColor = rightEntries.length === 1 ? rightEntries[0].curve.color : colors.axis;
    ctx.save();
    ctx.strokeStyle = rColor;
    ctx.fillStyle = rColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(main.right, main.top);
    ctx.lineTo(main.right, main.bottom);
    ctx.stroke();

    ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1.35;
    for (const t of y2Ticks) {
      const sy = mapYToScreen(t.value, main, y2Vp, false, invY2);
      ctx.beginPath();
      ctx.moveTo(main.right, sy);
      ctx.lineTo(main.right - majorLen, sy);
      ctx.stroke();
      ctx.fillText(t.label, main.right + 9, sy);
    }
    const y2Lbl = (config.y2Label?.trim() || 'Y2') + y2Axis.suffix;
    ctx.translate(canvasWidth - Math.max(20, Math.round((canvasWidth - main.right) * 0.24)), main.top + main.height / 2);
    ctx.rotate(Math.PI / 2);
    drawMathNodesCanvas(ctx, parseMixedLatex(y2Lbl), 0, 0, fonts.axisLabel, rColor, {
      align: 'center',
      bold: true,
      mathMode: false,
    });
    ctx.restore();
  }

  // 残差子图
  if (residual) {
    ctx.fillStyle = colors.plotBg;
    ctx.fillRect(residual.left, residual.top, residual.width, residual.height);

    let maxAbsR = 0;
    for (const { curve, fit } of entries) {
      if (!curve.visible) continue;
      for (const r of fit.residuals) {
        if (Number.isFinite(r)) maxAbsR = Math.max(maxAbsR, Math.abs(r));
      }
    }
    const rLim = maxAbsR > 0 ? maxAbsR * 1.28 : 1;
    const resVp: Viewport = { ...vp, yMin: -rLim, yMax: rLim };
    const yZero = mapYToScreen(0, residual, resVp, false);
    const rPow = Math.pow(10, Math.floor(Math.log10(maxAbsR > 0 ? maxAbsR : 1)));
    const rStepBase = rPow * 0.2;
    const rTickRaw = maxAbsR > 0 ? Math.max(rStepBase, Math.round((maxAbsR * 0.85) / rStepBase) * rStepBase) : 0.5;
    const rTick = Math.min(rLim * 0.9, rTickRaw);
    const fmtResTick = (v: number) => (Math.abs(v) < 1e-12 ? '0' : Number(v.toPrecision(2)).toString());
    const resTickFs = Math.round(fonts.tick * 0.84);

    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(residual.left, yZero);
    ctx.lineTo(residual.right, yZero);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1.2;
    ctx.font = `400 ${resTickFs}px ${getActiveTickFont()}`;
    ctx.fillStyle = colors.textPrimary;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tv of [rTick, 0, -rTick]) {
      const ty = mapYToScreen(tv, residual, resVp, false);
      ctx.beginPath();
      ctx.moveTo(residual.left, ty);
      ctx.lineTo(residual.left + majorLen * 0.72, ty);
      if (config.boxFrame) {
        ctx.moveTo(residual.right, ty);
        ctx.lineTo(residual.right - majorLen * 0.72, ty);
      }
      ctx.stroke();
      ctx.fillText(fmtResTick(tv), residual.left - 9, ty);
    }
    ctx.restore();

    drawMathNodesCanvas(ctx, parseMixedLatex(locale === 'en' ? 'Residual $\\Delta y$' : '残差 $\\Delta y$'), residual.left + 8, residual.top + fonts.tick * 0.85, Math.round(fonts.tick * 0.85), colors.textSecondary, {
      align: 'left',
      mathMode: false,
    });

    ctx.save();
    ctx.beginPath();
    ctx.rect(residual.left, residual.top, residual.width, residual.height);
    ctx.clip();
    for (const { curve, fit } of entries) {
      if (!curve.visible || fit.residuals.length === 0) continue;
      const excluded = new Set(curve.excludedIndices);
      for (let i = 0; i < fit.x.length; i++) {
        if (excluded.has(i) || (isLogX && fit.x[i] <= 0)) continue;
        const sx = mapXToScreen(fit.x[i], residual, vp, isLogX, invX);
        const sy = mapYToScreen(fit.residuals[i] ?? 0, residual, resVp, false);
        ctx.strokeStyle = curve.color;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(sx, yZero);
        ctx.lineTo(sx, sy);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = curve.color;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1.45;
    if (config.boxFrame) {
      ctx.strokeRect(residual.left, residual.top, residual.width, residual.height);
    } else {
      ctx.beginPath();
      ctx.moveTo(residual.left, residual.top);
      ctx.lineTo(residual.left, residual.bottom);
      ctx.lineTo(residual.right, residual.bottom);
      ctx.stroke();
    }

    ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
    ctx.fillStyle = colors.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const t of xTicks) {
      const sx = mapXToScreen(t.value, residual, vp, isLogX, invX);
      ctx.beginPath();
      ctx.moveTo(sx, residual.bottom);
      ctx.lineTo(sx, residual.bottom - majorLen);
      ctx.stroke();
      ctx.fillText(t.label, sx, residual.bottom + 7);
    }
  }

  // 大字号 X / Y 轴名称（支持行内 $...$ LaTeX）
  const xAxisBottom = residual ? residual.bottom : main.bottom;
  if (config.xLabel.trim() || xAxis.suffix) {
    const xNodes = parseMixedLatex(config.xLabel + xAxis.suffix);
    drawMathNodesCanvas(
      ctx,
      xNodes,
      main.left + main.width / 2,
      xAxisBottom + Math.round(fonts.tick * 1.45 + fonts.axisLabel * 0.9),
      fonts.axisLabel,
      colors.textPrimary,
      { align: 'center', bold: true, mathMode: false }
    );
  }
  if (config.yLabel.trim() || yAxis.suffix) {
    const yNodes = parseMixedLatex(config.yLabel + yAxis.suffix);
    ctx.save();
    ctx.translate(Math.max(18, Math.round(main.left * 0.24)), main.top + main.height / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathNodesCanvas(ctx, yNodes, 0, 0, fonts.axisLabel, colors.textPrimary, {
      align: 'center',
      bold: true,
      mathMode: false,
    });
    ctx.restore();
  }
}

function drawMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  holeColor: string,
  excluded: boolean,
  shape: MarkerShape = 'circle'
) {
  ctx.save();
  const buildPath = () => {
    ctx.beginPath();
    if (shape === 'square') {
      const s = r * 0.9;
      ctx.rect(x - s, y - s, s * 2, s * 2);
    } else if (shape === 'triangle') {
      ctx.moveTo(x, y - r * 1.15);
      ctx.lineTo(x - r * 1.05, y + r * 0.85);
      ctx.lineTo(x + r * 1.05, y + r * 0.85);
      ctx.closePath();
    } else if (shape === 'diamond') {
      const d = r * 1.18;
      ctx.moveTo(x, y - d);
      ctx.lineTo(x + d, y);
      ctx.lineTo(x, y + d);
      ctx.lineTo(x - d, y);
      ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
  };

  if (shape === 'cross' && !excluded) {
    const c = r * 0.92;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.8, r * 0.42);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - c, y - c);
    ctx.lineTo(x + c, y + c);
    ctx.moveTo(x - c, y + c);
    ctx.lineTo(x + c, y - c);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (excluded) {
    ctx.globalAlpha = 0.48;
    ctx.fillStyle = holeColor;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    buildPath();
    ctx.fill();
    ctx.stroke();
    const d = r * 0.52;
    ctx.beginPath();
    ctx.moveTo(x - d, y - d);
    ctx.lineTo(x + d, y + d);
    ctx.moveTo(x + d, y - d);
    ctx.lineTo(x - d, y + d);
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.strokeStyle = holeColor;
    ctx.lineWidth = 1.4;
    buildPath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
