import type {
  AppMode,
  BarGroupSeries,
  CoordMode,
  CurveSeries,
  ExportPresetId,
  ExportStyle,
  Field3DKind,
  Field3DState,
  FitType,
  LegendPosition,
  LineStyle,
  MarkerShape,
  PlotAnnotation,
  PlotConfig,
  StatsChartKind,
  StatsState,
  ThemeMode,
} from '../types';
import type { ColormapName } from '../engine/colormaps';
import {
  createEmptyCurve,
  DEFAULT_CONFIG,
  DEFAULT_FIELD3D_STATE,
  DEFAULT_STATS_STATE,
  SERIES_PALETTE,
} from '../engine/presets';

export const VERIPLOT_API_VERSION = 'veriplot/v1';

export interface ApiSeries2D {
  name?: string;
  color?: string;
  visible?: boolean;
  /** 实测数据点序列或 CSV 文件直连（CLI/MCP 模式由 Rust 自动展开） */
  csv?: string;
  xCol?: number | string;
  yCol?: number | string;
  errCol?: number | string;
  downsample?: number;
  analysisSource?: 'raw' | 'downsampled';
  x?: number[] | string;
  y?: number[] | string;
  errY?: number[] | number | string;
  fit?: FitType;
  degree?: number;
  extendLeft?: number | string;
  extendRight?: number | string;
  /** 理论显式公式 y = f(x) */
  formula?: string;
  /** 理论参数方程 x(t), y(t) */
  parametric?: { x: string; y: string };
  domain?: [number | null, number | null] | null;
  lineStyle?: LineStyle;
  lineWidth?: number;
  markerSize?: number;
  markerShape?: MarkerShape;
  yAxis?: 'left' | 'right';
  yOffset?: number;
  showFormula?: boolean;
}

export interface ApiPlot2D {
  /** 快捷 CSV 文件直连：首列 X，其余列自动生成多条曲线 */
  csv?: string;
  downsample?: number;
  xLabel?: string;
  yLabel?: string;
  y2Label?: string;
  coordMode?: CoordMode;
  polarNegative?: 'signed' | 'clip';
  logBase?: string | number;
  xRange?: [number, number] | string | null;
  yRange?: [number, number] | string | null;
  y2Range?: [number, number] | string | null;
  invertX?: boolean;
  invertY?: boolean;
  invertY2?: boolean;
  legendPos?: LegendPosition;
  annotations?: Array<Omit<PlotAnnotation, 'id'> & { id?: string }>;
  showResiduals?: boolean;
  boldZeroAxis?: boolean;
  series: ApiSeries2D[];
}

export interface ApiStats {
  kind: StatsChartKind;
  xLabel?: string;
  yLabel?: string;
  categories?: string[];
  series?: Array<{ name?: string; color?: string; values: number[]; err?: number[] }>;
  /** 直方图/饼图 CSV 文件直连 */
  csv?: string;
  col?: number | string;
  values?: number[];
  bins?: number;
  showNormal?: boolean;
  histColor?: string;
  pieColors?: string[];
  donut?: boolean;
  showPercent?: boolean;
  showValues?: boolean;
  horizontal?: boolean;
}

export interface ApiField3D {
  kind: Field3DKind;
  xLabel?: string;
  yLabel?: string;
  zLabel?: string;
  expr?: string;
  xRange?: [number, number] | null;
  yRange?: [number, number] | null;
  viewSpan?: number;
  gridN?: number;
  colormap?: ColormapName;
  customColormap?: [string, string, string];
  fullBleed?: boolean;
  showWireframe?: boolean;
  showContours?: boolean;
  showFloorContours?: boolean;
  showSurfaceContours?: boolean;
  contourLevels?: number;
  shading?: 'smooth' | 'matte';
  camera?: {
    azimuth?: number;
    elevation?: number;
    zoom?: number;
    panScreenX?: number;
    panScreenY?: number;
  };
  scatter?: {
    csv?: string;
    xCol?: number | string;
    yCol?: number | string;
    zCol?: number | string;
    x?: number[];
    y?: number[];
    z?: number[];
    connect?: boolean;
    dropLines?: boolean;
  };
}

export interface VeriPlotApiDocV1 {
  apiVersion: 'veriplot/v1';
  mode: AppMode;
  title?: string;
  style?: ExportStyle;
  exportPreset?: ExportPresetId;
  fontScale?: number;
  fontFamily?: string;
  theme?: ThemeMode;
  showGrid?: boolean;
  boxFrame?: boolean;
  showLegend?: boolean;
  plot2d?: ApiPlot2D;
  stats?: ApiStats;
  field3d?: ApiField3D;
}

export interface NormalizedProjectResult {
  ok: boolean;
  source: 'api-v1' | 'project-v2' | 'legacy-v1' | 'unknown';
  appMode: AppMode;
  config: PlotConfig;
  curves: CurveSeries[];
  statsState: StatsState;
  field3dState: Field3DState;
  theme?: ThemeMode;
  warnings: string[];
  error?: string;
}

