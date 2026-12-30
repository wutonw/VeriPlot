import type { ExportStyle, Field3DState, ThemeMode } from '../types';
import { compileExpression } from './expr';
import { parseSeriesWithConstants, parseSingleConstant } from './math';
import { buildColormapLinearGradientSvg, sampleColormapCss, sampleColormapRgb } from './colormaps';
import { createCamera3D, type Camera3D } from './camera3d';
import { renderSurfaceWebGL } from './webgl3d';
import { rasterizeSmoothSurface, type SoftVertex } from './soft3d';
import {
  computePlotFonts,
  generateLinearTicks,
  resolvePlotColors,
} from './plotLayout';
import {
  drawMathNodesCanvas,
  getActiveSansFont,
  getActiveTickFont,
  parseMixedLatex,
  renderMathNodesSvg,
  withPlotFont,
} from './latexPlot';

export interface Field3DRenderOpts {
  uiTheme: ThemeMode;
  exportStyle: ExportStyle;
  fontScale: number;
  fontFamily?: string;
  showGrid: boolean;
  boxFrame: boolean;
  /** 是否正处于鼠标拖拽/滚轮缩放中（用于自适应降精度保 60fps 性能） */
  interacting?: boolean;
  /** 设备像素比或导出倍增比例，确保 WebGL 离屏曲面 1:1 清晰无糊感 */
  pixelRatio?: number;
  locale?: 'zh' | 'en';
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SurfaceGridData {
  n: number;
  effectiveN: number;
  isInfinite: boolean;
  xs: number[];
  ys: number[];
  zs: number[][];
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
  error: string | null;
}

/**
 * 解析当前 3D / 场图定义域：
 * 范围留空 = 无限延伸模式（默认由面板滑块或 Alt+滚轮 / 2D 热力图滚轮调整定义域半径）
 */
export function resolveField3DDomain(state: Field3DState): {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  isInfiniteX: boolean;
  isInfiniteY: boolean;
  isInfinite: boolean;
} {
  const span = Math.max(0.05, Math.min(1e5, state.viewSpan ?? 10));
  const cx = state.panX ?? 0;
  const cy = state.panY ?? 0;

  const hasXMin = state.xMin.trim() !== '';
  const hasXMax = state.xMax.trim() !== '';
  const hasYMin = state.yMin.trim() !== '';
  const hasYMax = state.yMax.trim() !== '';

  const xMin = hasXMin ? parseSingleConstant(state.xMin, cx - span) : cx - span;
  const xMax = hasXMax ? parseSingleConstant(state.xMax, cx + span) : cx + span;
  const yMin = hasYMin ? parseSingleConstant(state.yMin, cy - span) : cy - span;
  const yMax = hasYMax ? parseSingleConstant(state.yMax, cy + span) : cy + span;

  const isInfiniteX = !hasXMin || !hasXMax;
  const isInfiniteY = !hasYMin || !hasYMax;
  return { xMin, xMax, yMin, yMax, isInfiniteX, isInfiniteY, isInfinite: isInfiniteX || isInfiniteY };
}

export function computeAdaptiveGridN(
  requestedN: number,
  interacting: boolean,
  isExport = false
): number {
  const base = Math.min(180, Math.max(48, Math.round(requestedN || 112)));
  if (isExport) return Math.min(180, Math.max(base, 144));
  // WebGL VBO 缓存开启后，旋转视角无需重新采样；仅在拖拽改定义域等重算瞬间适度控到 96
  if (interacting) return Math.min(base, 96);
  return base;
}

// 轻量网格结果缓存：旋转/平移/改色图/开关等高线时零重新求值
let cachedGridKey = '';
let cachedGridResult: SurfaceGridData | null = null;

export function evaluateSurfaceGrid(
  state: Field3DState,
  interacting = false,
  isExport = false,
  locale: 'zh' | 'en' = 'zh'
): SurfaceGridData {
  const dom = resolveField3DDomain(state);
  const { xMin, xMax, yMin, yMax, isInfinite } = dom;
  const n = computeAdaptiveGridN(state.gridN || 112, interacting, isExport);
  const key = `${state.exprZ}|${xMin}|${xMax}|${yMin}|${yMax}|${n}|${locale}`;
  if (key === cachedGridKey && cachedGridResult) {
    return cachedGridResult;
  }

  const empty: SurfaceGridData = {
    n: 0,
    effectiveN: 0,
    isInfinite,
    xs: [],
    ys: [],
    zs: [],
    xMin,
    xMax,
    yMin,
    yMax,
    zMin: 0,
    zMax: 1,
    error: null,
  };
  if (xMin >= xMax || yMin >= yMax) {
    return {
      ...empty,
      error: locale === 'en' ? 'Invalid X/Y range: min must be less than max' : 'X 或 Y 范围无效：最小值必须小于最大值',
    };
  }
  const compiled = compileExpression(state.exprZ);
  if (compiled.error || !compiled.fn) {
    return {
      ...empty,
      error: compiled.error ?? (locale === 'en' ? 'Enter a z = f(x, y) expression' : '请输入 z = f(x, y) 表达式'),
    };
  }
  const fn = compiled.fn;
  const xs = Array.from({ length: n }, (_, i) => xMin + ((xMax - xMin) * i) / (n - 1));
  const ys = Array.from({ length: n }, (_, j) => yMin + ((yMax - yMin) * j) / (n - 1));
  const zs: number[][] = [];
  let zMin = Infinity;
  let zMax = -Infinity;

  for (let j = 0; j < n; j++) {
    const row: number[] = [];
    const yv = ys[j];
    for (let i = 0; i < n; i++) {
      const val = fn({ x: xs[i], y: yv });
      const clamped = Number.isFinite(val) ? Math.max(-1e6, Math.min(1e6, val)) : NaN;
      row.push(clamped);
      if (Number.isFinite(clamped)) {
        if (clamped < zMin) zMin = clamped;
        if (clamped > zMax) zMax = clamped;
      }
    }
    zs.push(row);
  }
  if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) {
    return {
      ...empty,
      error: locale === 'en' ? 'No finite real values in this domain' : '该定义域内函数无有效实数值',
    };
  }
  if (zMax - zMin < 1e-9) {
    zMin -= 0.5;
    zMax += 0.5;
  }
  const result: SurfaceGridData = {
    n,
    effectiveN: n,
    isInfinite,
    xs,
    ys,
    zs,
    xMin,
    xMax,
    yMin,
    yMax,
    zMin,
    zMax,
    error: null,
  };
  cachedGridKey = key;
  cachedGridResult = result;
  return result;
}

interface ContourLevelData {
  iso: number;
  t: number;
  segs: Array<[number, number, number, number]>;
}

function extractContoursWithLevel(grid: SurfaceGridData, levels: number): ContourLevelData[] {
  const { n, xs, ys, zs, zMin, zMax } = grid;
  const result: ContourLevelData[] = [];
  const count = Math.min(24, Math.max(3, levels));

  // 底面/平面等高线无需在 180×180 全分辨率上跑 Marching Squares，步长抽样提速 4~9×
  const stride = n > 110 ? 2 : 1;
  const zSpan = zMax - zMin || 1;

  for (let lv = 1; lv < count; lv++) {
    const t = lv / count;
    const iso = zMin + zSpan * t;
    const segs: Array<[number, number, number, number]> = [];
    for (let j = 0; j < n - stride; j += stride) {
      const jn = Math.min(n - 1, j + stride);
      for (let i = 0; i < n - stride; i += stride) {
        const i_n = Math.min(n - 1, i + stride);
        const z00 = zs[j][i];
        const z10 = zs[j][i_n];
        const z11 = zs[jn][i_n];
        const z01 = zs[jn][i];
        if (!Number.isFinite(z00) || !Number.isFinite(z10) || !Number.isFinite(z11) || !Number.isFinite(z01)) continue;

        const pts: Array<[number, number]> = [];
        const interp = (a: number, b: number, va: number, vb: number) => {
          const d = vb - va;
          const k = Math.abs(d) < 1e-12 ? 0.5 : (iso - va) / d;
          return a + k * (b - a);
        };
        if ((z00 < iso) !== (z10 < iso)) pts.push([interp(xs[i], xs[i_n], z00, z10), ys[j]]);
        if ((z10 < iso) !== (z11 < iso)) pts.push([xs[i_n], interp(ys[j], ys[jn], z10, z11)]);
        if ((z11 < iso) !== (z01 < iso)) pts.push([interp(xs[i_n], xs[i], z11, z01), ys[jn]]);
        if ((z01 < iso) !== (z00 < iso)) pts.push([xs[i], interp(ys[jn], ys[j], z01, z00)]);

        if (pts.length === 2) {
          segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
        } else if (pts.length === 4) {
          segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
          segs.push([pts[2][0], pts[2][1], pts[3][0], pts[3][1]]);
        }
      }
    }
    result.push({ iso, t, segs });
  }
  return result;
}

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fmtCompact3DTick(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 1000 || Math.abs(v) < 1e-3) {
    return v.toExponential(1).replace(/\.0e/, 'e');
  }
  return Number(v.toPrecision(3)).toString();
}

