import { plotPlan } from './engine/plotPlan';
import { measureMathNodes, parseMixedLatex } from './engine/latexPlot';
import { printLayout, pngDensity, sizeSvg } from './engine/printLayout';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppMode,
  CoordMode,
  CurveSeries,
  ExportPresetId,
  ExportStyle,
  Field3DState,
  LegendPosition,
  PlotAnnotation,
  PlotConfig,
  StatsState,
  ThemeMode,
  Viewport,
} from './types';
import { computeCurveSync, formatArrayToText, parseCsvTable, parseSeriesWithConstants } from './engine/math';
import {
  computeAutoViewport,
  EXPORT_PRESETS,
  hasRightYAxis,
  resolveExportSize,
} from './engine/plotLayout';
import { buildPlotSvg, renderDirectCanvasToPngBlob, triggerBrowserDownload } from './engine/exporter';
import { buildStatsSvg, computeHistogram, drawStatsCanvas } from './engine/statsPlot';
import { buildField3DSvg, drawField3DCanvas, evaluateSurfaceGrid } from './engine/field3dPlot';
import {
  createEmptyCurve,
  createFormulaCurve,
  DEFAULT_CONFIG,
  DEFAULT_FIELD3D_STATE,
  DEFAULT_STATS_STATE,
  EXPERIMENT_PRESETS,
  FIELD3D_PRESETS,
  pickNextSeriesIdentity,
  SERIES_PALETTE,
  STATS_PRESETS,
} from './engine/presets';
import {
  blobToBase64,
  desktopCompleteRenderTask,
  desktopCopyPng,
  desktopFailRenderTask,
  desktopFinishBatchTask,
  desktopGetStartupTask,
  desktopLoadState,
  desktopOpenCsv,
  desktopOpenProject,
  desktopPollWatchedFile,
  desktopSaveRaster,
  desktopSaveState,
  desktopSaveText,
  desktopWriteBatchItem,
  isTauriDesktop,
} from './engine/bridge';
import {
  normalizeProjectOrApiInput,
  serializeStateToApiDocV1,
} from './api/schema';
import { attachDrawLogicAPI, type CameraPreset3D } from './api/runtime';
import { SPRING_DRAG, stepSpring, useAutoResetFeedback } from './utils/spring';
import { PlotCanvas, renderPlot2DToCanvas } from './components/PlotCanvas';
import { CurveCard } from './components/CurveCard';
import { StatsPanel } from './components/StatsPanel';
import { Field3DPanel } from './components/Field3DPanel';
import { UnifiedAuxCanvas } from './components/UnifiedAuxCanvas';
import { FeedbackActionButton, SmoothCollapse, SpringSwitch, StreamText } from './components/Primitives';
import {
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconImage,
  IconMoon,
  IconPlus,
  IconReset,
  IconResiduals,
  IconSliders,
  IconSpark,
  IconSun,
} from './components/Icons';

const STORAGE_KEY = 'draw_logic_v2_sci_state';
const LAYOUT_STORAGE_KEY = 'draw_logic_v2_layout';
const STATE_SCHEMA_VERSION = 5;
const DEFAULT_SIDEBAR_WIDTH = 416;

function clampSidebarWidth(w: number): number {
  const maxAllowed =
    typeof window !== 'undefined' ? Math.min(600, Math.max(360, window.innerWidth - 360)) : 560;
  return Math.round(Math.min(maxAllowed, Math.max(310, w)));
}

function loadSavedLayoutPrefs(): { sidebarWidth: number; customPalette: string[] } {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        sidebarWidth:
          typeof parsed?.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth)
            ? clampSidebarWidth(parsed.sidebarWidth)
            : DEFAULT_SIDEBAR_WIDTH,
        customPalette: Array.isArray(parsed?.customPalette)
          ? parsed.customPalette.filter((x: unknown): x is string => typeof x === 'string')
          : [],
      };
    }
  } catch {
    // 忽略读取失败
  }
  return { sidebarWidth: DEFAULT_SIDEBAR_WIDTH, customPalette: [] };
}

function loadInitialState(): {
  appMode: AppMode;
  config: PlotConfig;
  curves: CurveSeries[];
  statsState: StatsState;
  field3dState: Field3DState;
  theme: ThemeMode;
  sidebarWidth: number;
  customPalette: string[];
} {
  const layoutPrefs = loadSavedLayoutPrefs();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        parsed?.schemaVersion === STATE_SCHEMA_VERSION &&
        parsed?.config?.autoSave !== false &&
        Array.isArray(parsed?.curves)
      ) {
        return {
          appMode: parsed.appMode === 'stats' || parsed.appMode === '3d' ? parsed.appMode : '2d',
          config: { ...DEFAULT_CONFIG, ...parsed.config },
          curves: parsed.curves,
          statsState: { ...DEFAULT_STATS_STATE, ...parsed.statsState },
          field3dState: { ...DEFAULT_FIELD3D_STATE, ...parsed.field3dState },
          theme: parsed.theme === 'dark' ? 'dark' : 'light',
          sidebarWidth:
            typeof parsed.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth)
              ? clampSidebarWidth(parsed.sidebarWidth)
              : layoutPrefs.sidebarWidth,
          customPalette: Array.isArray(parsed.customPalette) ? parsed.customPalette : layoutPrefs.customPalette,
        };
      }
    }
  } catch {
    // 忽略损坏缓存，回退至示例实验
  }
  // 首次启动进入干净专业空白工作台，不再强制塞入教学假数据
  return {
    appMode: '2d',
    config: { ...DEFAULT_CONFIG },
    curves: [createEmptyCurve(0, { name: '数据 1' })],
    statsState: DEFAULT_STATS_STATE,
    field3dState: DEFAULT_FIELD3D_STATE,
    theme: 'light',
    sidebarWidth: layoutPrefs.sidebarWidth,
    customPalette: layoutPrefs.customPalette,
  };
}

