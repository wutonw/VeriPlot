import type {
  CurveSeries,
  ExportPresetId,
  ExportStyle,
  FitComputation,
  PlotConfig,
  ThemeMode,
  Viewport,
} from '../types';
import { parseAxisRange, parseSingleConstant } from './math';

export const EXPORT_PRESETS: Record<
  ExportPresetId,
  { id: ExportPresetId; label: string; width: number; height: number; desc: string }
> = {
  standard: { id: 'standard', label: '标准 3:2', width: 1200, height: 800, desc: '通用报告 / PPT' },
  'ieee-single': { id: 'ieee-single', label: 'IEEE 单栏', width: 1050, height: 750, desc: '3.5 in @ 300 DPI' },
  'ieee-double': { id: 'ieee-double', label: 'IEEE 双栏', width: 2148, height: 860, desc: '7.16 in @ 300 DPI' },
  square: { id: 'square', label: '方形 1:1', width: 1000, height: 1000, desc: 'Nature / ACS 方形子图' },
};

export function resolveExportSize(preset?: ExportPresetId): { width: number; height: number } {
  const p = EXPORT_PRESETS[preset ?? 'standard'] ?? EXPORT_PRESETS.standard;
  return { width: p.width, height: p.height };
}

export function hasRightYAxis(entries: ComputedEntry[]): boolean {
  return entries.some((e) => e.curve.visible && e.curve.yAxis === 'right');
}

export interface PlotThemeColors {
  bg: string;
  plotBg: string;
  grid: string;
  gridMinor: string;
  axis: string;
  zeroAxis: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  badgeBg: string;
  badgeBorder: string;
  crosshair: string;
}

export function resolvePlotColors(uiTheme: ThemeMode, exportStyle: ExportStyle): PlotThemeColors {
  if (exportStyle === 'paper') {
    // 经典 Matplotlib / MATLAB 出版级白底科研风格
    return {
      bg: '#ffffff',
      plotBg: '#ffffff',
      grid: 'rgba(30, 30, 28, 0.16)',
      gridMinor: 'rgba(30, 30, 28, 0.06)',
      axis: '#1e1e1c',
      zeroAxis: '#1e1e1c',
      textPrimary: '#141413',
      textSecondary: '#2c2c29',
      textMuted: '#5e5e59',
      badgeBg: 'rgba(255, 255, 255, 0.93)',
      badgeBorder: 'rgba(30, 30, 28, 0.22)',
      crosshair: 'rgba(31, 119, 180, 0.48)',
    };
  }
  if (exportStyle === 'report') {
    // Seaborn / ggplot2 经典科研灰底 + 纯白网格线风格
    return {
      bg: '#ffffff',
      plotBg: '#eaeaf2',
      grid: '#ffffff',
      gridMinor: 'rgba(255, 255, 255, 0.55)',
      axis: '#34343a',
      zeroAxis: '#242428',
      textPrimary: '#1a1a1d',
      textSecondary: '#3e3e46',
      textMuted: '#6e6e78',
      badgeBg: 'rgba(255, 255, 255, 0.94)',
      badgeBorder: 'rgba(52, 52, 58, 0.16)',
      crosshair: 'rgba(31, 119, 180, 0.55)',
    };
  }
  if (uiTheme === 'dark') {
    return {
      bg: '#1a1a19',
      plotBg: '#151515',
      grid: 'rgba(236, 236, 233, 0.12)',
      gridMinor: 'rgba(236, 236, 233, 0.05)',
      axis: 'rgba(236, 236, 233, 0.56)',
      zeroAxis: 'rgba(236, 236, 233, 0.78)',
      textPrimary: '#ecece9',
      textSecondary: '#c4c4bd',
      textMuted: '#8a8a82',
      badgeBg: 'rgba(26, 26, 25, 0.92)',
      badgeBorder: 'rgba(236, 236, 233, 0.16)',
      crosshair: 'rgba(99, 144, 255, 0.55)',
    };
  }
  return {
    bg: '#fcfcfb',
    plotBg: '#ffffff',
    grid: 'rgba(30, 30, 28, 0.15)',
    gridMinor: 'rgba(30, 30, 28, 0.055)',
    axis: '#242422',
    zeroAxis: '#1a1a18',
    textPrimary: '#1a1a18',
    textSecondary: '#3d3d39',
    textMuted: '#6f6f69',
    badgeBg: 'rgba(255, 255, 255, 0.93)',
    badgeBorder: 'rgba(36, 36, 34, 0.2)',
    crosshair: 'rgba(31, 119, 180, 0.48)',
  };
}

export interface ComputedEntry {
  curve: CurveSeries;
  fit: FitComputation;
}