function resolveSceneGeometry(state: Field3DState, width: number, height: number, fontScale: number) {
  const fonts = computePlotFonts(width, height, fontScale);
  const fullBleed = Boolean(state.fullBleed) && state.kind === 'surface';
  const cbSpace = Math.round(98 * fonts.scale);
  const cx = fullBleed ? width / 2 : (width - cbSpace) / 2 + 34;
  const cy = height / 2 + 10;
  const worldHalf = fullBleed ? 1.55 : 1.0;
  const zHalf = fullBleed ? 0.72 : 0.66;
  const cam = createCamera3D({
    width,
    height,
    cx,
    cy,
    azimuthDeg: state.azimuth,
    elevationDeg: state.elevation,
    zoom: state.zoom || 1,
    panScreenX: state.panScreenX ?? 0,
    panScreenY: state.panScreenY ?? 0,
    fullBleed,
  });
  return { fonts, fullBleed, cbSpace, worldHalf, zHalf, cam };
}

/** 鼠标悬停拾取 3D 曲面或 2D 热力图坐标 (x, y, z) — 类似 MATLAB Data Tip / Plotly Hover */
export function pickSurfacePointAtScreen(
  state: Field3DState,
  width: number,
  height: number,
  fontScale: number,
  mouseX: number,
  mouseY: number
): { x: number; y: number; z: number } | null {
  if (state.kind === 'scatter3') return null;
  const grid = evaluateSurfaceGrid(state, false, false);
  if (grid.error || grid.n < 2) return null;

  if (state.kind === 'heatmap') {
    const fonts = computePlotFonts(width, height, fontScale);
    const fullBleed = Boolean(state.fullBleed);
    const s = fonts.scale;
    const padLeft = fullBleed ? 0 : Math.round(108 * s);
    const padRight = fullBleed ? 0 : Math.round(112 * s);
    const padTop = fullBleed ? 0 : Math.round(70 * s);
    const padBottom = fullBleed ? 0 : Math.round(86 * s);
    const plotW = Math.max(120, width - padLeft - padRight);
    const plotH = Math.max(120, height - padTop - padBottom);
    const u = (mouseX - padLeft) / plotW;
    const v = 1 - (mouseY - padTop) / plotH;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const i = Math.min(grid.n - 1, Math.max(0, Math.round(u * (grid.n - 1))));
    const j = Math.min(grid.n - 1, Math.max(0, Math.round(v * (grid.n - 1))));
    const z = grid.zs[j][i];
    if (!Number.isFinite(z)) return null;
    return { x: grid.xs[i], y: grid.ys[j], z };
  }

  const { worldHalf, zHalf, cam } = resolveSceneGeometry(state, width, height, fontScale);
  const { n, xs, ys, zs, zMin, zMax } = grid;
  const zSpan = zMax - zMin || 1;
  const step = Math.max(1, Math.floor(n / 28));
  let bestDist2 = 22 * 22;
  let bestDepth = Infinity;
  let hit: { x: number; y: number; z: number } | null = null;

  for (let j = 0; j < n; j += step) {
    const ny = -worldHalf + (2 * worldHalf * j) / (n - 1);
    for (let i = 0; i < n; i += step) {
      const zv = zs[j][i];
      if (!Number.isFinite(zv)) continue;
      const nx = -worldHalf + (2 * worldHalf * i) / (n - 1);
      const nz = -zHalf + ((zv - zMin) / zSpan) * (2 * zHalf);
      const p = cam.project(nx, ny, nz);
      if (p.clipW <= 0) continue;
      const dx = p.sx - mouseX;
      const dy = p.sy - mouseY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2 || (Math.abs(d2 - bestDist2) < 9 && p.depth < bestDepth)) {
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestDepth = p.depth;
          hit = { x: xs[i], y: ys[j], z: zv };
        }
      }
    }
  }
  return hit;
}

// Fade into the margin instead of hiding the surface under an opaque badge.
function colorbarBackdrop(ctx: CanvasRenderingContext2D, width:number, height:number, space:number, bg:string) {
  const gradient = ctx.createLinearGradient(width-space-36, 0, width-space+12, 0);
  gradient.addColorStop(0, bg + '00');
  gradient.addColorStop(1, bg);
  ctx.save();
  ctx.globalAlpha = 0.84;
  ctx.fillStyle = gradient;
  ctx.fillRect(width-space-36, 0, space+36, height);
  ctx.restore();
}

function colorbarBackdropSvg(width:number, height:number, space:number, bg:string) {
  return '<defs><linearGradient id="cbFade"><stop stop-color="'+bg+'" stop-opacity="0"/><stop offset="'+
    (48/(space+36))+'" stop-color="'+bg+'"/></linearGradient></defs><rect x="'+(width-space-36)+
    '" width="'+(space+36)+'" height="'+height+'" fill="url(#cbFade)" opacity="0.84"/>';
}

function drawColorbarCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  zMin: number,
  zMax: number,
  colormap: Field3DState['colormap'],
  customStops: [string, string, string] | undefined,
  zLabel: string,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>
) {
  const steps = 96;
  const stepH = h / steps;
  for (let i = 0; i < steps; i++) {
    const t = 1 - i / (steps - 1);
    ctx.fillStyle = sampleColormapCss(colormap, t, 1, customStops);
    ctx.fillRect(x, y + i * stepH, w, stepH + 0.7);
  }
  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(x, y, w, h);

  const ticks = generateLinearTicks(zMin, zMax, 5);
  ctx.font = `400 ${Math.round(fonts.tick * 0.9)}px ${getActiveTickFont()}`;
  ctx.fillStyle = colors.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const t of ticks) {
    const ty = y + (1 - (t.value - zMin) / (zMax - zMin || 1)) * h;
    ctx.beginPath();
    ctx.moveTo(x + w, ty);
    ctx.lineTo(x + w + 4, ty);
    ctx.stroke();
    ctx.fillText(t.label, x + w + 7, ty);
  }
  if (zLabel.trim()) {
    drawMathNodesCanvas(
      ctx,
      parseMixedLatex(zLabel),
      x + w / 2,
      y - Math.round(fonts.tick * 0.95),
      Math.round(fonts.tick * 0.92),
      colors.textPrimary,
      { align: 'center', bold: true, mathMode: false }
    );
  }
}

function buildColorbarSvg(
  x: number,
  y: number,
  w: number,
  h: number,
  zMin: number,
  zMax: number,
  zLabel: string,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>
): string[] {
  const out: string[] = [];
  out.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h.toFixed(1)}" fill="url(#cmapGrad)" stroke="${colors.axis}" stroke-width="1.2"/>`);
  const ticks = generateLinearTicks(zMin, zMax, 5);
  const tf = Math.round(fonts.tick * 0.9);
  for (const t of ticks) {
    const ty = y + (1 - (t.value - zMin) / (zMax - zMin || 1)) * h;
    out.push(`<line x1="${(x + w).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(x + w + 4).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${colors.axis}" stroke-width="1.1"/>`);
    out.push(`<text x="${(x + w + 8).toFixed(1)}" y="${(ty + tf * 0.34).toFixed(1)}" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${tf}">${escXml(t.label)}</text>`);
  }
  if (zLabel.trim()) {
    out.push(
      renderMathNodesSvg(parseMixedLatex(zLabel), x + w / 2, y - Math.round(fonts.tick * 0.95), Math.round(fonts.tick * 0.92), colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      })
    );
  }
  return out;
}

interface BoxWallDef {
  id: string;
  normal: [number, number, number];
  center: [number, number, number];
  corners: [Vec3, Vec3, Vec3, Vec3];
  axisType: 'xy' | 'xz' | 'yz';
}

