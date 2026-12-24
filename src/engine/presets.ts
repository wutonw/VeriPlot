import type {
  CurveSeries,
  ExperimentPreset,
  Field3DState,
  MarkerShape,
  PlotConfig,
  StatsState,
} from '../types';

/** 完整 10 色 Matplotlib tab10 / IEEE 期刊学术高辨识配色 */
export const SERIES_PALETTE = [
  '#1f77b4', // Classic Blue
  '#d62728', // Academic Crimson
  '#2ca02c', // Forest Green
  '#ff7f0e', // Scientific Amber
  '#9467bd', // Spectral Purple
  '#17becf', // Oscilloscope Cyan
  '#8c564b', // Lab Chestnut
  '#e377c2', // Signal Magenta
  '#7f7f7f', // Neutral Slate
  '#bcbd22', // Olive Gold
];

const MARKER_CYCLE: MarkerShape[] = ['circle', 'square', 'triangle', 'diamond', 'cross'];

function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toHex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 不撞色、不重名、少重复标记的曲线/数据组自动分配器：
 * - 颜色：优先从 10 色科研色板取首个未被占用的颜色；全满后按黄金角 137.508° 生成高辨识新色
 * - 名称：扫描已有名称集合，取最小正整数 k 使 `${prefix} ${k}` 唯一（删掉「曲线 1」会补回「曲线 1」）
 * - 标记：在 5 种形状中挑选当前使用次数最少的形状
 */
export function pickNextSeriesIdentity(
  existing: Array<{ name: string; color: string; markerShape?: MarkerShape }>,
  prefix: string
): { name: string; color: string; markerShape: MarkerShape } {
  const usedNames = new Set(existing.map((e) => e.name.trim()));
  let k = 1;
  while (usedNames.has(`${prefix} ${k}`)) k++;
  const name = `${prefix} ${k}`;

  const usedColors = new Set(existing.map((e) => e.color.trim().toLowerCase()));
  let color = SERIES_PALETTE.find((c) => !usedColors.has(c.toLowerCase()));
  if (!color) {
    let step = existing.length;
    do {
      const hue = (step * 137.508) % 360;
      color = hslToHex(hue, 64, 44);
      step++;
    } while (usedColors.has(color.toLowerCase()) && step < existing.length + 120);
  }

  const shapeCounts = new Map<MarkerShape, number>(MARKER_CYCLE.map((m) => [m, 0]));
  for (const e of existing) {
    if (e.markerShape && shapeCounts.has(e.markerShape)) {
      shapeCounts.set(e.markerShape, (shapeCounts.get(e.markerShape) ?? 0) + 1);
    }
  }
  let markerShape: MarkerShape = MARKER_CYCLE[0];
  let bestCount = Infinity;
  for (const m of MARKER_CYCLE) {
    const cnt = shapeCounts.get(m) ?? 0;
    if (cnt < bestCount) {
      bestCount = cnt;
      markerShape = m;
    }
  }

  return { name, color, markerShape };
}

export const DEFAULT_CONFIG: PlotConfig = {
  title: '',
  xLabel: 'X',
  yLabel: 'Y',
  y2Label: 'Y2',
  xRange: '',
  yRange: '',
  y2Range: '',
  invertX: false,
  invertY: false,
  invertY2: false,
  legendPos: 'top-right',
  annotations: [],
  exportPreset: 'standard',
  coordMode: 'cartesian',
  logBase: '10',
  showGrid: true,
  boldZeroAxis: false,
  showLegend: true,
  showResiduals: false,
  exportStyle: 'paper',
  fontScale: 1.0,
  boxFrame: true,
  autoSave: true,
};

let seqCounter = 1;
export function nextCurveId(): string {
  return `curve_${Date.now().toString(36)}_${seqCounter++}`;
}