const VALID_MODES = new Set<AppMode>(['2d', 'stats', '3d']);
const VALID_STYLES = new Set<ExportStyle>(['paper', 'report', 'match']);
const VALID_EXPORT_PRESETS = new Set<ExportPresetId>(['standard', 'ieee-single', 'ieee-double', 'square']);
const VALID_FITS = new Set<FitType>(['line', 'step', 'scatter', 'linear', 'poly', 'exp', 'log', 'power', 'spline']);
const VALID_MARKERS = new Set<MarkerShape>(['circle', 'square', 'triangle', 'diamond', 'cross']);
const VALID_LEGEND_POS = new Set<LegendPosition>(['top-right', 'top-left', 'bottom-right', 'bottom-left']);
const VALID_COORDS = new Set<CoordMode>(['cartesian', 'log-x', 'log-y', 'log-xy', 'polar']);
const VALID_LINE_STYLES = new Set<LineStyle>(['solid', 'dashed', 'dotted']);
const VALID_COLORMAPS = new Set<ColormapName>(['parula', 'viridis', 'plasma', 'coolwarm', 'gray', 'custom']);
const VALID_STATS_KINDS = new Set<StatsChartKind>(['bar', 'histogram', 'pie']);
const VALID_FIELD3D_KINDS = new Set<Field3DKind>(['surface', 'scatter3', 'heatmap']);