function getBoxWalls(zHalf: number): BoxWallDef[] {
  return [
    {
      id: 'z-min',
      normal: [0, 0, 1],
      center: [0, 0, -zHalf],
      corners: [{ x: -1, y: -1, z: -zHalf }, { x: 1, y: -1, z: -zHalf }, { x: 1, y: 1, z: -zHalf }, { x: -1, y: 1, z: -zHalf }],
      axisType: 'xy',
    },
    {
      id: 'z-max',
      normal: [0, 0, -1],
      center: [0, 0, zHalf],
      corners: [{ x: -1, y: -1, z: zHalf }, { x: 1, y: -1, z: zHalf }, { x: 1, y: 1, z: zHalf }, { x: -1, y: 1, z: zHalf }],
      axisType: 'xy',
    },
    {
      id: 'x-min',
      normal: [1, 0, 0],
      center: [-1, 0, 0],
      corners: [{ x: -1, y: -1, z: -zHalf }, { x: -1, y: 1, z: -zHalf }, { x: -1, y: 1, z: zHalf }, { x: -1, y: -1, z: zHalf }],
      axisType: 'yz',
    },
    {
      id: 'x-max',
      normal: [-1, 0, 0],
      center: [1, 0, 0],
      corners: [{ x: 1, y: -1, z: -zHalf }, { x: 1, y: 1, z: -zHalf }, { x: 1, y: 1, z: zHalf }, { x: 1, y: -1, z: zHalf }],
      axisType: 'yz',
    },
    {
      id: 'y-min',
      normal: [0, 1, 0],
      center: [0, -1, 0],
      corners: [{ x: -1, y: -1, z: -zHalf }, { x: 1, y: -1, z: -zHalf }, { x: 1, y: -1, z: zHalf }, { x: -1, y: -1, z: zHalf }],
      axisType: 'xz',
    },
    {
      id: 'y-max',
      normal: [0, -1, 0],
      center: [0, 1, 0],
      corners: [{ x: -1, y: 1, z: -zHalf }, { x: 1, y: 1, z: -zHalf }, { x: 1, y: 1, z: zHalf }, { x: -1, y: 1, z: zHalf }],
      axisType: 'xz',
    },
  ];
}

function getVisibleBackWalls(cam: Camera3D, zHalf: number): BoxWallDef[] {
  // 对朝内法线的面，cam.isBackFace(normal, center) === false 表示该面内表面正对观察者（即背面墙）
  return getBoxWalls(zHalf).filter((w) => !cam.isBackFace(w.normal, w.center));
}

function pickFrontAxisAnchors(cam: Camera3D, zHalf: number) {
  const frontYSign = cam.project(0, -1, -zHalf).depth < cam.project(0, 1, -zHalf).depth ? -1 : 1;
  const frontXSign = cam.project(-1, 0, -zHalf).depth < cam.project(1, 0, -zHalf).depth ? -1 : 1;

  const verticalCorners: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  let bestZCorner = verticalCorners[0];
  let minSx = Infinity;
  for (const [cx, cy] of verticalCorners) {
    const p = cam.project(cx, cy, 0);
    if (p.sx < minSx) {
      minSx = p.sx;
      bestZCorner = [cx, cy];
    }
  }
  return { frontXSign, frontYSign, zCorner: bestZCorner };
}