export interface PlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface PlotFontSizes {
  scale: number;
  title: number;
  axisLabel: number;
  tick: number;
  formula: number;
  legend: number;
  pointLabel: number;
}

/**
 * 统一字号比例尺：保证屏幕预览与导出 1200×800 300DPI PNG 比例严格一致，
 * 且标题/坐标轴字号足够大，贴进 Word 实验报告清晰醒目。
 */
export function computePlotFonts(width: number, height: number, userScale = 1.0): PlotFontSizes {
  const aspectBoost = width / Math.max(1, height) > 2.0 ? 0.92 : 1.0;
  const baseFactor =
    Math.min(1.18, Math.max(0.76, Math.min(width / 980, height / 660))) * aspectBoost;
  const scale = baseFactor * (userScale || 1.0);
  return {
    scale,
    title: Math.round(27 * scale),
    axisLabel: Math.round(21 * scale),
    tick: Math.round(15.5 * scale),
    formula: Math.round(15.5 * scale),
    legend: Math.round(15 * scale),
    pointLabel: Math.round(13 * scale),
  };
}

export interface LayoutMetrics {
  main: PlotRect;
  residual: PlotRect | null;
  fonts: PlotFontSizes;
}

export function computeLayoutMetrics(
  width: number,
  height: number,
  showResiduals: boolean,
  isPolar: boolean,
  fontScale = 1.0,
  hasRightAxis = false,
  hasTitle = true
): LayoutMetrics {
  const fonts = computePlotFonts(width, height, fontScale);
  const s = fonts.scale;

  const padLeft = isPolar ? Math.round(52 * s) : Math.round(110 * s);
  const padRight = isPolar
    ? Math.round(52 * s)
    : hasRightAxis
      ? Math.round(110 * s)
      : Math.round(36 * s);
  const padTop = hasTitle ? Math.round(70 * s) : Math.round(28 * s);
  const padBottom = isPolar ? Math.round(48 * s) : Math.round(86 * s);

  if (showResiduals && !isPolar && height > 360) {
    const availH = height - padTop - padBottom;
    const gap = Math.round(24 * s);
    const mainH = Math.max(130, Math.round((availH - gap) * 0.74));
    const resH = Math.max(66, availH - gap - mainH);
    const main: PlotRect = {
      left: padLeft,
      top: padTop,
      width: Math.max(100, width - padLeft - padRight),
      height: mainH,
      right: width - padRight,
      bottom: padTop + mainH,
    };
    const resTop = main.bottom + gap;
    const residual: PlotRect = {
      left: padLeft,
      top: resTop,
      width: main.width,
      height: resH,
      right: main.right,
      bottom: resTop + resH,
    };
    return { main, residual, fonts };
  }

  return {
    main: {
      left: padLeft,
      top: padTop,
      width: Math.max(100, width - padLeft - padRight),
      height: Math.max(100, height - padTop - padBottom),
      right: width - padRight,
      bottom: height - padBottom,
    },
    residual: null,
    fonts,
  };
}

export function getLogBase(config: PlotConfig): number {
  const b = parseSingleConstant(config.logBase, 10);
  return b > 0 && Math.abs(b - 1) > 1e-6 ? b : 10;
}

