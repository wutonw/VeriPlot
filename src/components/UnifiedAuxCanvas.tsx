import React, { useEffect, useRef, useState } from 'react';
import type { ExportStyle, Field3DState, StatsState, ThemeMode } from '../types';
import { drawStatsCanvas } from '../engine/statsPlot';
import {
  drawField3DCanvas,
  pickSurfacePointAtScreen,
  resolveField3DDomain,
} from '../engine/field3dPlot';
import { fmtSci } from '../engine/math';

interface UnifiedAuxCanvasProps {
  mode: 'stats' | '3d';
  statsState: StatsState;
  field3dState: Field3DState;
  onField3DChange: (patch: Partial<Field3DState>) => void;
  onCursorReadout?: (text: string | null) => void;
  uiTheme: ThemeMode;
  exportStyle: ExportStyle;
  fontScale: number;
  fontFamily?: string;
  showGrid: boolean;
  boxFrame: boolean;
  showLegend: boolean;
  locale?: 'zh' | 'en';
}

/**
 * 统计图与三维/场图共用舞台：
 * - 3D 曲面采用原生 WebGL1 逐像素 Blinn-Phong + 硬件 Z-Buffer（无 WebGL 时自动回退 soft3d）
 * - 成熟科研软件交互：
 *   - 左键拖拽旋转视角（2D 热力图留空范围时直接拖拽平移定义域）
 *   - 右键 / 中键 / Shift+左键拖拽平移画面
 *   - 滚轮默认缩放 3D 镜头远近（0.35×..4.5×）；Alt+滚轮（或开启面板开关）扩展数学定义域
 *   - 双击一键复位视角、缩放与平移
 *   - 鼠标悬停实时显示 (x, y, z) 坐标读数
 */