/** 标准 JSON Schema Draft-07 对象（可直接提供给 AI Structured Outputs 或 MCP Tool Schema） */
export const VERIPLOT_API_V1_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://veriplot.local/schemas/veriplot-v1.json',
  title: 'VeriPlot API Document v1',
  description: 'VeriPlot（画个图吧 2.0）声明式科研绘图指令协议，支持二维实验拟合/仿真、统计图表与三维曲面/热力场。',
  type: 'object',
  required: ['apiVersion', 'mode'],
  properties: {
    apiVersion: { type: 'string', enum: ['veriplot/v1'], default: 'veriplot/v1' },
    mode: { type: 'string', enum: ['2d', 'stats', '3d'] },
    title: { type: 'string', description: '图表标题，支持行内 $LaTeX$ 公式' },
    style: { type: 'string', enum: ['paper', 'report', 'match'] },
    exportPreset: { type: 'string', enum: ['standard', 'ieee-single', 'ieee-double', 'square'] },
    fontScale: { type: 'number', minimum: 0.6, maximum: 1.6 },
    fontFamily: { type: 'string', description: '可选：自定义图表主字体族名称' },
    theme: { type: 'string', enum: ['light', 'dark'] },
    showGrid: { type: 'boolean' },
    boxFrame: { type: 'boolean' },
    showLegend: { type: 'boolean' },
    plot2d: {
      type: 'object',
      properties: {
        csv: { type: 'string', description: '快捷直连 CSV/TSV/TXT 文件路径（首列 X，其余列自动成曲线）' },
        downsample: { type: 'integer', minimum: 0, description: '可选：保留局部极值的降采样点数上限' },
        xLabel: { type: 'string' },
        yLabel: { type: 'string' },
        y2Label: { type: 'string' },
        polarNegative: { type: 'string', enum: ['signed','clip'], default: 'signed' },
        coordMode: { type: 'string', enum: ['cartesian', 'log-x', 'log-y', 'log-xy', 'polar'] },
        logBase: { type: ['string', 'number'] },
        xRange: {
          oneOf: [
            { type: 'null' },
            { type: 'string' },
            { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          ],
        },
        yRange: {
          oneOf: [
            { type: 'null' },
            { type: 'string' },
            { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          ],
        },
        y2Range: {
          oneOf: [
            { type: 'null' },
            { type: 'string' },
            { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          ],
        },
        invertX: { type: 'boolean' },
        invertY: { type: 'boolean' },
        invertY2: { type: 'boolean' },
        legendPos: { type: 'string', enum: ['top-right', 'top-left', 'bottom-right', 'bottom-left'] },
        annotations: {
          type: 'array',
          items: {
            type: 'object',
            required: ['type', 'label'],
            properties: {
              type: { type: 'string', enum: ['vline', 'hline', 'point'] },
              x: { type: 'number' },
              y: { type: 'number' },
              label: { type: 'string' },
              color: { type: 'string' },
              yAxis: { type: 'string', enum: ['left', 'right'] },
            },
          },
        },
        showResiduals: { type: 'boolean' },
        boldZeroAxis: { type: 'boolean' },
        series: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              color: { type: 'string' },
              csv: { type: 'string', description: '直连 CSV 文件路径' },
              xCol: { type: ['integer', 'string'] },
              yCol: { type: ['integer', 'string'] },
              errCol: { type: ['integer', 'string'] },
              downsample: { type: 'integer', minimum: 0 },
              analysisSource: { type: 'string', enum: ['raw', 'downsampled'], default: 'raw' },
              x: { oneOf: [{ type: 'array', items: { type: 'number' } }, { type: 'string' }] },
              y: { oneOf: [{ type: 'array', items: { type: 'number' } }, { type: 'string' }] },
              errY: { oneOf: [{ type: 'array', items: { type: 'number' } }, { type: 'number' }, { type: 'string' }] },
              fit: { type: 'string', enum: ['line', 'step', 'scatter', 'linear', 'poly', 'exp', 'log', 'power', 'spline'] },
              degree: { type: 'integer', minimum: 1, maximum: 8 },
              formula: { type: 'string' },
              parametric: {
                type: 'object',
                required: ['x', 'y'],
                properties: { x: { type: 'string' }, y: { type: 'string' } },
              },
              domain: { type: ['array', 'null'], items: { type: ['number', 'null'] }, minItems: 2, maxItems: 2 },
              lineStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
              lineWidth: { type: 'number' },
              markerSize: { type: 'number' },
              markerShape: { type: 'string', enum: ['circle', 'square', 'triangle', 'diamond', 'cross'] },
              yAxis: { type: 'string', enum: ['left', 'right'] },
              yOffset: { type: 'number' },
              showFormula: { type: 'boolean' },
            },
          },
        },
      },
    },
    stats: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['bar', 'histogram', 'pie'] },
        csv: { type: 'string', description: '直方图/饼图直连 CSV 文件路径' },
        col: { type: ['integer', 'string'], description: '直方图/饼图读取的列名或索引' },
        xLabel: { type: 'string' },
        yLabel: { type: 'string' },
        categories: { type: 'array', items: { type: 'string' } },
        series: {
          type: 'array',
          items: {
            type: 'object',
            required: ['values'],
            properties: {
              name: { type: 'string' },
              color: { type: 'string' },
              values: { type: 'array', items: { type: 'number' } },
              err: { type: 'array', items: { type: 'number' } },
            },
          },
        },
        values: { type: 'array', items: { type: 'number' } },
        bins: { type: 'integer', minimum: 0, maximum: 60 },
        showNormal: { type: 'boolean' },
        donut: { type: 'boolean' },
        horizontal: { type: 'boolean' },
      },
    },
    field3d: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['surface', 'scatter3', 'heatmap'] },
        xLabel: { type: 'string' },
        yLabel: { type: 'string' },
        zLabel: { type: 'string' },
        expr: { type: 'string', description: '二元函数表达式 z = f(x, y)' },
        xRange: { type: ['array', 'null'], items: { type: 'number' }, minItems: 2, maxItems: 2 },
        yRange: { type: ['array', 'null'], items: { type: 'number' }, minItems: 2, maxItems: 2 },
        viewSpan: { type: 'number', minimum: 0.2, maximum: 1000 },
        gridN: { type: 'integer', minimum: 48, maximum: 180 },
        colormap: { type: 'string', enum: ['parula', 'viridis', 'plasma', 'coolwarm', 'gray', 'custom'] },
        customColormap: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
        fullBleed: { type: 'boolean' },
        showWireframe: { type: 'boolean' },
        showContours: { type: 'boolean' },
        showFloorContours: { type: 'boolean' },
        showSurfaceContours: { type: 'boolean' },
        contourLevels: { type: 'integer', minimum: 4, maximum: 24 },
        shading: { type: 'string', enum: ['smooth', 'matte'] },
        camera: {
          type: 'object',
          properties: {
            azimuth: { type: 'number', minimum: -180, maximum: 180 },
            elevation: { type: 'number', minimum: -89, maximum: 89 },
            zoom: { type: 'number', minimum: 0.35, maximum: 4.5 },
          },
        },
        scatter: {
          type: 'object',
          required: ['x', 'y', 'z'],
          properties: {
            x: { type: 'array', items: { type: 'number' } },
            y: { type: 'array', items: { type: 'number' } },
            z: { type: 'array', items: { type: 'number' } },
            connect: { type: 'boolean' },
            dropLines: { type: 'boolean' },
          },
        },
      },
    },
  },
} as const;

function arrOrStrToText(val: unknown): string {
  if (Array.isArray(val)) return val.map((x) => String(x)).join(', ');
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (typeof val === 'string') return val;
  return '';
}

function rangeToText(val: unknown): string {
  if (Array.isArray(val) && val.length === 2 && Number.isFinite(Number(val[0])) && Number.isFinite(Number(val[1]))) {
    return `${val[0]}, ${val[1]}`;
  }
  if (typeof val === 'string') return val;
  return '';
}