export function createEmptyCurve(index: number, overrides?: Partial<CurveSeries>): CurveSeries {
  return {
    id: nextCurveId(),
    name: `曲线 ${index + 1}`,
    color: SERIES_PALETTE[index % SERIES_PALETTE.length],
    visible: true,
    kind: 'data',
    formulaMode: 'explicit',
    exprY: '',
    exprX: '',
    domainMin: '',
    domainMax: '',
    xText: '',
    yText: '',
    errYText: '',
    fitType: 'line',
    degree: 2,
    extendLeft: '0',
    extendRight: '0',
    showFormula: true,
    showXValues: false,
    showYValues: false,
    labelInterval: 1,
    lineWidth: 2.2,
    markerSize: 5.0,
    markerShape: (['circle', 'square', 'triangle', 'diamond', 'cross'] as const)[index % 5],
    lineStyle: 'solid',
    yAxis: 'left',
    yOffset: 0,
    excludedIndices: [],
    inputMode: 'quick',
    history: [],
    ...overrides,
  };
}

export function createFormulaCurve(index: number, overrides?: Partial<CurveSeries>): CurveSeries {
  return createEmptyCurve(index, {
    name: `模型 ${index + 1}`,
    kind: 'formula',
    formulaMode: 'explicit',
    exprY: 'sin(x)',
    exprX: 'cos(t)',
    domainMin: '',
    domainMax: '',
    lineStyle: 'solid',
    markerSize: 0,
    showFormula: false,
    ...overrides,
  });
}

