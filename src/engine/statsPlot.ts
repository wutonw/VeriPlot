import type { ExportStyle, StatsState, ThemeMode } from '../types';
import { fmtSci, parseSeriesWithConstants } from './math';
import {
  computeLayoutMetrics,
  generateLinearTicks,
  resolvePlotColors,
} from './plotLayout';
import {
  drawMathNodesCanvas,
  estimateMathSvgWidth,
  getActiveSansFont,
  getActiveTickFont,
  measureMathNodes,
  parseLatexMath,
  parseMixedLatex,
  renderMathNodesSvg,
  withPlotFont,
} from './latexPlot';
import { SERIES_PALETTE } from './presets';

export interface HistogramComputation {
  values: number[];
  mean: number;
  std: number;
  ua: number;
  min: number;
  max: number;
  bins: Array<{ x0: number; x1: number; count: number }>;
  maxCount: number;
  gaussX: number[];
  gaussY: number[];
  error: string | null;
}

export function computeHistogram(state: StatsState, locale: 'zh' | 'en' = 'zh'): HistogramComputation {
  const parsed = parseSeriesWithConstants(state.histDataText);
  const empty: HistogramComputation = {
    values: [],
    mean: 0,
    std: 0,
    ua: 0,
    min: 0,
    max: 1,
    bins: [],
    maxCount: 1,
    gaussX: [],
    gaussY: [],
    error: parsed.error,
  };
  if (parsed.error || parsed.values.length < 2) {
    return {
      ...empty,
      error: parsed.error ?? (locale === 'en' ? 'Enter at least 2 measurements' : '请至少输入 2 个测量数据'),
    };
  }
  const vals = parsed.values;
  const n = vals.length;
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const variance = vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  const ua = std / Math.sqrt(n);

  let vMin = vals.reduce((a,b) => Math.min(a,b), Infinity);
  let vMax = vals.reduce((a,b) => Math.max(a,b), -Infinity);
  if (vMax - vMin < 1e-12) {
    vMin -= 1;
    vMax += 1;
  }

  // Sturges 准则自动分箱或用户指定分箱数
  const binCount =
    state.histBins > 0
      ? Math.min(40, Math.max(3, Math.round(state.histBins)))
      : Math.min(18, Math.max(5, Math.ceil(1 + 3.322 * Math.log10(n))));

  const binW = (vMax - vMin) / binCount;
  const bins = Array.from({ length: binCount }, (_, i) => ({
    x0: vMin + i * binW,
    x1: vMin + (i + 1) * binW,
    count: 0,
  }));
  for (const v of vals) {
    let idx = Math.floor((v - vMin) / binW);
    if (idx >= binCount) idx = binCount - 1;
    if (idx < 0) idx = 0;
    bins[idx].count++;
  }

  let maxCount = Math.max(...bins.map((b) => b.count), 1);
  const gaussX: number[] = [];
  const gaussY: number[] = [];
  if (std > 1e-12) {
    const pad = std * 0.6;
    const gx0 = Math.min(vMin, mean - 3.2 * std) - pad * 0.2;
    const gx1 = Math.max(vMax, mean + 3.2 * std) + pad * 0.2;
    const steps = 160;
    const scale = n * binW;
    for (let i = 0; i < steps; i++) {
      const gx = gx0 + ((gx1 - gx0) * i) / (steps - 1);
      const pdf = (1 / (std * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * ((gx - mean) / std) ** 2);
      const gy = pdf * scale;
      gaussX.push(gx);
      gaussY.push(gy);
      if (gy > maxCount) maxCount = gy;
    }
  }

  return {
    values: vals,
    mean,
    std,
    ua,
    min: vMin,
    max: vMax,
    bins,
    maxCount,
    gaussX,
    gaussY,
    error: null,
  };
}

export function parseCategories(text: string): string[] {
  return text
    .split(/[,，;\n\t]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeColor(raw: string | undefined, fallback = '#1f77b4'): string {
  const s = (raw ?? '').trim();
  if (!s || s.length > 64) return fallback;
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s;
  if (/^(rgb|rgba|hsl|hsla)\([0-9\s,.%/+\-]+\)$/i.test(s)) return s;
  if (/^[a-zA-Z]{3,24}$/.test(s)) return s;
  return fallback;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface StatsRenderOpts {
  uiTheme: ThemeMode;
  exportStyle: ExportStyle;
  fontScale: number;
  fontFamily?: string;
  showGrid: boolean;
  boxFrame: boolean;
  showLegend: boolean;
  locale?: 'zh' | 'en';
}

/** 在 Canvas2D 上绘制柱状图 / 直方图+高斯拟合 / 饼图环形图 */
// Keep all data labels below the legend in both canvas and SVG output.
function reserveLegendSpace(min: number, max: number, height: number, rows: number, font: number): number {
  if (rows < 2) return max;
  const reserved = Math.min(height * 0.55, rows * Math.round(font * 1.55) + 36 + font);
  return max + (max - min) * reserved / Math.max(1, height - reserved);
}

export function drawStatsCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: StatsState,
  opts: StatsRenderOpts
) {
  return withPlotFont(opts.fontFamily, () => {
  const colors = resolvePlotColors(opts.uiTheme, opts.exportStyle);
  const { main, fonts } = computeLayoutMetrics(width, height, false, state.kind === 'pie', opts.fontScale);

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, width, height);

  if (state.title.trim()) {
    drawMathNodesCanvas(
      ctx,
      parseMixedLatex(state.title),
      width / 2,
      Math.round(main.top * 0.48),
      fonts.title,
      colors.textPrimary,
      { align: 'center', bold: true, mathMode: false }
    );
  }

  if (state.kind === 'pie') {
    drawPieCanvas(ctx, width, height, main, state, colors, fonts, opts.locale ?? 'zh');
  } else if (state.kind === 'histogram') {
    drawHistogramCanvas(ctx, main, state, colors, fonts, opts);
  } else {
    drawBarCanvas(ctx, main, state, colors, fonts, opts);
  }
  });
}

function drawBarCanvas(
  ctx: CanvasRenderingContext2D,
  main: { left: number; top: number; width: number; height: number; right: number; bottom: number },
  state: StatsState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computeLayoutMetrics>['fonts'],
  opts: StatsRenderOpts
) {
  const cats = parseCategories(state.categoriesText);
  if (state.barSeries.length === 0) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 ${Math.round(14 * fonts.scale)}px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      opts.locale === 'en' ? 'Add at least one bar series' : '请添加至少一组柱状数据',
      main.left + main.width / 2,
      main.top + main.height / 2
    );
    return;
  }
  const seriesParsed = state.barSeries.map((s) => ({
    ...s,
    vals: parseSeriesWithConstants(s.valuesText).values,
    errs: parseSeriesWithConstants(s.errText).values,
  }));
  const count = Math.max(cats.length, ...seriesParsed.map((s) => s.vals.length), 1);
  const labels = Array.from({ length: count }, (_, i) => cats[i] ?? (opts.locale === 'en' ? `Group ${i + 1}` : `组 ${i + 1}`));

  let yMin = 0;
  let yMax = 0;
  for (const s of seriesParsed) {
    s.vals.forEach((v, i) => {
      const e = Math.abs(s.errs[i] ?? s.errs[0] ?? 0);
      yMin = Math.min(yMin, v - e);
      yMax = Math.max(yMax, v + e);
    });
  }
  if (yMax === yMin) yMax = 10;
  yMax = yMax > 0 ? yMax * 1.18 : yMax * 0.9;
  if (yMin < 0) yMin *= 1.15;
  if (opts.showLegend) yMax = reserveLegendSpace(yMin, yMax, main.height, seriesParsed.length, fonts.legend);

  ctx.fillStyle = colors.plotBg;
  ctx.fillRect(main.left, main.top, main.width, main.height);

  const ticks = generateLinearTicks(yMin, yMax, 6);
  const mapVal = (v: number) => main.bottom - ((v - yMin) / (yMax - yMin || 1)) * main.height;

  // 网格
  if (opts.showGrid) {
    ctx.save();
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = opts.exportStyle === 'report' ? 1.4 : 1;
    ctx.setLineDash(opts.exportStyle === 'report' ? [] : [4, 4]);
    ctx.beginPath();
    for (const t of ticks) {
      const sy = Math.round(mapVal(t.value)) + 0.5;
      ctx.moveTo(main.left, sy);
      ctx.lineTo(main.right, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  const yZero = mapVal(0);
  const groupW = main.width / count;
  const sCount = Math.max(1, seriesParsed.length);
  const usableW = groupW * 0.68;
  const barGap = sCount > 1 ? 4 : 0;
  const barW = Math.max(8, (usableW - barGap * (sCount - 1)) / sCount);

  for (let i = 0; i < count; i++) {
    const gStart = main.left + i * groupW + (groupW - usableW) / 2;
    seriesParsed.forEach((s, si) => {
      const val = s.vals[i];
      if (!Number.isFinite(val)) return;
      const bx = gStart + si * (barW + barGap);
      const by = mapVal(val);
      const top = Math.min(by, yZero);
      const h = Math.max(1, Math.abs(by - yZero));

      ctx.fillStyle = s.color;
      ctx.globalAlpha = 0.88;
      ctx.fillRect(bx, top, barW, h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.axis;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(bx, top, barW, h);

      // 误差棒
      const err = s.errs.length === 1 ? Math.abs(s.errs[0]) : Math.abs(s.errs[i] ?? 0);
      if (err > 0) {
        const cx = bx + barW / 2;
        const yT = mapVal(val + err);
        const yB = mapVal(val - err);
        const cap = Math.min(6, barW * 0.28);
        ctx.strokeStyle = colors.textPrimary;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(cx, yT);
        ctx.lineTo(cx, yB);
        ctx.moveTo(cx - cap, yT);
        ctx.lineTo(cx + cap, yT);
        ctx.moveTo(cx - cap, yB);
        ctx.lineTo(cx + cap, yB);
        ctx.stroke();
      }

      if (state.barShowValues) {
        ctx.fillStyle = colors.textPrimary;
        ctx.font = `400 ${fonts.pointLabel}px ${getActiveTickFont()}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = val >= 0 ? 'bottom' : 'top';
        const labelY = val >= 0 ? mapVal(val + err) - 5 : mapVal(val - err) + 5;
        ctx.fillText(fmtSci(val, 3), bx + barW / 2, labelY);
      }
    });

    // X 分类标签
    ctx.fillStyle = colors.textPrimary;
    ctx.font = `400 ${fonts.tick}px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(labels[i], main.left + (i + 0.5) * groupW, main.bottom + 8);
  }

  // 坐标框与刻度
  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.5;
  if (opts.boxFrame) {
    ctx.strokeRect(main.left, main.top, main.width, main.height);
  } else {
    ctx.beginPath();
    ctx.moveTo(main.left, main.top);
    ctx.lineTo(main.left, main.bottom);
    ctx.lineTo(main.right, main.bottom);
    ctx.stroke();
  }

  const tickLen = Math.round(6 * fonts.scale);
  ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
  ctx.fillStyle = colors.textPrimary;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of ticks) {
    const sy = mapVal(t.value);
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

  // 轴名称
  if (state.xLabel.trim()) {
    drawMathNodesCanvas(
      ctx,
      parseMixedLatex(state.xLabel),
      main.left + main.width / 2,
      main.bottom + Math.round(fonts.tick * 1.45 + fonts.axisLabel * 0.9),
      fonts.axisLabel,
      colors.textPrimary,
      { align: 'center', bold: true, mathMode: false }
    );
  }
  if (state.yLabel.trim()) {
    ctx.save();
    ctx.translate(Math.max(18, Math.round(main.left * 0.24)), main.top + main.height / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathNodesCanvas(ctx, parseMixedLatex(state.yLabel), 0, 0, fonts.axisLabel, colors.textPrimary, {
      align: 'center',
      bold: true,
      mathMode: false,
    });
    ctx.restore();
  }

  // 图例
  if (opts.showLegend && seriesParsed.length > 1) {
    const lineH = Math.round(fonts.legend * 1.55);
    const maxW = Math.max(...seriesParsed.map((s) => measureMathNodes(ctx, parseMixedLatex(s.name), fonts.legend, false, false)));
    const boxW = maxW + 44;
    const boxH = seriesParsed.length * lineH + 12;
    const bx = main.right - boxW - 12;
    const by = main.top + 12;
    ctx.fillStyle = colors.badgeBg;
    ctx.strokeStyle = colors.badgeBorder;
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    seriesParsed.forEach((s, idx) => {
      const cy = by + 6 + lineH * (idx + 0.5);
      ctx.fillStyle = s.color;
      ctx.fillRect(bx + 10, cy - 6, 16, 12);
      drawMathNodesCanvas(ctx, parseMixedLatex(s.name), bx + 34, cy, fonts.legend, colors.textPrimary, {
        align: 'left',
        mathMode: false,
      });
    });
  }
}

function drawHistogramCanvas(
  ctx: CanvasRenderingContext2D,
  main: { left: number; top: number; width: number; height: number; right: number; bottom: number },
  state: StatsState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computeLayoutMetrics>['fonts'],
  opts: StatsRenderOpts
) {
  const hist = computeHistogram(state, opts.locale ?? 'zh');
  ctx.fillStyle = colors.plotBg;
  ctx.fillRect(main.left, main.top, main.width, main.height);

  if (hist.error || hist.bins.length === 0) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 15px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      hist.error ?? (opts.locale === 'en' ? 'Enter measurements to generate histogram' : '请输入测量数据以生成分布直方图'),
      main.left + main.width / 2,
      main.top + main.height / 2
    );
    return;
  }

  const x0 = hist.gaussX.length ? Math.min(hist.min, hist.gaussX[0]) : hist.min;
  const x1 = hist.gaussX.length ? Math.max(hist.max, hist.gaussX[hist.gaussX.length - 1]) : hist.max;
  const padX = (x1 - x0) * 0.06;
  const vpXMin = x0 - padX;
  const vpXMax = x1 + padX;
  const vpYMax = hist.maxCount * 1.24;

  const mapX = (x: number) => main.left + ((x - vpXMin) / (vpXMax - vpXMin || 1)) * main.width;
  const mapY = (y: number) => main.bottom - (y / (vpYMax || 1)) * main.height;

  const xTicks = generateLinearTicks(vpXMin, vpXMax, 6);
  const yTicks = generateLinearTicks(0, vpYMax, 5);

  if (opts.showGrid) {
    ctx.save();
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = opts.exportStyle === 'report' ? 1.4 : 1;
    ctx.setLineDash(opts.exportStyle === 'report' ? [] : [4, 4]);
    ctx.beginPath();
    for (const t of xTicks) {
      const sx = Math.round(mapX(t.value)) + 0.5;
      ctx.moveTo(sx, main.top);
      ctx.lineTo(sx, main.bottom);
    }
    for (const t of yTicks) {
      const sy = Math.round(mapY(t.value)) + 0.5;
      ctx.moveTo(main.left, sy);
      ctx.lineTo(main.right, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 绘制直方图柱块
  for (const bin of hist.bins) {
    const sx0 = mapX(bin.x0);
    const sx1 = mapX(bin.x1);
    const sy = mapY(bin.count);
    ctx.fillStyle = state.histColor;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(sx0, sy, Math.max(1, sx1 - sx0), main.bottom - sy);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.plotBg;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(sx0, sy, Math.max(1, sx1 - sx0), main.bottom - sy);
  }

  // 叠加高斯正态分布曲线 + 均值虚线
  if (state.histShowNormal && hist.gaussX.length > 1) {
    ctx.save();
    ctx.strokeStyle = '#d62728';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    hist.gaussX.forEach((gx, idx) => {
      const sx = mapX(gx);
      const sy = mapY(hist.gaussY[idx]);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    const meanX = mapX(hist.mean);
    ctx.strokeStyle = '#d62728';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(meanX, main.top);
    ctx.lineTo(meanX, main.bottom);
    ctx.stroke();
    ctx.restore();
  }

  // 坐标框与刻度
  ctx.strokeStyle = colors.axis;
  ctx.lineWidth = 1.5;
  if (opts.boxFrame) ctx.strokeRect(main.left, main.top, main.width, main.height);
  else {
    ctx.beginPath();
    ctx.moveTo(main.left, main.top);
    ctx.lineTo(main.left, main.bottom);
    ctx.lineTo(main.right, main.bottom);
    ctx.stroke();
  }

  const tickLen = Math.round(6 * fonts.scale);
  ctx.font = `400 ${fonts.tick}px ${getActiveTickFont()}`;
  ctx.fillStyle = colors.textPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of xTicks) {
    const sx = mapX(t.value);
    ctx.beginPath();
    ctx.moveTo(sx, main.bottom);
    ctx.lineTo(sx, main.bottom - tickLen);
    ctx.stroke();
    ctx.fillText(t.label, sx, main.bottom + 7);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of yTicks) {
    const sy = mapY(t.value);
    ctx.beginPath();
    ctx.moveTo(main.left, sy);
    ctx.lineTo(main.left + tickLen, sy);
    ctx.stroke();
    ctx.fillText(t.label, main.left - 9, sy);
  }

  // 统计信息 LaTeX 盒
  const lines = [
    parseLatexMath(`N = ${hist.values.length},\\;\\; \\mu = ${fmtSci(hist.mean, 4)}`),
    parseLatexMath(`\\sigma = ${fmtSci(hist.std, 4)},\\;\\; u_{A} = ${fmtSci(hist.ua, 4)}`),
  ];
  const lineH = Math.round(fonts.formula * 1.55);
  const maxW = Math.max(...lines.map((n) => measureMathNodes(ctx, n, fonts.formula, false, true)));
  const bx = main.right - maxW - 36;
  const by = main.top + 12;
  ctx.fillStyle = colors.badgeBg;
  ctx.strokeStyle = colors.badgeBorder;
  ctx.lineWidth = 1;
  roundRect(ctx, bx, by, maxW + 24, lines.length * lineH + 12, 4);
  ctx.fill();
  ctx.stroke();
  lines.forEach((nodes, idx) => {
    drawMathNodesCanvas(ctx, nodes, bx + 12, by + 6 + lineH * (idx + 0.52), fonts.formula, colors.textPrimary, {
      align: 'left',
      mathMode: true,
    });
  });

  // 轴名称
  if (state.xLabel.trim()) {
    drawMathNodesCanvas(
      ctx,
      parseMixedLatex(state.xLabel),
      main.left + main.width / 2,
      main.bottom + Math.round(fonts.tick * 1.45 + fonts.axisLabel * 0.9),
      fonts.axisLabel,
      colors.textPrimary,
      { align: 'center', bold: true, mathMode: false }
    );
  }
  if (state.yLabel.trim()) {
    ctx.save();
    ctx.translate(Math.max(18, Math.round(main.left * 0.24)), main.top + main.height / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathNodesCanvas(ctx, parseMixedLatex(state.yLabel), 0, 0, fonts.axisLabel, colors.textPrimary, {
      align: 'center',
      bold: true,
      mathMode: false,
    });
    ctx.restore();
  }
}

function drawPieCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  main: { left: number; top: number; width: number; height: number; right: number; bottom: number },
  state: StatsState,
  colors: ReturnType<typeof resolvePlotColors>,
  fonts: ReturnType<typeof computeLayoutMetrics>['fonts'],
  locale: 'zh' | 'en' = 'zh'
) {
  const vals = parseSeriesWithConstants(state.pieValuesText).values.map((v) => Math.max(0, v));
  const cats = parseCategories(state.categoriesText);
  const total = vals.reduce((a, b) => a + b, 0);
  if (vals.length === 0 || total <= 0) {
    ctx.fillStyle = colors.textMuted;
    ctx.font = `400 15px ${getActiveSansFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(locale === 'en' ? 'Enter positive values to draw pie chart' : '请输入正数值列表以绘制饼图', width / 2, height / 2);
    return;
  }

  const cx = width / 2;
  const cy = main.top + main.height / 2 + 6;
  const rOuter = Math.min(main.width * 0.34, main.height * 0.4);
  const rInner = state.pieDonut ? rOuter * 0.52 : 0;

  let startAng = -Math.PI / 2;
  vals.forEach((v, idx) => {
    const frac = v / total;
    const sweep = frac * Math.PI * 2;
    const endAng = startAng + sweep;
    const midAng = startAng + sweep / 2;
    const sliceColor = state.pieColors?.[idx] ?? SERIES_PALETTE[idx % SERIES_PALETTE.length];

    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(startAng) * rInner, cy + Math.sin(startAng) * rInner);
    ctx.arc(cx, cy, rOuter, startAng, endAng);
    if (rInner > 0) {
      ctx.arc(cx, cy, rInner, endAng, startAng, true);
    } else {
      ctx.lineTo(cx, cy);
    }
    ctx.closePath();
    ctx.fillStyle = sliceColor;
    ctx.fill();
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 2;
    ctx.stroke();

    // 外部引导线与大字号标签
    const cosA = Math.cos(midAng);
    const sinA = Math.sin(midAng);
    const p1x = cx + cosA * (rOuter + 4);
    const p1y = cy + sinA * (rOuter + 4);
    const p2x = cx + cosA * (rOuter + 24);
    const p2y = cy + sinA * (rOuter + 24);
    const isRight = cosA >= 0;
    const p3x = p2x + (isRight ? 20 : -20);

    ctx.strokeStyle = sliceColor;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(p1x, p1y);
    ctx.lineTo(p2x, p2y);
    ctx.lineTo(p3x, p2y);
    ctx.stroke();

    const name = cats[idx] ?? (locale === 'en' ? `Item ${idx + 1}` : `类别 ${idx + 1}`);
    const labelText = state.pieShowPercent ? `${name} (${(frac * 100).toFixed(1)}%)` : `${name} (${fmtSci(v, 3)})`;
    ctx.fillStyle = colors.textPrimary;
    ctx.font = `500 ${fonts.legend}px ${getActiveSansFont()}`;
    ctx.textAlign = isRight ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, p3x + (isRight ? 6 : -6), p2y);

    startAng = endAng;
  });

  if (state.pieDonut) {
    ctx.fillStyle = colors.textSecondary;
    ctx.font = `500 ${fonts.tick}px ${getActiveTickFont()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${locale === 'en' ? 'Total' : '总计'} ${fmtSci(total, 4)}`, cx, cy);
  }
}

/** 生成出版级矢量 SVG（供 300 DPI PNG、剪贴板复制、矢量 SVG 导出复用） */
export function buildStatsSvg(
  state: StatsState,
  opts: StatsRenderOpts,
  width = 1200,
  height = 800
): string {
  return withPlotFont(opts.fontFamily, () => {
  const colors = resolvePlotColors(opts.uiTheme, opts.exportStyle);
  const { main, fonts } = computeLayoutMetrics(width, height, false, state.kind === 'pie', opts.fontScale);
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${getActiveSansFont()}">`
  );
  parts.push(`<rect width="${width}" height="${height}" fill="${colors.bg}"/>`);

  if (state.title.trim()) {
    parts.push(
      renderMathNodesSvg(parseMixedLatex(state.title), width / 2, Math.round(main.top * 0.48), fonts.title, colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      })
    );
  }

  if (state.kind === 'pie') {
    const vals = parseSeriesWithConstants(state.pieValuesText).values.map((v) => Math.max(0, v));
    const cats = parseCategories(state.categoriesText);
    const total = vals.reduce((a, b) => a + b, 0);
    if (vals.length > 0 && total > 0) {
      const cx = width / 2;
      const cy = main.top + main.height / 2 + 6;
      const rOuter = Math.min(main.width * 0.34, main.height * 0.4);
      const rInner = state.pieDonut ? rOuter * 0.52 : 0;
      let startAng = -Math.PI / 2;
      vals.forEach((v, idx) => {
        const frac = v / total;
        const sweep = frac * Math.PI * 2;
        const endAng = startAng + sweep;
        const midAng = startAng + sweep / 2;
        const largeArc = sweep > Math.PI ? 1 : 0;
        const color = sanitizeColor(state.pieColors?.[idx], SERIES_PALETTE[idx % SERIES_PALETTE.length]);

        const x1 = cx + Math.cos(startAng) * rOuter;
        const y1 = cy + Math.sin(startAng) * rOuter;
        const x2 = cx + Math.cos(endAng) * rOuter;
        const y2 = cy + Math.sin(endAng) * rOuter;

        let d: string;
        let fillRule = '';
        if (rInner > 0 && frac >= 0.999999) {
          d = `M${(cx + rOuter).toFixed(1)},${cy.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 1,0 ${(cx - rOuter).toFixed(1)},${cy.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 1,0 ${(cx + rOuter).toFixed(1)},${cy.toFixed(1)} Z M${(cx + rInner).toFixed(1)},${cy.toFixed(1)} A${rInner.toFixed(1)},${rInner.toFixed(1)} 0 1,1 ${(cx - rInner).toFixed(1)},${cy.toFixed(1)} A${rInner.toFixed(1)},${rInner.toFixed(1)} 0 1,1 ${(cx + rInner).toFixed(1)},${cy.toFixed(1)} Z`;
          fillRule = ' fill-rule="evenodd"';
        } else if (rInner > 0) {
          const xi1 = cx + Math.cos(endAng) * rInner;
          const yi1 = cy + Math.sin(endAng) * rInner;
          const xi2 = cx + Math.cos(startAng) * rInner;
          const yi2 = cy + Math.sin(startAng) * rInner;
          d = `M${x1.toFixed(1)},${y1.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 ${largeArc},1 ${x2.toFixed(1)},${y2.toFixed(1)} L${xi1.toFixed(1)},${yi1.toFixed(1)} A${rInner.toFixed(1)},${rInner.toFixed(1)} 0 ${largeArc},0 ${xi2.toFixed(1)},${yi2.toFixed(1)} Z`;
        } else if (frac >= 0.999999) {
          d = `M${(cx + rOuter).toFixed(1)},${cy.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 1,0 ${(cx - rOuter).toFixed(1)},${cy.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 1,0 ${(cx + rOuter).toFixed(1)},${cy.toFixed(1)} Z`;
        } else {
          d = `M${cx.toFixed(1)},${cy.toFixed(1)} L${x1.toFixed(1)},${y1.toFixed(1)} A${rOuter.toFixed(1)},${rOuter.toFixed(1)} 0 ${largeArc},1 ${x2.toFixed(1)},${y2.toFixed(1)} Z`;
        }
        parts.push(`<path d="${d}" fill="${color}"${fillRule} stroke="${colors.bg}" stroke-width="2"/>`);

        const cosA = Math.cos(midAng);
        const sinA = Math.sin(midAng);
        const p1x = cx + cosA * (rOuter + 4);
        const p1y = cy + sinA * (rOuter + 4);
        const p2x = cx + cosA * (rOuter + 28);
        const p2y = cy + sinA * (rOuter + 28);
        const isRight = cosA >= 0;
        const p3x = p2x + (isRight ? 24 : -24);
        parts.push(`<polyline points="${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)} ${p3x.toFixed(1)},${p2y.toFixed(1)}" fill="none" stroke="${color}" stroke-width="1.5"/>`);
        const name = cats[idx] ?? (opts.locale === 'en' ? `Item ${idx + 1}` : `类别 ${idx + 1}`);
        const lbl = state.pieShowPercent ? `${name} (${(frac * 100).toFixed(1)}%)` : `${name} (${fmtSci(v, 3)})`;
        parts.push(
          `<text x="${(p3x + (isRight ? 8 : -8)).toFixed(1)}" y="${(p2y + fonts.legend * 0.34).toFixed(1)}" text-anchor="${isRight ? 'start' : 'end'}" fill="${colors.textPrimary}" font-size="${fonts.legend}" font-weight="500">${escXml(lbl)}</text>`
        );
        startAng = endAng;
      });
      if (state.pieDonut) {
        parts.push(
          `<text x="${cx}" y="${cy + fonts.tick * 0.34}" text-anchor="middle" fill="${colors.textSecondary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${opts.locale === 'en' ? 'Total' : '总计'} ${escXml(fmtSci(total, 4))}</text>`
        );
      }
    }
  } else if (state.kind === 'histogram') {
    const hist = computeHistogram(state, opts.locale ?? 'zh');
    parts.push(`<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="${colors.plotBg}"/>`);
    if (!hist.error && hist.bins.length > 0) {
      const x0 = hist.gaussX.length ? Math.min(hist.min, hist.gaussX[0]) : hist.min;
      const x1 = hist.gaussX.length ? Math.max(hist.max, hist.gaussX[hist.gaussX.length - 1]) : hist.max;
      const padX = (x1 - x0) * 0.06;
      const vpXMin = x0 - padX;
      const vpXMax = x1 + padX;
      const vpYMax = hist.maxCount * 1.24;
      const mapX = (x: number) => main.left + ((x - vpXMin) / (vpXMax - vpXMin || 1)) * main.width;
      const mapY = (y: number) => main.bottom - (y / (vpYMax || 1)) * main.height;
      const xTicks = generateLinearTicks(vpXMin, vpXMax, 6);
      const yTicks = generateLinearTicks(0, vpYMax, 5);

      if (opts.showGrid) {
        const dash = opts.exportStyle === 'report' ? '' : 'stroke-dasharray="4,4"';
        const gw = opts.exportStyle === 'report' ? '1.4' : '1';
        for (const t of xTicks) {
          const sx = mapX(t.value);
          parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.bottom}" stroke="${colors.grid}" ${dash} stroke-width="${gw}"/>`);
        }
        for (const t of yTicks) {
          const sy = mapY(t.value);
          parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.right}" y2="${sy.toFixed(1)}" stroke="${colors.grid}" ${dash} stroke-width="${gw}"/>`);
        }
      }

      for (const bin of hist.bins) {
        const sx0 = mapX(bin.x0);
        const sx1 = mapX(bin.x1);
        const sy = mapY(bin.count);
        parts.push(`<rect x="${sx0.toFixed(1)}" y="${sy.toFixed(1)}" width="${Math.max(1, sx1 - sx0).toFixed(1)}" height="${(main.bottom - sy).toFixed(1)}" fill="${sanitizeColor(state.histColor)}" fill-opacity="0.72" stroke="${colors.plotBg}" stroke-width="1.3"/>`);
      }

      if (state.histShowNormal && hist.gaussX.length > 1) {
        const d = hist.gaussX
          .map((gx, i) => `${i === 0 ? 'M' : 'L'}${mapX(gx).toFixed(1)},${mapY(hist.gaussY[i]).toFixed(1)}`)
          .join(' ');
        parts.push(`<path d="${d}" fill="none" stroke="#d62728" stroke-width="2.6"/>`);
        const mx = mapX(hist.mean);
        parts.push(`<line x1="${mx.toFixed(1)}" y1="${main.top}" x2="${mx.toFixed(1)}" y2="${main.bottom}" stroke="#d62728" stroke-dasharray="5,4" stroke-width="1.5"/>`);
      }

      parts.push(
        opts.boxFrame
          ? `<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`
          : `<polyline points="${main.left},${main.top} ${main.left},${main.bottom} ${main.right},${main.bottom}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`
      );
      for (const t of xTicks) {
        const sx = mapX(t.value);
        parts.push(`<text x="${sx.toFixed(1)}" y="${(main.bottom + fonts.tick * 1.35).toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${escXml(t.label)}</text>`);
      }
      for (const t of yTicks) {
        const sy = mapY(t.value);
        parts.push(`<text x="${(main.left - 10).toFixed(1)}" y="${(sy + fonts.tick * 0.35).toFixed(1)}" text-anchor="end" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${escXml(t.label)}</text>`);
      }

      const lines = [
        parseLatexMath(`N = ${hist.values.length},\\;\\; \\mu = ${fmtSci(hist.mean, 4)}`),
        parseLatexMath(`\\sigma = ${fmtSci(hist.std, 4)},\\;\\; u_{A} = ${fmtSci(hist.ua, 4)}`),
      ];
      const lineH = Math.round(fonts.formula * 1.58);
      const maxW = Math.max(...lines.map((n) => estimateMathSvgWidth(n, fonts.formula)));
      const bx = main.right - maxW - 38;
      const by = main.top + 14;
      parts.push(`<rect x="${bx.toFixed(1)}" y="${by}" width="${(maxW + 26).toFixed(1)}" height="${lines.length * lineH + 14}" rx="4" fill="${colors.badgeBg}" stroke="${colors.badgeBorder}" stroke-width="1"/>`);
      lines.forEach((n, idx) => {
        parts.push(renderMathNodesSvg(n, bx + 13, by + 7 + lineH * (idx + 0.52), fonts.formula, colors.textPrimary, { align: 'left', mathMode: true }));
      });
    }
  } else {
    // 柱状图 SVG
    const cats = parseCategories(state.categoriesText);
    if (state.barSeries.length === 0) {
      parts.push(`<text x="${(main.left + main.width / 2).toFixed(1)}" y="${(main.top + main.height / 2).toFixed(1)}" text-anchor="middle" fill="${colors.textMuted}" font-size="${Math.round(14 * fonts.scale)}">${opts.locale === 'en' ? 'Add at least one bar series' : '请添加至少一组柱状数据'}</text>`);
      parts.push(`</svg>`);
      return parts.join('\n');
    }
    const seriesParsed = state.barSeries.map((s) => ({
      ...s,
      vals: parseSeriesWithConstants(s.valuesText).values,
      errs: parseSeriesWithConstants(s.errText).values,
    }));
    const count = Math.max(cats.length, ...seriesParsed.map((s) => s.vals.length), 1);
    const labels = Array.from({ length: count }, (_, i) => cats[i] ?? (opts.locale === 'en' ? `Group ${i + 1}` : `组 ${i + 1}`));
    let yMin = 0;
    let yMax = 0;
    for (const s of seriesParsed) {
      s.vals.forEach((v, i) => {
        const e = Math.abs(s.errs[i] ?? s.errs[0] ?? 0);
        yMin = Math.min(yMin, v - e);
        yMax = Math.max(yMax, v + e);
      });
    }
    if (yMax === yMin) yMax = 10;
    yMax = yMax > 0 ? yMax * 1.18 : yMax * 0.9;
    if (yMin < 0) yMin *= 1.15;
    if (opts.showLegend) yMax = reserveLegendSpace(yMin, yMax, main.height, seriesParsed.length, fonts.legend);

    parts.push(`<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="${colors.plotBg}"/>`);
    const ticks = generateLinearTicks(yMin, yMax, 6);
    const mapVal = (v: number) => main.bottom - ((v - yMin) / (yMax - yMin || 1)) * main.height;

    if (opts.showGrid) {
      const dash = opts.exportStyle === 'report' ? '' : 'stroke-dasharray="4,4"';
      const gw = opts.exportStyle === 'report' ? '1.4' : '1';
      for (const t of ticks) {
        const sy = mapVal(t.value);
        parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.right}" y2="${sy.toFixed(1)}" stroke="${colors.grid}" ${dash} stroke-width="${gw}"/>`);
      }
    }

    const yZero = mapVal(0);
    const groupW = main.width / count;
    const sCount = Math.max(1, seriesParsed.length);
    const usableW = groupW * 0.68;
    const barGap = sCount > 1 ? 5 : 0;
    const barW = Math.max(10, (usableW - barGap * (sCount - 1)) / sCount);

    for (let i = 0; i < count; i++) {
      const gStart = main.left + i * groupW + (groupW - usableW) / 2;
      seriesParsed.forEach((s, si) => {
        const val = s.vals[i];
        if (!Number.isFinite(val)) return;
        const bx = gStart + si * (barW + barGap);
        const by = mapVal(val);
        const top = Math.min(by, yZero);
        const h = Math.max(1, Math.abs(by - yZero));
        parts.push(`<rect x="${bx.toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${sanitizeColor(s.color)}" fill-opacity="0.88" stroke="${colors.axis}" stroke-width="0.9"/>`);

        const err = s.errs.length === 1 ? Math.abs(s.errs[0]) : Math.abs(s.errs[i] ?? 0);
        if (err > 0) {
          const cx = bx + barW / 2;
          const yT = mapVal(val + err);
          const yB = mapVal(val - err);
          const cap = Math.min(7, barW * 0.28);
          parts.push(`<line x1="${cx.toFixed(1)}" y1="${yT.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="${colors.textPrimary}" stroke-width="1.5"/>`);
          parts.push(`<line x1="${(cx - cap).toFixed(1)}" y1="${yT.toFixed(1)}" x2="${(cx + cap).toFixed(1)}" y2="${yT.toFixed(1)}" stroke="${colors.textPrimary}" stroke-width="1.5"/>`);
          parts.push(`<line x1="${(cx - cap).toFixed(1)}" y1="${yB.toFixed(1)}" x2="${(cx + cap).toFixed(1)}" y2="${yB.toFixed(1)}" stroke="${colors.textPrimary}" stroke-width="1.5"/>`);
        }

        if (state.barShowValues) {
          const labelY = val >= 0 ? mapVal(val + err) - 7 : mapVal(val - err) + fonts.pointLabel + 4;
          parts.push(`<text x="${(bx + barW / 2).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.pointLabel}">${escXml(fmtSci(val, 3))}</text>`);
        }
      });
      parts.push(`<text x="${(main.left + (i + 0.5) * groupW).toFixed(1)}" y="${(main.bottom + fonts.tick * 1.35).toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-size="${fonts.tick}">${escXml(labels[i])}</text>`);
    }

    parts.push(
      opts.boxFrame
        ? `<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`
        : `<polyline points="${main.left},${main.top} ${main.left},${main.bottom} ${main.right},${main.bottom}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`
    );
    for (const t of ticks) {
      const sy = mapVal(t.value);
      parts.push(`<text x="${(main.left - 10).toFixed(1)}" y="${(sy + fonts.tick * 0.35).toFixed(1)}" text-anchor="end" fill="${colors.textPrimary}" font-family="${getActiveTickFont()}" font-size="${fonts.tick}">${escXml(t.label)}</text>`);
    }

    if (opts.showLegend && seriesParsed.length > 1) {
      const lineH = Math.round(fonts.legend * 1.55);
      const maxW = Math.max(...seriesParsed.map((s) => estimateMathSvgWidth(parseMixedLatex(s.name), fonts.legend)));
      const boxW = maxW + 46;
      const boxH = seriesParsed.length * lineH + 14;
      const bx = main.right - boxW - 14;
      const by = main.top + 14;
      parts.push(`<rect x="${bx.toFixed(1)}" y="${by}" width="${boxW.toFixed(1)}" height="${boxH}" rx="4" fill="${colors.badgeBg}" stroke="${colors.badgeBorder}" stroke-width="1"/>`);
      seriesParsed.forEach((s, idx) => {
        const cy = by + 7 + lineH * (idx + 0.5);
        parts.push(`<rect x="${(bx + 12).toFixed(1)}" y="${(cy - 6).toFixed(1)}" width="16" height="12" fill="${sanitizeColor(s.color)}"/>`);
        parts.push(renderMathNodesSvg(parseMixedLatex(s.name), bx + 36, cy, fonts.legend, colors.textPrimary, { align: 'left', mathMode: false }));
      });
    }
  }

  // 非饼图 X/Y 轴标签
  if (state.kind !== 'pie') {
    if (state.xLabel.trim()) {
      parts.push(
        renderMathNodesSvg(parseMixedLatex(state.xLabel), main.left + main.width / 2, main.bottom + Math.round(fonts.tick * 1.85 + fonts.axisLabel * 0.9), fonts.axisLabel, colors.textPrimary, {
          align: 'center',
          bold: true,
          mathMode: false,
        })
      );
    }
    if (state.yLabel.trim()) {
      const yMid = main.top + main.height / 2;
      parts.push(
        renderMathNodesSvg(parseMixedLatex(state.yLabel), Math.max(22, Math.round(main.left * 0.24)), yMid, fonts.axisLabel, colors.textPrimary, {
          align: 'center',
          bold: true,
          mathMode: false,
          rotate: -90,
        })
      );
    }
  }

  parts.push(`</svg>`);
  return parts.join('\n');
  });
}
