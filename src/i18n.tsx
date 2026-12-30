import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ExportPresetId } from './types';
import type { ColormapName } from './engine/colormaps';

export type Locale = 'zh' | 'en';

export const LANG_STORAGE_KEY = 'veriplot_locale_v1';

const DICT = {
  // Brand & Top bar
  brandName: { zh: '画个图吧', en: 'VeriPlot' },
  mode2d: { zh: '二维实验', en: '2D Lab' },
  modeStats: { zh: '统计图表', en: 'Statistics' },
  mode3d: { zh: '三维与场图', en: '3D & Fields' },
  modeAria: { zh: '图表工作模式', en: 'Plot mode' },
  titlePlaceholder: { zh: '输入图表标题...', en: 'Enter figure title...' },
  titleAria: { zh: '图表标题', en: 'Figure title' },
  themeToDark: { zh: '切换暗色光学台主题', en: 'Switch to dark theme' },
  themeToLight: { zh: '切换浅色科研纸主题', en: 'Switch to light theme' },
  themeAria: { zh: '切换明暗主题', en: 'Toggle color theme' },
  langSwitchTitle: { zh: '切换界面语言 (中 / EN)', en: 'Switch language (中 / EN)' },
  langSwitchLabel: { zh: 'EN', en: '中文' },
  copyImage: { zh: '复制图片', en: 'Copy PNG' },
  copied: { zh: '已复制', en: 'Copied' },
  copyImageTitle: { zh: '复制高清 PNG 到系统剪贴板', en: 'Copy high-DPI PNG to clipboard' },
  export: { zh: '导出', en: 'Export' },
  journalSize: { zh: '期刊画幅尺寸', en: 'Journal Figure Size' },
  grayToggle: { zh: 'PNG / TIFF 使用单通道灰度', en: 'Single-channel grayscale (PNG / TIFF)' },
  exportPng: { zh: '导出 PNG', en: 'Export PNG' },
  exportTiff: { zh: '导出 TIFF', en: 'Export TIFF' },
  exportTiffDescGray: { zh: 'LZW 无损压缩 · 8 位灰度', en: 'Lossless LZW · 8-bit grayscale' },
  exportTiffDescRgb: { zh: 'LZW 无损压缩 · 8 位 RGB', en: 'Lossless LZW · 8-bit RGB' },
  exportSvg: { zh: '导出 SVG', en: 'Export SVG' },
  exportSvgDesc: { zh: '可编辑文字 · 曲面和热图可能嵌入位图', en: 'Editable text · 3D surfaces may embed raster' },
  saveProject: { zh: '保存工程文件 (.json)', en: 'Save Project (.json)' },
  saveProjectDesc: { zh: '保留全部模式数据、拟合参数与视角', en: 'Preserve data, fit params & 3D camera' },
  importProject: { zh: '导入工程 / 旧版 state.json', en: 'Import Project / Legacy JSON' },
  importProjectDesc: { zh: '兼容读取旧版存档或 veriplot/v1 JSON', en: 'Supports veriplot/v1 & legacy projects' },
  apiItem: { zh: 'API / JSON 指令…', en: 'API / JSON Spec…' },
  apiItemDesc: { zh: '复制或粘贴 veriplot/v1 给 AI / CLI 调用', en: 'Copy or paste veriplot/v1 for AI / CLI' },

  // 2D axis panel
  axisTheta: { zh: '极角标签 θ', en: 'Angle label θ' },
  axisRho: { zh: '极径标签 ρ', en: 'Radius label ρ' },
  axisX: { zh: 'X 轴标签', en: 'X axis label' },
  axisY: { zh: 'Y 轴标签', en: 'Y axis label' },
  axisXPlaceholder: { zh: '如：距离 $r$ (cm)', en: 'e.g. Distance $r$ (cm)' },
  axisYPlaceholder: { zh: '如：电压 $U$ (V)', en: 'e.g. Voltage $U$ (V)' },
  coordAria: { zh: '坐标系切换', en: 'Coordinate system' },
  coordCartesian: { zh: '直角', en: 'Linear' },
  coordLogX: { zh: '半对X', en: 'Log-X' },
  coordLogY: { zh: '半对Y', en: 'Log-Y' },
  coordLogXY: { zh: '双对数', en: 'Log-XY' },
  coordPolar: { zh: '极坐标', en: 'Polar' },
  axisSettings: { zh: '轴设置', en: 'Axes' },
  angleRangeAuto: { zh: '角范围（自动）', en: 'Angle range (auto)' },
  xRangeLabel: { zh: 'X 范围（最小, 最大）', en: 'X range (min, max)' },
  maxRadiusLabel: { zh: '最大半径（0, R）', en: 'Max radius (0, R)' },
  yRangeLabel: { zh: 'Y 范围（最小, 最大）', en: 'Y range (min, max)' },
  xRangePlaceholder: { zh: '留空自动，如 0, 2p', en: 'Auto, e.g. 0, 2p' },
  autoPlaceholder: { zh: '留空自动', en: 'Auto' },
  logBaseLabel: { zh: '对数底数（10 / e / 2）', en: 'Log base (10 / e / 2)' },
  yOnlyLogLabel: { zh: '仅 Y 轴对数', en: 'Log Y only' },
  yLogOn: { zh: '已启用 Y 对数', en: 'Log Y active' },
  yLogOff: { zh: '切为 Y 对数', en: 'Switch to Log Y' },
  y2Label: { zh: '右 Y 轴标签', en: 'Right Y label' },
  y2Placeholder: { zh: '如：相位 $\\varphi$ (°)', en: 'e.g. Phase $\\varphi$ (°)' },
  y2Range: { zh: '右 Y 范围', en: 'Right Y range' },
  legendPos: { zh: '图例位置', en: 'Legend position' },
  posTopRight: { zh: '右上角', en: 'Top right' },
  posTopLeft: { zh: '左上角', en: 'Top left' },
  posBottomRight: { zh: '右下角', en: 'Bottom right' },
  posBottomLeft: { zh: '左下角', en: 'Bottom left' },
  invertX: { zh: '反转 X', en: 'Invert X' },
  invertY: { zh: '反转 Y', en: 'Invert Y' },
  annotationsTitle: { zh: '参考线 / 特征峰标注', en: 'Reference Lines / Annotations' },
  vline: { zh: '竖线', en: 'V-line' },
  hline: { zh: '横线', en: 'H-line' },
  annPosPlaceholder: { zh: '位置', en: 'Pos' },
  annLabelPlaceholder: { zh: '标签 (如 -3 dB)', en: 'Label (e.g. -3 dB)' },
  addBtn: { zh: '添加', en: 'Add' },
  removeAnnTitle: { zh: '点击删除此标注', en: 'Click to remove annotation' },
  showGrid: { zh: '显示网格线', en: 'Show grid' },
  boxFrame: { zh: '四边封闭刻度框', en: 'Closed box frame' },
  boldZeroAxis: { zh: '加粗零坐标轴', en: 'Bold zero axes' },
  showLegend: { zh: '显示图例', en: 'Show legend' },
  autoSave: { zh: '自动保存状态', en: 'Auto-save state' },
  emptyCurves: { zh: '当前无曲线，点击下方「+ 曲线 / + 公式 / CSV」开始', en: 'No curves yet. Click "+ Curve / + Formula / CSV" below.' },

  // Sidebar footer
  addCurve: { zh: '曲线', en: 'Curve' },
  addFormula: { zh: '公式', en: 'Formula' },
  addFormulaTitle: { zh: '添加解析函数或参数方程曲线', en: 'Add explicit or parametric formula curve' },
  importCsvTitle: { zh: '导入 CSV / TSV / TXT / DAT 多列仪器数据', en: 'Import CSV / TSV / TXT / DAT data' },
  statsFooterHint: { zh: '统计图支持 PNG、TIFF 和 SVG', en: 'Exports PNG, TIFF & SVG' },
  field3dFooterHint: { zh: 'WebGL 顺滑三维 · 老核显自动兜底', en: 'Smooth WebGL 3D · CPU fallback' },
  templates: { zh: '模板', en: 'Templates' },
  splitterTitle: { zh: '左右拖动调整面板宽度（自动记住位置，双击复位）', en: 'Drag to resize sidebar (saved, double-click to reset)' },

  // Right toolbar & statusbar
  figureHint: { zh: '标题与轴名支持 $r$、$U_{c}$ 等 LaTeX', en: 'Titles & axes support inline $LaTeX$' },
  fontScaleAria: { zh: '图表字号比例', en: 'Figure font scale' },
  fontCompact: { zh: '紧凑', en: 'Compact' },
  fontReport: { zh: '报告大字', en: 'Report' },
  fontLarge: { zh: '特大', en: 'Large' },
  fontTitle: { zh: '调整画布及保存图片的标题与坐标轴字号', en: 'Adjust canvas and exported font size' },
  fontFamilyAria: { zh: '图表字体', en: 'Figure font family' },
  fontFamilyTitle: { zh: '切换画布与导出图片的图表字体（同步写入 fontFamily）', en: 'Switch figure font family for preview and export (saved as fontFamily)' },
  fontAuto: { zh: '默认字体', en: 'Default font' },
  canvasStyleAria: { zh: '画布风格', en: 'Canvas style' },
  stylePaper: { zh: '论文白', en: 'Paper' },
  styleReport: { zh: '科研灰底', en: 'Seaborn' },
  styleMatch: { zh: '跟随', en: 'Match' },
  residuals: { zh: '残差', en: 'Residuals' },
  residualsTitle: { zh: '切换拟合残差子图', en: 'Toggle residual subplot' },
  resetView: { zh: '复位视图', en: 'Reset view' },
  resetViewTitle: { zh: '复位缩放视图（也可双击画布）', en: 'Reset zoom/pan (or double-click canvas)' },
  resetCamera: { zh: '复位视角', en: 'Reset camera' },
  resetCameraTitle: { zh: '复位 3D 视角与缩放（也可双击画布）', en: 'Reset 3D camera & zoom (or double-click canvas)' },
  resetAll: { zh: '重置', en: 'Reset' },
  resetAllTitle: { zh: '一键清空当前模式的标题、轴设置、参考线与全部数据（重置后可点击右下角撤销）', en: 'Clear current mode (can undo from toast)' },
  statusPolar: { zh: '点击极坐标数据点可剔除或恢复异常值', en: 'Click polar points to exclude/restore outliers' },
  status2d: { zh: '滚轮缩放 · 拖拽平移 · 双击复位 · 点击散点剔除/恢复异常值', en: 'Scroll to zoom · Drag to pan · Double-click reset · Click point to toggle outlier' },
  statusStats: { zh: '统计图支持 PNG、TIFF 和 SVG 导出', en: 'Supports PNG, TIFF & SVG export' },
  statusHeatmap: { zh: '拖拽平移 · 滚轮缩放定义域 · 悬停查看坐标值 (x, y, z)', en: 'Drag to pan · Scroll to zoom domain · Hover for (x, y, z)' },
  status3d: {
    zh: '左键旋转 · 右键平移 · 滚轮缩放镜头 · Alt+滚轮扩域 · 双击复位（方位 {az}° / 俯仰 {el}° / {zoom}×）',
    en: 'Drag to orbit · Right-drag pan · Scroll zoom · Alt+scroll domain · Dbl-click reset (Az {az}° / El {el}° / {zoom}×)',
  },
  statusEngineDesktop: { zh: 'Rust 原生引擎 · 1200×800 @ 300 DPI', en: 'Rust Native · 1200×800 @ 300 DPI' },
  statusEngineWeb: { zh: '1200×800 科研画幅', en: '1200×800 Figure Canvas' },

  // API modal
  apiModalTitle: { zh: '开放 API / JSON 指令（veriplot/v1）', en: 'Open API / JSON Spec (veriplot/v1)' },
  apiModalSub: { zh: '可直接复制给 AI 修改参数，或粘贴 AI 生成的 JSON 立即渲染', en: 'Copy for AI agents, or paste generated JSON to render immediately' },
  close: { zh: '关闭', en: 'Close' },
  copyCli: { zh: '复制 CLI', en: 'Copy CLI' },
  copyJson: { zh: '复制当前 JSON', en: 'Copy JSON' },
  cancel: { zh: '取消', en: 'Cancel' },
  renderNow: { zh: '立即渲染', en: 'Render Now' },
  undo: { zh: '撤销', en: 'Undo' },

  // Default names & Toasts
  curvePrefix: { zh: '曲线', en: 'Curve' },
  modelPrefix: { zh: '模型', en: 'Model' },
  groupPrefix: { zh: '数据组', en: 'Group' },
  unnamedCurve: { zh: '未命名曲线', en: 'Unnamed curve' },
  toastSavedColor: { zh: '已收藏自定义颜色 {c}', en: 'Saved custom color {c}' },
  toastRemovedColor: { zh: '已移除收藏色 {c}', en: 'Removed saved color {c}' },
  toastReset2d: { zh: '已清空并重置二维图表', en: 'Reset 2D plot' },
  toastResetStats: { zh: '已清空并重置统计图表', en: 'Reset statistical chart' },
  toastReset3d: { zh: '已清空并重置三维 / 场图', en: 'Reset 3D / field chart' },
  toastUndoReset: { zh: '已撤销重置，恢复刚才内容', en: 'Restored previous content' },
  toastDupColor: { zh: '提示：该颜色与「{name}」相同', en: 'Note: same color as "{name}"' },
  toastFormulaAdded: { zh: '已添加公式仿真曲线，支持 sin / cos / exp / log10 / sinc', en: 'Added formula curve (sin / cos / exp / log10 / sinc)' },
  toastCopiedClipboard: { zh: '高清图表已复制到剪贴板，可直接粘贴到 Word', en: 'High-DPI PNG copied to clipboard' },
  toastSavedPng: { zh: '已保存高清 PNG 图片', en: 'Saved high-DPI PNG' },
  toastCopyFailed: { zh: '复制图片失败：{msg}', en: 'Copy failed: {msg}' },
  toastExportedRaster: { zh: '已导出 {label} · {dpi} DPI', en: 'Exported {label} · {dpi} DPI' },
  toastExportFailed: { zh: '导出 {label} 失败：{msg}', en: 'Export {label} failed: {msg}' },
  toastSavedSvg: { zh: '已保存 SVG', en: 'Saved SVG' },
  toastExportedSvg: { zh: '已导出 SVG', en: 'Exported SVG' },
  toastExportSvgFailed: { zh: '导出 SVG 失败：{msg}', en: 'SVG export failed: {msg}' },
  toastSavedProject: { zh: '已保存工程文件', en: 'Saved project file' },
  toastInvalidProject: { zh: '工程文件格式无法识别，请确认是 JSON 文件', en: 'Unrecognized project format; expected valid JSON' },
  toastApiApplied: { zh: '已按 JSON 指令更新画布', en: 'Canvas updated from JSON spec' },
  toastApiParseErr: { zh: '无法解析 JSON', en: 'Failed to parse JSON' },
  toastJsonSyntaxErr: { zh: 'JSON 语法错误：{msg}', en: 'JSON syntax error: {msg}' },
  toastCsvFailed: { zh: 'CSV 导入失败', en: 'CSV import failed' },
  toastCsvImported: { zh: '已导入 {file}：{curves} 条曲线 × {pts} 点', en: 'Imported {file}: {curves} series × {pts} pts' },
  toastInvalidAnnPos: { zh: '请输入有效的参考线位置数值', en: 'Enter a valid numeric position' },
  toastPresetLoaded: { zh: '已载入示例：{name}', en: 'Loaded template: {name}' },
  toastFileUnreadable: { zh: '无法解析文件：{file}', en: 'Cannot parse file: {file}' },
  toastOpenedProject: { zh: '已打开工程：', en: 'Opened project: ' },
  toastExecutedSpec: { zh: '已执行 veriplot/v1 指令：', en: 'Executed veriplot/v1 spec: ' },
  toastHotReloaded: { zh: '已热重载：', en: 'Hot-reloaded: ' },

  // CurveCard
  dragSortTitle: { zh: '按住拖拽排序', en: 'Drag to reorder' },
  dragSortAria: { zh: '拖拽排序曲线', en: 'Reorder curve' },
  customCurveColor: { zh: '自定义曲线颜色与调色盘', en: 'Custom curve color & palette' },
  curveNamePlaceholder: { zh: '曲线名称', en: 'Curve name' },
  simBadge: { zh: 'f(x) 仿真', en: 'f(x) Model' },
  toTableTitle: { zh: '切换到逐点表格编辑', en: 'Switch to table editor' },
  toQuickTitle: { zh: '切回单行快捷输入', en: 'Switch to inline input' },
  tableBtn: { zh: '表格', en: 'Table' },
  inlineBtn: { zh: '单行', en: 'Inline' },
  hideCurve: { zh: '隐藏曲线', en: 'Hide curve' },
  showCurve: { zh: '显示曲线', en: 'Show curve' },
  deleteCurve: { zh: '删除曲线', en: 'Delete curve' },
  polarExplicit: { zh: '极坐标 ρ(θ)', en: 'Polar ρ(θ)' },
  explicitMode: { zh: '显式 y = f(x)', en: 'Explicit' },
  parametricMode: { zh: '参数 x(t), y(t)', en: 'Parametric' },
  lineStyleAria: { zh: '线型', en: 'Line style' },
  lineSolid: { zh: '实线', en: 'Solid' },
  lineDashed: { zh: '虚线', en: 'Dashed' },
  lineDotted: { zh: '点线', en: 'Dotted' },
  exprXPlaceholder: { zh: '如：sin(3*t)', en: 'e.g. sin(3*t)' },
  exprYParamPlaceholder: { zh: '如：sin(4*t + pi/2)', en: 'e.g. sin(4*t + pi/2)' },
  exprYPlaceholder: { zh: '如：5*exp(-0.2*x)*cos(2*pi*x) 或 sin(x)/x', en: 'e.g. 5*exp(-0.2*x)*cos(2*pi*x) or sin(x)/x' },
  tStart: { zh: 't 起点', en: 't min' },
  tEnd: { zh: 't 终点', en: 't max' },
  thetaStart: { zh: 'θ 起点', en: 'θ min' },
  thetaEnd: { zh: 'θ 终点', en: 'θ max' },
  xStartInf: { zh: 'X 起点（留空无限）', en: 'X min (blank = ∞)' },
  xEndInf: { zh: 'X 终点（留空无限）', en: 'X max (blank = ∞)' },
  blankInfPlaceholder: { zh: '留空无限延伸', en: 'Auto / ∞' },
  assignYAxis: { zh: '归属 Y 轴', en: 'Y axis' },
  leftY: { zh: '左 Y', en: 'Left' },
  rightY: { zh: '右 Y', en: 'Right' },
  leftShort: { zh: '左', en: 'L' },
  rightShort: { zh: '右', en: 'R' },
  yOffset: { zh: 'Y 堆叠偏移', en: 'Y offset' },
  showFormulaInPlot: { zh: '在图内标注公式', en: 'Show formula on plot' },
  xPastePolar: { zh: '0, p/6, p/3, p/2 ...（支持直接粘贴两列）', en: '0, p/6, p/3, p/2 ... (paste 2 cols)' },
  xPasteCart: { zh: '1, 2, 3, 4 ...（支持 p/e 或粘贴 Excel 两列）', en: '1, 2, 3, 4 ... (or paste Excel 2 cols)' },
  yPlaceholder: { zh: '对应纵坐标数据...', en: 'Corresponding Y values...' },
  appendRow: { zh: '+ 追加一行数据点', en: '+ Append row' },
  fitLine: { zh: '折线', en: 'Line' },
  fitStep: { zh: '阶跃', en: 'Step' },
  fitScatter: { zh: '散点', en: 'Scatter' },
  fitLinear: { zh: '线性', en: 'Linear' },
  fitPoly: { zh: '多项式', en: 'Poly' },
  fitExp: { zh: '指数', en: 'Exp' },
  fitLog: { zh: '对数', en: 'Log' },
  fitPower: { zh: '幂函数', en: 'Power' },
  fitSpline: { zh: '平滑插值', en: 'Spline' },
  polyDegree: { zh: '多项式阶数', en: 'Poly degree' },
  degDecAria: { zh: '降低阶数', en: 'Decrease degree' },
  degIncAria: { zh: '提高阶数', en: 'Increase degree' },
  polyHint: { zh: '建议 2–4 阶防过拟合', en: '2–4 recommended' },
  copyLatexTitle: { zh: '复制 LaTeX 公式代码（可直接粘贴到 Word/Overleaf/Typora）', en: 'Copy LaTeX source (Overleaf / Typora / Word)' },
  collapseMore: { zh: '收起高级设置', en: 'Hide options' },
  expandMore: { zh: '误差棒 / 延伸 / 批量运算', en: 'Error bars / Extend / Transform' },
  excludedRestore: { zh: '已剔除 {n} 点 · 恢复', en: '{n} excluded · Restore' },
  excludedRestoreTitle: { zh: '恢复所有被剔除的数据点', en: 'Restore all excluded points' },
  markerShape: { zh: '标记形状', en: 'Marker' },
  shapeCircle: { zh: '圆点', en: 'Circle' },
  shapeSquare: { zh: '方块', en: 'Square' },
  shapeTriangle: { zh: '三角', en: 'Triangle' },
  shapeDiamond: { zh: '菱形', en: 'Diamond' },
  shapeCross: { zh: '叉号', en: 'Cross' },
  errorBarLabel: { zh: '误差棒 ±ΔY', en: 'Error ±ΔY' },
  errorBarPlaceholder: { zh: '单值或数组', en: 'Scalar / list' },
  extendLeft: { zh: '前延伸', en: 'Extend −' },
  extendRight: { zh: '后延伸', en: 'Extend +' },
  batchTransform: { zh: '列批量变换', en: 'Column transform' },
  undoTransformTitle: { zh: '撤销上一次数据变换', en: 'Undo last transform' },
  undoCount: { zh: '撤销 ({n})', en: 'Undo ({n})' },
  opColAria: { zh: '运算目标列', en: 'Target column' },
  opAria: { zh: '运算符', en: 'Operator' },
  valuePlaceholder: { zh: '数值', en: 'Value' },
  applyBtn: { zh: '应用', en: 'Apply' },
  invalidOperand: { zh: '请输入有效的操作数（支持 p / e）', en: 'Enter a valid operand (supports p / e)' },
  transformFailed: { zh: '运算失败', en: 'Transform failed' },
  toastTransformed: { zh: '已对 {col} 列应用变换，可随时撤销', en: 'Transformed column {col} (undoable)' },
  toastUndoTransform: { zh: '已撤销上一次数据变换', en: 'Reverted last transform' },
  toastPasted3: { zh: '已自动识别并导入 X、Y 与误差列数据', en: 'Detected and imported X, Y & error columns' },
  toastPasted2: { zh: '已自动识别 Excel 两列数据并填入 X / Y', en: 'Detected and imported 2 Excel columns' },
  lineStyleLabel: { zh: '线型', en: 'Style' },
  lineWidthLabel: { zh: '线宽 ({w}px)', en: 'Width ({w}px)' },
  markerSizeLabel: { zh: '点大小 ({s})', en: 'Marker ({s})' },
  showCoords: { zh: '显示点坐标', en: 'Show coords' },
  labelX: { zh: '标 X', en: 'Label X' },
  labelY: { zh: '标 Y', en: 'Label Y' },
  labelIntervalAria: { zh: '坐标显示间隔', en: 'Label interval' },
  every1: { zh: '每个点', en: 'Every pt' },
  every2: { zh: '每隔 2 点', en: 'Every 2' },
  every5: { zh: '每隔 5 点', en: 'Every 5' },
  every10: { zh: '每隔 10 点', en: 'Every 10' },

  // StatsPanel
  statsBar: { zh: '柱状图', en: 'Bar Chart' },
  statsHist: { zh: '直方图/正态', en: 'Histogram' },
  statsPie: { zh: '饼图/环形图', en: 'Pie / Donut' },
  categoriesLabel: { zh: '类别名称（逗号分隔）', en: 'Categories (comma-separated)' },
  categoriesPlaceholder: { zh: '样品 A, 样品 B, 样品 C', en: 'Sample A, Sample B, Sample C' },
  barShowValues: { zh: '柱顶标注数值', en: 'Show bar values' },
  customBarColor: { zh: '自定义柱体颜色', en: 'Custom bar color' },
  deleteGroup: { zh: '删除分组', en: 'Remove series' },
  valuesTag: { zh: '数值', en: 'Vals' },
  errPlaceholderOpt: { zh: '误差棒（可选，单值或数组）', en: 'Error bars (optional, scalar or list)' },
  addBarGroup: { zh: '添加对比分组', en: 'Add Series' },
  histRawData: { zh: '重复测量原始数据', en: 'Raw measurements' },
  histBarColor: { zh: '柱体颜色', en: 'Color' },
  histColorTitle: { zh: '自定义直方图颜色', en: 'Custom histogram color' },
  histPlaceholder: { zh: '直接粘贴一列 Excel 测量数据...', en: 'Paste a column of measurements...' },
  binsAuto: { zh: '分箱数：自动 (Sturges)', en: 'Bins: Auto (Sturges)' },
  binsCount: { zh: '分箱数：{n} 组', en: 'Bins: {n}' },
  showNormal: { zh: '叠加高斯曲线', en: 'Overlay normal fit' },
  sampleSize: { zh: '样本量 N = {n}', en: 'Samples N = {n}' },
  sliceNames: { zh: '分项名称（逗号分隔）', en: 'Slice labels (comma-separated)' },
  sliceValues: { zh: '对应数值（自动换算百分比）', en: 'Values (auto-normalized to %)' },
  sliceColors: { zh: '各扇区自定义配色', en: 'Custom slice colors' },
  sliceFallback: { zh: '分项 {n}', en: 'Slice {n}' },
  editSliceColor: { zh: '修改「{name}」颜色', en: 'Change color for "{name}"' },
  donutMode: { zh: '环形图模式', en: 'Donut mode' },
  showPercent: { zh: '标注百分比', en: 'Show percent' },

  // Field3DPanel
  f3dSurface: { zh: '3D 曲面', en: '3D Surface' },
  f3dScatter: { zh: '3D 散点轨迹', en: '3D Scatter' },
  f3dHeatmap: { zh: '2D 热力等高', en: '2D Heatmap' },
  xShort: { zh: 'X 轴', en: 'X' },
  yShort: { zh: 'Y 轴', en: 'Y' },
  zShort: { zh: 'Z / 色标', en: 'Z / Color' },
  exprZLabel: { zh: '二元函数表达式 z = f(x, y)', en: 'Expression z = f(x, y)' },
  exprZPlaceholder: { zh: '如：sinc(sqrt(x^2 + y^2)) 或 exp(-(x^2+y^2)/4)', en: 'e.g. sinc(sqrt(x^2 + y^2)) or exp(-(x^2+y^2)/4)' },
  domainMeta: { zh: '定义域：X [{x0}, {x1}] · 网格 {n}×{n}', en: 'Domain: X [{x0}, {x1}] · Grid {n}×{n}' },
  xRangeAuto: { zh: 'X 范围（留空自动）', en: 'X range (auto)' },
  yRangeAuto: { zh: 'Y 范围（留空自动）', en: 'Y range (auto)' },
  autoShort: { zh: '自动', en: 'Auto' },
  colormapLabel: { zh: '色图 Colormap', en: 'Colormap' },
  heightColormap: { zh: '高度配色 Colormap', en: 'Height Colormap' },
  gridDensity: { zh: '采样细度 ({n}×{n})', en: 'Grid ({n}×{n})' },
  customStops: { zh: '三段配色：', en: '3-stop:' },
  stopLow: { zh: '低值色', en: 'Low' },
  stopMid: { zh: '中值色', en: 'Mid' },
  stopHigh: { zh: '高值色', en: 'High' },
  fullBleed: { zh: '全屏铺展（去外框，曲面铺满画布）', en: 'Full-bleed canvas (borderless)' },
  floorContours: { zh: '底面等高线投影 (surfc)', en: 'Floor contours (surfc)' },
  surfaceContours: { zh: '叠加曲面等高线', en: 'Surface contours' },
  wireframe: { zh: '叠加细腻等参网格线', en: 'Overlay wireframe mesh' },
  contourLevels: { zh: '等高线层数 ({n})', en: 'Contour levels ({n})' },
  levelsShort: { zh: '层数 ({n})', en: 'Levels ({n})' },
  showContours: { zh: '叠加等高线', en: 'Show contours' },
  scatterXPh: { zh: '空间 X 坐标序列...', en: 'X coordinates...' },
  scatterYPh: { zh: '空间 Y 坐标序列...', en: 'Y coordinates...' },
  scatterZPh: { zh: '空间 Z 坐标序列...', en: 'Z coordinates...' },
  scatterConnect: { zh: '依次连线轨迹', en: 'Connect trajectory' },
  scatterDrop: { zh: '底面投影垂线', en: 'Floor drop lines' },
  cameraTitle: { zh: '镜头视角与预设', en: 'Camera & View Presets' },
  resetShort: { zh: '复位', en: 'Reset' },
  viewIso: { zh: '等轴测', en: 'Iso' },
  viewXY: { zh: '俯视 XY', en: 'Top XY' },
  viewXZ: { zh: '正视 XZ', en: 'Front XZ' },
  viewYZ: { zh: '侧视 YZ', en: 'Side YZ' },
  azimuth: { zh: '方位角 {v}°', en: 'Azimuth {v}°' },
  elevation: { zh: '俯仰角 {v}°', en: 'Elevation {v}°' },
  zoomLabel: { zh: '镜头远近 {v}×', en: 'Zoom {v}×' },
  domainRadius: { zh: '定义域半径 ±{v}', en: 'Domain ±{v}' },
  wheelZoomDomain: { zh: '滚轮联动扩展定义域（默认仅缩放镜头，Alt+滚轮也可扩域）', en: 'Scroll scales domain (default zooms camera; Alt+scroll also scales)' },

  // ColorPickerPopover
  customColorDefault: { zh: '自定义颜色', en: 'Custom color' },
  sciPalette: { zh: '科研色板', en: 'Scientific Palette' },
  customPick: { zh: '自定义取色', en: 'Custom Color' },
  systemPickerTitle: { zh: '打开系统取色盘', en: 'Open system color picker' },
  saveColorTitle: { zh: '将当前颜色永久保存到我的色板', en: 'Save color to local palette' },
  savedShort: { zh: '已存', en: 'Saved' },
  saveShort: { zh: '收藏', en: 'Save' },
  savedPalette: { zh: '已保存色板', en: 'Saved Colors' },
  rightClickRemove: { zh: '右键移除', en: 'Right-click remove' },
  savedSwatchTitle: { zh: '{c}（左键选用 · 右键删除）', en: '{c} (click to use · right-click to delete)' },

  // PlotCanvas
  canvasEmptyHint: {
    zh: '在左侧输入数据、直接粘贴 Excel / CSV 列，或点击「导出 → API / JSON」驱动绘图',
    en: 'Enter data on the left, paste Excel/CSV columns, or open Export → API / JSON',
  },
  excludedTag: { zh: ' [已剔除]', en: ' [excluded]' },
  tooltipRestore: { zh: '已剔除拟合 · 点击恢复', en: 'Excluded from fit · Click to restore' },
  tooltipExclude: { zh: '点击可剔除此异常点', en: 'Click to exclude outlier' },
  residualTitleTex: { zh: '残差 $\\Delta y$', en: 'Residual $\\Delta y$' },
} as const;