export const App: React.FC = () => {
  const initial = useMemo(() => loadInitialState(), []);
  const [appMode, setAppMode] = useState<AppMode>(initial.appMode);
  const [theme, setTheme] = useState<ThemeMode>(initial.theme);
  const [config, setConfig] = useState<PlotConfig>(initial.config);
  const [curves, setCurves] = useState<CurveSeries[]>(initial.curves);
  const [statsState, setStatsState] = useState<StatsState>(initial.statsState);
  const [field3dState, setField3dState] = useState<Field3DState>(initial.field3dState);
  const [customPalette, setCustomPalette] = useState<string[]>(initial.customPalette);

  const handleSaveCustomColor = (hex: string) => {
    const norm = hex.toLowerCase();
    setCustomPalette((prev) => (prev.includes(norm) ? prev : [...prev.slice(-15), norm]));
    notify(`已收藏自定义颜色 ${norm}`);
  };

  const handleRemoveCustomColor = (hex: string) => {
    const norm = hex.toLowerCase();
    setCustomPalette((prev) => prev.filter((c) => c !== norm));
    notify(`已移除收藏色 ${norm}`);
  };

  const [viewportOverride, setViewportOverride] = useState<Viewport | null>(null);
  const [cursorReadout, setCursorReadout] = useState<string | null>(null);
  const [field3dCursorReadout, setField3dCursorReadout] = useState<string | null>(null);

  const [axisDrawerOpen, setAxisDrawerOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [printDpi, setPrintDpi] = useState(600);
  const [printGray, setPrintGray] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [apiJsonText, setApiJsonText] = useState('');
  const [apiError, setApiError] = useState<string | null>(null);

  // 侧边栏拖拽宽度 + 过阻尼弹簧 (1200/80) + 记忆上次调整位置
  const [sidebarWidth, setSidebarWidth] = useState(initial.sidebarWidth);
  const [splitterActive, setSplitterActive] = useState(false);
  const sidebarTargetRef = useRef(initial.sidebarWidth);
  const sidebarVelRef = useRef(0);
  const sidebarValRef = useRef(initial.sidebarWidth);
  const sidebarRafRef = useRef<number | null>(null);

  // 曲线卡片拖拽重排 + 过阻尼弹簧 (1200/80)
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const dragStateRef = useRef<{
    id: string;
    startY: number;
    targetDy: number;
    curDy: number;
    velY: number;
    lastSwapY: number;
    raf: number | null;
  } | null>(null);

  // 全局 Toast（带 2.5s 自动淡出）+ 一键清空重置单步撤销快照
  const [toastMsg, setToastMsg] = useState('');
  const [undoResetSnapshot, setUndoResetSnapshot] = useState<
    | { mode: '2d'; config: PlotConfig; curves: CurveSeries[]; viewportOverride: Viewport | null }
    | { mode: 'stats'; statsState: StatsState }
    | { mode: '3d'; field3dState: Field3DState }
    | null
  >(null);
  const toastFeedback = useAutoResetFeedback(3200);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);

  // 参考线/特征峰标注快捷输入状态
  const [annType, setAnnType] = useState<'vline' | 'hline'>('vline');
  const [annPos, setAnnPos] = useState('');
  const [annLabel, setAnnLabel] = useState('');

  const notify = (msg: string, keepUndo = false) => {
    if (!keepUndo) setUndoResetSnapshot(null);
    setToastMsg(msg);
    toastFeedback.trigger();
  };

  const handleResetCurrentMode = () => {
    if (appMode === '2d') {
      setUndoResetSnapshot({ mode: '2d', config, curves, viewportOverride });
      setConfig((p) => ({
        ...DEFAULT_CONFIG,
        exportStyle: p.exportStyle,
        fontScale: p.fontScale,
        autoSave: p.autoSave,
      }));
      setCurves([createEmptyCurve(0, { name: '曲线 1' })]);
      setViewportOverride(null);
      setCursorReadout(null);
      setAnnPos('');
      setAnnLabel('');
      notify('已清空并重置二维图表', true);
    } else if (appMode === 'stats') {
      setUndoResetSnapshot({ mode: 'stats', statsState });
      setStatsState((p) => ({ ...DEFAULT_STATS_STATE, kind: p.kind }));
      notify('已清空并重置统计图表', true);
    } else {
      setUndoResetSnapshot({ mode: '3d', field3dState });
      setField3dState((p) => ({ ...DEFAULT_FIELD3D_STATE, kind: p.kind, exprZ: '' }));
      setField3dCursorReadout(null);
      notify('已清空并重置三维 / 场图', true);
    }
  };

  const handleUndoReset = () => {
    if (!undoResetSnapshot) return;
    if (undoResetSnapshot.mode === '2d') {
      setAppMode('2d');
      setConfig(undoResetSnapshot.config);
      setCurves(undoResetSnapshot.curves);
      setViewportOverride(undoResetSnapshot.viewportOverride);
    } else if (undoResetSnapshot.mode === 'stats') {
      setAppMode('stats');
      setStatsState(undoResetSnapshot.statsState);
    } else {
      setAppMode('3d');
      setField3dState(undoResetSnapshot.field3dState);
    }
    setUndoResetSnapshot(null);
    notify('已撤销重置，恢复刚才内容');
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // 桌面端行为净化 + CLI 启动任务 (--open / --render) + 本地磁盘状态恢复
  useEffect(() => {
    if (!isTauriDesktop()) return;

    let cancelled = false;
    let watchTimer: number | null = null;
    (async () => {
      const task = await desktopGetStartupTask();
      if (cancelled) return;

      const buildReportJson = (
        norm: ReturnType<typeof normalizeProjectOrApiInput>,
        outputFormat: 'png' | 'svg' | 'tiff',
        width: number,
        height: number
      ): { reportJson: string; analysisOk: boolean; invalidLogPoints: number } => {
        const outputKind: 'raster' | 'vector' | 'hybrid' =
          outputFormat !== 'svg'
            ? 'raster'
            : norm.appMode === '3d' && norm.field3dState.kind !== 'scatter3'
              ? 'hybrid'
              : 'vector';
        if (norm.appMode === '2d') {
          const rEntries = norm.curves.map((c) => ({ curve: c, fit: computeCurveSync(c, norm.config) }));
          const vp = computeAutoViewport(rEntries, norm.config);
          const isPolar = norm.config.coordMode === 'polar';
          const isLogX = norm.config.coordMode === 'log-x' || norm.config.coordMode === 'log-xy';
          const isLogY = norm.config.coordMode === 'log-y' || norm.config.coordMode === 'log-xy';
          const hasRight = !isPolar && hasRightYAxis(rEntries);
          const {main, fonts, quality} = plotPlan(width,height,rEntries,norm.config,vp);
          let invalidLogPoints = 0;
          let pointsOutsideViewport = 0;
          const ctx = document.createElement('canvas').getContext('2d')!;
          const measure = (s: string, size: number, bold = true) =>
            measureMathNodes(ctx, parseMixedLatex(s), size, bold, false);
          const labelClipped =
            measure(norm.config.title, fonts.title) > width - 8 ||
            (!isPolar && (
              measure(norm.config.xLabel, fonts.axisLabel) > 2 * Math.min((main.left + main.width / 2), width - (main.left + main.width / 2)) ||
              measure(norm.config.yLabel, fonts.axisLabel) > height ||
              (hasRight && measure(norm.config.y2Label ?? '', fonts.axisLabel) > height)
            )) ||
            quality.boxClipped;
          const y2Vp: Viewport = { ...vp, yMin: vp.y2Min ?? 0, yMax: vp.y2Max ?? 10 };

          let analysisOk = true;
          let errorCode: string | null = null;
          for (const { curve, fit } of rEntries) {
            if (!curve.visible) continue;
            invalidLogPoints += fit.invalidLogPoints ?? 0;
            if (fit.fitErrorCode || fit.parseError) {
              analysisOk = false;
              if (!errorCode) errorCode = fit.fitErrorCode ?? 'ANALYSIS_FAILED';
            }
            if (!isPolar) {
              const isRight = curve.yAxis === 'right';
              const cVp = isRight ? y2Vp : vp;
              const cLogY = isRight ? false : isLogY;
              for (let i = 0; i < fit.x.length; i++) {
                const xv = fit.x[i];
                const yv = fit.y[i];
                if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
                if ((isLogX && xv <= 0) || (cLogY && yv <= 0)) continue;
                if (xv < vp.xMin || xv > vp.xMax || yv < cVp.yMin || yv > cVp.yMax) {
                  pointsOutsideViewport += 1;
                }
              }
            }
          }

          const reportJson = JSON.stringify(
            {
              apiVersion: 'veriplot/v1',
              ok: analysisOk,
              renderOk: true,
              analysisOk,
              code: analysisOk ? null : errorCode,
              mode: '2d',
              outputFormat,
              outputKind,
              title: norm.config.title,
              viewport: vp,
              polarNegative: isPolar ? norm.config.polarNegative ?? 'signed' : undefined,
              quality: {
                ...quality,
                labelClipped,
                pointsOutsideViewport,
                invalidLogPoints,
              },
              series: rEntries.map(({ curve, fit }) => {
                const rawP = fit.rawPoints ?? fit.x.length;
                return {
                  name: curve.name,
                  kind: curve.kind ?? 'data',
                  yAxis: curve.yAxis ?? 'left',
                  points: fit.x.length,
                  sourceRows: curve.sourceRows ?? rawP,
                  validRows: curve.validRows ?? rawP,
                  missingRows: curve.missingRows ?? 0,
                  invalidRows: curve.invalidRows ?? 0,
                  rawPoints: rawP,
                  renderedPoints: fit.renderedPoints ?? fit.x.length,
                  analysisPoints: fit.analysisPoints ?? fit.x.length,
                  analysisSource: fit.analysisSource ?? 'raw',
                  excludedCount: curve.excludedIndices.length,
                  fitType: curve.fitType,
                  fitErrorCode: fit.fitErrorCode ?? null,
                  method: fit.fitMeta?.method ?? null,
                  weighted: fit.fitMeta?.weighted ?? false,
                  dof: fit.fitMeta?.dof ?? null,
                  parameters: fit.fitMeta?.parameters ?? null,
                  evaluation: fit.fitMeta?.evaluation,
                  formulaPlain: fit.formulaPlain || null,
                  formulaLatex: fit.formulaLatex || null,
                  r2: fit.r2,
                  rmse: fit.rmse,
                  paramsSummary: fit.paramsSummary || null,
                  warning: fit.warning || fit.parseError || null,
                };
              }),
            },
            null,
            2
          );
          return { reportJson, analysisOk, invalidLogPoints };
        }
        if (norm.appMode === 'stats') {
          if (norm.statsState.kind === 'histogram') {
            const h = computeHistogram(norm.statsState);
            const analysisOk = !h.error;
            const reportJson = JSON.stringify(
              {
                apiVersion: 'veriplot/v1',
                ok: analysisOk,
                renderOk: true,
                analysisOk,
                code: analysisOk ? null : 'ANALYSIS_FAILED',
                mode: 'stats',
                kind: 'histogram',
                outputFormat,
                outputKind,
                title: norm.statsState.title,
                sourceRows: norm.statsState.sourceRows ?? h.values.length,
                validRows: norm.statsState.validRows ?? h.values.length,
                missingRows: norm.statsState.missingRows ?? 0,
                invalidRows: norm.statsState.invalidRows ?? 0,
                count: h.values.length,
                mean: h.mean,
                std: h.std,
                ua: h.ua,
                min: h.min,
                max: h.max,
                binCount: h.bins.length,
                error: h.error,
              },
              null,
              2
            );
            return { reportJson, analysisOk, invalidLogPoints: 0 };
          }
          if (norm.statsState.kind === 'pie') {
            const vals = parseSeriesWithConstants(norm.statsState.pieValuesText).values;
            if (!vals.some(v => v > 0) || vals.some(v => v < 0)) throw new Error('饼图数据无效');
            const total = vals.reduce((a, b) => a + b, 0);
            const cats = norm.statsState.categoriesText.split(/[,，;\n\t]+/).map((s) => s.trim()).filter(Boolean);
            const reportJson = JSON.stringify(
              {
                apiVersion: 'veriplot/v1',
                ok: true,
                renderOk: true,
                analysisOk: true,
                code: null,
                mode: 'stats',
                kind: 'pie',
                outputFormat,
                outputKind,
                title: norm.statsState.title,
                total,
                slices: vals.map((v, i) => ({
                  label: cats[i] ?? `分项 ${i + 1}`,
                  value: v,
                  ratio: total > 0 ? v / total : 0,
                })),
              },
              null,
              2
            );
            return { reportJson, analysisOk: true, invalidLogPoints: 0 };
          }
          const reportJson = JSON.stringify(
            {
              apiVersion: 'veriplot/v1',
              ok: true,
              renderOk: true,
              analysisOk: true,
              code: null,
              mode: 'stats',
              kind: 'bar',
              outputFormat,
              outputKind,
              title: norm.statsState.title,
              series: norm.statsState.barSeries.map((s) => {
                const vals = parseSeriesWithConstants(s.valuesText).values;
                if (!vals.length) throw new Error('数据列为空或包含无效值');
                const sum = vals.reduce((a, b) => a + b, 0);
                return {
                  name: s.name,
                  count: vals.length,
                  mean: vals.length ? sum / vals.length : null,
                  min: vals.length ? vals.reduce((a,b) => Math.min(a,b), Infinity) : null,
                  max: vals.length ? vals.reduce((a,b) => Math.max(a,b), -Infinity) : null,
                };
              }),
            },
            null,
            2
          );
          return { reportJson, analysisOk: true, invalidLogPoints: 0 };
        }
        if (norm.field3dState.kind === 'scatter3') {
          const n = Math.min(
            parseSeriesWithConstants(norm.field3dState.scatterXText).values.length,
            parseSeriesWithConstants(norm.field3dState.scatterYText).values.length,
            parseSeriesWithConstants(norm.field3dState.scatterZText).values.length
          );
          if (!n) throw new Error('三维散点没有有效数据');
          const reportJson = JSON.stringify(
            {
              apiVersion: 'veriplot/v1',
              ok: true,
              renderOk: true,
              analysisOk: true,
              code: null,
              mode: '3d',
              kind: 'scatter3',
              outputFormat,
              outputKind,
              title: norm.field3dState.title,
              pointsCount: n,
            },
            null,
            2
          );
          return { reportJson, analysisOk: true, invalidLogPoints: 0 };
        }
        const grid = evaluateSurfaceGrid(norm.field3dState, false, true);
        const analysisOk = !grid.error;
        const reportJson = JSON.stringify(
          {
            apiVersion: 'veriplot/v1',
            ok: analysisOk,
            renderOk: true,
            analysisOk,
            code: analysisOk ? null : 'ANALYSIS_FAILED',
            mode: '3d',
            kind: norm.field3dState.kind,
            outputFormat,
            outputKind,
            title: norm.field3dState.title,
            domain: { xMin: grid.xMin, xMax: grid.xMax, yMin: grid.yMin, yMax: grid.yMax },
            zRange: { zMin: grid.zMin, zMax: grid.zMax },
            gridN: grid.effectiveN,
            error: grid.error,
          },
          null,
          2
        );
        return { reportJson, analysisOk, invalidLogPoints: 0 };
      };

      const renderNormalizedSpec = async (
        content: string,
        job: { format: 'png' | 'svg' | 'tiff'; grayscale?: boolean; width: number | null; height: number | null; scale: number | null; widthMm?: number | null; dpi?: number | null; wantReport?: boolean; strict?: boolean }
      ): Promise<{ isBinary: boolean; payload: string; reportJson: string | null; strictFailed: boolean }> => {
        const parsed = JSON.parse(content);
        const norm = normalizeProjectOrApiInput(parsed);
        if (!norm.ok) {
          throw new Error(norm.error || '无法解析输入 JSON');
        }
        const { format } = job;
        const layout = printLayout(norm.config.exportPreset, job);
        const { width, height, scale } = layout;
        const repInfo = job.wantReport || job.strict ? buildReportJson(norm, format, width, height) : null;
        const report = job.wantReport && repInfo ? JSON.parse(repInfo.reportJson) : null;
        if (report) {
          report.export = { ...layout, ...(format === 'svg' ? {} : {
            colorMode: job.grayscale ? 'gray' : format === 'tiff' ? 'rgb' : 'rgba',
            bitsPerChannel: 8,
            compression: format === 'tiff' ? 'lzw' : 'deflate',
          }) };
        }
        const strictFailed = Boolean(
          job.strict && repInfo && (!repInfo.analysisOk || repInfo.invalidLogPoints > 0)
        );
        const renderTheme: ThemeMode = norm.theme ?? 'light';
        if (format === 'svg') {
          let svgText = '';
          if (norm.appMode === 'stats') {
            svgText = buildStatsSvg(
              norm.statsState,
              {
                uiTheme: renderTheme,
                exportStyle: norm.config.exportStyle,
                fontScale: norm.config.fontScale,
                showGrid: norm.config.showGrid,
                boxFrame: norm.config.boxFrame,
                showLegend: norm.config.showLegend,
              },
              width,
              height
            );
          } else if (norm.appMode === '3d') {
            svgText = buildField3DSvg(
              norm.field3dState,
              {
                uiTheme: renderTheme,
                exportStyle: norm.config.exportStyle,
                fontScale: norm.config.fontScale,
                showGrid: norm.config.showGrid,
                boxFrame: norm.config.boxFrame,
                pixelRatio: scale,
              },
              width,
              height
            );
          } else {
            const rEntries = norm.curves.map((c) => ({ curve: c, fit: computeCurveSync(c, norm.config) }));
            const rVp = computeAutoViewport(rEntries, norm.config);
            svgText = buildPlotSvg(rEntries, norm.config, rVp, renderTheme, width, height);
          }
          if (report) {
            const count = svgText.match(/<image\b/g)?.length ?? 0;
            report.outputKind = count ? 'hybrid' : 'vector';
            report.export.embeddedImages = count;
          }
          return { isBinary: false, payload: sizeSvg(svgText, layout),
            reportJson: report ? JSON.stringify(report, null, 2) : null, strictFailed };
        }
        const blob = await renderDirectCanvasToPngBlob(width, height, scale, (ctx, cw, ch) => {
          if (norm.appMode === 'stats') {
            drawStatsCanvas(ctx, cw, ch, norm.statsState, {
              uiTheme: renderTheme,
              exportStyle: norm.config.exportStyle,
              fontScale: norm.config.fontScale,
              showGrid: norm.config.showGrid,
              boxFrame: norm.config.boxFrame,
              showLegend: norm.config.showLegend,
            });
          } else if (norm.appMode === '3d') {
            drawField3DCanvas(ctx, cw, ch, norm.field3dState, {
              uiTheme: renderTheme,
              exportStyle: norm.config.exportStyle,
              fontScale: norm.config.fontScale,
              showGrid: norm.config.showGrid,
              boxFrame: norm.config.boxFrame,
              interacting: false,
              pixelRatio: scale,
            });
          } else {
            const rEntries = norm.curves.map((c) => ({ curve: c, fit: computeCurveSync(c, norm.config) }));
            const rVp = computeAutoViewport(rEntries, norm.config);
            renderPlot2DToCanvas(ctx, cw, ch, rEntries, norm.config, rVp, renderTheme);
          }
        });
        const png = layout.dpi ? await pngDensity(blob, layout.dpi) : blob;
        return { isBinary: true, payload: await blobToBase64(png),
          reportJson: report ? JSON.stringify(report, null, 2) : null, strictFailed };
      };

      // A hidden WebView may never receive compositor frames. Both exporters draw offscreen.
      if (task?.mode === 'render' || task?.mode === 'batch') {
        await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 500))]);
      }

      if (task?.mode === 'batch' && task.batchItems && task.batchItems.length > 0) {
        try {
          let anyStrictFail = false;
          for (const item of task.batchItems) {
            const result = await renderNormalizedSpec(item.content, item);
            if (result.strictFailed) anyStrictFail = true;
            await desktopWriteBatchItem(item.index, result.isBinary, result.payload, result.reportJson, item.grayscale);
          }
          await desktopFinishBatchTask(anyStrictFail ? 1 : 0);
        } catch (err) {
          await desktopFailRenderTask(err instanceof Error ? err.message : '批量渲染异常');
        }
        return;
      }

      if (task?.mode === 'render' && task.renderJob) {
        try {
          const result = await renderNormalizedSpec(task.content, task.renderJob);
          await desktopCompleteRenderTask(
            result.isBinary,
            result.payload,
            result.reportJson,
            result.strictFailed ? 1 : 0,
            task.renderJob.grayscale
          );
        } catch (err) {
          await desktopFailRenderTask(err instanceof Error ? err.message : '渲染异常');
        }
        return;
      }

      if (task?.mode === 'open') {
        const applyDoc = (filename: string, rawText: string, toastPrefix: string) => {
          try {
            const parsed = JSON.parse(rawText);
            const norm = normalizeProjectOrApiInput(parsed);
            if (norm.ok) {
              setAppMode(norm.appMode);
              setConfig(norm.config);
              setCurves(norm.curves);
              setStatsState(norm.statsState);
              setField3dState(norm.field3dState);
              if (norm.theme) setTheme(norm.theme);
              setViewportOverride(null);
              notify(`${toastPrefix}${filename}`);
            } else if (norm.error) {
              notify(norm.error);
            }
          } catch {
            notify(`无法解析文件：${filename}`);
          }
        };
        applyDoc(task.filename, task.content, '已载入：');
        // 零端口热重载：AI 改写该 JSON 文件后 0.7s 内自动同步刷新画布
        watchTimer = window.setInterval(async () => {
          if (cancelled) return;
          const upd = await desktopPollWatchedFile();
          if (upd && !cancelled) {
            applyDoc(upd.filename, upd.content, '已热重载：');
          }
        }, 700);
        return;
      }

      const raw = await desktopLoadState();
      if (!raw || cancelled) return;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth)) {
          const restoredW = clampSidebarWidth(parsed.sidebarWidth);
          sidebarTargetRef.current = restoredW;
          sidebarValRef.current = restoredW;
          sidebarVelRef.current = 0;
          setSidebarWidth(restoredW);
        }
        if (Array.isArray(parsed?.customPalette)) {
          setCustomPalette(parsed.customPalette.filter((x: unknown): x is string => typeof x === 'string'));
        }
        if (
          parsed?.schemaVersion === STATE_SCHEMA_VERSION &&
          parsed?.config?.autoSave !== false &&
          Array.isArray(parsed?.curves)
        ) {
          if (parsed.appMode === '2d' || parsed.appMode === 'stats' || parsed.appMode === '3d') {
            setAppMode(parsed.appMode);
          }
          setConfig({ ...DEFAULT_CONFIG, ...parsed.config });
          setCurves(parsed.curves);
          if (parsed.statsState) setStatsState({ ...DEFAULT_STATS_STATE, ...parsed.statsState });
          if (parsed.field3dState) setField3dState({ ...DEFAULT_FIELD3D_STATE, ...parsed.field3dState });
          if (parsed.theme === 'dark' || parsed.theme === 'light') {
            setTheme(parsed.theme);
          }
        }
      } catch {
        // 忽略无效存档
      }
    })();

    const blockContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'CANVAS') {
        e.preventDefault();
      }
    };
    const blockBrowserKeys = (e: KeyboardEvent) => {
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && ['r', 'R', 'p', 'P'].includes(e.key))) {
        e.preventDefault();
      }
    };
    window.addEventListener('contextmenu', blockContextMenu);
    window.addEventListener('keydown', blockBrowserKeys);
    return () => {
      cancelled = true;
      if (watchTimer !== null) window.clearInterval(watchTimer);
      window.removeEventListener('contextmenu', blockContextMenu);
      window.removeEventListener('keydown', blockBrowserKeys);
    };
  }, []);

  // 持久化全部 3 种模式状态、自定义色板与分隔条宽度
  useEffect(() => {
    const widthToSave = Math.round(sidebarTargetRef.current);
    try {
      localStorage.setItem(
        LAYOUT_STORAGE_KEY,
        JSON.stringify({ sidebarWidth: widthToSave, customPalette })
      );
    } catch {
      // 忽略配额限制
    }
    if (splitterActive) return;
    const payload = JSON.stringify({
      schemaVersion: STATE_SCHEMA_VERSION,
      sidebarWidth: widthToSave,
      customPalette,
      appMode,
      config,
      curves: config.autoSave ? curves : [],
      statsState,
      field3dState,
      theme,
    });
    if (config.autoSave) {
      try {
        localStorage.setItem(STORAGE_KEY, payload);
      } catch {
        // 忽略配额限制
      }
    }
    if (isTauriDesktop()) {
      desktopSaveState(payload);
    }
  }, [appMode, config, curves, statsState, field3dState, theme, customPalette, splitterActive]);

  // 实时计算二维实验曲线与仿真曲线（支持留空定义域随 2D 视口无限延伸）
  const dynamic2DDomain = useMemo(() => {
    if (viewportOverride) {
      return { xMin: viewportOverride.xMin, xMax: viewportOverride.xMax };
    }
    // 当存在其他实测数据曲线时，留空仿真曲线自动贴合实测数据的 X 范围
    let minX = Infinity;
    let maxX = -Infinity;
    for (const c of curves) {
      if (c.kind === 'formula') continue;
      const computed = computeCurveSync(c, config);
      for (const xv of computed.x) {
        if (Number.isFinite(xv)) {
          minX = Math.min(minX, xv);
          maxX = Math.max(maxX, xv);
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX) {
      const pad = (maxX - minX) * 0.1;
      return { xMin: minX - pad, xMax: maxX + pad };
    }
    return { xMin: -10, xMax: 10 };
  }, [viewportOverride, curves, config]);

  const entries = useMemo(
    () => curves.map((curve) => ({ curve, fit: computeCurveSync(curve, config, dynamic2DDomain) })),
    [curves, config, dynamic2DDomain]
  );

  const activeViewport = useMemo(
    () => viewportOverride ?? computeAutoViewport(entries, config),
    [viewportOverride, entries, config]
  );

  const activeTitle =
    appMode === '2d' ? config.title : appMode === 'stats' ? statsState.title : field3dState.title;

  const setActiveTitle = (nextTitle: string) => {
    if (appMode === '2d') setConfig((p) => ({ ...p, title: nextTitle }));
    else if (appMode === 'stats') setStatsState((p) => ({ ...p, title: nextTitle }));
    else setField3dState((p) => ({ ...p, title: nextTitle }));
  };

  // 分隔栏过阻尼弹簧驱动
  const animateSidebarSpring = () => {
    if (sidebarRafRef.current !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const next = stepSpring(sidebarValRef.current, sidebarVelRef.current, sidebarTargetRef.current, dt, SPRING_DRAG);
      sidebarValRef.current = next.value;
      sidebarVelRef.current = next.velocity;
      setSidebarWidth(next.value);
      if (!next.settled) {
        sidebarRafRef.current = requestAnimationFrame(tick);
      } else {
        sidebarRafRef.current = null;
      }
    };
    sidebarRafRef.current = requestAnimationFrame(tick);
  };

  const handleSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setSplitterActive(true);
    const startX = e.clientX;
    const startW = sidebarValRef.current;

    const onMove = (ev: PointerEvent) => {
      const nextW = clampSidebarWidth(startW + (ev.clientX - startX));
      sidebarTargetRef.current = nextW;
      animateSidebarSpring();
    };
    const onUp = () => {
      setSplitterActive(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // 曲线拖拽重排（铁律 9：过阻尼 1200/80 零回弹咬死）
  const handleCardDragStart = (curveId: string, e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDraggingId(curveId);
    const state = {
      id: curveId,
      startY: e.clientY,
      targetDy: 0,
      curDy: 0,
      velY: 0,
      lastSwapY: e.clientY,
      raf: null as number | null,
    };
    dragStateRef.current = state;

    let last = performance.now();
    const tick = (now: number) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const next = stepSpring(st.curDy, st.velY, st.targetDy, dt, SPRING_DRAG);
      st.curDy = next.value;
      st.velY = next.velocity;
      setDragOffsetY(next.value);
      if (!next.settled || draggingId !== null) {
        st.raf = requestAnimationFrame(tick);
      } else {
        st.raf = null;
      }
    };
    state.raf = requestAnimationFrame(tick);

    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dyFromSwap = ev.clientY - st.lastSwapY;
      st.targetDy = ev.clientY - st.startY;
      if (Math.abs(dyFromSwap) > 92) {
        const dir = dyFromSwap > 0 ? 1 : -1;
        setCurves((prev) => {
          const idx = prev.findIndex((c) => c.id === st.id);
          const nextIdx = idx + dir;
          if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
          const copy = [...prev];
          const [moved] = copy.splice(idx, 1);
          copy.splice(nextIdx, 0, moved);
          return copy;
        });
        st.lastSwapY = ev.clientY;
        st.startY = ev.clientY;
        st.targetDy = 0;
        st.curDy = 0;
      }
    };

    const onUp = () => {
      const st = dragStateRef.current;
      if (st?.raf !== null && st?.raf !== undefined) {
        cancelAnimationFrame(st.raf);
      }
      dragStateRef.current = null;
      setDraggingId(null);
      setDragOffsetY(0);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const updateCurve = (id: string, patch: Partial<CurveSeries>) => {
    if (patch.color) {
      const targetColor = patch.color.trim().toLowerCase();
      const dup = curves.find((c) => c.id !== id && c.color.trim().toLowerCase() === targetColor);
      if (dup) {
        notify(`提示：该颜色与「${dup.name || '未命名曲线'}」相同`);
      }
    }
    setCurves((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const addCurve = () =>
    setCurves((prev) => {
      const id = pickNextSeriesIdentity(prev, '曲线');
      return [...prev, createEmptyCurve(prev.length, id)];
    });

  const addFormulaCurve = () => {
    setCurves((prev) => {
      const id = pickNextSeriesIdentity(prev, '模型');
      return [...prev, createFormulaCurve(prev.length, id)];
    });
    notify('已添加公式仿真曲线，支持 sin / cos / exp / log10 / sinc');
  };

  const deleteCurve = (id: string) => {
    setCurves((prev) => prev.filter((c) => c.id !== id));
  };

  const toggleOutlier = (curveId: string, pointIndex: number) => {
    setCurves((prev) =>
      prev.map((c) => {
        if (c.id !== curveId) return c;
        const exists = c.excludedIndices.includes(pointIndex);
        const next = exists
          ? c.excludedIndices.filter((i) => i !== pointIndex)
          : [...c.excludedIndices, pointIndex];
        return { ...c, excludedIndices: next };
      })
    );
  };

  // 统一生成当前活跃模式的 1200×800 矢量 SVG
  const buildCurrentSvg = (w = 1200, h = 800, pixelRatio = 2): string => {
    if (appMode === 'stats') {
      return buildStatsSvg(
        statsState,
        {
          uiTheme: theme,
          exportStyle: config.exportStyle,
          fontScale: config.fontScale,
          showGrid: config.showGrid,
          boxFrame: config.boxFrame,
          showLegend: config.showLegend,
        },
        w,
        h
      );
    }
    if (appMode === '3d') {
      return buildField3DSvg(
        field3dState,
        {
          uiTheme: theme,
          exportStyle: config.exportStyle,
          fontScale: config.fontScale,
          showGrid: config.showGrid,
          boxFrame: config.boxFrame,
          pixelRatio,
        },
        w,
        h
      );
    }
    return buildPlotSvg(entries, config, activeViewport, theme, w, h);
  };

  // 统一高分辨率离屏 Canvas2D 直接出图（二维 / 统计 / 三维 WebGL 1:1 清晰合成）
  const renderCurrentPngBlob = async (w = 1200, h = 800, scale = 2.5): Promise<Blob> => {
    return renderDirectCanvasToPngBlob(w, h, scale, (ctx, cw, ch) => {
      if (appMode === 'stats') {
        drawStatsCanvas(ctx, cw, ch, statsState, {
          uiTheme: theme,
          exportStyle: config.exportStyle,
          fontScale: config.fontScale,
          showGrid: config.showGrid,
          boxFrame: config.boxFrame,
          showLegend: config.showLegend,
        });
      } else if (appMode === '3d') {
        drawField3DCanvas(ctx, cw, ch, field3dState, {
          uiTheme: theme,
          exportStyle: config.exportStyle,
          fontScale: config.fontScale,
          showGrid: config.showGrid,
          boxFrame: config.boxFrame,
          interacting: false,
          pixelRatio: scale,
        });
      } else {
        renderPlot2DToCanvas(ctx, cw, ch, entries, config, activeViewport, theme);
      }
    });
  };

  // 注册 window.DrawLogicAPI 程序化调用接口（供 AI / 脚本 / 自动化控制）
  const apiStateRef = useRef({
    appMode,
    theme,
    config,
    curves,
    statsState,
    field3dState,
    buildCurrentSvg,
    renderCurrentPngBlob,
  });
  apiStateRef.current = {
    appMode,
    theme,
    config,
    curves,
    statsState,
    field3dState,
    buildCurrentSvg,
    renderCurrentPngBlob,
  };

  useEffect(() => {
    return attachDrawLogicAPI({
      getDocument: () =>
        serializeStateToApiDocV1({
          appMode: apiStateRef.current.appMode,
          theme: apiStateRef.current.theme,
          config: apiStateRef.current.config,
          curves: apiStateRef.current.curves,
          statsState: apiStateRef.current.statsState,
          field3dState: apiStateRef.current.field3dState,
        }),
      loadDocument: (doc) => {
        const norm = normalizeProjectOrApiInput(doc, {
          appMode: apiStateRef.current.appMode,
          config: apiStateRef.current.config,
          curves: apiStateRef.current.curves,
          statsState: apiStateRef.current.statsState,
          field3dState: apiStateRef.current.field3dState,
        });
        if (!norm.ok) {
          return { ok: false, warnings: norm.warnings, error: norm.error };
        }
        setAppMode(norm.appMode);
        setConfig(norm.config);
        setCurves(norm.curves);
        setStatsState(norm.statsState);
        setField3dState(norm.field3dState);
        if (norm.theme) setTheme(norm.theme);
        setViewportOverride(null);
        return { ok: true, warnings: norm.warnings };
      },
      setCamera3D: (opts) => {
        const presets: Record<CameraPreset3D, Partial<Field3DState>> = {
          iso: { azimuth: -38, elevation: 28, panScreenX: 0, panScreenY: 0 },
          xy: { azimuth: 0, elevation: 89, panScreenX: 0, panScreenY: 0 },
          xz: { azimuth: 0, elevation: 0, panScreenX: 0, panScreenY: 0 },
          yz: { azimuth: -90, elevation: 0, panScreenX: 0, panScreenY: 0 },
          reset: { azimuth: -38, elevation: 28, zoom: 1, panScreenX: 0, panScreenY: 0, panX: 0, panY: 0 },
        };
        const base = opts.preset ? presets[opts.preset] : {};
        setField3dState((p) => ({
          ...p,
          ...base,
          ...(typeof opts.azimuth === 'number' ? { azimuth: opts.azimuth } : {}),
          ...(typeof opts.elevation === 'number' ? { elevation: Math.max(-89, Math.min(89, opts.elevation)) } : {}),
          ...(typeof opts.zoom === 'number' ? { zoom: Math.max(0.35, Math.min(4.5, opts.zoom)) } : {}),
        }));
      },
      exportSvg: (w, h) => apiStateRef.current.buildCurrentSvg(w, h),
      exportPngBlob: (w, h, scale) => apiStateRef.current.renderCurrentPngBlob(w, h, scale),
    });
  }, []);

  // 复制高清 PNG 到剪贴板（3 种模式统一走直出高清 Canvas2D -> Rust 原生剪贴板）
  const handleCopyPng = async () => {
    try {
      const blob = await renderCurrentPngBlob(1200, 800, 2.5);
      if (isTauriDesktop()) {
        await desktopCopyPng(blob);
        notify('高清图表已写入系统剪贴板，可直接 Ctrl+V 粘贴到 Word');
        return;
      }
      if (navigator.clipboard && 'ClipboardItem' in window) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        notify('高清图表已复制到剪贴板，可直接粘贴到 Word');
        return;
      }
      triggerBrowserDownload(blob, `${activeTitle || '画个图吧'}.png`);
      notify('已保存高清 PNG 图片');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      notify(`复制图片失败：${msg}`);
    }
  };

  const safeBaseName = (raw: string, fallback: string) => {
    const cleaned = raw
      .replace(/\$[^$]*\$/g, '')
      .replace(/[\\/:*?"<>|${}]/g, '')
      .trim();
    return cleaned || fallback;
  };

  const printSize = resolveExportSize(config.exportPreset);
  const printScale = printDpi / 300;
  const handleExportRaster = async (tiff: boolean) => {
    setExportOpen(false);
    const label = tiff ? 'TIFF' : 'PNG';
    try {
      const { width, height } = printSize;
      const filename = `${safeBaseName(activeTitle, 'plot')}_${printDpi}dpi.${tiff ? 'tif' : 'png'}`;
      const blob = await pngDensity(await renderCurrentPngBlob(width, height, printScale), printDpi);
      if (isTauriDesktop()) {
        const saved = await desktopSaveRaster(filename, blob, tiff, printGray);
        if (!saved) return;
      } else {
        triggerBrowserDownload(blob, filename);
      }
      notify(`已导出 ${label} · ${printDpi} DPI`);
    } catch (err) {
      notify(`导出 ${label} 失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleExportSvg = async () => {
    setExportOpen(false);
    try {
      const sz = resolveExportSize(config.exportPreset);
      const filename = `${safeBaseName(activeTitle, 'plot')}.svg`;
      const svg = sizeSvg(buildCurrentSvg(sz.width, sz.height, printScale),
        printLayout(config.exportPreset, { ...sz, format: 'svg', scale: printScale, dpi: printDpi }));
      if (isTauriDesktop()) {
        const saved = await desktopSaveText(filename, 'SVG 矢量图', 'svg', svg);
        if (saved) notify('已保存SVG');
        return;
      }
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      triggerBrowserDownload(blob, filename);
      notify('已导出SVG');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      notify(`导出 SVG 失败：${msg}`);
    }
  };

  const handleExportJson = async () => {
    const filename = `${safeBaseName(activeTitle, 'project')}.drawproj.json`;
    const payload = JSON.stringify(
      { version: '2.0', appMode, config, curves, statsState, field3dState },
      null,
      2
    );
    setExportOpen(false);
    if (isTauriDesktop()) {
      const saved = await desktopSaveText(filename, '画个图吧工程文件', 'json', payload);
      if (saved) notify('已保存本地工程文件');
      return;
    }
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    triggerBrowserDownload(blob, filename);
    notify('已保存工程文件');
  };

  const parseAndLoadProjectText = (filename: string, rawText: string) => {
    try {
      const data = JSON.parse(rawText);
      const norm = normalizeProjectOrApiInput(data, {
        appMode,
        config,
        curves,
        statsState,
        field3dState,
      });
      if (!norm.ok) {
        notify(norm.error ?? '工程文件格式无法识别，请确认是 JSON 文件');
        return;
      }
      setAppMode(norm.appMode);
      setConfig(norm.config);
      setCurves(norm.curves);
      setStatsState(norm.statsState);
      setField3dState(norm.field3dState);
      if (norm.theme) setTheme(norm.theme);
      setViewportOverride(null);
      const label =
        norm.source === 'api-v1'
          ? `已执行 veriplot/v1 指令：${filename}`
          : norm.source === 'legacy-v1'
            ? '已兼容导入旧版 state.json 数据'
            : `已载入工程：${filename}`;
      notify(label);
    } catch {
      notify('工程文件格式无法识别，请确认是 JSON 文件');
    }
  };

  const openApiModal = () => {
    setExportOpen(false);
    const doc = serializeStateToApiDocV1({
      appMode,
      theme,
      config,
      curves,
      statsState,
      field3dState,
    });
    setApiJsonText(JSON.stringify(doc, null, 2));
    setApiError(null);
    setApiModalOpen(true);
  };

  const handleApplyApiJson = () => {
    try {
      const parsed = JSON.parse(apiJsonText);
      const norm = normalizeProjectOrApiInput(parsed, {
        appMode,
        config,
        curves,
        statsState,
        field3dState,
      });
      if (!norm.ok) {
        setApiError(norm.error ?? '无法解析 JSON');
        return;
      }
      setAppMode(norm.appMode);
      setConfig(norm.config);
      setCurves(norm.curves);
      setStatsState(norm.statsState);
      setField3dState(norm.field3dState);
      if (norm.theme) setTheme(norm.theme);
      setViewportOverride(null);
      setApiError(null);
      setApiModalOpen(false);
      notify('已按 JSON 指令更新画布');
    } catch (err) {
      setApiError(err instanceof Error ? `JSON 语法错误：${err.message}` : 'JSON 语法错误');
    }
  };

  const handleOpenProjectTrigger = async () => {
    setExportOpen(false);
    if (isTauriDesktop()) {
      const opened = await desktopOpenProject();
      if (opened) parseAndLoadProjectText(opened.filename, opened.content);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => parseAndLoadProjectText(file.name, String(reader.result));
    reader.readAsText(file);
    e.target.value = '';
    setExportOpen(false);
  };

  const applyImportedCsv = (filename: string, rawText: string) => {
    const parsed = parseCsvTable(rawText);
    if (parsed.error || parsed.series.length === 0) {
      notify(parsed.error ?? 'CSV 导入失败');
      return;
    }
    const xText = formatArrayToText(parsed.x);
    const importedCurves = parsed.series.map((ser, idx) =>
      createEmptyCurve(idx, {
        name: ser.name,
        color: SERIES_PALETTE[idx % SERIES_PALETTE.length],
        xText,
        yText: ser.y.map((v) => (Number.isFinite(v) ? Number(v.toPrecision(6)).toString() : '')).join(', '),
        fitType: 'line',
        markerSize: parsed.x.length > 40 ? 0 : 4.5,
      })
    );
    setAppMode('2d');
    setConfig((p) => ({
      ...p,
      xLabel: p.xLabel === 'X' && parsed.headers[0] ? parsed.headers[0] : p.xLabel,
      yLabel: p.yLabel === 'Y' && parsed.series.length === 1 && parsed.series[0].name ? parsed.series[0].name : p.yLabel,
    }));
    setCurves(importedCurves);
    setViewportOverride(null);
    notify(`已导入 ${filename}：${importedCurves.length} 条曲线 × ${parsed.x.length} 点`);
  };

  const handleImportCsvTrigger = async () => {
    if (isTauriDesktop()) {
      const opened = await desktopOpenCsv();
      if (opened) applyImportedCsv(opened.filename, opened.content);
      return;
    }
    csvInputRef.current?.click();
  };

  const handleImportCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => applyImportedCsv(file.name, String(reader.result));
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleAddAnnotation = () => {
    const num = Number(annPos);
    if (!Number.isFinite(num)) {
      notify('请输入有效的参考线位置数值');
      return;
    }
    const nextAnn: PlotAnnotation = {
      id: `ann_${Date.now().toString(36)}`,
      type: annType,
      ...(annType === 'vline' ? { x: num } : { y: num, yAxis: 'left' }),
      label: annLabel.trim() || `${annType === 'vline' ? 'x' : 'y'} = ${num}`,
      color: '#d62728',
    };
    setConfig((p) => ({ ...p, annotations: [...(p.annotations ?? []), nextAnn] }));
    setAnnPos('');
    setAnnLabel('');
  };

  const isPolar = config.coordMode === 'polar';
  const isLogAny =
    config.coordMode === 'log-x' || config.coordMode === 'log-y' || config.coordMode === 'log-xy';

  return (
    <div className="app-shell">
      {/* 顶栏：科研工作台模式切换 + 标题 + 导出 */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-mark">
            <span className="brand-dot" />
            <span>画个图吧</span>
          </div>

          <div className="segmented" role="tablist" aria-label="图表工作模式">
            {(
              [
                { id: '2d', label: '二维实验' },
                { id: 'stats', label: '统计图表' },
                { id: '3d', label: '三维与场图' },
              ] as Array<{ id: AppMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={appMode === m.id}
                className={`segmented-btn ${appMode === m.id ? 'active' : ''}`}
                onClick={() => {
                  setAppMode(m.id);
                  setPresetsOpen(false);
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            className="title-input"
            value={activeTitle}
            onChange={(e) => setActiveTitle(e.target.value)}
            placeholder="输入图表标题..."
            aria-label="图表标题"
          />
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn-icon"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? '切换暗色光学台主题' : '切换浅色科研纸主题'}
            aria-label="切换明暗主题"
          >
            {theme === 'light' ? <IconMoon size={16} /> : <IconSun size={16} />}
          </button>

          <FeedbackActionButton
            className="btn-surface"
            icon={<IconCopy size={14} />}
            label="复制图片"
            doneLabel="已复制"
            title="复制高清 PNG 到系统剪贴板"
            onAction={handleCopyPng}
          />

          <div className="popover-anchor">
            <button
              type="button"
              className="btn-primary"
              onClick={() => setExportOpen((v) => !v)}
            >
              <IconDownload size={14} />
              <span>导出</span>
              <IconChevronDown size={13} className={`chevron ${exportOpen ? 'open' : ''}`} />
            </button>

            {exportOpen && (
              <div className="menu-popover" style={{ minWidth: 248, maxHeight: 'calc(100vh - 90px)', overflowY: 'auto' }} onMouseLeave={() => setExportOpen(false)}>
                <div style={{ padding: '4px 8px 6px' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>
                    期刊画幅尺寸
                  </div>
                  <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 2 }}>
                    {(Object.keys(EXPORT_PRESETS) as ExportPresetId[]).map((pid) => (
                      <button
                        key={pid}
                        type="button"
                        className={`segmented-btn ${(config.exportPreset ?? 'standard') === pid ? 'active' : ''}`}
                        onClick={() => setConfig((p) => ({ ...p, exportPreset: pid }))}
                        title={EXPORT_PRESETS[pid].desc}
                        style={{ fontSize: 11.5 }}
                      >
                        {EXPORT_PRESETS[pid].label}
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ padding: '2px 8px 6px' }}>
                  <div className="menu-item-desc" style={{ marginBottom: 5 }}>
                    {(printSize.width * 25.4 / 300).toFixed(1)} × {(printSize.height * 25.4 / 300).toFixed(1)} mm · {printSize.width * printScale} × {printSize.height * printScale} px
                  </div>
                  <div className="segmented" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }}>
                    {[300, 600, 1200].map((dpi) => (
                      <button type="button" key={dpi} className={printDpi === dpi ? 'segmented-btn active' : 'segmented-btn'}
                        style={{ fontSize: 11 }} aria-pressed={printDpi === dpi} onClick={() => setPrintDpi(dpi)}>
                        {dpi} DPI
                      </button>
                    ))}
                  </div>
                  {isTauriDesktop() && (
                    <label className="menu-item-desc" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 7 }}>
                      <input type="checkbox" checked={printGray} onChange={(e) => setPrintGray(e.target.checked)} />
                      PNG / TIFF 使用单通道灰度
                    </label>
                  )}
                </div>
                <button type="button" className="menu-item" onClick={() => handleExportRaster(false)}>
                  <span className="menu-item-row"><IconImage size={14} /> 导出 PNG</span>
                </button>
                {isTauriDesktop() && (
                  <button type="button" className="menu-item" onClick={() => handleExportRaster(true)}>
                    <span className="menu-item-row"><IconImage size={14} /> 导出 TIFF</span>
                    <span className="menu-item-desc">LZW 无损压缩 · {printGray ? '8 位灰度' : '8 位 RGB'}</span>
                  </button>
                )}
                <button type="button" className="menu-item" onClick={handleExportSvg}>
                  <span className="menu-item-row">
                    <IconDownload size={14} /> 导出SVG
                  </span>
                  <span className="menu-item-desc">可编辑文字 · 曲面和热图可能嵌入位图</span>
                </button>
                <button type="button" className="menu-item" onClick={handleExportJson}>
                  <span className="menu-item-row">保存工程文件 (.json)</span>
                  <span className="menu-item-desc">保留全部模式数据、拟合参数与视角</span>
                </button>
                <button type="button" className="menu-item" onClick={handleOpenProjectTrigger}>
                  <span className="menu-item-row">导入工程 / 旧版 state.json</span>
                  <span className="menu-item-desc">兼容读取旧版存档或 veriplot/v1 JSON</span>
                </button>
                <button type="button" className="menu-item" onClick={openApiModal}>
                  <span className="menu-item-row">API / JSON 指令…</span>
                  <span className="menu-item-desc">复制或粘贴 veriplot/v1 给 AI / CLI 调用</span>
                </button>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              onChange={handleImportJson}
            />
          </div>
        </div>
      </header>

      {/* 双栏工作台 */}
      <main className="workspace">
        <aside className="sidebar" style={{ width: `${sidebarWidth}px` }}>
          <div className="sidebar-scroll">
            {appMode === '2d' && (
              <>
                <section className="panel-card">
                  <div className="axis-row">
                    <div className="field-group">
                      <span className="field-label">{isPolar ? '极角标签 θ' : 'X 轴标签'}</span>
                      <input
                        value={config.xLabel}
                        onChange={(e) => setConfig((p) => ({ ...p, xLabel: e.target.value }))}
                        placeholder="如：距离 $r$ (cm)"
                      />
                    </div>
                    <div className="field-group">
                      <span className="field-label">{isPolar ? '极径标签 ρ' : 'Y 轴标签'}</span>
                      <input
                        value={config.yLabel}
                        onChange={(e) => setConfig((p) => ({ ...p, yLabel: e.target.value }))}
                        placeholder="如：电压 $U$ (V)"
                      />
                    </div>
                  </div>

                  <div className="coord-bar">
                    <div className="segmented" role="group" aria-label="坐标系切换">
                      {(
                        [
                          { id: 'cartesian', label: '直角' },
                          { id: 'log-x', label: '半对X' },
                          { id: 'log-y', label: '半对Y' },
                          { id: 'log-xy', label: '双对数' },
                          { id: 'polar', label: '极坐标' },
                        ] as Array<{ id: CoordMode; label: string }>
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`segmented-btn ${config.coordMode === m.id ? 'active' : ''}`}
                          onClick={() => {
                            setConfig((p) => ({ ...p, coordMode: m.id }));
                            setViewportOverride(null);
                          }}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="collapse-toggle"
                      onClick={() => setAxisDrawerOpen((v) => !v)}
                      aria-expanded={axisDrawerOpen}
                    >
                      <IconSliders size={13} />
                      <span>轴设置</span>
                      <IconChevronDown size={13} className={`chevron ${axisDrawerOpen ? 'open' : ''}`} />
                    </button>
                  </div>

                  <SmoothCollapse open={axisDrawerOpen}>
                    <div className="drawer-content">
                      <div className="inline-grid-2">
                        <div className="field-group">
                          <span className="field-label">{isPolar ? '角范围（自动）' : 'X 范围（最小, 最大）'}</span>
                          <input
                            className="mono"
                            disabled={isPolar}
                            value={config.xRange}
                            onChange={(e) => {
                              setConfig((p) => ({ ...p, xRange: e.target.value }));
                              setViewportOverride(null);
                            }}
                            placeholder="留空自动，如 0, 2p"
                          />
                        </div>
                        <div className="field-group">
                          <span className="field-label">{isPolar ? '最大半径（0, R）' : 'Y 范围（最小, 最大）'}</span>
                          <input
                            className="mono"
                            value={config.yRange}
                            onChange={(e) => {
                              setConfig((p) => ({ ...p, yRange: e.target.value }));
                              setViewportOverride(null);
                            }}
                            placeholder="留空自动"
                          />
                        </div>
                      </div>

                      {isLogAny && (
                        <div className="inline-grid-2">
                          <div className="field-group">
                            <span className="field-label">对数底数（10 / e / 2）</span>
                            <input
                              className="mono"
                              value={config.logBase}
                              onChange={(e) => setConfig((p) => ({ ...p, logBase: e.target.value }))}
                              placeholder="10"
                            />
                          </div>
                          <div className="field-group">
                            <span className="field-label">仅 Y 轴对数</span>
                            <button
                              type="button"
                              className={`fit-pill ${config.coordMode === 'log-y' ? 'active' : ''}`}
                              style={{ height: 31 }}
                              onClick={() => {
                                setConfig((p) => ({
                                  ...p,
                                  coordMode: p.coordMode === 'log-y' ? 'log-x' : 'log-y',
                                }));
                                setViewportOverride(null);
                              }}
                            >
                              {config.coordMode === 'log-y' ? '已启用 Y 对数' : '切为 Y 对数'}
                            </button>
                          </div>
                        </div>
                      )}

                      {!isPolar && (
                        <div className="inline-grid-2">
                          <div className="field-group">
                            <span className="field-label">右 Y 轴标签</span>
                            <input
                              value={config.y2Label ?? ''}
                              onChange={(e) => setConfig((p) => ({ ...p, y2Label: e.target.value }))}
                              placeholder="如：相位 $\\varphi$ (°)"
                            />
                          </div>
                          <div className="field-group">
                            <span className="field-label">右 Y 范围</span>
                            <input
                              className="mono"
                              value={config.y2Range ?? ''}
                              onChange={(e) => {
                                setConfig((p) => ({ ...p, y2Range: e.target.value }));
                                setViewportOverride(null);
                              }}
                              placeholder="留空自动"
                            />
                          </div>
                        </div>
                      )}

                      {!isPolar && (
                        <div className="inline-grid-2">
                          <div className="field-group">
                            <span className="field-label">图例位置</span>
                            <select
                              value={config.legendPos ?? 'top-right'}
                              onChange={(e) => setConfig((p) => ({ ...p, legendPos: e.target.value as LegendPosition }))}
                            >
                              <option value="top-right">右上角</option>
                              <option value="top-left">左上角</option>
                              <option value="bottom-right">右下角</option>
                              <option value="bottom-left">左下角</option>
                            </select>
                          </div>
                          <div className="field-group" style={{ justifyContent: 'flex-end' }}>
                            <div style={{ display: 'flex', gap: 10, paddingBottom: 5 }}>
                              <SpringSwitch
                                checked={Boolean(config.invertX)}
                                onChange={(v) => setConfig((p) => ({ ...p, invertX: v }))}
                                label="反转 X"
                              />
                              <SpringSwitch
                                checked={Boolean(config.invertY)}
                                onChange={(v) => setConfig((p) => ({ ...p, invertY: v }))}
                                label="反转 Y"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {!isPolar && (
                        <div className="field-group">
                          <span className="field-label">参考线 / 特征峰标注</span>
                          <div style={{ display: 'grid', gridTemplateColumns: '64px 70px 1fr 48px', gap: 5 }}>
                            <select
                              value={annType}
                              onChange={(e) => setAnnType(e.target.value as 'vline' | 'hline')}
                              style={{ padding: '4px 5px', fontSize: 12 }}
                            >
                              <option value="vline">竖线</option>
                              <option value="hline">横线</option>
                            </select>
                            <input
                              className="mono"
                              value={annPos}
                              onChange={(e) => setAnnPos(e.target.value)}
                              placeholder="位置"
                              style={{ padding: '4px 6px', fontSize: 12 }}
                            />
                            <input
                              value={annLabel}
                              onChange={(e) => setAnnLabel(e.target.value)}
                              placeholder="标签 (如 -3 dB)"
                              style={{ padding: '4px 6px', fontSize: 12 }}
                            />
                            <button type="button" className="btn-surface" style={{ padding: '4px 6px', fontSize: 12, justifyContent: 'center' }} onClick={handleAddAnnotation}>
                              添加
                            </button>
                          </div>
                          {(config.annotations ?? []).length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                              {(config.annotations ?? []).map((a) => (
                                <button
                                  key={a.id}
                                  type="button"
                                  className="mode-switch-chip"
                                  title="点击删除此标注"
                                  onClick={() =>
                                    setConfig((p) => ({
                                      ...p,
                                      annotations: (p.annotations ?? []).filter((item) => item.id !== a.id),
                                    }))
                                  }
                                >
                                  {a.type === 'vline' ? '｜' : '—'} {a.label} ×
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="inline-grid-2">
                        <SpringSwitch
                          checked={config.showGrid}
                          onChange={(v) => setConfig((p) => ({ ...p, showGrid: v }))}
                          label="显示网格线"
                        />
                        <SpringSwitch
                          checked={config.boxFrame}
                          onChange={(v) => setConfig((p) => ({ ...p, boxFrame: v }))}
                          label="四边封闭刻度框"
                        />
                        <SpringSwitch
                          checked={config.boldZeroAxis}
                          onChange={(v) => setConfig((p) => ({ ...p, boldZeroAxis: v }))}
                          label="加粗零坐标轴"
                        />
                        <SpringSwitch
                          checked={config.showLegend}
                          onChange={(v) => setConfig((p) => ({ ...p, showLegend: v }))}
                          label="显示图例"
                        />
                        <SpringSwitch
                          checked={config.autoSave}
                          onChange={(v) => setConfig((p) => ({ ...p, autoSave: v }))}
                          label="自动保存状态"
                        />
                      </div>
                    </div>
                  </SmoothCollapse>
                </section>

                {entries.length === 0 ? (
                  <section
                    className="panel-card"
                    style={{ textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12.5, padding: '18px 14px' }}
                  >
                    当前无曲线，点击下方「+ 曲线 / + 公式 / CSV」开始
                  </section>
                ) : (
                  entries.map(({ curve, fit }) => (
                    <CurveCard
                      key={curve.id}
                      curve={curve}
                      fit={fit}
                      isPolar={isPolar}
                      canDelete={true}
                      isDragging={draggingId === curve.id}
                      dragTranslateY={draggingId === curve.id ? dragOffsetY : 0}
                      customPalette={customPalette}
                      onChange={(patch) => updateCurve(curve.id, patch)}
                      onDelete={() => deleteCurve(curve.id)}
                      onDragStart={(e) => handleCardDragStart(curve.id, e)}
                      onSaveCustomColor={handleSaveCustomColor}
                      onRemoveCustomColor={handleRemoveCustomColor}
                      onNotify={notify}
                    />
                  ))
                )}
              </>
            )}

            {appMode === 'stats' && (
              <StatsPanel
                state={statsState}
                customPalette={customPalette}
                onChange={(patch) => setStatsState((p) => ({ ...p, ...patch }))}
                onSaveCustomColor={handleSaveCustomColor}
                onRemoveCustomColor={handleRemoveCustomColor}
              />
            )}

            {appMode === '3d' && (
              <Field3DPanel
                state={field3dState}
                customPalette={customPalette}
                onChange={(patch) => setField3dState((p) => ({ ...p, ...patch }))}
                onSaveCustomColor={handleSaveCustomColor}
                onRemoveCustomColor={handleRemoveCustomColor}
              />
            )}
          </div>

          {/* 左侧底部操作栏（按当前模式切换） */}
          <div className="sidebar-footer">
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,.tsv,.txt,.dat"
              style={{ display: 'none' }}
              onChange={handleImportCsvFile}
            />
            {appMode === '2d' ? (
              <>
                <button
                  type="button"
                  className="btn-surface"
                  style={{ flex: 1, justifyContent: 'center', padding: '7px 6px' }}
                  onClick={addCurve}
                >
                  <IconPlus size={14} />
                  <span>曲线</span>
                </button>
                <button
                  type="button"
                  className="btn-surface"
                  style={{ flex: 1, justifyContent: 'center', padding: '7px 6px' }}
                  onClick={addFormulaCurve}
                  title="添加解析函数或参数方程曲线"
                >
                  <IconPlus size={14} />
                  <span>公式</span>
                </button>
                <button
                  type="button"
                  className="btn-surface"
                  style={{ flex: 1, justifyContent: 'center', padding: '7px 6px' }}
                  onClick={handleImportCsvTrigger}
                  title="导入 CSV / TSV / TXT / DAT 多列仪器数据"
                >
                  <IconDownload size={13} />
                  <span>CSV</span>
                </button>
              </>
            ) : (
              <span style={{ flex: 1, fontSize: 12, color: 'var(--text-tertiary)', paddingLeft: 4 }}>
                {appMode === 'stats' ? '统计图支持 PNG、TIFF 和 SVG' : 'WebGL 顺滑三维 · 老核显自动兜底'}
              </span>
            )}

            <div className="popover-anchor">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setPresetsOpen((v) => !v)}
              >
                <IconSpark size={14} />
                <span>模板</span>
              </button>

              {presetsOpen && (
                <div className="menu-popover up" onMouseLeave={() => setPresetsOpen(false)}>
                  {appMode === '2d' &&
                    EXPERIMENT_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          setConfig((prev) => ({ ...prev, xRange: '', yRange: '', ...preset.config }));
                          setCurves(preset.curves.map((c, idx) => createEmptyCurve(idx, c)));
                          setViewportOverride(null);
                          setPresetsOpen(false);
                          notify(`已载入示例：${preset.name}`);
                        }}
                      >
                        <span className="menu-item-row">{preset.name}</span>
                        <span className="menu-item-desc">{preset.desc}</span>
                      </button>
                    ))}
                  {appMode === 'stats' &&
                    STATS_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          setStatsState((prev) => ({ ...prev, ...preset.state }));
                          setPresetsOpen(false);
                          notify(`已载入示例：${preset.name}`);
                        }}
                      >
                        <span className="menu-item-row">{preset.name}</span>
                        <span className="menu-item-desc">{preset.desc}</span>
                      </button>
                    ))}
                  {appMode === '3d' &&
                    FIELD3D_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          setField3dState((prev) => ({ ...prev, ...preset.state }));
                          setPresetsOpen(false);
                          notify(`已载入示例：${preset.name}`);
                        }}
                      >
                        <span className="menu-item-row">{preset.name}</span>
                        <span className="menu-item-desc">{preset.desc}</span>
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* 可拖拽分隔槽（过阻尼 1200/80，松手自动记忆宽度，双击复位） */}
        <div
          className={`splitter ${splitterActive ? 'active' : ''}`}
          onPointerDown={handleSplitterDown}
          onDoubleClick={() => {
            sidebarTargetRef.current = DEFAULT_SIDEBAR_WIDTH;
            animateSidebarSpring();
            try {
              localStorage.setItem(
                LAYOUT_STORAGE_KEY,
                JSON.stringify({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH, customPalette })
              );
            } catch {
              // 忽略
            }
            if (isTauriDesktop()) {
              desktopSaveState(
                JSON.stringify({
                  schemaVersion: STATE_SCHEMA_VERSION,
                  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
                  customPalette,
                  appMode,
                  config,
                  curves: config.autoSave ? curves : [],
                  statsState,
                  field3dState,
                  theme,
                })
              );
            }
          }}
          title="左右拖动调整面板宽度（自动记住位置，双击复位）"
        >
          <span className="splitter-pill" />
        </div>

        {/* 右侧科研绘图舞台 */}
        <section className="stage-panel">
          <div className="figure-toolbar">
            <div className="figure-toolbar-left">
              <span className="figure-tag mono">
                {appMode === '2d' ? 'Figure 1' : appMode === 'stats' ? 'Stats Fig' : '3D / Field'}
              </span>
              <span className="figure-hint">标题与轴名支持 $r$、$U_&#123;c&#125;$ 等 LaTeX</span>
            </div>

            <div className="figure-toolbar-right">
              <div className="segmented" role="group" aria-label="图表字号比例">
                {[
                  { val: 0.85, label: '紧凑' },
                  { val: 1.0, label: '报告大字' },
                  { val: 1.2, label: '特大' },
                ].map((sz) => (
                  <button
                    key={sz.val}
                    type="button"
                    className={`segmented-btn ${Math.abs((config.fontScale ?? 1) - sz.val) < 0.05 ? 'active' : ''}`}
                    onClick={() => setConfig((p) => ({ ...p, fontScale: sz.val }))}
                    title="调整画布及保存图片的标题与坐标轴字号"
                  >
                    {sz.label}
                  </button>
                ))}
              </div>

              <div className="segmented" role="group" aria-label="画布风格">
                {(
                  [
                    { id: 'paper', label: '论文白' },
                    { id: 'report', label: '科研灰底' },
                    { id: 'match', label: '跟随' },
                  ] as Array<{ id: ExportStyle; label: string }>
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className={`segmented-btn ${config.exportStyle === st.id ? 'active' : ''}`}
                    onClick={() => setConfig((p) => ({ ...p, exportStyle: st.id }))}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {appMode === '2d' && !isPolar && (
                <button
                  type="button"
                  className={`btn-ghost ${config.showResiduals ? 'active' : ''}`}
                  style={
                    config.showResiduals
                      ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                      : undefined
                  }
                  onClick={() => setConfig((p) => ({ ...p, showResiduals: !p.showResiduals }))}
                  title="切换拟合残差子图"
                >
                  <IconResiduals size={14} />
                  <span>残差</span>
                </button>
              )}

              {appMode === '2d' && viewportOverride && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setViewportOverride(null)}
                  title="复位缩放视图（也可双击画布）"
                >
                  <IconReset size={13} />
                  <span>复位视图</span>
                </button>
              )}

              {appMode === '3d' && field3dState.kind !== 'heatmap' && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() =>
                    setField3dState((p) => ({
                      ...p,
                      azimuth: -38,
                      elevation: 28,
                      zoom: 1,
                      panScreenX: 0,
                      panScreenY: 0,
                      panX: 0,
                      panY: 0,
                    }))
                  }
                  title="复位 3D 视角与缩放（也可双击画布）"
                >
                  <IconReset size={13} />
                  <span>复位视角</span>
                </button>
              )}

              <button
                type="button"
                className="btn-ghost"
                onClick={handleResetCurrentMode}
                title="一键清空当前模式的标题、轴设置、参考线与全部数据（重置后可点击右下角撤销）"
              >
                <IconReset size={13} />
                <span>重置</span>
              </button>
            </div>
          </div>

          <div className="figure-canvas-host">
            {appMode === '2d' ? (
              <PlotCanvas
                entries={entries}
                config={config}
                theme={theme}
                viewportOverride={viewportOverride}
                onViewportChange={setViewportOverride}
                onToggleOutlier={toggleOutlier}
                onCursorReadout={setCursorReadout}
              />
            ) : (
              <UnifiedAuxCanvas
                mode={appMode}
                statsState={statsState}
                field3dState={field3dState}
                onField3DChange={(patch) => setField3dState((p) => ({ ...p, ...patch }))}
                onCursorReadout={setField3dCursorReadout}
                uiTheme={theme}
                exportStyle={config.exportStyle}
                fontScale={config.fontScale}
                showGrid={config.showGrid}
                boxFrame={config.boxFrame}
                showLegend={config.showLegend}
              />
            )}
          </div>

          <div className="figure-statusbar tnum">
            {appMode === '2d' && cursorReadout ? (
              <span className="mono">{cursorReadout}</span>
            ) : appMode === '3d' && field3dCursorReadout ? (
              <span className="mono">{field3dCursorReadout}</span>
            ) : (
              <span>
                {appMode === '2d'
                  ? isPolar
                    ? '点击极坐标数据点可剔除或恢复异常值'
                    : '滚轮缩放 · 拖拽平移 · 双击复位 · 点击散点剔除/恢复异常值'
                  : appMode === 'stats'
                    ? '统计图支持 PNG、TIFF 和 SVG 导出'
                    : field3dState.kind === 'heatmap'
                      ? '拖拽平移 · 滚轮缩放定义域 · 悬停查看坐标值 (x, y, z)'
                      : `左键旋转 · 右键平移 · 滚轮缩放镜头 · Alt+滚轮扩域 · 双击复位（方位 ${Math.round(field3dState.azimuth)}° / 俯仰 ${Math.round(field3dState.elevation)}° / ${(field3dState.zoom || 1).toFixed(2)}×）`}
              </span>
            )}
            <span className="figure-status-meta mono">
              {isTauriDesktop() ? 'Rust 原生引擎 · 1200×800 @ 300 DPI' : '1200×800 科研画幅'}
            </span>
          </div>
        </section>
      </main>

      {apiModalOpen && (
        <div
          className="api-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setApiModalOpen(false);
          }}
        >
          <div className="api-modal-card" role="dialog" aria-modal="true" aria-label="API / JSON 指令">
            <div className="api-modal-header">
              <div>
                <div className="api-modal-title">开放 API / JSON 指令（veriplot/v1）</div>
                <div className="api-modal-sub">可直接复制给 AI 修改参数，或粘贴 AI 生成的 JSON 立即渲染</div>
              </div>
              <button type="button" className="btn-ghost" onClick={() => setApiModalOpen(false)}>
                关闭
              </button>
            </div>

            <textarea
              className="api-json-textarea"
              value={apiJsonText}
              onChange={(e) => {
                setApiJsonText(e.target.value);
                setApiError(null);
              }}
              spellCheck={false}
            />

            {apiError && <div className="alert-strip error">{apiError}</div>}

            <div className="api-cli-strip">
              <code className="mono">画个图吧.exe --render spec.json --out plot.png</code>
              <FeedbackActionButton
                className="mode-switch-chip"
                icon={<IconCopy size={12} />}
                label="复制 CLI"
                doneLabel="已复制"
                onAction={async () => {
                  await navigator.clipboard?.writeText('画个图吧.exe --render spec.json --out plot.png');
                }}
              />
            </div>

            <div className="api-modal-footer">
              <FeedbackActionButton
                className="btn-surface"
                icon={<IconCopy size={13} />}
                label="复制当前 JSON"
                doneLabel="已复制"
                onAction={async () => {
                  await navigator.clipboard?.writeText(apiJsonText);
                }}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn-ghost" onClick={() => setApiModalOpen(false)}>
                  取消
                </button>
                <button type="button" className="btn-primary" onClick={handleApplyApiJson}>
                  立即渲染
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toastFeedback.isActive && toastMsg && (
        <div className={`toast-pill ${toastFeedback.isFading ? 'fading' : ''}`}>
          <span
            className="feedback-badge"
            style={{ transform: `scale(${toastFeedback.popScale.toFixed(3)})` }}
          >
            <IconCheck size={14} />
          </span>
          <StreamText text={toastMsg} />
          {undoResetSnapshot && (
            <button
              type="button"
              className="mode-switch-chip"
              style={{ marginLeft: 4, color: 'var(--accent)', background: 'var(--accent-soft)' }}
              onClick={handleUndoReset}
            >
              撤销
            </button>
          )}
        </div>
      )}
    </div>
  );
};
