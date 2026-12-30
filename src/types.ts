import type { ColormapName } from './engine/colormaps';

export type AppMode = '2d' | 'stats' | '3d';

export type FitType =
  | 'line'
  | 'step'
  | 'scatter'
  | 'linear'
  | 'poly'
  | 'exp'
  | 'log'
  | 'power'
  | 'spline';

export type MarkerShape = 'circle' | 'square' | 'triangle' | 'diamond' | 'cross';

export type LegendPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export type ExportPresetId = 'standard' | 'ieee-single' | 'ieee-double' | 'square';

export interface PlotAnnotation {
  id: string;
  type: 'vline' | 'hline' | 'point';
  x?: number;
  y?: number;
  label: string;
  color?: string;
  yAxis?: 'left' | 'right';
}

export type CoordMode = 'cartesian' | 'log-x' | 'log-y' | 'log-xy' | 'polar';

export type LineStyle = 'solid' | 'dashed' | 'dotted';

export type LabelInterval = 1 | 2 | 5 | 10;

export type BatchOperator = '+' | '-' | '*' | '/' | 'pow' | 'inv' | 'ln' | 'log10';

export type ThemeMode = 'light' | 'dark';

export type ExportStyle = 'match' | 'paper' | 'report';

export interface HistorySnapshot {
  xText: string;
  yText: string;
  errYText: string;
}

export interface CurveSeries {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  /** 'data' = 实测数据点与拟合；'formula' = 理论公式/参数方程仿真曲线 */
  kind?: 'data' | 'formula';
  formulaMode?: 'explicit' | 'parametric';
  exprY?: string;
  exprX?: string;
  domainMin?: string;
  domainMax?: string;
  xText: string;
  yText: string;
  errYText: string;
  fitType: FitType;
  degree: number;
  extendLeft: string;
  extendRight: string;
  showFormula: boolean;
  showXValues: boolean;
  showYValues: boolean;
  labelInterval: LabelInterval;
  lineWidth: number;
  markerSize: number;
  markerShape?: MarkerShape;
  lineStyle: LineStyle;
  yAxis?: 'left' | 'right';
  yOffset?: number;
  excludedIndices: number[];
  inputMode: 'quick' | 'table';
  history: HistorySnapshot[];
  /** 解耦渲染降采样与科研分析：完整原始有效数据（仅在 CSV 降采样且需要拟合时填充） */
  analysisX?: number[];
  analysisY?: number[];
  rawPointCount?: number;
  analysisSource?: 'raw' | 'downsampled';
  sourceRows?: number;
  validRows?: number;
  missingRows?: number;
  invalidRows?: number;
}

export interface PlotConfig {
  title: string;
  xLabel: string;
  yLabel: string;
  y2Label?: string;
  xRange: string;
  yRange: string;
  y2Range?: string;
  invertX?: boolean;
  invertY?: boolean;
  invertY2?: boolean;
  legendPos?: LegendPosition;
  annotations?: PlotAnnotation[];
  exportPreset?: ExportPresetId;
  coordMode: CoordMode;
  polarNegative?: 'signed' | 'clip';
  logBase: string;
  showGrid: boolean;
  boldZeroAxis: boolean;
  showLegend: boolean;
  showResiduals: boolean;
  exportStyle: ExportStyle;
  fontScale: number;
  fontFamily?: string;
  boxFrame: boolean;
  autoSave: boolean;
}

export interface FitParameterEstimate {
  value: number;
  stdError: number | null;
  ci95?: [number, number];
}

export interface PolynomialBasis {
  basis: 'centered-power';
  xCenter: number;
  xScale: number;
  yOffset: number;
  coefficientsAscending: number[];
}

export interface FitMeta {
  evaluation?: PolynomialBasis;
  method: string;
  weighted: boolean;
  dof: number;
  parameters: Record<string, FitParameterEstimate>;
}

export interface FitComputation {
  x: number[];
  y: number[];
  errY: number[];
  fitX: number[];
  fitY: number[];
  residuals: number[];
  formulaPlain: string;
  formulaLatex: string;
  r2: number | null;
  rmse: number | null;
  paramsSummary: string;
  warning: string | null;
  parseError: string | null;
  rawPoints?: number;
  renderedPoints?: number;
  analysisPoints?: number;
  analysisSource?: 'raw' | 'downsampled';
  fitMeta?: FitMeta | null;
  invalidLogPoints?: number;
  fitErrorCode?: string | null;
}

export interface Viewport {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  y2Min?: number;
  y2Max?: number;
  /** Polar max radius override */
  rMax?: number;
}

export interface ExperimentPreset {
  id: string;
  name: string;
  desc: string;
  config: Partial<PlotConfig>;
  curves: Array<Partial<CurveSeries>>;
}

/* ========================= 模式 2：统计图表状态 ========================= */

export type StatsChartKind = 'bar' | 'histogram' | 'pie';

export interface BarGroupSeries {
  id: string;
  name: string;
  color: string;
  valuesText: string;
  errText: string;
}

export interface StatsState {
  kind: StatsChartKind;
  title: string;
  xLabel: string;
  yLabel: string;
  /** 柱状图 / 饼图的分类名称列表（逗号或换行分隔） */
  categoriesText: string;
  barSeries: BarGroupSeries[];
  barShowValues: boolean;
  barHorizontal: boolean;
  /** 直方图原始测量数据 */
  histDataText: string;
  histBins: number; // 0 = 自动 Sturges 分箱
  histShowNormal: boolean;
  histColor: string;
  /** 饼图 / 环形图 */
  pieValuesText: string;
  pieColors?: string[];
  pieDonut: boolean;
  pieShowPercent: boolean;
  sourceRows?: number;
  validRows?: number;
  missingRows?: number;
  invalidRows?: number;
}

/* ========================= 模式 3：三维与场图状态 ========================= */

export type Field3DKind = 'surface' | 'scatter3' | 'heatmap';

export interface Field3DState {
  kind: Field3DKind;
  title: string;
  xLabel: string;
  yLabel: string;
  zLabel: string;
  /** 3D 曲面 / 2D 热力图公式 z = f(x, y) */
  exprZ: string;
  xMin: string;
  xMax: string;
  yMin: string;
  yMax: string;
  gridN: number;
  showWireframe: boolean;
  showContours: boolean;
  contourLevels: number;
  colormap: ColormapName;
  customColormap?: [string, string, string];
  /** 无限延伸模式下的中心偏移、当前半宽与全屏铺展开关 */
  panX?: number;
  panY?: number;
  viewSpan?: number;
  fullBleed?: boolean;
  /** 3D 镜头平移（屏幕像素）、底面/曲面等高线、滚轮扩域与着色光泽 */
  panScreenX?: number;
  panScreenY?: number;
  showFloorContours?: boolean;
  showSurfaceContours?: boolean;
  wheelZoomDomain?: boolean;
  shading?: 'smooth' | 'matte';
  /** 3D 视角 */
  azimuth: number; // 度
  elevation: number; // 度
  zoom: number;
  /** 3D 散点 / 空间轨迹数据 */
  scatterXText: string;
  scatterYText: string;
  scatterZText: string;
  scatterConnect: boolean;
  scatterDropLines: boolean;
}