export type I18nKey = keyof typeof DICT;

export function getExportPresetText(id: ExportPresetId, locale: Locale): { label: string; desc: string } {
  if (locale === 'zh') {
    const map: Record<ExportPresetId, { label: string; desc: string }> = {
      standard: { label: '标准 3:2', desc: '通用报告 / PPT' },
      'ieee-single': { label: 'IEEE 单栏', desc: '3.5 in @ 300 DPI' },
      'ieee-double': { label: 'IEEE 双栏', desc: '7.16 in @ 300 DPI' },
      square: { label: '方形 1:1', desc: 'Nature / ACS 方形子图' },
    };
    return map[id];
  }
  const map: Record<ExportPresetId, { label: string; desc: string }> = {
    standard: { label: 'Standard 3:2', desc: 'Reports / Slides' },
    'ieee-single': { label: 'IEEE Single', desc: '3.5 in @ 300 DPI' },
    'ieee-double': { label: 'IEEE Double', desc: '7.16 in @ 300 DPI' },
    square: { label: 'Square 1:1', desc: 'Nature / ACS square' },
  };
  return map[id];
}

export function getColormapLabel(id: ColormapName, fallback: string, locale: Locale): string {
  if (locale === 'en') {
    if (id === 'gray') return 'Grayscale';
    if (id === 'custom') return 'Custom Colormap';
  }
  return fallback;
}