/** 精简跨学科专业模板（空白启动，仅在用户主动点击「模板」时载入） */
export const EXPERIMENT_PRESETS: ExperimentPreset[] = [
  {
    id: 'bode_dual_y',
    name: 'Bode 双轴频响模板 (电子/IC)',
    desc: 'log-x 对数频率轴 + 左右双 Y 轴（增益 dB / 相位 °）+ -3 dB 标注',
    config: {
      title: '二阶有源低通滤波器 Bode 频响',
      xLabel: '频率 $f$ (Hz)',
      yLabel: '幅频增益 $|H|$ (dB)',
      y2Label: '相位 $\\varphi$ (°)',
      coordMode: 'log-x',
      xRange: '100, 1000000',
      yRange: '-45, 5',
      y2Range: '-190, 10',
      invertX: false,
      invertY: false,
      showGrid: true,
      boxFrame: true,
      showResiduals: false,
      legendPos: 'bottom-left',
      exportPreset: 'ieee-single',
      annotations: [
        { id: 'ann_fc', type: 'vline', x: 10000, label: '$f_c$ = 10 kHz', color: '#555555' },
        { id: 'ann_3db', type: 'hline', y: -3, label: '-3 dB', color: '#d62728', yAxis: 'left' },
      ],
    },
    curves: [
      {
        name: '增益 $|H|$ (dB)',
        color: SERIES_PALETTE[0],
        kind: 'formula',
        formulaMode: 'explicit',
        exprY: '-10 * log10((1 - (x/10000)^2)^2 + (1.414 * x / 10000)^2)',
        domainMin: '100',
        domainMax: '1000000',
        yAxis: 'left',
        lineStyle: 'solid',
        showFormula: false,
      },
      {
        name: '相位 $\\varphi$ (°)',
        color: SERIES_PALETTE[1],
        kind: 'formula',
        formulaMode: 'explicit',
        exprY: '-atan2(1.414 * (x/10000), 1 - (x/10000)^2) * 180 / pi',
        domainMin: '100',
        domainMax: '1000000',
        yAxis: 'right',
        lineStyle: 'dashed',
        showFormula: false,
      },
    ],
  },
  {
    id: 'ic_step_timing',
    name: '数字时序阶跃波形模板 (数字 IC)',
    desc: 'step 阶跃保持波形 + 多通道 Y 堆叠偏移 + 时钟上升沿竖线标注',
    config: {
      title: '同步采样时序与 ADC 量化输出',
      xLabel: '时间 $t$ (ns)',
      yLabel: '归一化电平 / 通道偏移',
      coordMode: 'cartesian',
      xRange: '0, 12',
      yRange: '-0.3, 6.2',
      invertX: false,
      invertY: false,
      showGrid: true,
      boxFrame: true,
      showResiduals: false,
      legendPos: 'top-right',
      exportPreset: 'ieee-double',
      annotations: [
        { id: 'clk_1', type: 'vline', x: 2, label: 'CLK ↑', color: '#888888' },
        { id: 'clk_2', type: 'vline', x: 6, label: 'Sample', color: '#d62728' },
      ],
    },
    curves: [
      {
        name: 'CLK',
        color: SERIES_PALETTE[0],
        kind: 'data',
        xText: '0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12',
        yText: '0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1',
        fitType: 'step',
        markerSize: 0,
        yOffset: 4.6,
        showFormula: false,
      },
      {
        name: 'DATA_IN',
        color: SERIES_PALETTE[2],
        kind: 'data',
        xText: '0, 1.4, 3.2, 5.1, 7.6, 9.8, 12',
        yText: '0, 1, 0, 1, 1, 0, 0',
        fitType: 'step',
        markerSize: 0,
        yOffset: 3.1,
        showFormula: false,
      },
      {
        name: 'SYNC_Q',
        color: SERIES_PALETTE[1],
        kind: 'data',
        xText: '0, 2, 4, 6, 8, 10, 12',
        yText: '0, 1, 0, 1, 0, 0, 0',
        fitType: 'step',
        markerSize: 0,
        yOffset: 1.6,
        showFormula: false,
      },
      {
        name: 'ADC_OUT',
        color: SERIES_PALETTE[4],
        kind: 'data',
        xText: '0, 2, 4, 6, 8, 10, 12',
        yText: '0.1, 0.45, 0.9, 1.15, 0.75, 0.35, 0.2',
        fitType: 'step',
        markerSize: 4,
        markerShape: 'square',
        yOffset: 0,
        showFormula: false,
      },
    ],
  },
  {
    id: 'chem_ftir',
    name: 'FTIR 反转波数光谱模板 (化学/材料)',
    desc: '反转 X 轴 (4000→400 cm⁻¹) + 堆叠偏移 + 特征官能团峰标注',
    config: {
      title: '聚合物改性前后 FTIR 光谱对比',
      xLabel: '波数 $\\tilde{\\nu}$ (cm$^{-1}$)',
      yLabel: '透过率 $T$ (a.u.)',
      coordMode: 'cartesian',
      xRange: '400, 4000',
      yRange: '0.15, 1.85',
      invertX: true,
      invertY: false,
      showGrid: true,
      boxFrame: true,
      showResiduals: false,
      legendPos: 'bottom-left',
      exportPreset: 'standard',
      annotations: [
        { id: 'pk_oh', type: 'vline', x: 3420, label: '−OH (3420)', color: '#7f7f7f' },
        { id: 'pk_co', type: 'vline', x: 1720, label: 'C=O (1720)', color: '#d62728' },
        { id: 'pk_cc', type: 'vline', x: 1610, label: 'C=C (1610)', color: '#2ca02c' },
      ],
    },
    curves: [
      {
        name: '改性后样品',
        color: SERIES_PALETTE[1],
        kind: 'formula',
        formulaMode: 'explicit',
        exprY: '0.92 - 0.34*exp(-((x-3420)/180)^2) - 0.48*exp(-((x-1720)/55)^2) - 0.22*exp(-((x-1610)/45)^2) - 0.30*exp(-((x-1150)/85)^2)',
        domainMin: '400',
        domainMax: '4000',
        yOffset: 0.72,
        lineStyle: 'solid',
        showFormula: false,
      },
      {
        name: '原始基体',
        color: SERIES_PALETTE[0],
        kind: 'formula',
        formulaMode: 'explicit',
        exprY: '0.92 - 0.14*exp(-((x-3420)/190)^2) - 0.10*exp(-((x-1720)/60)^2) - 0.28*exp(-((x-1610)/48)^2) - 0.26*exp(-((x-1150)/90)^2)',
        domainMin: '400',
        domainMax: '4000',
        yOffset: 0,
        lineStyle: 'solid',
        showFormula: false,
      },
    ],
  },
];