export function computeAutoViewport(entries: ComputedEntry[], config: PlotConfig): Viewport {
  const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
  const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
  const isPolar = config.coordMode === 'polar';

  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let y2Min = Infinity;
  let y2Max = -Infinity;
  let rMax = 0;

  for (const { curve, fit } of entries) {
    if (!curve.visible) continue;
    const isRight = curve.yAxis === 'right';
    for (let i = 0; i < fit.x.length; i++) {
      const xv = fit.x[i];
      const yv = fit.y[i];
      const err = fit.errY[i] ?? 0;
      if (isPolar) {
        if (Number.isFinite(yv)) rMax = Math.max(rMax, Math.abs(polarRadius(yv, config)) + err);
      } else {
        if ((!isLogX || xv > 0) && Number.isFinite(xv)) {
          xMin = Math.min(xMin, xv);
          xMax = Math.max(xMax, xv);
        }
        if ((!isLogY || yv > 0) && Number.isFinite(yv)) {
          const low = isLogY ? Math.max(yv * 0.5, yv - err) : yv - err;
          const high = yv + err;
          if (isRight) {
            y2Min = Math.min(y2Min, low);
            y2Max = Math.max(y2Max, high);
          } else {
            yMin = Math.min(yMin, low);
            yMax = Math.max(yMax, high);
          }
        }
      }
    }
    for (let i = 0; i < fit.fitX.length; i++) {
      const xv = fit.fitX[i];
      const yv = fit.fitY[i];
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      if (isPolar) {
        rMax = Math.max(rMax, Math.abs(polarRadius(yv, config)));
      } else {
        if (!isLogX || xv > 0) {
          xMin = Math.min(xMin, xv);
          xMax = Math.max(xMax, xv);
        }
        if (!isLogY || yv > 0) {
          if (isRight) {
            y2Min = Math.min(y2Min, yv);
            y2Max = Math.max(y2Max, yv);
          } else {
            yMin = Math.min(yMin, yv);
            yMax = Math.max(yMax, yv);
          }
        }
      }
    }
  }

  if (isPolar) {
    const manualR = parseAxisRange(config.yRange);
    const finalR = manualR ? manualR[1] : rMax > 0 ? rMax * 1.15 : 1;
    return { xMin: -finalR, xMax: finalR, yMin: -finalR, yMax: finalR, rMax: finalR };
  }

  if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
    xMin = isLogX ? 1 : 0;
    xMax = isLogX ? 100 : 10;
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
    yMin = isLogY ? 1 : 0;
    yMax = isLogY ? 100 : 10;
  }
  if (!Number.isFinite(y2Min) || !Number.isFinite(y2Max)) {
    y2Min = 0;
    y2Max = 10;
  } else {
    const dy2 = y2Max - y2Min || Math.max(1, Math.abs(y2Min) * 0.2);
    y2Min -= dy2 * 0.12;
    y2Max += dy2 * 0.14;
  }

  if (isLogX) {
    xMin = Math.max(1e-9, xMin);
    xMax = Math.max(xMin * 2, xMax);
    const span = Math.log10(xMax) - Math.log10(xMin);
    const pad = Math.max(0.08, span * 0.08);
    xMin = Math.pow(10, Math.log10(xMin) - pad);
    xMax = Math.pow(10, Math.log10(xMax) + pad);
  } else {
    const dx = xMax - xMin || Math.max(1, Math.abs(xMin) * 0.2);
    xMin -= dx * 0.08;
    xMax += dx * 0.08;
  }

  if (isLogY) {
    yMin = Math.max(1e-9, yMin);
    yMax = Math.max(yMin * 2, yMax);
    const span = Math.log10(yMax) - Math.log10(yMin);
    const pad = Math.max(0.1, span * 0.1);
    yMin = Math.pow(10, Math.log10(yMin) - pad);
    yMax = Math.pow(10, Math.log10(yMax) + pad);
  } else {
    const dy = yMax - yMin || Math.max(1, Math.abs(yMin) * 0.2);
    yMin -= dy * 0.14;
    yMax += dy * 0.16;
  }

  const manualX = parseAxisRange(config.xRange);
  const manualY = parseAxisRange(config.yRange);
  const manualY2 = parseAxisRange(config.y2Range ?? '');
  if (manualX && (!isLogX || manualX[0] > 0)) {
    xMin = manualX[0];
    xMax = manualX[1];
  }
  if (manualY && (!isLogY || manualY[0] > 0)) {
    yMin = manualY[0];
    yMax = manualY[1];
  }
  if (manualY2) {
    y2Min = manualY2[0];
    y2Max = manualY2[1];
  }

  return { xMin, xMax, yMin, yMax, y2Min, y2Max };
}

export interface AxisTick {
  value: number;
  label: string;
}

function formatTickValue(v: number): string {
  if (v === 0) return '0';
  if (Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3) {
    return Number(v.toPrecision(5)).toExponential();
  }
  return Number(v.toPrecision(5)).toString();
}

function toSuperscript(n: number): string {
  const map: Record<string, string> = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
  };
  return String(n)
    .split('')
    .map((c) => map[c] ?? c)
    .join('');
}