/** 绘制 3 个背面墙与墙面刻度网格（必须在 WebGL 曲面之前绘制） */
function draw3DBackWallsCanvas(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  zHalf: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
  colors: ReturnType<typeof resolvePlotColors>,
  showGrid: boolean,
  isReportGray: boolean
) {
  const walls = getVisibleBackWalls(cam, zHalf);
  const xTicks = generateLinearTicks(xMin, xMax, 5);
  const yTicks = generateLinearTicks(yMin, yMax, 5);
  const zTicks = generateLinearTicks(zMin, zMax, 5);
  const normX = (v: number) => -1 + ((v - xMin) / (xMax - xMin || 1)) * 2;
  const normY = (v: number) => -1 + ((v - yMin) / (yMax - yMin || 1)) * 2;
  const normZ = (v: number) => -zHalf + ((v - zMin) / (zMax - zMin || 1)) * (2 * zHalf);

  const wallFill = isReportGray ? '#eaeaf2' : colors.plotBg === '#ffffff' ? '#f7f8fa' : colors.plotBg;
  const gridStroke = isReportGray
    ? 'rgba(255, 255, 255, 0.92)'
    : colors.grid === '#ffffff'
      ? 'rgba(130, 130, 145, 0.28)'
      : colors.grid;

  for (const w of walls) {
    const pts = w.corners.map((c) => cam.project(c.x, c.y, c.z));
    ctx.save();
    ctx.fillStyle = wallFill;
    ctx.globalAlpha = isReportGray ? 0.92 : w.id === 'z-min' ? 0.95 : 0.72;
    ctx.beginPath();
    ctx.moveTo(pts[0].sx, pts[0].sy);
    ctx.lineTo(pts[1].sx, pts[1].sy);
    ctx.lineTo(pts[2].sx, pts[2].sy);
    ctx.lineTo(pts[3].sx, pts[3].sy);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    if (showGrid) {
      ctx.save();
      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = isReportGray ? 1.25 : 0.9;
      if (!isReportGray) ctx.setLineDash([3, 3]);
      ctx.beginPath();
      if (w.axisType === 'xy') {
        const z = w.center[2];
        for (const t of xTicks) {
          const nx = normX(t.value);
          if (Math.abs(nx) > 0.999) continue;
          const a = cam.project(nx, -1, z);
          const b = cam.project(nx, 1, z);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
        for (const t of yTicks) {
          const ny = normY(t.value);
          if (Math.abs(ny) > 0.999) continue;
          const a = cam.project(-1, ny, z);
          const b = cam.project(1, ny, z);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
      } else if (w.axisType === 'xz') {
        const y = w.center[1];
        for (const t of xTicks) {
          const nx = normX(t.value);
          if (Math.abs(nx) > 0.999) continue;
          const a = cam.project(nx, y, -zHalf);
          const b = cam.project(nx, y, zHalf);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
        for (const t of zTicks) {
          const nz = normZ(t.value);
          if (Math.abs(nz) > zHalf - 1e-3) continue;
          const a = cam.project(-1, y, nz);
          const b = cam.project(1, y, nz);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
      } else {
        const x = w.center[0];
        for (const t of yTicks) {
          const ny = normY(t.value);
          if (Math.abs(ny) > 0.999) continue;
          const a = cam.project(x, ny, -zHalf);
          const b = cam.project(x, ny, zHalf);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
        for (const t of zTicks) {
          const nz = normZ(t.value);
          if (Math.abs(nz) > zHalf - 1e-3) continue;
          const a = cam.project(x, -1, nz);
          const b = cam.project(x, 1, nz);
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // 背面墙细轮廓边
    ctx.save();
    ctx.strokeStyle = isReportGray ? 'rgba(255,255,255,0.9)' : colors.axis;
    ctx.globalAlpha = isReportGray ? 0.7 : 0.32;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pts[0].sx, pts[0].sy);
    ctx.lineTo(pts[1].sx, pts[1].sy);
    ctx.lineTo(pts[2].sx, pts[2].sy);
    ctx.lineTo(pts[3].sx, pts[3].sy);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
}

/** MATLAB surfc 风格：将等高线投影到三维坐标盒底面 z = -zHalf */
function drawFloorContoursCanvas(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  grid: SurfaceGridData,
  zHalf: number,
  state: Field3DState
) {
  const levels = extractContoursWithLevel(grid, state.contourLevels || 10);
  const { xMin, xMax, yMin, yMax } = grid;
  const xSpan = xMax - xMin || 1;
  const ySpan = yMax - yMin || 1;
  const floorZ = -zHalf + 0.002;

  ctx.save();
  ctx.lineWidth = 1.05;
  ctx.globalAlpha = 0.78;
  for (const lv of levels) {
    if (!lv.segs.length) continue;
    ctx.strokeStyle = sampleColormapCss(state.colormap, lv.t, 0.9, state.customColormap);
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of lv.segs) {
      const a = cam.project(-1 + ((x0 - xMin) / xSpan) * 2, -1 + ((y0 - yMin) / ySpan) * 2, floorZ);
      const b = cam.project(-1 + ((x1 - xMin) / xSpan) * 2, -1 + ((y1 - yMin) / ySpan) * 2, floorZ);
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** 绘制前景三条坐标轴、多刻度线、刻度数字与 LaTeX 轴标 */
function draw3DAxesLabelsCanvas(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  zHalf: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
  state: Field3DState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>
) {
  const { frontXSign, frontYSign, zCorner } = pickFrontAxisAnchors(cam, zHalf);
  const normX = (v: number) => -1 + ((v - xMin) / (xMax - xMin || 1)) * 2;
  const normY = (v: number) => -1 + ((v - yMin) / (yMax - yMin || 1)) * 2;
  const normZ = (v: number) => -zHalf + ((v - zMin) / (zMax - zMin || 1)) * (2 * zHalf);

  const xTicks = generateLinearTicks(xMin, xMax, 5);
  const yTicks = generateLinearTicks(yMin, yMax, 5);
  const zTicks = generateLinearTicks(zMin, zMax, 5);

  // 加强三条主前景轴线
  ctx.save();
  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.35;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  const xA = cam.project(-1, frontYSign, -zHalf);
  const xB = cam.project(1, frontYSign, -zHalf);
  ctx.moveTo(xA.sx, xA.sy);
  ctx.lineTo(xB.sx, xB.sy);

  const yA = cam.project(frontXSign, -1, -zHalf);
  const yB = cam.project(frontXSign, 1, -zHalf);
  ctx.moveTo(yA.sx, yA.sy);
  ctx.lineTo(yB.sx, yB.sy);

  const zA = cam.project(zCorner[0], zCorner[1], -zHalf);
  const zB = cam.project(zCorner[0], zCorner[1], zHalf);
  ctx.moveTo(zA.sx, zA.sy);
  ctx.lineTo(zB.sx, zB.sy);
  ctx.stroke();

  // 短刻度线
  const tickFont = Math.round(fonts.tick * 0.82);
  ctx.font = `400 ${tickFont}px ${getActiveTickFont()}`;
  ctx.fillStyle = colors.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 若接近正俯视，隐藏 Z 刻度防重叠
  const showZAxis = Math.abs(state.elevation) < 76;

  // X 轴多刻度
  ctx.beginPath();
  for (const t of xTicks) {
    const nx = normX(t.value);
    const p0 = cam.project(nx, frontYSign, -zHalf);
    const p1 = cam.project(nx, frontYSign * 1.045, -zHalf);
    ctx.moveTo(p0.sx, p0.sy);
    ctx.lineTo(p1.sx, p1.sy);
  }
  ctx.stroke();
  for (const t of xTicks) {
    const nx = normX(t.value);
    const lp = cam.project(nx, frontYSign * 1.15, -zHalf - (showZAxis ? 0.03 : 0));
    ctx.fillText(fmtCompact3DTick(t.value), lp.sx, lp.sy);
  }

  // Y 轴多刻度
  ctx.beginPath();
  for (const t of yTicks) {
    const ny = normY(t.value);
    const p0 = cam.project(frontXSign, ny, -zHalf);
    const p1 = cam.project(frontXSign * 1.045, ny, -zHalf);
    ctx.moveTo(p0.sx, p0.sy);
    ctx.lineTo(p1.sx, p1.sy);
  }
  ctx.stroke();
  for (const t of yTicks) {
    const ny = normY(t.value);
    const lp = cam.project(frontXSign * 1.15, ny, -zHalf - (showZAxis ? 0.03 : 0));
    ctx.fillText(fmtCompact3DTick(t.value), lp.sx, lp.sy);
  }

  // Z 轴多刻度
  if (showZAxis) {
    ctx.beginPath();
    for (const t of zTicks) {
      const nz = normZ(t.value);
      const p0 = cam.project(zCorner[0], zCorner[1], nz);
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p0.sx - 5, p0.sy);
    }
    ctx.stroke();
    ctx.textAlign = 'right';
    for (const t of zTicks) {
      const nz = normZ(t.value);
      const lp = cam.project(zCorner[0], zCorner[1], nz);
      ctx.fillText(fmtCompact3DTick(t.value), lp.sx - 9, lp.sy);
    }
  }
  ctx.restore();

  // LaTeX 轴标题
  const lblFs = Math.round(fonts.axisLabel * 0.8);
  if (state.xLabel.trim()) {
    const pos = cam.project(0, frontYSign * 1.38, -zHalf - 0.04);
    drawMathNodesCanvas(ctx, parseMixedLatex(state.xLabel), pos.sx, pos.sy, lblFs, colors.textPrimary, { align: 'center', bold: true, mathMode: false });
  }
  if (state.yLabel.trim()) {
    const pos = cam.project(frontXSign * 1.38, 0, -zHalf - 0.04);
    drawMathNodesCanvas(ctx, parseMixedLatex(state.yLabel), pos.sx, pos.sy, lblFs, colors.textPrimary, { align: 'center', bold: true, mathMode: false });
  }
  if (showZAxis && state.zLabel.trim()) {
    const pos = cam.project(zCorner[0], zCorner[1], 0);
    const zTextX = Math.max(18, pos.sx - 52 * fonts.scale);
    ctx.save();
    ctx.translate(zTextX, pos.sy);
    ctx.rotate(-Math.PI / 2);
    drawMathNodesCanvas(ctx, parseMixedLatex(state.zLabel), 0, 0, lblFs, colors.textPrimary, { align: 'center', bold: true, mathMode: false });
    ctx.restore();
  }
}

function draw3DOriginAxesCanvas(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  worldHalf: number,
  zHalf: number,
  _state: Field3DState,
  colors: ReturnType<typeof resolvePlotColors>,
  _fonts: ReturnType<typeof computePlotFonts>,
  showGrid: boolean
) {
  const floorZ = -zHalf;
  if (showGrid) {
    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.globalAlpha = 0.08;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const divs = 6;
    for (let k = -divs; k <= divs; k += 2) {
      const t = (k / divs) * worldHalf;
      const a = cam.project(t, -worldHalf, floorZ);
      const b = cam.project(t, worldHalf, floorZ);
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      const c = cam.project(-worldHalf, t, floorZ);
      const d = cam.project(worldHalf, t, floorZ);
      ctx.moveTo(c.sx, c.sy);
      ctx.lineTo(d.sx, d.sy);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function computeVertexShades(zs: number[][], n: number, zSpan: number): number[][] {
  const shades: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(1));
  const invSpan = 1 / (zSpan || 1);
  for (let j = 0; j < n; j++) {
    const jm = Math.max(0, j - 1);
    const jp = Math.min(n - 1, j + 1);
    for (let i = 0; i < n; i++) {
      const im = Math.max(0, i - 1);
      const ip = Math.min(n - 1, i + 1);
      const zl = zs[j][im];
      const zr = zs[j][ip];
      const zd = zs[jm][i];
      const zu = zs[jp][i];
      if (!Number.isFinite(zl) || !Number.isFinite(zr) || !Number.isFinite(zd) || !Number.isFinite(zu)) continue;
      const gx = (zr - zl) * invSpan * (n * 0.24);
      const gy = (zu - zd) * invSpan * (n * 0.24);
      const len = Math.sqrt(gx * gx + gy * gy + 1);
      const ndotl = (-0.42 * gx - 0.28 * gy + 0.86) / len;
      shades[j][i] = 0.82 + 0.24 * Math.max(0, ndotl);
    }
  }
  return shades;
}

/** 渲染曲面到 WebGL（首选，1:1 DPR MSAA 逐像素 Blinn-Phong），若不可用则回退至 soft3d CPU 光栅化 */
function renderSurfaceOverlay(
  grid: SurfaceGridData,
  state: Field3DState,
  cam: Camera3D,
  worldHalf: number,
  zHalf: number,
  width: number,
  height: number,
  dpr: number
): { canvas: HTMLCanvasElement; isWebGL: boolean } | null {
  const { n, zs, xMin, xMax, yMin, yMax, zMin, zMax } = grid;
  const meshKey = `${state.exprZ}|${xMin}|${xMax}|${yMin}|${yMax}|${n}|${worldHalf}|${zHalf}`;
  const glCanvas = renderSurfaceWebGL({
    renderW: Math.round(width * dpr),
    renderH: Math.round(height * dpr),
    meshKey,
    n,
    zs,
    zMin,
    zMax,
    worldHalf,
    zHalf,
    colormap: state.colormap,
    customColormap: state.customColormap,
    camera: cam,
    showWireframe: Boolean(state.showWireframe),
    showSurfaceContours: Boolean(state.showSurfaceContours),
    contourLevels: state.contourLevels || 10,
    shading: state.shading ?? 'smooth',
  });
  if (glCanvas) return { canvas: glCanvas, isWebGL: true };

  // CPU 回退路径（极端环境无 WebGL 时兜底）
  const zSpan = zMax - zMin || 1;
  const normZ = (z: number) => -zHalf + ((z - zMin) / zSpan) * (2 * zHalf);
  const vShades = computeVertexShades(zs, n, zSpan);
  const softVerts: SoftVertex[][] = Array.from({ length: n }, (_, j) => {
    const ny = -worldHalf + (2 * worldHalf * j) / (n - 1);
    return Array.from({ length: n }, (_, i) => {
      const nx = -worldHalf + (2 * worldHalf * i) / (n - 1);
      const zv = zs[j][i];
      if (!Number.isFinite(zv)) {
        return { sx: 0, sy: 0, elevation: 0, depth: 1e9, r: 0, g: 0, b: 0, valid: false };
      }
      const p = cam.project(nx, ny, normZ(zv));
      const t = (zv - zMin) / zSpan;
      const [br, bg, bb] = sampleColormapRgb(state.colormap, t, state.customColormap);
      const sh = vShades[j][i];
      const spec = sh > 0.96 ? (sh - 0.96) * 140 : 0;
      return {
        sx: p.sx,
        sy: p.sy,
        depth: p.depth,
        elevation: zv,
        r: Math.min(255, br * sh + spec),
        g: Math.min(255, bg * sh + spec),
        b: Math.min(255, bb * sh + spec),
        valid: true,
      };
    });
  });
  const raster = rasterizeSmoothSurface(softVerts, n, width, height, Math.min(2, dpr));
  return raster ? { canvas: raster.canvas, isWebGL: false } : null;
}

export function drawField3DCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: Field3DState,
  opts: Field3DRenderOpts
) {
  return withPlotFont(opts.fontFamily, () => {
  const colors = resolvePlotColors(opts.uiTheme, opts.exportStyle);
  const fonts = computePlotFonts(width, height, opts.fontScale);

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, width, height);

  if (state.kind === 'heatmap') {
    drawHeatmapCanvas(ctx, width, height, state, colors, fonts, opts);
  } else if (state.kind === 'scatter3') {
    drawScatter3Canvas(ctx, width, height, state, colors, fonts, opts);
  } else {
    drawSurface3DCanvas(ctx, width, height, state, colors, fonts, opts);
  }

  // 标题绘制在最顶层，确保全屏铺展模式下依然清晰可读且不裁顶
  if (state.title.trim()) {
    if (state.fullBleed && state.kind !== 'scatter3') {
      ctx.save();
      ctx.fillStyle = colors.badgeBg;
      const bw = Math.min(width - 40, state.title.length * fonts.title * 0.72 + 48);
      const bh = Math.round(fonts.title * 1.65);
      const topY = Math.round(16 * fonts.scale);
      roundRectPath(ctx, (width - bw) / 2, topY, bw, bh, 8);
      ctx.fill();
      ctx.restore();
      drawMathNodesCanvas(
        ctx,
        parseMixedLatex(state.title),
        width / 2,
        Math.round(topY + bh * 0.54),
        fonts.title,
        colors.textPrimary,
        { align: 'center', bold: true, mathMode: false }
      );
    } else {
      drawMathNodesCanvas(
        ctx,
        parseMixedLatex(state.title),
        width / 2,
        Math.round(38 * fonts.scale),
        fonts.title,
        colors.textPrimary,
        { align: 'center', bold: true, mathMode: false }
      );
    }
  }
  });
}

function drawSurface3DCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: Field3DState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>,
  opts: Field3DRenderOpts
) {
  const grid = evaluateSurfaceGrid(state, Boolean(opts.interacting), false, opts.locale ?? 'zh');
  if (grid.error || grid.n < 2) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 15px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(grid.error ?? (opts.locale === 'en' ? 'Cannot evaluate 3D surface' : '无法计算三维曲面'), width / 2, height / 2);
    return;
  }

  const { fullBleed, cbSpace, worldHalf, zHalf, cam } = resolveSceneGeometry(state, width, height, opts.fontScale);
  const isReportGray = opts.exportStyle === 'report';
  const dpr = Math.max(1, Math.min(3, opts.pixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)));

  // 1. 背面坐标墙 + 网格 / 底面等高线投影（surfc）
  if (fullBleed) {
    draw3DOriginAxesCanvas(ctx, cam, worldHalf, zHalf, state, colors, fonts, opts.showGrid);
  } else {
    draw3DBackWallsCanvas(ctx, cam, zHalf, grid.xMin, grid.xMax, grid.yMin, grid.yMax, grid.zMin, grid.zMax, colors, opts.showGrid, isReportGray);
    if (state.showFloorContours !== false && state.elevation > -20) {
      drawFloorContoursCanvas(ctx, cam, grid, zHalf, state);
    }
  }

  // 2. WebGL 1:1 DPR 逐像素 Blinn-Phong 曲面合成（失败自动回退 soft3d）
  const overlay = renderSurfaceOverlay(grid, state, cam, worldHalf, zHalf, width, height, dpr);
  if (overlay) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(overlay.canvas, 0, 0, width, height);
    ctx.restore();
  }

  // 3. 前景主坐标轴、多刻度与 LaTeX 轴标题
  if (!fullBleed) {
    draw3DAxesLabelsCanvas(ctx, cam, zHalf, grid.xMin, grid.xMax, grid.yMin, grid.yMax, grid.zMin, grid.zMax, state, colors, fonts);
  }

  // 4. 色标 Colorbar
  const cbH = Math.min(height * 0.56, 350);
  const cbX = width - cbSpace + 8;
  const cbY = (height - cbH) / 2 + 16;
  if (fullBleed) {
    colorbarBackdrop(ctx, width, height, cbSpace, colors.bg);
  }
  drawColorbarCanvas(
    ctx,
    cbX,
    cbY,
    18,
    cbH,
    grid.zMin,
    grid.zMax,
    state.colormap,
    state.customColormap,
    state.zLabel,
    colors,
    fonts
  );
}

function drawScatter3Canvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: Field3DState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>,
  opts: Field3DRenderOpts
) {
  const px = parseSeriesWithConstants(state.scatterXText).values;
  const py = parseSeriesWithConstants(state.scatterYText).values;
  const pz = parseSeriesWithConstants(state.scatterZText).values;
  const len = Math.min(px.length, py.length, pz.length);
  if (len === 0) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 15px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      opts.locale === 'en' ? 'Enter equal-length X, Y, Z coordinate arrays' : '请输入三组等长的 X、Y、Z 空间数据',
      width / 2,
      height / 2
    );
    return;
  }

  const xs = px.slice(0, len);
  const ys = py.slice(0, len);
  const zs = pz.slice(0, len);
  let xMin = xs.reduce((a,b) => Math.min(a,b), Infinity), xMax = xs.reduce((a,b) => Math.max(a,b), -Infinity);
  let yMin = ys.reduce((a,b) => Math.min(a,b), Infinity), yMax = ys.reduce((a,b) => Math.max(a,b), -Infinity);
  let zMin = zs.reduce((a,b) => Math.min(a,b), Infinity), zMax = zs.reduce((a,b) => Math.max(a,b), -Infinity);
  if (xMax - xMin < 1e-9) { xMin -= 1; xMax += 1; }
  if (yMax - yMin < 1e-9) { yMin -= 1; yMax += 1; }
  if (zMax - zMin < 1e-9) { zMin -= 1; zMax += 1; }

  const { cbSpace, zHalf, cam } = resolveSceneGeometry({ ...state, fullBleed: false }, width, height, opts.fontScale);
  const isReportGray = opts.exportStyle === 'report';

  draw3DBackWallsCanvas(ctx, cam, zHalf, xMin, xMax, yMin, yMax, zMin, zMax, colors, opts.showGrid, isReportGray);

  const pts = Array.from({ length: len }, (_, i) => {
    const nx = -1 + ((xs[i] - xMin) / (xMax - xMin)) * 2;
    const ny = -1 + ((ys[i] - yMin) / (yMax - yMin)) * 2;
    const nz = -zHalf + ((zs[i] - zMin) / (zMax - zMin)) * (2 * zHalf);
    return {
      idx: i,
      p: cam.project(nx, ny, nz),
      base: cam.project(nx, ny, -zHalf),
      t: (zs[i] - zMin) / (zMax - zMin),
    };
  });

  if (state.scatterDropLines) {
    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    for (const pt of pts) {
      ctx.beginPath();
      ctx.moveTo(pt.p.sx, pt.p.sy);
      ctx.lineTo(pt.base.sx, pt.base.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (state.scatterConnect && pts.length > 1) {
    ctx.save();
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    for (let i = 0; i < pts.length - 1; i++) {
      ctx.strokeStyle = sampleColormapCss(state.colormap, (pts[i].t + pts[i + 1].t) * 0.5, 1, state.customColormap);
      ctx.beginPath();
      ctx.moveTo(pts[i].p.sx, pts[i].p.sy);
      ctx.lineTo(pts[i + 1].p.sx, pts[i + 1].p.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  const sorted = [...pts].sort((a, b) => b.p.depth - a.p.depth);
  for (const pt of sorted) {
    ctx.beginPath();
    ctx.arc(pt.p.sx, pt.p.sy, 5.5 * Math.max(0.85, fonts.scale * 0.9), 0, Math.PI * 2);
    ctx.fillStyle = sampleColormapCss(state.colormap, pt.t, 1, state.customColormap);
    ctx.fill();
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  draw3DAxesLabelsCanvas(ctx, cam, zHalf, xMin, xMax, yMin, yMax, zMin, zMax, state, colors, fonts);

  const cbH = Math.min(height * 0.56, 350);
  drawColorbarCanvas(ctx, width - cbSpace + 8, (height - cbH) / 2 + 16, 18, cbH, zMin, zMax, state.colormap, state.customColormap, state.zLabel, colors, fonts);
}

function drawHeatmapCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: Field3DState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computePlotFonts>,
  opts: Field3DRenderOpts
) {
  const grid = evaluateSurfaceGrid(state, Boolean(opts.interacting), false, opts.locale ?? 'zh');
  if (grid.error || grid.n < 2) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 15px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(grid.error ?? (opts.locale === 'en' ? 'Cannot evaluate 2D heatmap' : '无法计算二维场图'), width / 2, height / 2);
    return;
  }

  const fullBleed = Boolean(state.fullBleed);
  const s = fonts.scale;
  const padLeft = fullBleed ? 0 : Math.round(108 * s);
  const padRight = fullBleed ? 0 : Math.round(112 * s);
  const padTop = fullBleed ? 0 : Math.round(70 * s);
  const padBottom = fullBleed ? 0 : Math.round(86 * s);
  const plotW = Math.max(120, width - padLeft - padRight);
  const plotH = Math.max(120, height - padTop - padBottom);
  const main = { left: padLeft, top: padTop, width: plotW, height: plotH, right: padLeft + plotW, bottom: padTop + plotH };

  const { n, zs, xMin, xMax, yMin, yMax, zMin, zMax } = grid;
  const off = document.createElement('canvas');
  off.width = n;
  off.height = n;
  const octx = off.getContext('2d');
  if (octx) {
    const imgData = octx.createImageData(n, n);
    const data = imgData.data;
    const zSpan = zMax - zMin || 1;
    for (let j = 0; j < n; j++) {
      const rowY = n - 1 - j;
      for (let i = 0; i < n; i++) {
        const val = zs[j][i];
        const idx = (rowY * n + i) * 4;
        if (!Number.isFinite(val)) {
          data[idx + 3] = 0;
          continue;
        }
        const [r, g, b] = sampleColormapRgb(state.colormap, (val - zMin) / zSpan, state.customColormap);
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    octx.putImageData(imgData, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, main.left, main.top, plotW, plotH);
    ctx.restore();
  }

  if (state.showContours) {
    const levels = extractContoursWithLevel(grid, state.contourLevels || 10);
    const mapX = (x: number) => main.left + ((x - xMin) / (xMax - xMin || 1)) * plotW;
    const mapY = (y: number) => main.bottom - ((y - yMin) / (yMax - yMin || 1)) * plotH;
    ctx.save();
    ctx.strokeStyle = 'rgba(20, 20, 22, 0.52)';
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    for (const lv of levels) {
      for (const [x0, y0, x1, y1] of lv.segs) {
        ctx.moveTo(mapX(x0), mapY(y0));
        ctx.lineTo(mapX(x1), mapY(y1));
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  if (!fullBleed) {
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(main.left, main.top, main.width, main.height);

    const xTicks = generateLinearTicks(xMin, xMax, 6);
    const yTicks = generateLinearTicks(yMin, yMax, 6);
    const tickLen = Math.round(6 * s);
    ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
    ctx.fillStyle = colors.textPrimary;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const t of xTicks) {
      const sx = main.left + ((t.value - xMin) / (xMax - xMin || 1)) * plotW;
      ctx.beginPath();
      ctx.moveTo(sx, main.bottom);
      ctx.lineTo(sx, main.bottom - tickLen);
      if (opts.boxFrame) {
        ctx.moveTo(sx, main.top);
        ctx.lineTo(sx, main.top + tickLen);
      }
      ctx.stroke();
      ctx.fillText(t.label, sx, main.bottom + 7);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yTicks) {
      const sy = main.bottom - ((t.value - yMin) / (yMax - yMin || 1)) * plotH;
      ctx.beginPath();
      ctx.moveTo(main.left, sy);
      ctx.lineTo(main.left + tickLen, sy);
      if (opts.boxFrame) {
        ctx.moveTo(main.right, sy);
        ctx.lineTo(main.right - tickLen, sy);
      }
      ctx.stroke();
      ctx.fillText(t.label, main.left - 9, sy);
    }

    if (state.xLabel.trim()) {
      drawMathNodesCanvas(ctx, parseMixedLatex(state.xLabel), main.left + plotW / 2, main.bottom + Math.round(fonts.tick * 1.45 + fonts.axisLabel * 0.9), fonts.axisLabel, colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      });
    }
    if (state.yLabel.trim()) {
      ctx.save();
      ctx.translate(Math.max(18, Math.round(main.left * 0.24)), main.top + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      drawMathNodesCanvas(ctx, parseMixedLatex(state.yLabel), 0, 0, fonts.axisLabel, colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      });
      ctx.restore();
    }

    drawColorbarCanvas(ctx, main.right + 18, main.top, 18, main.height, zMin, zMax, state.colormap, state.customColormap, state.zLabel, colors, fonts);
  } else {
    const cbSpace = Math.round(88 * s);
    const cbH = Math.min(height * 0.56, 340);
    const cbX = width - cbSpace + 4;
    const cbY = (height - cbH) / 2 + 12;
    colorbarBackdrop(ctx, width, height, cbSpace, colors.bg);
    drawColorbarCanvas(ctx, cbX, cbY, 18, cbH, zMin, zMax, state.colormap, state.customColormap, state.zLabel, colors, fonts);
  }
}

/** 完整矢量 SVG 导出（WebGL 高清内嵌光滑曲面 + 矢量坐标盒 / 背面网格 / 底面等高线 / LaTeX / 色标） */
export function buildField3DSvg(
  state: Field3DState,
  opts: Field3DRenderOpts,
  width = 1200,
  height = 800
): string {
  return withPlotFont(opts.fontFamily, () => {
  const colors = resolvePlotColors(opts.uiTheme, opts.exportStyle);
  const fonts = computePlotFonts(width, height, opts.fontScale);
  const isReportGray = opts.exportStyle === 'report';
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${getActiveSansFont()}">`
  );
  parts.push(`<defs>${buildColormapLinearGradientSvg('cmapGrad', state.colormap, state.customColormap)}</defs>`);
  parts.push(`<rect width="${width}" height="${height}" fill="${colors.bg}"/>`);

  if (state.title.trim()) {
    parts.push(
      renderMathNodesSvg(parseMixedLatex(state.title), width / 2, Math.round(38 * fonts.scale), fonts.title, colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      })
    );
  }

  if (state.kind === 'heatmap') {
    const grid = evaluateSurfaceGrid(state, false, true);
    if (!grid.error && grid.n >= 2) {
      const s = fonts.scale;
      const full = Boolean(state.fullBleed);
      const padLeft = full ? 0 : Math.round(108 * s);
      const padRight = full ? 0 : Math.round(118 * s);
      const padTop = full ? 0 : Math.round(70 * s);
      const padBottom = full ? 0 : Math.round(86 * s);
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;
      const main = { left: padLeft, top: padTop, width: plotW, height: plotH, right: padLeft + plotW, bottom: padTop + plotH };
      const { n, zs, xMin, xMax, yMin, yMax, zMin, zMax } = grid;
      let embeddedImg = false;
      if (typeof document !== 'undefined') {
        const off = document.createElement('canvas');
        off.width = n;
        off.height = n;
        const octx = off.getContext('2d');
        if (octx) {
          const imgData = octx.createImageData(n, n);
          const data = imgData.data;
          const zSpan = zMax - zMin || 1;
          for (let j = 0; j < n; j++) {
            const rowY = n - 1 - j;
            for (let i = 0; i < n; i++) {
              const val = zs[j][i];
              const idx = (rowY * n + i) * 4;
              if (!Number.isFinite(val)) {
                data[idx + 3] = 0;
                continue;
              }
              const [r, g, b] = sampleColormapRgb(state.colormap, (val - zMin) / zSpan, state.customColormap);
              data[idx] = r;
              data[idx + 1] = g;
              data[idx + 2] = b;
              data[idx + 3] = 255;
            }
          }
          octx.putImageData(imgData, 0, 0);
          const smoothCanvas = document.createElement('canvas');
          const ratio = Math.min(4, Math.max(1, opts.pixelRatio ?? 1));
          smoothCanvas.width = Math.round(plotW * ratio);
          smoothCanvas.height = Math.round(plotH * ratio);
          const sctx = smoothCanvas.getContext('2d');
          if (sctx) {
            sctx.imageSmoothingEnabled = true;
            sctx.imageSmoothingQuality = 'high';
            sctx.drawImage(off, 0, 0, smoothCanvas.width, smoothCanvas.height);
            parts.push(`<image x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" preserveAspectRatio="none" href="${smoothCanvas.toDataURL('image/png')}"/>`);
            embeddedImg = true;
          }
        }
      }
      if (!embeddedImg) {
        const cellW = plotW / (n - 1);
        const cellH = plotH / (n - 1);
        for (let j = 0; j < n - 1; j++) {
          for (let i = 0; i < n - 1; i++) {
            const avg = (zs[j][i] + zs[j][i + 1] + zs[j + 1][i] + zs[j + 1][i + 1]) * 0.25;
            if (!Number.isFinite(avg)) continue;
            const t = (avg - zMin) / (zMax - zMin || 1);
            parts.push(`<rect x="${(main.left + i * cellW).toFixed(1)}" y="${(main.bottom - (j + 1) * cellH).toFixed(1)}" width="${(cellW + 0.75).toFixed(1)}" height="${(cellH + 0.75).toFixed(1)}" fill="${sampleColormapCss(state.colormap, t, 1, state.customColormap)}"/>`);
          }
        }
      }

      if (state.showContours) {
        const levels = extractContoursWithLevel(grid, state.contourLevels || 10);
        const mapX = (x: number) => main.left + ((x - xMin) / (xMax - xMin || 1)) * plotW;
        const mapY = (y: number) => main.bottom - ((y - yMin) / (yMax - yMin || 1)) * plotH;
        const dParts: string[] = [];
        for (const lv of levels) {
          for (const [x0, y0, x1, y1] of lv.segs) {
            dParts.push(`M${mapX(x0).toFixed(1)},${mapY(y0).toFixed(1)}L${mapX(x1).toFixed(1)},${mapY(y1).toFixed(1)}`);
          }
        }
        if (dParts.length) {
          parts.push(`<path d="${dParts.join(' ')}" fill="none" stroke="rgba(20,20,22,0.52)" stroke-width="1.1"/>`);
        }
      }

      if (full) {
        const space = Math.round(88*s);
        const cbH = Math.min(height * 0.56, 340);
        parts.push(colorbarBackdropSvg(width,height,space,colors.bg));
        parts.push(...buildColorbarSvg(width-space+4,(height-cbH)/2+12,18,cbH,zMin,zMax,state.zLabel,colors,fonts));
      } else {
        parts.push(`<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`);
        const xTicks = generateLinearTicks(xMin, xMax, 6);
        const yTicks = generateLinearTicks(yMin, yMax, 6);
        for (const t of xTicks) {
          const sx = main.left + ((t.value - xMin) / (xMax - xMin || 1)) * plotW;
          parts.push(`<text x="${sx.toFixed(1)}" y="${(main.bottom + fonts.tick * 1.35).toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${escXml(t.label)}</text>`);
        }
        for (const t of yTicks) {
          const sy = main.bottom - ((t.value - yMin) / (yMax - yMin || 1)) * plotH;
          parts.push(`<text x="${(main.left - 10).toFixed(1)}" y="${(sy + fonts.tick * 0.35).toFixed(1)}" text-anchor="end" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${escXml(t.label)}</text>`);
        }
        if (state.xLabel.trim()) {
          parts.push(renderMathNodesSvg(parseMixedLatex(state.xLabel), main.left + plotW / 2, main.bottom + Math.round(fonts.tick * 1.85 + fonts.axisLabel * 0.9), fonts.axisLabel, colors.textPrimary, { align: 'center', bold: true, mathMode: false }));
        }
        if (state.yLabel.trim()) {
          parts.push(renderMathNodesSvg(parseMixedLatex(state.yLabel), Math.max(22, Math.round(main.left * 0.24)), main.top + plotH / 2, fonts.axisLabel, colors.textPrimary, { align: 'center', bold: true, mathMode: false, rotate: -90 }));
        }
        parts.push(...buildColorbarSvg(main.right + 20, main.top, 20, main.height, zMin, zMax, state.zLabel, colors, fonts));
      }
    }
  } else {
    const { fullBleed, cbSpace, worldHalf, zHalf, cam } = resolveSceneGeometry(state, width, height, opts.fontScale);

    const pushBoxSvg = (xMin: number, xMax: number, yMin: number, yMax: number, zMin: number, zMax: number) => {
      const walls = getVisibleBackWalls(cam, zHalf);
      const xTicks = generateLinearTicks(xMin, xMax, 5);
      const yTicks = generateLinearTicks(yMin, yMax, 5);
      const zTicks = generateLinearTicks(zMin, zMax, 5);
      const normX = (v: number) => -1 + ((v - xMin) / (xMax - xMin || 1)) * 2;
      const normY = (v: number) => -1 + ((v - yMin) / (yMax - yMin || 1)) * 2;
      const normZ = (v: number) => -zHalf + ((v - zMin) / (zMax - zMin || 1)) * (2 * zHalf);
      const wallFill = isReportGray ? '#eaeaf2' : colors.plotBg === '#ffffff' ? '#f7f8fa' : colors.plotBg;
      const gridColor = isReportGray ? '#ffffff' : colors.grid;

      for (const w of walls) {
        const pts = w.corners.map((c) => cam.project(c.x, c.y, c.z));
        parts.push(`<polygon points="${pts.map((p) => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`).join(' ')}" fill="${wallFill}" fill-opacity="${isReportGray ? '0.92' : '0.82'}" stroke="${colors.axis}" stroke-opacity="0.32" stroke-width="1"/>`);
        if (opts.showGrid) {
          const dash = isReportGray ? '' : 'stroke-dasharray="3,3"';
          if (w.axisType === 'xy') {
            for (const t of xTicks) {
              const nx = normX(t.value);
              const a = cam.project(nx, -1, w.center[2]), b = cam.project(nx, 1, w.center[2]);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
            for (const t of yTicks) {
              const ny = normY(t.value);
              const a = cam.project(-1, ny, w.center[2]), b = cam.project(1, ny, w.center[2]);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
          } else if (w.axisType === 'xz') {
            for (const t of xTicks) {
              const nx = normX(t.value);
              const a = cam.project(nx, w.center[1], -zHalf), b = cam.project(nx, w.center[1], zHalf);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
            for (const t of zTicks) {
              const nz = normZ(t.value);
              const a = cam.project(-1, w.center[1], nz), b = cam.project(1, w.center[1], nz);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
          } else {
            for (const t of yTicks) {
              const ny = normY(t.value);
              const a = cam.project(w.center[0], ny, -zHalf), b = cam.project(w.center[0], ny, zHalf);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
            for (const t of zTicks) {
              const nz = normZ(t.value);
              const a = cam.project(w.center[0], -1, nz), b = cam.project(w.center[0], 1, nz);
              parts.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${gridColor}" ${dash} stroke-width="1"/>`);
            }
          }
        }
      }
    };

    const pushAxisLabelsSvg = (xMin: number, xMax: number, yMin: number, yMax: number, zMin: number, zMax: number) => {
      const { frontXSign, frontYSign, zCorner } = pickFrontAxisAnchors(cam, zHalf);
      const normX = (v: number) => -1 + ((v - xMin) / (xMax - xMin || 1)) * 2;
      const normY = (v: number) => -1 + ((v - yMin) / (yMax - yMin || 1)) * 2;
      const normZ = (v: number) => -zHalf + ((v - zMin) / (zMax - zMin || 1)) * (2 * zHalf);
      const tf = Math.round(fonts.tick * 0.82);
      const showZ = Math.abs(state.elevation) < 76;

      for (const t of generateLinearTicks(xMin, xMax, 5)) {
        const lp = cam.project(normX(t.value), frontYSign * 1.15, -zHalf - 0.03);
        parts.push(`<text x="${lp.sx.toFixed(1)}" y="${lp.sy.toFixed(1)}" text-anchor="middle" fill="${colors.textSecondary}" font-family="${getActiveTickFont()}" font-size="${tf}">${escXml(fmtCompact3DTick(t.value))}</text>`);
      }
      for (const t of generateLinearTicks(yMin, yMax, 5)) {
        const lp = cam.project(frontXSign * 1.15, normY(t.value), -zHalf - 0.03);
        parts.push(`<text x="${lp.sx.toFixed(1)}" y="${lp.sy.toFixed(1)}" text-anchor="middle" fill="${colors.textSecondary}" font-family="${getActiveTickFont()}" font-size="${tf}">${escXml(fmtCompact3DTick(t.value))}</text>`);
      }
      if (showZ) {
        for (const t of generateLinearTicks(zMin, zMax, 5)) {
          const lp = cam.project(zCorner[0], zCorner[1], normZ(t.value));
          parts.push(`<text x="${(lp.sx - 9).toFixed(1)}" y="${(lp.sy + tf * 0.34).toFixed(1)}" text-anchor="end" fill="${colors.textSecondary}" font-family="${getActiveTickFont()}" font-size="${tf}">${escXml(fmtCompact3DTick(t.value))}</text>`);
        }
      }
      const xL = cam.project(0, frontYSign * 1.38, -zHalf - 0.05);
      const yL = cam.project(frontXSign * 1.38, 0, -zHalf - 0.05);
      const zMid = cam.project(zCorner[0], zCorner[1], 0);
      parts.push(renderMathNodesSvg(parseMixedLatex(state.xLabel), xL.sx, xL.sy, Math.round(fonts.axisLabel * 0.84), colors.textPrimary, { align: 'center', bold: true, mathMode: false }));
      parts.push(renderMathNodesSvg(parseMixedLatex(state.yLabel), yL.sx, yL.sy, Math.round(fonts.axisLabel * 0.84), colors.textPrimary, { align: 'center', bold: true, mathMode: false }));
      if (showZ) {
        const zTextX = Math.max(18, zMid.sx - 52 * fonts.scale);
        parts.push(renderMathNodesSvg(parseMixedLatex(state.zLabel), zTextX, zMid.sy, Math.round(fonts.axisLabel * 0.8), colors.textPrimary, { align: 'center', bold: true, mathMode: false, rotate: -90 }));
      }
    };

    if (state.kind === 'surface') {
      const grid = evaluateSurfaceGrid(state, false, true);
      if (!grid.error && grid.n >= 2) {
        const { xMin, xMax, yMin, yMax, zMin, zMax } = grid;
        if (!fullBleed) {
          pushBoxSvg(xMin, xMax, yMin, yMax, zMin, zMax);
          if (state.showFloorContours !== false && state.elevation > -20) {
            const levels = extractContoursWithLevel(grid, state.contourLevels || 10);
            const floorZ = -zHalf + 0.002;
            for (const lv of levels) {
              if (!lv.segs.length) continue;
              const d = lv.segs
                .map(([x0, y0, x1, y1]) => {
                  const a = cam.project(-1 + ((x0 - xMin) / (xMax - xMin || 1)) * 2, -1 + ((y0 - yMin) / (yMax - yMin || 1)) * 2, floorZ);
                  const b = cam.project(-1 + ((x1 - xMin) / (xMax - xMin || 1)) * 2, -1 + ((y1 - yMin) / (yMax - yMin || 1)) * 2, floorZ);
                  return `M${a.sx.toFixed(1)},${a.sy.toFixed(1)}L${b.sx.toFixed(1)},${b.sy.toFixed(1)}`;
                })
                .join(' ');
              parts.push(`<path d="${d}" fill="none" stroke="${sampleColormapCss(state.colormap, lv.t, 0.9, state.customColormap)}" stroke-opacity="0.78" stroke-width="1.1"/>`);
            }
          }
        }
        const overlay = renderSurfaceOverlay(grid, state, cam, worldHalf, zHalf, width, height, 2);
        if (overlay) {
          parts.push(`<image x="0" y="0" width="${width}" height="${height}" href="${overlay.canvas.toDataURL('image/png')}"/>`);
        }
        if (!fullBleed) {
          pushAxisLabelsSvg(xMin, xMax, yMin, yMax, zMin, zMax);
        }
        if (fullBleed) parts.push(colorbarBackdropSvg(width, height, cbSpace, colors.bg));
        const cbH = Math.min(height * 0.56, 350);
        parts.push(...buildColorbarSvg(width - cbSpace + 8, (height - cbH) / 2 + 16, 18, cbH, zMin, zMax, state.zLabel, colors, fonts));
      }
    } else {
      const px = parseSeriesWithConstants(state.scatterXText).values;
      const py = parseSeriesWithConstants(state.scatterYText).values;
      const pz = parseSeriesWithConstants(state.scatterZText).values;
      const len = Math.min(px.length, py.length, pz.length);
      if (len > 0) {
        const xs = px.slice(0, len), ys = py.slice(0, len), zs = pz.slice(0, len);
        let xMin = xs.reduce((a,b) => Math.min(a,b), Infinity), xMax = xs.reduce((a,b) => Math.max(a,b), -Infinity);
        let yMin = ys.reduce((a,b) => Math.min(a,b), Infinity), yMax = ys.reduce((a,b) => Math.max(a,b), -Infinity);
        let zMin = zs.reduce((a,b) => Math.min(a,b), Infinity), zMax = zs.reduce((a,b) => Math.max(a,b), -Infinity);
        if (xMax - xMin < 1e-9) { xMin -= 1; xMax += 1; }
        if (yMax - yMin < 1e-9) { yMin -= 1; yMax += 1; }
        if (zMax - zMin < 1e-9) { zMin -= 1; zMax += 1; }
        pushBoxSvg(xMin, xMax, yMin, yMax, zMin, zMax);
        const pts = Array.from({ length: len }, (_, i) => {
          const nx = -1 + ((xs[i] - xMin) / (xMax - xMin)) * 2;
          const ny = -1 + ((ys[i] - yMin) / (yMax - yMin)) * 2;
          const nz = -zHalf + ((zs[i] - zMin) / (zMax - zMin)) * (2 * zHalf);
          return { p: cam.project(nx, ny, nz), base: cam.project(nx, ny, -zHalf), t: (zs[i] - zMin) / (zMax - zMin) };
        });
        if (state.scatterDropLines) {
          for (const pt of pts) {
            parts.push(`<line x1="${pt.p.sx.toFixed(1)}" y1="${pt.p.sy.toFixed(1)}" x2="${pt.base.sx.toFixed(1)}" y2="${pt.base.sy.toFixed(1)}" stroke="${colors.axis}" stroke-opacity="0.3" stroke-dasharray="3,3" stroke-width="1"/>`);
          }
        }
        if (state.scatterConnect && pts.length > 1) {
          for (let i = 0; i < pts.length - 1; i++) {
            parts.push(`<line x1="${pts[i].p.sx.toFixed(1)}" y1="${pts[i].p.sy.toFixed(1)}" x2="${pts[i + 1].p.sx.toFixed(1)}" y2="${pts[i + 1].p.sy.toFixed(1)}" stroke="${sampleColormapCss(state.colormap, (pts[i].t + pts[i + 1].t) * 0.5, 1, state.customColormap)}" stroke-width="2.4"/>`);
          }
        }
        [...pts].sort((a, b) => b.p.depth - a.p.depth).forEach((pt) => {
          parts.push(`<circle cx="${pt.p.sx.toFixed(1)}" cy="${pt.p.sy.toFixed(1)}" r="6" fill="${sampleColormapCss(state.colormap, pt.t, 1, state.customColormap)}" stroke="${colors.bg}" stroke-width="1.5"/>`);
        });
        pushAxisLabelsSvg(xMin, xMax, yMin, yMax, zMin, zMax);
        const cbH = Math.min(height * 0.56, 380);
        parts.push(...buildColorbarSvg(width - cbSpace + 8, (height - cbH) / 2 + 16, 18, cbH, zMin, zMax, state.zLabel, colors, fonts));
      }
    }
  }

  parts.push(`</svg>`);
  return parts.join('\n');
  });
}