const PRESET_I18N_EN: Record<string, { name: string; desc: string }> = {
  bode_dual_y: {
    name: 'Bode Dual-Axis (EE / IC)',
    desc: 'Log-X frequency + dual Y (gain dB / phase °) + -3 dB marker',
  },
  ic_step_timing: {
    name: 'Digital IC Timing (Step)',
    desc: 'Step-hold waveforms + Y-offset stacking + clock edge markers',
  },
  chem_ftir: {
    name: 'FTIR Inverted Spectra (Chem)',
    desc: 'Inverted X (4000→400 cm⁻¹) + stacked offset + peak markers',
  },
  bar_compare: {
    name: 'Grouped Bar Chart',
    desc: 'Multi-series comparison with error bars & value labels',
  },
  hist_gauss: {
    name: 'Histogram + Normal Fit',
    desc: 'Gaussian overlay with mean, std dev & Type-A uncertainty',
  },
  surf_dipole: {
    name: '3D Dipole Potential Surface',
    desc: 'Smooth WebGL surface + floor contour projection (surfc)',
  },
  heatmap_field: {
    name: '2D Gaussian Contour Heatmap',
    desc: 'Bilinear heatmap + Marching Squares contour lines',
  },
};

export function getPresetDisplay(
  id: string,
  zhName: string,
  zhDesc: string,
  locale: Locale
): { name: string; desc: string } {
  if (locale === 'en' && PRESET_I18N_EN[id]) {
    return PRESET_I18N_EN[id];
  }
  return { name: zhName, desc: zhDesc };
}