/* ========================= 统计图表默认状态与精简模板 ========================= */

export const DEFAULT_STATS_STATE: StatsState = {
  kind: 'bar',
  title: '',
  xLabel: 'Category',
  yLabel: 'Value',
  categoriesText: 'A, B, C, D',
  barSeries: [
    {
      id: 'bar_1',
      name: 'Series 1',
      color: SERIES_PALETTE[0],
      valuesText: '',
      errText: '',
    },
  ],
  barShowValues: true,
  barHorizontal: false,
  histDataText: '',
  histBins: 0,
  histShowNormal: true,
  histColor: SERIES_PALETTE[0],
  pieValuesText: '',
  pieDonut: false,
  pieShowPercent: true,
};

export const STATS_PRESETS: Array<{ id: string; name: string; desc: string; state: Partial<StatsState> }> = [
  {
    id: 'bar_compare',
    name: '分组柱状图模板',
    desc: '多组对比柱状图 + 误差棒 + 数值标注',
    state: {
      kind: 'bar',
      title: '多工艺条件性能对比',
      xLabel: '工艺条件',
      yLabel: '良率 (%)',
      categoriesText: 'TT, FF, SS, SF, FS',
      barSeries: [
        { id: 'tpl_b1', name: 'Baseline', color: SERIES_PALETTE[0], valuesText: '92.4, 88.1, 85.6, 89.2, 90.3', errText: '1.1, 1.4, 1.8, 1.2, 1.0' },
        { id: 'tpl_b2', name: 'Optimized', color: SERIES_PALETTE[1], valuesText: '96.8, 94.5, 92.9, 95.1, 95.8', errText: '0.7, 0.9, 1.0, 0.8, 0.8' },
      ],
      barShowValues: true,
      barHorizontal: false,
    },
  },
  {
    id: 'hist_gauss',
    name: '正态分布直方图模板',
    desc: '直方图叠加高斯曲线，自动计算均值、标准差与不确定度',
    state: {
      kind: 'histogram',
      title: '蒙特卡洛延迟分布 ($N = 30$)',
      xLabel: '关键路径延迟 (ps)',
      yLabel: '频数',
      histDataText:
        '412, 418, 415, 421, 409, 416, 419, 414, 423, 417, 411, 420, 416, 413, 418, 422, 415, 417, 410, 419, 416, 414, 424, 418, 415, 417, 412, 420, 416, 413',
      histBins: 0,
      histShowNormal: true,
      histColor: SERIES_PALETTE[0],
    },
  },
];

/* ========================= 三维与场图默认状态与精简模板 ========================= */

export const DEFAULT_FIELD3D_STATE: Field3DState = {
  kind: 'surface',
  title: '',
  xLabel: '$x$',
  yLabel: '$y$',
  zLabel: '$z$',
  exprZ: 'sinc(sqrt(x^2 + y^2))',
  xMin: '',
  xMax: '',
  yMin: '',
  yMax: '',
  gridN: 112,
  showWireframe: false,
  showContours: true,
  showFloorContours: true,
  showSurfaceContours: false,
  wheelZoomDomain: false,
  shading: 'smooth',
  contourLevels: 10,
  colormap: 'parula',
  customColormap: ['#1d3557', '#2a9d8f', '#f4a261'],
  panX: 0,
  panY: 0,
  panScreenX: 0,
  panScreenY: 0,
  viewSpan: 8,
  azimuth: -38,
  elevation: 28,
  zoom: 1.0,
  scatterXText: '',
  scatterYText: '',
  scatterZText: '',
  scatterConnect: true,
  scatterDropLines: true,
};