/** 统一校验并转换 veriplot/v1、工程 v2 .drawproj.json 与旧版 state.json */
export function normalizeProjectOrApiInput(
  raw: unknown,
  current?: {
    appMode: AppMode;
    config: PlotConfig;
    curves: CurveSeries[];
    statsState: StatsState;
    field3dState: Field3DState;
  }
): NormalizedProjectResult {
  const baseConfig: PlotConfig = current ? { ...DEFAULT_CONFIG, ...current.config } : { ...DEFAULT_CONFIG };
  const baseCurves: CurveSeries[] = current ? current.curves : [createEmptyCurve(0)];
  const baseStats: StatsState = current ? { ...DEFAULT_STATS_STATE, ...current.statsState } : { ...DEFAULT_STATS_STATE };
  const baseField3d: Field3DState = current ? { ...DEFAULT_FIELD3D_STATE, ...current.field3dState } : { ...DEFAULT_FIELD3D_STATE };
  const warnings: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      source: 'unknown',
      appMode: current?.appMode ?? '2d',
      config: baseConfig,
      curves: baseCurves,
      statsState: baseStats,
      field3dState: baseField3d,
      warnings,
      error: '输入必须是 JSON 对象',
    };
  }

  const obj = raw as Record<string, unknown>;

  // 1. veriplot/v1 声明式 API 文档
  if (obj.apiVersion === VERIPLOT_API_VERSION) {
    const modeRaw = String(obj.mode ?? '2d') as AppMode;
    const appMode: AppMode = VALID_MODES.has(modeRaw) ? modeRaw : '2d';
    if (!VALID_MODES.has(modeRaw)) warnings.push(`未知 mode="${modeRaw}"，已回退至 2d`);

    const config: PlotConfig = { ...baseConfig };
    if (typeof obj.style === 'string' && VALID_STYLES.has(obj.style as ExportStyle)) {
      config.exportStyle = obj.style as ExportStyle;
    }
    if (typeof obj.exportPreset === 'string' && VALID_EXPORT_PRESETS.has(obj.exportPreset as ExportPresetId)) {
      config.exportPreset = obj.exportPreset as ExportPresetId;
    }
    if (typeof obj.fontScale === 'number' && Number.isFinite(obj.fontScale)) {
      config.fontScale = Math.max(0.6, Math.min(1.6, obj.fontScale));
    }
    if (typeof obj.fontFamily === 'string' && obj.fontFamily.trim().length > 0) {
      config.fontFamily = obj.fontFamily.trim();
    }
    if (typeof obj.showGrid === 'boolean') config.showGrid = obj.showGrid;
    if (typeof obj.boxFrame === 'boolean') config.boxFrame = obj.boxFrame;
    if (typeof obj.showLegend === 'boolean') config.showLegend = obj.showLegend;

    const theme: ThemeMode | undefined =
      obj.theme === 'dark' || obj.theme === 'light' ? obj.theme : undefined;

    let curves = baseCurves;
    if (obj.plot2d && typeof obj.plot2d === 'object') {
      const p = obj.plot2d as Record<string, unknown>;
      if (typeof obj.title === 'string') config.title = obj.title;
      if (typeof p.xLabel === 'string') config.xLabel = p.xLabel;
      if (typeof p.yLabel === 'string') config.yLabel = p.yLabel;
      if (typeof p.y2Label === 'string') config.y2Label = p.y2Label;
      config.polarNegative = p.polarNegative === 'clip' ? 'clip' : 'signed';
      if (typeof p.coordMode === 'string' && VALID_COORDS.has(p.coordMode as CoordMode)) {
        config.coordMode = p.coordMode as CoordMode;
      }
      if (p.logBase !== undefined) config.logBase = String(p.logBase);
      if (p.xRange !== undefined) config.xRange = rangeToText(p.xRange);
      if (p.yRange !== undefined) config.yRange = rangeToText(p.yRange);
      if (p.y2Range !== undefined) config.y2Range = rangeToText(p.y2Range);
      if (typeof p.invertX === 'boolean') config.invertX = p.invertX;
      if (typeof p.invertY === 'boolean') config.invertY = p.invertY;
      if (typeof p.invertY2 === 'boolean') config.invertY2 = p.invertY2;
      if (typeof p.legendPos === 'string' && VALID_LEGEND_POS.has(p.legendPos as LegendPosition)) {
        config.legendPos = p.legendPos as LegendPosition;
      }
      if (Array.isArray(p.annotations)) {
        config.annotations = p.annotations
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map((a, i): PlotAnnotation => ({
            id: typeof a.id === 'string' ? a.id : `api_ann_${i}`,
            type: a.type === 'hline' || a.type === 'point' ? a.type : 'vline',
            ...(typeof a.x === 'number' ? { x: a.x } : {}),
            ...(typeof a.y === 'number' ? { y: a.y } : {}),
            label: typeof a.label === 'string' ? a.label : '',
            ...(typeof a.color === 'string' ? { color: a.color } : {}),
            yAxis: a.yAxis === 'right' ? 'right' : 'left',
          }));
      }
      if (typeof p.showResiduals === 'boolean') config.showResiduals = p.showResiduals;
      if (typeof p.boldZeroAxis === 'boolean') config.boldZeroAxis = p.boldZeroAxis;

      if (Array.isArray(p.series) && p.series.length > 0) {
        curves = p.series.map((sRaw, idx) => {
          const s = (sRaw && typeof sRaw === 'object' ? sRaw : {}) as Record<string, unknown>;
          const isParam = s.parametric && typeof s.parametric === 'object';
          const isFormula = isParam || typeof s.formula === 'string';
          const dom = Array.isArray(s.domain) ? s.domain : null;
          const fitCandidate = String(s.fit ?? 'line') as FitType;
          const lsCandidate = String(s.lineStyle ?? 'solid') as LineStyle;
          const xText = arrOrStrToText(s.x);
          const yText = arrOrStrToText(s.y);
          const renderedLen = Array.isArray(s.x) ? s.x.length : 0;
          const autoHideMarker = !isFormula && fitCandidate !== 'scatter' && renderedLen > 150;
          const analysisX =
            Array.isArray(s._analysisX) && s._analysisX.every((v) => typeof v === 'number' && Number.isFinite(v))
              ? (s._analysisX as number[])
              : undefined;
          const analysisY =
            Array.isArray(s._analysisY) && s._analysisY.every((v) => typeof v === 'number' && Number.isFinite(v))
              ? (s._analysisY as number[])
              : undefined;
          const rawPointCount =
            typeof s._rawPoints === 'number' && Number.isFinite(s._rawPoints)
              ? Math.round(s._rawPoints)
              : undefined;
          const analysisSource: 'raw' | 'downsampled' =
            s._analysisSource === 'downsampled' || s.analysisSource === 'downsampled'
              ? 'downsampled'
              : 'raw';

          return createEmptyCurve(idx, {
            name: typeof s.name === 'string' ? s.name : isFormula ? `仿真 ${idx + 1}` : `曲线 ${idx + 1}`,
            color: typeof s.color === 'string' ? s.color : SERIES_PALETTE[idx % SERIES_PALETTE.length],
            visible: s.visible !== false,
            kind: isFormula ? 'formula' : 'data',
            formulaMode: isParam ? 'parametric' : 'explicit',
            exprY: isParam
              ? String((s.parametric as Record<string, unknown>).y ?? '')
              : typeof s.formula === 'string'
                ? s.formula
                : '',
            exprX: isParam ? String((s.parametric as Record<string, unknown>).x ?? '') : '',
            domainMin: dom && dom[0] !== null && dom[0] !== undefined ? String(dom[0]) : '',
            domainMax: dom && dom[1] !== null && dom[1] !== undefined ? String(dom[1]) : '',
            xText,
            yText,
            errYText: arrOrStrToText(s.errY),
            fitType: VALID_FITS.has(fitCandidate) ? fitCandidate : 'line',
            degree: typeof s.degree === 'number' ? Math.max(1, Math.min(8, Math.round(s.degree))) : 2,
            extendLeft: s.extendLeft !== undefined ? String(s.extendLeft) : '0',
            extendRight: s.extendRight !== undefined ? String(s.extendRight) : '0',
            lineStyle: VALID_LINE_STYLES.has(lsCandidate) ? lsCandidate : 'solid',
            lineWidth: typeof s.lineWidth === 'number' ? s.lineWidth : 2.2,
            markerSize:
              typeof s.markerSize === 'number'
                ? s.markerSize
                : isFormula || autoHideMarker
                  ? 0
                  : 5.0,
            markerShape: VALID_MARKERS.has(String(s.markerShape) as MarkerShape)
              ? (String(s.markerShape) as MarkerShape)
              : (['circle', 'square', 'triangle', 'diamond', 'cross'] as const)[idx % 5],
            yAxis: s.yAxis === 'right' ? 'right' : 'left',
            yOffset: typeof s.yOffset === 'number' && Number.isFinite(s.yOffset) ? s.yOffset : 0,
            showFormula:
              typeof s.showFormula === 'boolean'
                ? s.showFormula
                : (VALID_FITS.has(fitCandidate) ? fitCandidate : 'line') !== 'spline',
            analysisX,
            analysisY,
            rawPointCount,
            analysisSource,
            sourceRows: typeof s._sourceRows === 'number' ? Math.round(s._sourceRows) : undefined,
            validRows: typeof s._validRows === 'number' ? Math.round(s._validRows) : undefined,
            missingRows: typeof s._missingRows === 'number' ? Math.round(s._missingRows) : undefined,
            invalidRows: typeof s._invalidRows === 'number' ? Math.round(s._invalidRows) : undefined,
          });
        });
      }
    }

    let statsState = baseStats;
    if (obj.stats && typeof obj.stats === 'object') {
      const st = obj.stats as Record<string, unknown>;
      const k = String(st.kind ?? baseStats.kind) as StatsChartKind;
      statsState = { ...baseStats, kind: VALID_STATS_KINDS.has(k) ? k : 'bar' };
      if (typeof obj.title === 'string' && appMode === 'stats') statsState.title = obj.title;
      if (typeof st.xLabel === 'string') statsState.xLabel = st.xLabel;
      if (typeof st.yLabel === 'string') statsState.yLabel = st.yLabel;
      if (Array.isArray(st.categories)) statsState.categoriesText = st.categories.map(String).join(', ');
      if (Array.isArray(st.series) && st.series.length > 0) {
        statsState.barSeries = st.series.map((ser, idx): BarGroupSeries => {
          const item = (ser && typeof ser === 'object' ? ser : {}) as Record<string, unknown>;
          return {
            id: `api_bar_${idx}_${Date.now()}`,
            name: typeof item.name === 'string' ? item.name : `组 ${idx + 1}`,
            color: typeof item.color === 'string' ? item.color : SERIES_PALETTE[idx % SERIES_PALETTE.length],
            valuesText: arrOrStrToText(item.values),
            errText: arrOrStrToText(item.err),
          };
        });
      }
      if (Array.isArray(st.values)) {
        if (statsState.kind === 'pie') statsState.pieValuesText = arrOrStrToText(st.values);
        else statsState.histDataText = arrOrStrToText(st.values);
      }
      if (typeof st.bins === 'number') statsState.histBins = Math.max(0, Math.min(60, Math.round(st.bins)));
      if (typeof st.showNormal === 'boolean') statsState.histShowNormal = st.showNormal;
      if (typeof st.histColor === 'string') statsState.histColor = st.histColor;
      if (Array.isArray(st.pieColors)) statsState.pieColors = st.pieColors.map(String);
      if (typeof st.donut === 'boolean') statsState.pieDonut = st.donut;
      if (typeof st.showPercent === 'boolean') statsState.pieShowPercent = st.showPercent;
      if (typeof st.showValues === 'boolean') statsState.barShowValues = st.showValues;
      if (typeof st.horizontal === 'boolean') statsState.barHorizontal = st.horizontal;
      if (typeof st._sourceRows === 'number') statsState.sourceRows = Math.round(st._sourceRows);
      if (typeof st._validRows === 'number') statsState.validRows = Math.round(st._validRows);
      if (typeof st._missingRows === 'number') statsState.missingRows = Math.round(st._missingRows);
      if (typeof st._invalidRows === 'number') statsState.invalidRows = Math.round(st._invalidRows);
    }

    let field3dState = baseField3d;
    if (obj.field3d && typeof obj.field3d === 'object') {
      const f = obj.field3d as Record<string, unknown>;
      const fk = String(f.kind ?? baseField3d.kind) as Field3DKind;
      field3dState = {
        ...baseField3d,
        kind: VALID_FIELD3D_KINDS.has(fk) ? fk : 'surface',
      };
      if (typeof obj.title === 'string' && appMode === '3d') field3dState.title = obj.title;
      if (typeof f.xLabel === 'string') field3dState.xLabel = f.xLabel;
      if (typeof f.yLabel === 'string') field3dState.yLabel = f.yLabel;
      if (typeof f.zLabel === 'string') field3dState.zLabel = f.zLabel;
      if (typeof f.expr === 'string') field3dState.exprZ = f.expr;
      if (f.xRange === null) {
        field3dState.xMin = '';
        field3dState.xMax = '';
      } else if (Array.isArray(f.xRange) && f.xRange.length === 2) {
        field3dState.xMin = String(f.xRange[0]);
        field3dState.xMax = String(f.xRange[1]);
      }
      if (f.yRange === null) {
        field3dState.yMin = '';
        field3dState.yMax = '';
      } else if (Array.isArray(f.yRange) && f.yRange.length === 2) {
        field3dState.yMin = String(f.yRange[0]);
        field3dState.yMax = String(f.yRange[1]);
      }
      if (typeof f.viewSpan === 'number' && Number.isFinite(f.viewSpan)) {
        field3dState.viewSpan = Math.max(0.2, Math.min(1000, f.viewSpan));
      }
      if (typeof f.gridN === 'number' && Number.isFinite(f.gridN)) {
        field3dState.gridN = Math.max(48, Math.min(180, Math.round(f.gridN)));
      }
      if (typeof f.colormap === 'string' && VALID_COLORMAPS.has(f.colormap as ColormapName)) {
        field3dState.colormap = f.colormap as ColormapName;
      }
      if (Array.isArray(f.customColormap) && f.customColormap.length === 3) {
        field3dState.customColormap = f.customColormap.map(String) as [string, string, string];
      }
      if (typeof f.fullBleed === 'boolean') field3dState.fullBleed = f.fullBleed;
      if (typeof f.showWireframe === 'boolean') field3dState.showWireframe = f.showWireframe;
      if (typeof f.showContours === 'boolean') field3dState.showContours = f.showContours;
      if (typeof f.showFloorContours === 'boolean') field3dState.showFloorContours = f.showFloorContours;
      if (typeof f.showSurfaceContours === 'boolean') field3dState.showSurfaceContours = f.showSurfaceContours;
      if (typeof f.contourLevels === 'number') {
        field3dState.contourLevels = Math.max(4, Math.min(24, Math.round(f.contourLevels)));
      }
      if (f.shading === 'smooth' || f.shading === 'matte') field3dState.shading = f.shading;
      if (f.camera && typeof f.camera === 'object') {
        const cam = f.camera as Record<string, unknown>;
        if (typeof cam.azimuth === 'number') field3dState.azimuth = cam.azimuth;
        if (typeof cam.elevation === 'number') field3dState.elevation = Math.max(-89, Math.min(89, cam.elevation));
        if (typeof cam.zoom === 'number') field3dState.zoom = Math.max(0.35, Math.min(4.5, cam.zoom));
        if (typeof cam.panScreenX === 'number') field3dState.panScreenX = cam.panScreenX;
        if (typeof cam.panScreenY === 'number') field3dState.panScreenY = cam.panScreenY;
      }
      if (f.scatter && typeof f.scatter === 'object') {
        const sc = f.scatter as Record<string, unknown>;
        field3dState.scatterXText = arrOrStrToText(sc.x);
        field3dState.scatterYText = arrOrStrToText(sc.y);
        field3dState.scatterZText = arrOrStrToText(sc.z);
        if (typeof sc.connect === 'boolean') field3dState.scatterConnect = sc.connect;
        if (typeof sc.dropLines === 'boolean') field3dState.scatterDropLines = sc.dropLines;
      }
    }

    return {
      ok: true,
      source: 'api-v1',
      appMode,
      config,
      curves,
      statsState,
      field3dState,
      theme,
      warnings,
    };
  }

  // 2. 画个图吧 2.0 工程文件 (.drawproj.json)
  if (obj.version === '2.0' && Array.isArray(obj.curves)) {
    const appMode: AppMode =
      obj.appMode === 'stats' || obj.appMode === '3d' ? obj.appMode : '2d';
    return {
      ok: true,
      source: 'project-v2',
      appMode,
      config: { ...DEFAULT_CONFIG, ...(obj.config as Partial<PlotConfig>) },
      curves: obj.curves as CurveSeries[],
      statsState: obj.statsState ? { ...DEFAULT_STATS_STATE, ...(obj.statsState as Partial<StatsState>) } : baseStats,
      field3dState: obj.field3dState ? { ...DEFAULT_FIELD3D_STATE, ...(obj.field3dState as Partial<Field3DState>) } : baseField3d,
      warnings,
    };
  }

  // 3. 旧版 Python state.json 兼容导入
  if (Array.isArray(obj.curves)) {
    const coordMode: CoordMode = obj.polar ? 'polar' : obj.log_axis ? 'log-x' : 'cartesian';
    const curves = (obj.curves as Array<Record<string, unknown>>).map((c, idx) =>
      createEmptyCurve(idx, {
        name: String(c.name || `曲线 ${idx + 1}`),
        color: SERIES_PALETTE[idx % SERIES_PALETTE.length],
        xText: String(c.x_text ?? ''),
        yText: String(c.y_text ?? ''),
        fitType: (VALID_FITS.has(String(c.type) as FitType) ? String(c.type) : 'line') as FitType,
        degree: Number(c.degree) || 2,
        extendLeft: String(c.extend_left ?? '0'),
        extendRight: String(c.extend_right ?? '0'),
        showFormula: c.show_formula !== false,
        showXValues: Boolean(c.show_x_values),
        showYValues: Boolean(c.show_y_values),
      })
    );
    return {
      ok: true,
      source: 'legacy-v1',
      appMode: '2d',
      config: {
        ...DEFAULT_CONFIG,
        title: String(obj.title ?? '物理实验'),
        xLabel: String(obj.xlabel ?? 'X'),
        yLabel: String(obj.ylabel ?? 'Y'),
        xRange: String(obj.xrange ?? ''),
        yRange: String(obj.yrange ?? ''),
        boldZeroAxis: Boolean(obj.bold_axis),
        showGrid: obj.grid !== false,
        coordMode,
        logBase: String(obj.log_base ?? '10'),
      },
      curves,
      statsState: baseStats,
      field3dState: baseField3d,
      warnings,
    };
  }

  return {
    ok: false,
    source: 'unknown',
    appMode: current?.appMode ?? '2d',
    config: baseConfig,
    curves: baseCurves,
    statsState: baseStats,
    field3dState: baseField3d,
    warnings,
    error: '无法识别的 JSON 格式：请提供 apiVersion: "veriplot/v1"、2.0 工程文件或旧版 state.json',
  };
}