function detectInitialLocale(): { locale: Locale; needsInitialPick: boolean } {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') {
      return { locale: saved, needsInitialPick: false };
    }
  } catch {
    // Ignore storage errors
  }
  const sysLang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'en';
  return { locale: sysLang.startsWith('zh') ? 'zh' : 'en', needsInitialPick: true };
}

interface I18nContextValue {
  locale: Locale;
  needsInitialPick: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  confirmInitialLocale: (chosen: Locale) => void;
  t: (key: I18nKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initial = useMemo(() => detectInitialLocale(), []);
  const [locale, setLocaleState] = useState<Locale>(initial.locale);
  const [needsInitialPick, setNeedsInitialPick] = useState<boolean>(initial.needsInitialPick);

  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title =
      locale === 'zh' ? 'VeriPlot · 画个图吧' : 'VeriPlot · Scientific Plotting Workbench';
  }, [locale]);

  const persist = (next: Locale) => {
    try {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    persist(next);
    setNeedsInitialPick(false);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'zh' ? 'en' : 'zh';
      persist(next);
      return next;
    });
    setNeedsInitialPick(false);
  }, []);

  const confirmInitialLocale = useCallback((chosen: Locale) => {
    setLocaleState(chosen);
    persist(chosen);
    setNeedsInitialPick(false);
  }, []);

  const t = useCallback(
    (key: I18nKey, vars?: Record<string, string | number>): string => {
      let text: string = DICT[key][locale];
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replaceAll(`{${k}}`, String(v));
        }
      }
      return text;
    },
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, needsInitialPick, setLocale, toggleLocale, confirmInitialLocale, t }),
    [locale, needsInitialPick, setLocale, toggleLocale, confirmInitialLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