export const FIELD3D_PRESETS: Array<{ id: string; name: string; desc: string; state: Partial<Field3DState> }> = [
  {
    id: 'surf_dipole',
    name: '3D 标量势场曲面模板',
    desc: 'WebGL 逐像素平滑曲面 + 底面等高线投影 (surfc)',
    state: {
      kind: 'surface',
      title: '双极势场分布 ($\\varphi(x, y)$)',
      xLabel: '$x$',
      yLabel: '$y$',
      zLabel: '$\\varphi$',
      exprZ: '1/sqrt((x-1.5)^2 + y^2 + 0.35) - 1/sqrt((x+1.5)^2 + y^2 + 0.35)',
      xMin: '-4',
      xMax: '4',
      yMin: '-4',
      yMax: '4',
      gridN: 120,
      colormap: 'coolwarm',
      showFloorContours: true,
      showSurfaceContours: false,
      azimuth: -38,
      elevation: 28,
      zoom: 1.0,
    },
  },
  {
    id: 'heatmap_field',
    name: '2D 热力等高线场模板',
    desc: '双线性平滑热力场 + Marching Squares 等高线',
    state: {
      kind: 'heatmap',
      title: '二维高斯模态能量分布',
      xLabel: '$x$ (μm)',
      yLabel: '$y$ (μm)',
      zLabel: '相对强度',
      exprZ: 'exp(-((x-1)^2 + y^2)/3) + 0.75*exp(-((x+1.2)^2 + (y-0.8)^2)/2.2)',
      xMin: '-5',
      xMax: '5',
      yMin: '-5',
      yMax: '5',
      gridN: 120,
      colormap: 'viridis',
      showContours: true,
      contourLevels: 12,
    },
  },
];

/* ========================= 双语本地化模板获取器 ========================= */

export function getExperimentPresets(locale: 'zh' | 'en'): ExperimentPreset[] {
  if (locale !== 'en') return EXPERIMENT_PRESETS;
  return EXPERIMENT_PRESETS.map((p) => {
    if (p.id === 'bode_dual_y') {
      return {
        ...p,
        config: {
          ...p.config,
          title: '2nd-Order Active Low-Pass Filter Bode Plot',
          xLabel: 'Frequency $f$ (Hz)',
          yLabel: 'Gain $|H|$ (dB)',
          y2Label: 'Phase $\\varphi$ (°)',
        },
        curves: p.curves.map((c, i) => ({
          ...c,
          name: i === 0 ? 'Gain $|H|$ (dB)' : 'Phase $\\varphi$ (°)',
        })),
      };
    }
    if (p.id === 'ic_step_timing') {
      return {
        ...p,
        config: {
          ...p.config,
          title: 'Synchronous Sampling Timing & ADC Output',
          xLabel: 'Time $t$ (ns)',
          yLabel: 'Normalized Level / Channel Offset',
        },
      };
    }
    if (p.id === 'chem_ftir') {
      return {
        ...p,
        config: {
          ...p.config,
          title: 'FTIR Spectra Before and After Modification',
          xLabel: 'Wavenumber $\\tilde{\\nu}$ (cm$^{-1}$)',
          yLabel: 'Transmittance $T$ (a.u.)',
        },
        curves: p.curves.map((c, i) => ({
          ...c,
          name: i === 0 ? 'Modified Sample' : 'Pristine Matrix',
        })),
      };
    }
    return p;
  });
}

export function getStatsPresets(locale: 'zh' | 'en') {
  if (locale !== 'en') return STATS_PRESETS;
  return STATS_PRESETS.map((p) => {
    if (p.id === 'bar_compare') {
      return {
        ...p,
        state: {
          ...p.state,
          title: 'Multi-Corner Process Yield Comparison',
          xLabel: 'Process Corner',
          yLabel: 'Yield (%)',
        },
      };
    }
    if (p.id === 'hist_gauss') {
      return {
        ...p,
        state: {
          ...p.state,
          title: 'Monte Carlo Path Delay Distribution ($N = 30$)',
          xLabel: 'Critical Path Delay (ps)',
          yLabel: 'Count',
        },
      };
    }
    return p;
  });
}

