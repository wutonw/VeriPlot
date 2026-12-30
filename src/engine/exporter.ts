import { plotPlan } from './plotPlan';
import type { MarkerShape, PlotConfig, ThemeMode, Viewport } from '../types';
import {
  type ComputedEntry,
  generateLinearTicks,
  linearAxis,
  polarRadius,
  generateLogTicks,
  generateMinorLinearTicks,
  getLineDash,
  getLogBase,
  hasRightYAxis,
  mapXToScreen,
  mapYToScreen,
  resolvePlotColors,
} from './plotLayout';
import { fmtSci } from './math';
import {
  getActiveSansFont,
  getActiveTickFont,
  parseMixedLatex,
  renderMathNodesSvg,
  withPlotFont,
} from './latexPlot';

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

function buildMarkerSvg(
  shape: MarkerShape,
  sx: number,
  sy: number,
  r: number,
  fill: string,
  stroke: string,
  strokeWidth: number,
  opacity?: number
): string {
  const op = opacity !== undefined ? ` opacity="${opacity}"` : '';
  const x = sx.toFixed(1);
  const y = sy.toFixed(1);
  switch (shape) {
    case 'square':
      return `<rect x="${(sx - r * 0.9).toFixed(1)}" y="${(sy - r * 0.9).toFixed(1)}" width="${(r * 1.8).toFixed(1)}" height="${(r * 1.8).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${op}/>`;
    case 'triangle': {
      const p1 = `${sx.toFixed(1)},${(sy - r * 1.15).toFixed(1)}`;
      const p2 = `${(sx - r * 1.05).toFixed(1)},${(sy + r * 0.85).toFixed(1)}`;
      const p3 = `${(sx + r * 1.05).toFixed(1)},${(sy + r * 0.85).toFixed(1)}`;
      return `<polygon points="${p1} ${p2} ${p3}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${op}/>`;
    }
    case 'diamond': {
      const d = r * 1.18;
      const pts = `${sx.toFixed(1)},${(sy - d).toFixed(1)} ${(sx + d).toFixed(1)},${sy.toFixed(1)} ${sx.toFixed(1)},${(sy + d).toFixed(1)} ${(sx - d).toFixed(1)},${sy.toFixed(1)}`;
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${op}/>`;
    }
    case 'cross': {
      const c = r * 0.92;
      return `<path d="M${(sx - c).toFixed(1)},${(sy - c).toFixed(1)}L${(sx + c).toFixed(1)},${(sy + c).toFixed(1)}M${(sx - c).toFixed(1)},${(sy + c).toFixed(1)}L${(sx + c).toFixed(1)},${(sy - c).toFixed(1)}" fill="none" stroke="${fill}" stroke-width="${Math.max(1.8, strokeWidth * 1.25).toFixed(1)}" stroke-linecap="round"${op}/>`;
    }
    case 'circle':
    default:
      return `<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${op}/>`;
  }
}

/**
 * 出版级纯矢量 SVG 导出器（IEEE / Nature / ACS 科研标准风格 + 双 Y 轴 + 反转轴 + 阶跃波形 + 标记形状 + 参考线标注）
 */
export function buildPlotSvg(
  entries: ComputedEntry[],
  config: PlotConfig,
  viewport: Viewport,
  uiTheme: ThemeMode,
  width = 1200,
  height = 800
): string {
  return withPlotFont(config.fontFamily, () => {
  const colors = resolvePlotColors(uiTheme, config.exportStyle);
  const isPolar = config.coordMode === 'polar';
  const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
  const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
  const invX = Boolean(config.invertX);
  const invY = Boolean(config.invertY);
  const invY2 = Boolean(config.invertY2);
  const hasRight = !isPolar && hasRightYAxis(entries);
  const logBase = getLogBase(config);
  const plan = plotPlan(width, height, entries, config, viewport);
  const { main, residual, fonts } = plan;

  const y2Vp: Viewport = {
    ...viewport,
    yMin: viewport.y2Min ?? 0,
    yMax: viewport.y2Max ?? 10,
  };

  const serifTickFont = getActiveTickFont();
  const sansFont = getActiveSansFont();
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${sansFont}">`
  );
  parts.push(`<defs>`);
  parts.push(
    `<clipPath id="mainClip"><rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}"/></clipPath>`
  );
  if (residual) {
    parts.push(
      `<clipPath id="resClip"><rect x="${residual.left}" y="${residual.top}" width="${residual.width}" height="${residual.height}"/></clipPath>`
    );
  }
  parts.push(`</defs>`);
  parts.push(`<rect width="${width}" height="${height}" fill="${colors.bg}"/>`);

  if (config.title.trim()) {
    const titleNodes = parseMixedLatex(config.title);
    parts.push(
      renderMathNodesSvg(titleNodes, width / 2, Math.round(main.top * 0.48), fonts.title, colors.textPrimary, {
        align: 'center',
        bold: true,
        mathMode: false,
      })
    );
  }

  if (isPolar) {
    const cx = main.left + main.width / 2;
    const cy = main.top + main.height / 2 + 6;
    const radius = Math.min(main.width, main.height) * 0.42;
    const rMax = viewport.rMax || 1;
    const rings = generateLinearTicks(0, rMax, 4).filter((t) => t.value > 0);

    parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius.toFixed(1)}" fill="${colors.plotBg}" stroke="${colors.axis}" stroke-width="1.5"/>`);

    for (const ring of rings) {
      const rPx = (ring.value / rMax) * radius;
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${rPx.toFixed(1)}" fill="none" stroke="${colors.grid}" stroke-dasharray="4,4" stroke-width="1.1"/>`);
      parts.push(
        `<text x="${(cx + 6).toFixed(1)}" y="${(cy - rPx + fonts.tick * 0.9).toFixed(1)}" fill="${colors.textSecondary}" font-family="${serifTickFont}" font-size="${fonts.tick}">${escXml(ring.label)}</text>`
      );
    }

    const angleLabels = ['0', 'π/6', 'π/3', 'π/2', '2π/3', '5π/6', 'π', '7π/6', '4π/3', '3π/2', '5π/3', '11π/6'];
    for (let i = 0; i < 12; i++) {
      const ang = (i * Math.PI) / 6;
      const x2 = cx + Math.cos(ang) * radius;
      const y2 = cy - Math.sin(ang) * radius;
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${colors.grid}" stroke-dasharray="4,4" stroke-width="1.1"/>`);
      const lx = cx + Math.cos(ang) * (radius + fonts.tick * 1.65);
      const ly = cy - Math.sin(ang) * (radius + fonts.tick * 1.65) + fonts.tick * 0.35;
      parts.push(
        `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${serifTickFont}" font-size="${fonts.tick}">${angleLabels[i]}</text>`
      );
    }

    for (const { curve, fit } of entries) {
      if (!curve.visible) continue;
      const dash = getLineDash(curve.lineStyle).join(',');
      if (fit.fitX.length > 1) {
        let pen = false;
        const d: string[] = [];
        for (let i = 0; i < fit.fitX.length; i++) {
          const th = fit.fitX[i];
          const rv = fit.fitY[i];
          if (!Number.isFinite(th) || !Number.isFinite(rv)) {
            pen = false;
            continue;
          }
          const r = (polarRadius(rv, config) / rMax) * radius;
          d.push(`${pen ? 'L' : 'M'}${(cx + Math.cos(th) * r).toFixed(1)},${(cy - Math.sin(th) * r).toFixed(1)}`);
          pen = true;
        }
        if (d.length > 1) {
          parts.push(`<path d="${d.join(' ')}" fill="none" stroke="${sanitizeColor(curve.color)}" stroke-width="${(curve.lineWidth * 1.15).toFixed(1)}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
        }
      } else if (curve.fitType === 'line' && fit.x.length > 1) {
        const d = fit.x
          .map((th, i) => {
            const r = (polarRadius(fit.y[i], config) / rMax) * radius;
            return `${i === 0 ? 'M' : 'L'}${(cx + Math.cos(th) * r).toFixed(1)},${(cy - Math.sin(th) * r).toFixed(1)}`;
          })
          .join(' ');
        parts.push(`<path d="${d}" fill="none" stroke="${sanitizeColor(curve.color)}" stroke-width="${(curve.lineWidth * 1.15).toFixed(1)}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
      }
      const excluded = new Set(curve.excludedIndices);
      const mr = Math.max(0, curve.markerSize * fonts.scale);
      const shape = curve.markerShape ?? 'circle';
      for (let i = 0; i < fit.x.length; i++) {
        const r = (polarRadius(fit.y[i], config) / rMax) * radius;
        const px = cx + Math.cos(fit.x[i]) * r;
        const py = cy - Math.sin(fit.x[i]) * r;
        if (mr > 0) {
          parts.push(
            excluded.has(i)
              ? buildMarkerSvg(shape, px, py, mr, colors.plotBg, sanitizeColor(curve.color), 1.6, 0.45)
              : buildMarkerSvg(shape, px, py, mr, sanitizeColor(curve.color), colors.plotBg, 1.4)
          );
        }
      }
    }
  } else {
    parts.push(`<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="${colors.plotBg}"/>`);

    const xAxis = isLogX ? {ticks: [], suffix: ''} : linearAxis(viewport.xMin, viewport.xMax, 7);
    const xTicks = isLogX ? generateLogTicks(viewport.xMin, viewport.xMax, logBase) : xAxis.ticks;
    const yAxis = isLogY ? {ticks: [], suffix: ''} : linearAxis(viewport.yMin, viewport.yMax, 6);
    const yTicks = isLogY ? generateLogTicks(viewport.yMin, viewport.yMax, logBase) : yAxis.ticks;
    const y2Axis = !hasRight ? {ticks: [], suffix: ''} : linearAxis(y2Vp.yMin, y2Vp.yMax, 6);
    const y2Ticks = hasRight ? y2Axis.ticks : [];
    const xMinors = !isLogX ? generateMinorLinearTicks(xTicks, viewport.xMin, viewport.xMax) : [];
    const yMinors = !isLogY ? generateMinorLinearTicks(yTicks, viewport.yMin, viewport.yMax) : [];

    if (config.showGrid) {
      const gridDashAttr = config.exportStyle === 'report' ? '' : 'stroke-dasharray="4,4"';
      const gridWidth = config.exportStyle === 'report' ? '1.4' : '1';
      for (const t of xTicks) {
        const sx = mapXToScreen(t.value, main, viewport, isLogX, invX);
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.bottom}" stroke="${colors.grid}" ${gridDashAttr} stroke-width="${gridWidth}"/>`);
      }
      for (const t of yTicks) {
        const sy = mapYToScreen(t.value, main, viewport, isLogY, invY);
        parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.right}" y2="${sy.toFixed(1)}" stroke="${colors.grid}" ${gridDashAttr} stroke-width="${gridWidth}"/>`);
      }
    }

    if (config.boldZeroAxis) {
      if (!isLogX && viewport.xMin <= 0 && viewport.xMax >= 0) {
        const sx = mapXToScreen(0, main, viewport, false, invX);
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.bottom}" stroke="${colors.zeroAxis}" stroke-width="1.8"/>`);
      }
      if (!isLogY && viewport.yMin <= 0 && viewport.yMax >= 0) {
        const sy = mapYToScreen(0, main, viewport, false, invY);
        parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.right}" y2="${sy.toFixed(1)}" stroke="${colors.zeroAxis}" stroke-width="1.8"/>`);
      }
    }

    // 曲线与数据点
    parts.push(`<g clip-path="url(#mainClip)">`);
    for (const { curve, fit } of entries) {
      if (!curve.visible) continue;
      const isRight = curve.yAxis === 'right';
      const cVp = isRight ? y2Vp : viewport;
      const cLogY = isRight ? false : isLogY;
      const cInvY = isRight ? invY2 : invY;
      const dash = getLineDash(curve.lineStyle).join(',');
      const lw = (curve.lineWidth * Math.max(1, fonts.scale)).toFixed(1);

      if (fit.fitX.length > 1) {
        const segs: string[] = [];
        let pen = false;
        let prevSy = NaN;
        for (let i = 0; i < fit.fitX.length; i++) {
          const xv = fit.fitX[i];
          const yv = fit.fitY[i];
          if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) {
            pen = false;
            prevSy = NaN;
            continue;
          }
          const sx = mapXToScreen(xv, main, viewport, isLogX, invX);
          const sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);
          if (Number.isFinite(prevSy) && Math.abs(sy - prevSy) > main.height * 2.2) {
            pen = false;
          }
          segs.push(`${pen ? 'L' : 'M'}${sx.toFixed(1)},${sy.toFixed(1)}`);
          pen = true;
          prevSy = sy;
        }
        if (segs.length > 1) {
          parts.push(`<path d="${segs.join(' ')}" fill="none" stroke="${sanitizeColor(curve.color)}" stroke-width="${lw}" stroke-linecap="round" stroke-linejoin="round" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
        }
      } else if ((curve.fitType === 'line' || curve.fitType === 'step') && fit.x.length > 1) {
        const segs: string[] = [];
        let pen = false;
        let prevSy = NaN;
        for (let i = 0; i < fit.x.length; i++) {
          const xv = fit.x[i];
          const yv = fit.y[i];
          if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) {
            pen = false;
            prevSy = NaN;
            continue;
          }
          const sx = mapXToScreen(xv, main, viewport, isLogX, invX);
          const sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);
          if (pen && curve.fitType === 'step') {
            segs.push(`L${sx.toFixed(1)},${prevSy.toFixed(1)} L${sx.toFixed(1)},${sy.toFixed(1)}`);
          } else {
            segs.push(`${pen ? 'L' : 'M'}${sx.toFixed(1)},${sy.toFixed(1)}`);
          }
          pen = true;
          prevSy = sy;
        }
        if (segs.length > 1) {
          parts.push(`<path d="${segs.join(' ')}" fill="none" stroke="${sanitizeColor(curve.color)}" stroke-width="${lw}" stroke-linecap="round" stroke-linejoin="round" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
        }
      }

      const excluded = new Set(curve.excludedIndices);
      const mr = curve.kind === 'formula' ? 0 : Math.max(0, curve.markerSize * Math.max(0.95, fonts.scale));
      const shape = curve.markerShape ?? 'circle';
      for (let i = 0; i < fit.x.length; i++) {
        const xv = fit.x[i];
        const yv = fit.y[i];
        if ((isLogX && xv <= 0) || (cLogY && yv <= 0) || !Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const sx = mapXToScreen(xv, main, viewport, isLogX, invX);
        const sy = mapYToScreen(yv, main, cVp, cLogY, cInvY);
        const err = fit.errY[i] ?? 0;
        if (err > 0) {
          const yTop = mapYToScreen(yv + err, main, cVp, cLogY, cInvY);
          const yBot = mapYToScreen(cLogY ? Math.max(1e-9, yv - err) : yv - err, main, cVp, cLogY, cInvY);
          const cap = 4.5 * fonts.scale;
          parts.push(`<line x1="${sx.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${sx.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="${sanitizeColor(curve.color)}" stroke-width="1.4" opacity="0.72"/>`);
          parts.push(`<line x1="${(sx - cap).toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${(sx + cap).toFixed(1)}" y2="${yTop.toFixed(1)}" stroke="${sanitizeColor(curve.color)}" stroke-width="1.4" opacity="0.72"/>`);
          parts.push(`<line x1="${(sx - cap).toFixed(1)}" y1="${yBot.toFixed(1)}" x2="${(sx + cap).toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="${sanitizeColor(curve.color)}" stroke-width="1.4" opacity="0.72"/>`);
        }
        if (mr > 0) {
          parts.push(
            excluded.has(i)
              ? buildMarkerSvg(shape, sx, sy, mr, colors.plotBg, sanitizeColor(curve.color), 1.7, 0.45)
              : buildMarkerSvg(shape, sx, sy, mr, sanitizeColor(curve.color), colors.plotBg, 1.4)
          );
        }

        if ((curve.showXValues || curve.showYValues) && i % curve.labelInterval === 0) {
          const lbl =
            curve.showXValues && curve.showYValues
              ? `(${fmtSci(xv, 2)}, ${fmtSci(yv, 2)})`
              : curve.showXValues
                ? fmtSci(xv, 2)
                : fmtSci(yv, 2);
          parts.push(
            `<text x="${sx.toFixed(1)}" y="${(sy - mr - 6).toFixed(1)}" text-anchor="middle" fill="${sanitizeColor(curve.color)}" font-family="${serifTickFont}" font-size="${fonts.pointLabel}">${escXml(lbl)}</text>`
          );
        }
      }
    }

    // 参考线与特征峰标注
    const anns = config.annotations ?? [];
    for (let idx = 0; idx < anns.length; idx++) {
      const ann = anns[idx];
      const ac = sanitizeColor(ann.color, colors.textSecondary);
      const annFs = Math.round(fonts.pointLabel * 0.96);
      if (ann.type === 'vline' && typeof ann.x === 'number' && Number.isFinite(ann.x)) {
        if (isLogX && ann.x <= 0) continue;
        const sx = mapXToScreen(ann.x, main, viewport, isLogX, invX);
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.bottom}" stroke="${ac}" stroke-dasharray="5,4" stroke-width="1.25" opacity="0.82"/>`);
        if (ann.label.trim()) {
          const ly = main.top + 16 + (idx % 3) * (annFs * 1.35);
          const nearRight = sx > main.right - 90;
          parts.push(
            renderMathNodesSvg(parseMixedLatex(ann.label), sx + (nearRight ? -6 : 6), ly, annFs, ac, {
              align: nearRight ? 'right' : 'left',
              mathMode: false,
            })
          );
        }
      } else if (ann.type === 'hline' && typeof ann.y === 'number' && Number.isFinite(ann.y)) {
        const useR = ann.yAxis === 'right' && hasRight;
        const cVp = useR ? y2Vp : viewport;
        const cLogY = useR ? false : isLogY;
        const cInvY = useR ? invY2 : invY;
        if (cLogY && ann.y <= 0) continue;
        const sy = mapYToScreen(ann.y, main, cVp, cLogY, cInvY);
        parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.right}" y2="${sy.toFixed(1)}" stroke="${ac}" stroke-dasharray="5,4" stroke-width="1.25" opacity="0.82"/>`);
        if (ann.label.trim()) {
          parts.push(
            renderMathNodesSvg(parseMixedLatex(ann.label), main.right - 8, sy - annFs * 0.55, annFs, ac, {
              align: 'right',
              mathMode: false,
            })
          );
        }
      } else if (ann.type === 'point' && typeof ann.x === 'number' && typeof ann.y === 'number') {
        const useR = ann.yAxis === 'right' && hasRight;
        const cVp = useR ? y2Vp : viewport;
        const cLogY = useR ? false : isLogY;
        const cInvY = useR ? invY2 : invY;
        const sx = mapXToScreen(ann.x, main, viewport, isLogX, invX);
        const sy = mapYToScreen(ann.y, main, cVp, cLogY, cInvY);
        parts.push(`<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="5" fill="none" stroke="${ac}" stroke-width="1.6"/>`);
        if (ann.label.trim()) {
          parts.push(
            renderMathNodesSvg(parseMixedLatex(ann.label), sx + 8, sy - 10, annFs, ac, {
              align: 'left',
              mathMode: false,
            })
          );
        }
      }
    }
    parts.push(`</g>`);

    // 坐标框与刻度
    if (config.boxFrame || hasRight) {
      parts.push(`<rect x="${main.left}" y="${main.top}" width="${main.width}" height="${main.height}" fill="none" stroke="${colors.axis}" stroke-width="1.6"/>`);
    } else {
      parts.push(`<line x1="${main.left}" y1="${main.bottom}" x2="${main.right}" y2="${main.bottom}" stroke="${colors.axis}" stroke-width="1.6"/>`);
      parts.push(`<line x1="${main.left}" y1="${main.top}" x2="${main.left}" y2="${main.bottom}" stroke="${colors.axis}" stroke-width="1.6"/>`);
    }

    const majorLen = Math.round(6.5 * fonts.scale);
    const minorLen = Math.round(3.5 * fonts.scale);

    for (const v of xMinors) {
      const sx = mapXToScreen(v, main, viewport, false, invX);
      parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.bottom}" x2="${sx.toFixed(1)}" y2="${main.bottom - minorLen}" stroke="${colors.axis}" stroke-width="1"/>`);
      if (config.boxFrame) {
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.top + minorLen}" stroke="${colors.axis}" stroke-width="1"/>`);
      }
    }
    for (const v of yMinors) {
      const sy = mapYToScreen(v, main, viewport, false, invY);
      parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.left + minorLen}" y2="${sy.toFixed(1)}" stroke="${colors.axis}" stroke-width="1"/>`);
      if (config.boxFrame && !hasRight) {
        parts.push(`<line x1="${main.right}" y1="${sy.toFixed(1)}" x2="${main.right - minorLen}" y2="${sy.toFixed(1)}" stroke="${colors.axis}" stroke-width="1"/>`);
      }
    }

    for (const t of xTicks) {
      const sx = mapXToScreen(t.value, main, viewport, isLogX, invX);
      parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.bottom}" x2="${sx.toFixed(1)}" y2="${main.bottom - majorLen}" stroke="${colors.axis}" stroke-width="1.4"/>`);
      if (config.boxFrame) {
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${main.top}" x2="${sx.toFixed(1)}" y2="${main.top + majorLen}" stroke="${colors.axis}" stroke-width="1.4"/>`);
      }
      if (!residual) {
        parts.push(
          `<text x="${sx.toFixed(1)}" y="${(main.bottom + fonts.tick * 1.35).toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${serifTickFont}" font-size="${fonts.tick}">${escXml(t.label)}</text>`
        );
      }
    }

    for (const t of yTicks) {
      const sy = mapYToScreen(t.value, main, viewport, isLogY, invY);
      parts.push(`<line x1="${main.left}" y1="${sy.toFixed(1)}" x2="${main.left + majorLen}" y2="${sy.toFixed(1)}" stroke="${colors.axis}" stroke-width="1.4"/>`);
      if (config.boxFrame && !hasRight) {
        parts.push(`<line x1="${main.right}" y1="${sy.toFixed(1)}" x2="${main.right - majorLen}" y2="${sy.toFixed(1)}" stroke="${colors.axis}" stroke-width="1.4"/>`);
      }
      parts.push(
        `<text x="${(main.left - 10).toFixed(1)}" y="${(sy + fonts.tick * 0.35).toFixed(1)}" text-anchor="end" fill="${colors.textPrimary}" font-family="${serifTickFont}" font-size="${fonts.tick}">${escXml(t.label)}</text>`
      );
    }

    // 右 Y 轴刻度与标签
    if (hasRight) {
      const rightEntries = entries.filter((e) => e.curve.visible && e.curve.yAxis === 'right');
      const rColor =
        rightEntries.length === 1
          ? sanitizeColor(rightEntries[0].curve.color, colors.textPrimary)
          : colors.axis;
      parts.push(`<line x1="${main.right}" y1="${main.top}" x2="${main.right}" y2="${main.bottom}" stroke="${rColor}" stroke-width="1.6"/>`);
      for (const t of y2Ticks) {
        const sy = mapYToScreen(t.value, main, y2Vp, false, invY2);
        parts.push(`<line x1="${main.right}" y1="${sy.toFixed(1)}" x2="${main.right - majorLen}" y2="${sy.toFixed(1)}" stroke="${rColor}" stroke-width="1.4"/>`);
        parts.push(
          `<text x="${(main.right + 10).toFixed(1)}" y="${(sy + fonts.tick * 0.35).toFixed(1)}" text-anchor="start" fill="${rColor}" font-family="${serifTickFont}" font-size="${fonts.tick}">${escXml(t.label)}</text>`
        );
      }
      const y2Lbl = (config.y2Label?.trim() || 'Y2') + y2Axis.suffix;
      parts.push(
        renderMathNodesSvg(parseMixedLatex(y2Lbl), plan.axisWidth - Math.max(20, Math.round((plan.axisWidth - main.right) * 0.24)), main.top + main.height / 2, fonts.axisLabel, rColor, {
          align: 'center',
          bold: true,
          mathMode: false,
          rotate: 90,
        })
      );
    }

    // 残差子图
    if (residual) {
      parts.push(`<rect x="${residual.left}" y="${residual.top}" width="${residual.width}" height="${residual.height}" fill="${colors.plotBg}"/>`);
      let maxAbsR = 0;
      for (const { curve, fit } of entries) {
        if (!curve.visible) continue;
        for (const r of fit.residuals) {
          if (Number.isFinite(r)) maxAbsR = Math.max(maxAbsR, Math.abs(r));
        }
      }
      const rLim = maxAbsR > 0 ? maxAbsR * 1.28 : 1;
      const resVp: Viewport = { ...viewport, yMin: -rLim, yMax: rLim };
      const yZero = mapYToScreen(0, residual, resVp, false, false);
      const rPow = Math.pow(10, Math.floor(Math.log10(maxAbsR > 0 ? maxAbsR : 1)));
      const rStepBase = rPow * 0.2;
      const rTickRaw = maxAbsR > 0 ? Math.max(rStepBase, Math.round((maxAbsR * 0.85) / rStepBase) * rStepBase) : 0.5;
      const rTick = Math.min(rLim * 0.9, rTickRaw);
      const fmtResTick = (v: number) => (Math.abs(v) < 1e-12 ? '0' : Number(v.toPrecision(2)).toString());
      const resTickFs = Math.round(fonts.tick * 0.84);
      parts.push(`<line x1="${residual.left}" y1="${yZero.toFixed(1)}" x2="${residual.right}" y2="${yZero.toFixed(1)}" stroke="${colors.axis}" stroke-dasharray="4,4" stroke-width="1.1"/>`);
      for (const tv of [rTick, 0, -rTick]) {
        const ty = mapYToScreen(tv, residual, resVp, false, false);
        parts.push(`<line x1="${residual.left}" y1="${ty.toFixed(1)}" x2="${(residual.left + majorLen * 0.72).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${colors.axis}" stroke-width="1.2"/>`);
        if (config.boxFrame) {
          parts.push(`<line x1="${residual.right}" y1="${ty.toFixed(1)}" x2="${(residual.right - majorLen * 0.72).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${colors.axis}" stroke-width="1.2"/>`);
        }
        parts.push(`<text x="${(residual.left - 9).toFixed(1)}" y="${(ty + resTickFs * 0.34).toFixed(1)}" text-anchor="end" fill="${colors.textPrimary}" font-family="${serifTickFont}" font-size="${resTickFs}">${escXml(fmtResTick(tv))}</text>`);
      }
      parts.push(
        renderMathNodesSvg(parseMixedLatex('残差 $\\Delta y$'), residual.left + 10, residual.top + fonts.tick * 0.9, Math.round(fonts.tick * 0.85), colors.textSecondary, {
          align: 'left',
          mathMode: false,
        })
      );

      parts.push(`<g clip-path="url(#resClip)">`);
      for (const { curve, fit } of entries) {
        if (!curve.visible || fit.residuals.length === 0) continue;
        const excluded = new Set(curve.excludedIndices);
        for (let i = 0; i < fit.x.length; i++) {
          if (excluded.has(i) || (isLogX && fit.x[i] <= 0)) continue;
          const sx = mapXToScreen(fit.x[i], residual, viewport, isLogX, invX);
          const sy = mapYToScreen(fit.residuals[i] ?? 0, residual, resVp, false, false);
          parts.push(`<line x1="${sx.toFixed(1)}" y1="${yZero.toFixed(1)}" x2="${sx.toFixed(1)}" y2="${sy.toFixed(1)}" stroke="${sanitizeColor(curve.color)}" stroke-width="1.5" opacity="0.65"/>`);
          parts.push(`<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="4" fill="${sanitizeColor(curve.color)}"/>`);
        }
      }
      parts.push(`</g>`);

      if (config.boxFrame) {
        parts.push(`<rect x="${residual.left}" y="${residual.top}" width="${residual.width}" height="${residual.height}" fill="none" stroke="${colors.axis}" stroke-width="1.5"/>`);
      } else {
        parts.push(`<line x1="${residual.left}" y1="${residual.bottom}" x2="${residual.right}" y2="${residual.bottom}" stroke="${colors.axis}" stroke-width="1.5"/>`);
      }

      for (const t of xTicks) {
        const sx = mapXToScreen(t.value, residual, viewport, isLogX, invX);
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${residual.bottom}" x2="${sx.toFixed(1)}" y2="${residual.bottom - majorLen}" stroke="${colors.axis}" stroke-width="1.4"/>`);
        parts.push(
          `<text x="${sx.toFixed(1)}" y="${(residual.bottom + fonts.tick * 1.35).toFixed(1)}" text-anchor="middle" fill="${colors.textPrimary}" font-family="${serifTickFont}" font-size="${fonts.tick}">${escXml(t.label)}</text>`
        );
      }
    }

    const xAxisBottom = residual ? residual.bottom : main.bottom;
    if (config.xLabel.trim() || xAxis.suffix) {
      const xNodes = parseMixedLatex(config.xLabel + xAxis.suffix);
      parts.push(
        renderMathNodesSvg(xNodes, main.left + main.width / 2, xAxisBottom + Math.round(fonts.tick * 1.85 + fonts.axisLabel * 0.9), fonts.axisLabel, colors.textPrimary, {
          align: 'center',
          bold: true,
          mathMode: false,
        })
      );
    }
    if (config.yLabel.trim() || yAxis.suffix) {
      const yNodes = parseMixedLatex(config.yLabel + yAxis.suffix);
      const yMid = main.top + main.height / 2;
      const yLabelX = Math.max(22, Math.round(main.left * 0.24));
      parts.push(
        renderMathNodesSvg(yNodes, yLabelX, yMid, fonts.axisLabel, colors.textPrimary, {
          align: 'center',
          bold: true,
          mathMode: false,
          rotate: -90,
        })
      );
    }
  }

  // 图内 LaTeX 公式注释框
  if (plan.formulas.length) {
    const { x: bx, y: by, w: boxW, h: boxH } = plan.formulaBox;
    const lineH = plan.formulaStep;
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by}" width="${boxW.toFixed(1)}" height="${boxH}" rx="4" fill="${colors.badgeBg}" stroke="${colors.badgeBorder}" stroke-width="1"/>`);
    plan.formulas.forEach((it, idx) => {
      if (it.brace) {
        const mid = by + 7 + lineH * (idx + it.brace / 2);
        parts.push('<text transform="translate(' + (bx+11) + ' ' + mid + ') scale(1 ' + (it.brace*1.28) + ')" dominant-baseline="central" font-size="' + fonts.formula + '" font-family="serif" fill="' + it.color + '">{</text>');
      }
      parts.push(
        renderMathNodesSvg(it.nodes, bx + 14 + it.indent * fonts.formula, by + 7 + lineH * (idx + 0.52), fonts.formula, it.color, {
          align: 'left',
          mathMode: true,
        })
      );
    });
  }

  // 图例框（支持 4 角定位 + 5 种标记形状 + 纯公式曲线仅画线型）
  const visibleEntries = plan.legend;
  if (visibleEntries.length) {
    const {x: bx, y: by, w: boxW, h: boxH} = plan.legendBox;
    const lineH = plan.legendStep;
    const sampleW = 34;
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH}" rx="4" fill="${colors.badgeBg}" stroke="${colors.badgeBorder}" stroke-width="1"/>`);
    visibleEntries.forEach((e, idx) => {
      const cy = by + 7 + lineH * (idx + 0.5);
      const dash = getLineDash(e.curve.lineStyle).join(',');
      if (e.curve.fitType !== 'scatter') {
        parts.push(`<line x1="${(bx + 12).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(bx + 12 + sampleW - 6).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${e.curve.color}" stroke-width="2.2" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
      }
      if (e.curve.kind !== 'formula' && (e.curve.markerSize ?? 5.0) > 0) {
        parts.push(
          buildMarkerSvg(e.curve.markerShape ?? 'circle', bx + 12 + (sampleW - 6) / 2, cy, 4.2, sanitizeColor(e.curve.color), colors.badgeBg, 1.0)
        );
      }
      parts.push(
        renderMathNodesSvg(parseMixedLatex(e.curve.name), bx + 14 + sampleW, cy, fonts.legend, colors.textPrimary, {
          align: 'left',
          mathMode: false,
        })
      );
    });
  }

  parts.push(`</svg>`);
  return parts.join('\n');
  });
}

/**
 * 通用高分辨率离屏 Canvas2D 直接导出 PNG
 */
export async function renderDirectCanvasToPngBlob(
  width: number,
  height: number,
  scale: number,
  drawFn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('无法创建 2D 画布上下文'));
      return;
    }
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawFn(ctx, width, height);
    ctx.restore();
    canvas.toBlob((blob) => {
      if (blob && blob.size > 0) resolve(blob);
      else reject(new Error('生成 PNG 失败'));
    }, 'image/png');
  });
}

export function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