export function generateLinearTicks(min: number, max: number, approxCount = 6): AxisTick[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [];
  const rawStep = span / Math.max(2, approxCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1.2 ? 1 : norm <= 2.4 ? 2 : norm <= 5.5 ? 5 : 10;
  const step = niceNorm * mag;

  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: AxisTick[] = [];
  for (let i = 0; i < 40; i++) {
    const val = start + i * step;
    if (val > max + step * 1e-6) break;
    ticks.push({ value: val, label: formatTickValue(val) });
  }
  return ticks;
}

export function generateMinorLinearTicks(major: AxisTick[], min: number, max: number): number[] {
  if (major.length < 2) return [];
  const step = major[1].value - major[0].value;
  if (step <= 0) return [];
  const minorStep = step / 5;
  const start = Math.ceil(min / minorStep) * minorStep;
  const out: number[] = [];
  for (let i = 0; i < 120; i++) {
    const v = start + i * minorStep;
    if (v > max) break;
    out.push(v);
  }
  return out;
}

export function generateLogTicks(min: number, max: number, base = 10): AxisTick[] {
  if (min <= 0 || max <= min) return [];
  const logB = (v: number) => Math.log(v) / Math.log(base);
  const pMin = Math.floor(logB(min));
  const pMax = Math.ceil(logB(max));
  const ticks: AxisTick[] = [];
  const step = Math.max(1, Math.ceil((pMax - pMin) / 8));

  const baseLabel =
    Math.abs(base - Math.E) < 1e-4
      ? 'e'
      : Math.abs(base - Math.PI) < 1e-4
        ? 'π'
        : Number(base.toPrecision(3)).toString();

  for (let p = pMin; p <= pMax; p += step) {
    const val = Math.pow(base, p);
    if (val >= min * 0.999 && val <= max * 1.001) {
      ticks.push({
        value: val,
        label: `${baseLabel}${toSuperscript(p)}`,
      });
    }
  }
  return ticks;
}

export function mapXToScreen(
  x: number,
  rect: PlotRect,
  vp: Viewport,
  isLogX: boolean,
  invertX = false
): number {
  let norm: number;
  if (isLogX) {
    const lx0 = Math.log10(Math.max(1e-12, vp.xMin));
    const lx1 = Math.log10(Math.max(1e-11, vp.xMax));
    const lx = Math.log10(Math.max(1e-12, x));
    norm = (lx - lx0) / (lx1 - lx0 || 1);
  } else {
    norm = (x - vp.xMin) / (vp.xMax - vp.xMin || 1);
  }
  if (invertX) norm = 1 - norm;
  return rect.left + norm * rect.width;
}

export function mapYToScreen(
  y: number,
  rect: PlotRect,
  vp: Viewport,
  isLogY: boolean,
  invertY = false
): number {
  let norm: number;
  if (isLogY) {
    const ly0 = Math.log10(Math.max(1e-12, vp.yMin));
    const ly1 = Math.log10(Math.max(1e-11, vp.yMax));
    const ly = Math.log10(Math.max(1e-12, y));
    norm = (ly - ly0) / (ly1 - ly0 || 1);
  } else {
    norm = (y - vp.yMin) / (vp.yMax - vp.yMin || 1);
  }
  if (invertY) norm = 1 - norm;
  return rect.bottom - norm * rect.height;
}

export function mapScreenToData(
  sx: number,
  sy: number,
  rect: PlotRect,
  vp: Viewport,
  isLogX: boolean,
  isLogY: boolean,
  invertX = false,
  invertY = false
): { x: number; y: number } {
  let tx = (sx - rect.left) / (rect.width || 1);
  let ty = (rect.bottom - sy) / (rect.height || 1);
  if (invertX) tx = 1 - tx;
  if (invertY) ty = 1 - ty;

  const x = isLogX
    ? Math.pow(
        10,
        Math.log10(Math.max(1e-12, vp.xMin)) +
          tx * (Math.log10(Math.max(1e-11, vp.xMax)) - Math.log10(Math.max(1e-12, vp.xMin)))
      )
    : vp.xMin + tx * (vp.xMax - vp.xMin);

  const y = isLogY
    ? Math.pow(
        10,
        Math.log10(Math.max(1e-12, vp.yMin)) +
          ty * (Math.log10(Math.max(1e-11, vp.yMax)) - Math.log10(Math.max(1e-12, vp.yMin)))
      )
    : vp.yMin + ty * (vp.yMax - vp.yMin);

  return { x, y };
}

export function getLineDash(style: CurveSeries['lineStyle']): number[] {
  if (style === 'dashed') return [8, 5];
  if (style === 'dotted') return [2.5, 4.5];
  return [];
}

export function polarRadius(value: number, config: PlotConfig): number {
  return config.polarNegative === 'clip' ? Math.max(0, value) : value;
}

// Keep positions in data units. Only the printed labels use the local origin.
export function linearAxis(min: number, max: number, count: number) {
  const span = max - min;
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  const power = Math.floor(Math.log10(span));
  const unit = 10 ** power;
  if (!(unit > 0) || !Number.isFinite(span) || magnitude < span * 100) {
    return { ticks: generateLinearTicks(min, max, count), suffix: '' };
  }
  const origin = Number((Math.round(min / unit / 10) * 10 * unit).toPrecision(15));
  const ticks: AxisTick[] = [];
  for (const local of generateLinearTicks((min-origin)/unit, (max-origin)/unit, count)) {
    const value = origin + local.value * unit;
    if (value < min || value > max || value === ticks[ticks.length-1]?.value) continue;
    ticks.push({value, label: Math.abs(local.value) < 1e-10 ? '0' : local.label});
  }
  const factor = power === 0 ? '' : ' ×10' + toSuperscript(power);
  return { ticks, suffix: '  [tick' + factor + (origin < 0 ? ' − ' : ' + ') + Math.abs(origin) + ']' };
}