export function getField3DPresets(locale: 'zh' | 'en') {
  if (locale !== 'en') return FIELD3D_PRESETS;
  return FIELD3D_PRESETS.map((p) => {
    if (p.id === 'surf_dipole') {
      return {
        ...p,
        state: {
          ...p.state,
          title: 'Dipole Scalar Potential ($\\varphi(x, y)$)',
        },
      };
    }
    if (p.id === 'heatmap_field') {
      return {
        ...p,
        state: {
          ...p.state,
          title: '2D Gaussian Mode Intensity',
          xLabel: '$x$ (μm)',
          yLabel: '$y$ (μm)',
          zLabel: 'Relative Intensity',
        },
      };
    }
    return p;
  });
}

const BUILTIN_STRING_PAIRS: Array<[string, string]> = [
  ['数据 1', 'Data 1'],
  ['曲线 1', 'Curve 1'],
  ['二阶有源低通滤波器 Bode 频响', '2nd-Order Active Low-Pass Filter Bode Plot'],
  ['频率 $f$ (Hz)', 'Frequency $f$ (Hz)'],
  ['幅频增益 $|H|$ (dB)', 'Gain $|H|$ (dB)'],
  ['相位 $\\varphi$ (°)', 'Phase $\\varphi$ (°)'],
  ['增益 $|H|$ (dB)', 'Gain $|H|$ (dB)'],
  ['同步采样时序与 ADC 量化输出', 'Synchronous Sampling Timing & ADC Output'],
  ['时间 $t$ (ns)', 'Time $t$ (ns)'],
  ['归一化电平 / 通道偏移', 'Normalized Level / Channel Offset'],
  ['聚合物改性前后 FTIR 光谱对比', 'FTIR Spectra Before and After Modification'],
  ['波数 $\\tilde{\\nu}$ (cm$^{-1}$)', 'Wavenumber $\\tilde{\\nu}$ (cm$^{-1}$)'],
  ['透过率 $T$ (a.u.)', 'Transmittance $T$ (a.u.)'],
  ['改性后样品', 'Modified Sample'],
  ['原始基体', 'Pristine Matrix'],
  ['多工艺条件性能对比', 'Multi-Corner Process Yield Comparison'],
  ['工艺条件', 'Process Corner'],
  ['良率 (%)', 'Yield (%)'],
  ['蒙特卡洛延迟分布 ($N = 30$)', 'Monte Carlo Path Delay Distribution ($N = 30$)'],
  ['关键路径延迟 (ps)', 'Critical Path Delay (ps)'],
  ['频数', 'Count'],
  ['双极势场分布 ($\\varphi(x, y)$)', 'Dipole Scalar Potential ($\\varphi(x, y)$)'],
  ['二维高斯模态能量分布', '2D Gaussian Mode Intensity'],
  ['相对强度', 'Relative Intensity'],
];

export function translateBuiltinText(text: string, toLocale: 'zh' | 'en'): string {
  for (const [zh, en] of BUILTIN_STRING_PAIRS) {
    if (toLocale === 'en' && text === zh) return en;
    if (toLocale === 'zh' && text === en) return zh;
  }
  return text;
}

export function translateBuiltinTemplateState(
  toLocale: 'zh' | 'en',
  config: PlotConfig,
  curves: CurveSeries[],
  statsState: StatsState,
  field3dState: Field3DState
): { config: PlotConfig; curves: CurveSeries[]; statsState: StatsState; field3dState: Field3DState } {
  const tr = (s: string) => translateBuiltinText(s, toLocale);
  return {
    config: {
      ...config,
      title: tr(config.title),
      xLabel: tr(config.xLabel),
      yLabel: tr(config.yLabel),
      y2Label: config.y2Label ? tr(config.y2Label) : config.y2Label,
    },
    curves: curves.map((c) => ({ ...c, name: tr(c.name) })),
    statsState: {
      ...statsState,
      title: tr(statsState.title),
      xLabel: tr(statsState.xLabel),
      yLabel: tr(statsState.yLabel),
    },
    field3dState: {
      ...field3dState,
      title: tr(field3dState.title),
      xLabel: tr(field3dState.xLabel),
      yLabel: tr(field3dState.yLabel),
      zLabel: tr(field3dState.zLabel),
    },
  };
}