export const UnifiedAuxCanvas: React.FC<UnifiedAuxCanvasProps> = ({
  mode,
  statsState,
  field3dState,
  onField3DChange,
  onCursorReadout,
  uiTheme,
  exportStyle,
  fontScale,
  fontFamily,
  showGrid,
  boxFrame,
  showLegend,
  locale = 'zh',
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 780, height: 540 });
  const [interacting, setInteracting] = useState(false);
  const wheelTimerRef = useRef<number | null>(null);
  const hoverRafRef = useRef<number | null>(null);

  const dragRef = useRef<{
    mode: 'rotate' | 'pan-screen' | 'pan-domain';
    startX: number;
    startY: number;
    startAz: number;
    startEl: number;
    startPanX: number;
    startPanY: number;
    startPanScreenX: number;
    startPanScreenY: number;
  } | null>(null);

  const isRotatable3D = mode === '3d' && field3dState.kind !== 'heatmap';
  const domainInfo = mode === '3d' ? resolveField3DDomain(field3dState) : null;
  const canPanHeatmap = mode === '3d' && field3dState.kind === 'heatmap' && Boolean(domainInfo?.isInfinite);

  useEffect(() => {
    const el = wrapRef.current;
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

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
      if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const { width, height } = size;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (mode === 'stats') {
      drawStatsCanvas(ctx, width, height, statsState, {
        uiTheme,
        exportStyle,
        fontScale,
        fontFamily,
        showGrid,
        boxFrame,
        showLegend,
        locale,
      });
    } else {
      drawField3DCanvas(ctx, width, height, field3dState, {
        uiTheme,
        exportStyle,
        fontScale,
        fontFamily,
        showGrid,
        boxFrame,
        interacting,
        pixelRatio: dpr,
        locale,
      });
    }
    ctx.restore();
  }, [mode, statsState, field3dState, uiTheme, exportStyle, fontScale, fontFamily, showGrid, boxFrame, showLegend, size, interacting, locale]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (mode !== '3d') return;
    if (isRotatable3D) {
      const isPanScreen = e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey && !domainInfo?.isInfinite);
      const isPanDomain = e.button === 0 && e.shiftKey && Boolean(domainInfo?.isInfinite);
      dragRef.current = {
        mode: isPanDomain ? 'pan-domain' : isPanScreen ? 'pan-screen' : 'rotate',
        startX: e.clientX,
        startY: e.clientY,
        startAz: field3dState.azimuth,
        startEl: field3dState.elevation,
        startPanX: field3dState.panX ?? 0,
        startPanY: field3dState.panY ?? 0,
        startPanScreenX: field3dState.panScreenX ?? 0,
        startPanScreenY: field3dState.panScreenY ?? 0,
      };
      setInteracting(true);
      onCursorReadout?.(null);
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (canPanHeatmap && (e.button === 0 || e.button === 1 || e.button === 2)) {
      dragRef.current = {
        mode: 'pan-domain',
        startX: e.clientX,
        startY: e.clientY,
        startAz: field3dState.azimuth,
        startEl: field3dState.elevation,
        startPanX: field3dState.panX ?? 0,
        startPanY: field3dState.panY ?? 0,
        startPanScreenX: field3dState.panScreenX ?? 0,
        startPanScreenY: field3dState.panScreenY ?? 0,
      };
      setInteracting(true);
      onCursorReadout?.(null);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (mode !== '3d') return;

    if (dragRef.current) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (dragRef.current.mode === 'rotate') {
        let nextAz = dragRef.current.startAz + dx * 0.45;
        if (nextAz > 180) nextAz -= 360;
        if (nextAz < -180) nextAz += 360;
        const nextEl = Math.max(-89, Math.min(89, dragRef.current.startEl + dy * 0.42));
        onField3DChange({ azimuth: nextAz, elevation: nextEl });
      } else if (dragRef.current.mode === 'pan-screen') {
        onField3DChange({
          panScreenX: Math.max(-size.width * 0.45, Math.min(size.width * 0.45, dragRef.current.startPanScreenX + dx)),
          panScreenY: Math.max(-size.height * 0.45, Math.min(size.height * 0.45, dragRef.current.startPanScreenY + dy)),
        });
      } else {
        const span = field3dState.viewSpan ?? 10;
        const scalePerPx = (span * 2) / Math.max(240, Math.min(size.width, size.height) * 0.72);
        onField3DChange({
          panX: dragRef.current.startPanX - dx * scalePerPx,
          panY: dragRef.current.startPanY + dy * scalePerPx,
        });
      }
      return;
    }

    // 悬停拾取 (x, y, z) 坐标读数
    if (onCursorReadout && field3dState.kind !== 'scatter3') {
      const rect = e.currentTarget.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = window.requestAnimationFrame(() => {
        const hit = pickSurfacePointAtScreen(field3dState, size.width, size.height, fontScale, mx, my);
        if (hit) {
          onCursorReadout(`x = ${fmtSci(hit.x, 3)},  y = ${fmtSci(hit.y, 3)},  z = ${fmtSci(hit.z, 4)}`);
        } else {
          onCursorReadout(null);
        }
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    setInteracting(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const wheelHandlerRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelHandlerRef.current = (e: WheelEvent) => {
    if (mode !== '3d') return;
    e.preventDefault();
    setInteracting(true);
    if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
    wheelTimerRef.current = window.setTimeout(() => setInteracting(false), 160);

    // 仅在 2D 热力图留空范围、或按住 Alt、或用户显式开启「滚轮扩域」时才修改数学定义域
    const shouldScaleDomain =
      Boolean(domainInfo?.isInfinite) &&
      field3dState.kind !== 'scatter3' &&
      (field3dState.kind === 'heatmap' || e.altKey || Boolean(field3dState.wheelZoomDomain));

    if (shouldScaleDomain) {
      const curSpan = field3dState.viewSpan ?? 10;
      const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      const nextSpan = Math.max(0.2, Math.min(500, curSpan * factor));
      onField3DChange({ viewSpan: nextSpan });
      return;
    }

    if (isRotatable3D) {
      const factor = e.deltaY > 0 ? 0.92 : 1.087;
      const nextZoom = Math.max(0.35, Math.min(4.5, (field3dState.zoom || 1) * factor));
      onField3DChange({ zoom: nextZoom });
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const listener = (e: WheelEvent) => wheelHandlerRef.current(e);
    canvas.addEventListener('wheel', listener, { passive: false });
    return () => canvas.removeEventListener('wheel', listener);
  }, []);

  return (
    <div ref={wrapRef} className="plot-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="plot-canvas"
        style={{
          width: `${size.width}px`,
          height: `${size.height}px`,
          cursor: isRotatable3D || canPanHeatmap ? (interacting ? 'grabbing' : 'grab') : 'default',
        }}
        onContextMenu={(e) => {
          if (mode === '3d') e.preventDefault();
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => onCursorReadout?.(null)}
        onDoubleClick={() => {
          if (mode === '3d') {
            onField3DChange({
              azimuth: -38,
              elevation: 28,
              zoom: 1,
              panScreenX: 0,
              panScreenY: 0,
              panX: 0,
              panY: 0,
            });
          }
        }}
      />
    </div>
  );
};