/** 将当前画布状态序列化为简洁、AI 友好的 veriplot/v1 文档 */
export function serializeStateToApiDocV1(params: {
  appMode: AppMode;
  theme: ThemeMode;
  config: PlotConfig;
  curves: CurveSeries[];
  statsState: StatsState;
  field3dState: Field3DState;
}): VeriPlotApiDocV1 {
  const { appMode, theme, config, curves, statsState, field3dState } = params;
  const activeTitle =
    appMode === 'stats' ? statsState.title : appMode === '3d' ? field3dState.title : config.title;

  const base: VeriPlotApiDocV1 = {
    apiVersion: VERIPLOT_API_VERSION,
    mode: appMode,
    title: activeTitle,
    style: config.exportStyle,
    exportPreset: config.exportPreset,
    fontScale: config.fontScale,
    ...(config.fontFamily ? { fontFamily: config.fontFamily } : {}),
    theme,
    showGrid: config.showGrid,
    boxFrame: config.boxFrame,
    showLegend: config.showLegend,
  };

  if (appMode === '2d') {
    base.plot2d = {
      xLabel: config.xLabel,
      yLabel: config.yLabel,
      y2Label: config.y2Label,
      coordMode: config.coordMode,
      polarNegative: config.coordMode === 'polar' ? config.polarNegative ?? 'signed' : undefined,
      logBase: config.logBase,
      xRange: config.xRange || null,
      yRange: config.yRange || null,
      y2Range: config.y2Range || null,
      invertX: config.invertX,
      invertY: config.invertY,
      invertY2: config.invertY2,
      legendPos: config.legendPos,
      annotations: config.annotations,
      showResiduals: config.showResiduals,
      boldZeroAxis: config.boldZeroAxis,
      series: curves.map((c) =>
        c.kind === 'formula'
          ? {
              name: c.name,
              color: c.color,
              ...(c.formulaMode === 'parametric'
                ? { parametric: { x: c.exprX ?? '', y: c.exprY ?? '' } }
                : { formula: c.exprY ?? '' }),
              domain:
                c.domainMin || c.domainMax
                  ? [c.domainMin ? Number(c.domainMin) : null, c.domainMax ? Number(c.domainMax) : null]
                  : null,
              lineStyle: c.lineStyle,
              lineWidth: c.lineWidth,
              yAxis: c.yAxis,
              yOffset: c.yOffset,
              showFormula: c.showFormula,
            }
          : {
              name: c.name,
              color: c.color,
              x: c.xText,
              y: c.yText,
              errY: c.errYText || undefined,
              fit: c.fitType,
              degree: c.degree,
              extendLeft: c.extendLeft,
              extendRight: c.extendRight,
              lineStyle: c.lineStyle,
              lineWidth: c.lineWidth,
              markerSize: c.markerSize,
              markerShape: c.markerShape,
              yAxis: c.yAxis,
              yOffset: c.yOffset,
              showFormula: c.showFormula,
            }
      ),
    };
  } else if (appMode === 'stats') {
    base.stats = {
      kind: statsState.kind,
      xLabel: statsState.xLabel,
      yLabel: statsState.yLabel,
      categories: statsState.categoriesText
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      series: statsState.barSeries.map((s) => ({
        name: s.name,
        color: s.color,
        values: s.valuesText
          .split(/[\s,，;；]+/)
          .map(Number)
          .filter(Number.isFinite),
        err: s.errText
          ? s.errText
              .split(/[\s,，;；]+/)
              .map(Number)
              .filter(Number.isFinite)
          : undefined,
      })),
      values: (statsState.kind === 'pie' ? statsState.pieValuesText : statsState.histDataText)
        .split(/[\s,，;；]+/)
        .map(Number)
        .filter(Number.isFinite),
      bins: statsState.histBins,
      showNormal: statsState.histShowNormal,
      histColor: statsState.histColor,
      pieColors: statsState.pieColors,
      donut: statsState.pieDonut,
      showPercent: statsState.pieShowPercent,
      showValues: statsState.barShowValues,
      horizontal: statsState.barHorizontal,
    };
  } else {
    const xR =
      field3dState.xMin.trim() !== '' && field3dState.xMax.trim() !== ''
        ? ([Number(field3dState.xMin), Number(field3dState.xMax)] as [number, number])
        : null;
    const yR =
      field3dState.yMin.trim() !== '' && field3dState.yMax.trim() !== ''
        ? ([Number(field3dState.yMin), Number(field3dState.yMax)] as [number, number])
        : null;
    base.field3d = {
      kind: field3dState.kind,
      xLabel: field3dState.xLabel,
      yLabel: field3dState.yLabel,
      zLabel: field3dState.zLabel,
      expr: field3dState.exprZ,
      xRange: xR,
      yRange: yR,
      viewSpan: field3dState.viewSpan,
      gridN: field3dState.gridN,
      colormap: field3dState.colormap,
      customColormap: field3dState.colormap === 'custom' ? field3dState.customColormap : undefined,
      fullBleed: field3dState.fullBleed,
      showWireframe: field3dState.showWireframe,
      showContours: field3dState.showContours,
      showFloorContours: field3dState.showFloorContours,
      showSurfaceContours: field3dState.showSurfaceContours,
      contourLevels: field3dState.contourLevels,
      shading: field3dState.shading,
      camera: {
        azimuth: field3dState.azimuth,
        elevation: field3dState.elevation,
        zoom: field3dState.zoom,
      },
      scatter:
        field3dState.kind === 'scatter3'
          ? {
              x: field3dState.scatterXText.split(/[\s,，;；]+/).map(Number).filter(Number.isFinite),
              y: field3dState.scatterYText.split(/[\s,，;；]+/).map(Number).filter(Number.isFinite),
              z: field3dState.scatterZText.split(/[\s,，;；]+/).map(Number).filter(Number.isFinite),
              connect: field3dState.scatterConnect,
              dropLines: field3dState.scatterDropLines,
            }
          : undefined,
    };
  }
  return base;
}
