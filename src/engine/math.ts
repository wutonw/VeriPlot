import type { BatchOperator, CurveSeries, FitComputation, FitMeta, FitParameterEstimate, PlotConfig } from '../types';
import { compileExpression, expressionToLatex } from './expr';

/**
 * 兼容旧版习惯：支持逗号、空格、制表符、换行分隔；
 * 支持 p / pi / π 代表圆周率，e 代表自然常数，及科学计数法 1e-3。
 */
export function parseSeriesWithConstants(text: string): { values: number[]; error: string | null } {
  const trimmed = text.trim();
  if (!trimmed) return { values: [], error: null };

  const tokens = trimmed.split(/[\s,;，；\t]+/).filter(Boolean);
  const values: number[] = [];

  for (const raw of tokens) {
    const token = raw.trim();
    const normalized = token.toLowerCase().replace(/π/g, 'p').replace(/pi/g, 'p');

    // 先尝试直接按普通浮点数/科学计数法解析（如 1e-3, -2.5）
    if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(normalized)) {
      const n = Number(normalized);
      if (Number.isFinite(n)) {
        values.push(n);
        continue;
      }
    }

    // 支持分数形式如 p/2, 3p/4, -p/6
    const fracMatch = normalized.match(/^([+-]?(?:\d+\.?\d*|\.\d+)?)([pe])\/([+-]?(?:\d+\.?\d*|\.\d+))$/);
    if (fracMatch) {
      const coefStr = fracMatch[1];
      const sym = fracMatch[2] === 'p' ? Math.PI : Math.E;
      const denom = Number(fracMatch[3]);
      if (!Number.isFinite(denom) || Math.abs(denom) < 1e-15) {
        return { values: [], error: `分母不能为零：${token}` };
      }
      const coef = coefStr === '' || coefStr === '+' ? 1 : coefStr === '-' ? -1 : Number(coefStr);
      if (!Number.isFinite(coef)) {
        return { values: [], error: `无法解析数值：${token}` };
      }
      values.push((coef * sym) / denom);
      continue;
    }

    // 支持 2p, -0.5p, p, 2e, -e
    if (normalized.includes('p')) {
      const part = normalized.replace(/p/g, '');
      const coef = part === '' || part === '+' ? 1 : part === '-' ? -1 : Number(part);
      if (!Number.isFinite(coef)) {
        return { values: [], error: `无法解析数值：${token}` };
      }
      values.push(coef * Math.PI);
      continue;
    }

    if (normalized.includes('e')) {
      const part = normalized.replace(/e/g, '');
      const coef = part === '' || part === '+' ? 1 : part === '-' ? -1 : Number(part);
      if (!Number.isFinite(coef)) {
        return { values: [], error: `无法解析数值：${token}` };
      }
      values.push(coef * Math.E);
      continue;
    }

    return { values: [], error: `无法解析数值：${token}` };
  }

  return { values, error: null };
}

export function parseSingleConstant(text: string, fallback = 0): number {
  const { values, error } = parseSeriesWithConstants(text);
  if (error || values.length === 0) return fallback;
  return values[0];
}

export function parseAxisRange(text: string): [number, number] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const { values, error } = parseSeriesWithConstants(trimmed);
  if (error || values.length !== 2 || values[0] >= values[1]) return null;
  return [values[0], values[1]];
}

/**
 * 修复旧版 0 被格式化成 0p 的 bug，并智能保留 π 的分数/整数表达
 */
export function formatArrayToText(arr: number[]): string {
  const fmt = (v: number): string => {
    if (!Number.isFinite(v)) return '0';
    if (v === 0) return '0';
    const ratio = v / Math.PI;
    const nearest = Math.round(ratio);
    if (nearest !== 0 && Math.abs(ratio - nearest) < 1e-9) {
      if (nearest === 1) return 'p';
      if (nearest === -1) return '-p';
      return `${nearest}p`;
    }
    return Number(v.toPrecision(6)).toString();
  };
  return arr.map(fmt).join(', ');
}

/**
 * 解析通用科研 CSV / TSV / TXT / DAT 多列表格（兼容 SPICE / 示波器 / VNA / FTIR / XRD 导出文件）
 * - 自动剥离 UTF-8 BOM
 * - 自动跳过 # 或 % 注释行
 * - 自动识别首行表头；第 1 列为 X，第 2..N 列为多条曲线
 */
export function parseCsvTable(rawText: string): {
  headers: string[];
  x: number[];
  series: Array<{ name: string; y: number[] }>;
  error: string | null;
} {
  const clean = rawText.replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('%'));
  if (lines.length < 2) {
    return { headers: [], x: [], series: [], error: 'CSV 数据行数不足（至少需要 2 行）' };
  }

  const splitRow = (line: string) => {
    if (line.includes('\t')) return line.split('\t').map((s) => s.trim());
    if (line.includes(';')) return line.split(';').map((s) => s.trim());
    if (line.includes(',')) return line.split(',').map((s) => s.trim());
    return line.split(/\s+/).map((s) => s.trim());
  };

  const firstCols = splitRow(lines[0]);
  if (firstCols.length < 2) {
    return { headers: [], x: [], series: [], error: '至少需要 2 列数据（X, Y）' };
  }

  const testNum0 = parseSeriesWithConstants(firstCols[0]);
  const testNum1 = parseSeriesWithConstants(firstCols[1]);
  const hasHeader = testNum0.error !== null || testNum1.error !== null;
  const headers = hasHeader
    ? firstCols
    : firstCols.map((_, idx) => (idx === 0 ? 'X' : `Series ${idx}`));

  const numSeries = Math.max(1, headers.length - 1);
  const xs: number[] = [];
  const ys: number[][] = Array.from({ length: numSeries }, () => []);

  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    if (cols.length < 2) continue;
    const vx = parseSeriesWithConstants(cols[0]);
    if (vx.error || vx.values.length !== 1) continue;
    xs.push(vx.values[0]);
    for (let s = 0; s < numSeries; s++) {
      const cell = cols[s + 1] ?? '';
      const vy = parseSeriesWithConstants(cell);
      ys[s].push(!vy.error && vy.values.length === 1 ? vy.values[0] : NaN);
    }
  }

  if (xs.length < 1) {
    return { headers: [], x: [], series: [], error: '未解析到有效数值行' };
  }

  return {
    headers,
    x: xs,
    series: ys.map((col, idx) => ({
      name: headers[idx + 1] || `Series ${idx + 1}`,
      y: col,
    })),
    error: null,
  };
}

/**
 * 识别 Excel / CSV / TSV 多行两列粘贴数据
 */
export function tryParseTwoColumnPaste(raw: string): { xText: string; yText: string; errText?: string } | null {
  const lines = raw
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const xs: string[] = [];
  const ys: string[] = [];
  const errs: string[] = [];
  let hasErr = false;

  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(/[\t,;，；]+|\s+/).filter(Boolean);
    if (cols.length < 2 || cols.length > 3) return null;

    // 自动跳过可能存在的中文/英文表头（第一行无法解析为数字）
    const checkX = parseSeriesWithConstants(cols[0]);
    const checkY = parseSeriesWithConstants(cols[1]);
    if (checkX.error || checkY.error || checkX.values.length !== 1 || checkY.values.length !== 1) {
      if (i === 0) continue;
      return null;
    }
    xs.push(cols[0]);
    ys.push(cols[1]);
    if (cols.length === 3) {
      const checkE = parseSeriesWithConstants(cols[2]);
      if (!checkE.error && checkE.values.length === 1) {
        hasErr = true;
        errs.push(cols[2]);
      }
    }
  }

  if (xs.length < 2) return null;
  return {
    xText: xs.join(', '),
    yText: ys.join(', '),
    errText: hasErr && errs.length === xs.length ? errs.join(', ') : undefined,
  };
}

export function applyBatchTransform(
  arr: number[],
  operator: BatchOperator,
  operand: number
): { result: number[] | null; error: string | null } {
  if (arr.length === 0) return { result: null, error: '当前列没有数据' };

  const out: number[] = [];
  for (const v of arr) {
    let next = v;
    switch (operator) {
      case '+':
        next = v + operand;
        break;
      case '-':
        next = v - operand;
        break;
      case '*':
        next = v * operand;
        break;
      case '/':
        if (Math.abs(operand) < 1e-15) return { result: null, error: '除数不能为零' };
        next = v / operand;
        break;
      case 'pow':
        if (operand < 0 && Math.abs(v) < 1e-15) {
          return { result: null, error: '数据含 0，无法取负次幂' };
        }
        next = Math.pow(v, operand);
        break;
      case 'inv':
        if (Math.abs(v) < 1e-15) return { result: null, error: '数据含 0，无法取倒数' };
        next = 1 / v;
        break;
      case 'ln':
        if (v <= 0) return { result: null, error: '取自然对数要求全部数据 > 0' };
        next = Math.log(v);
        break;
      case 'log10':
        if (v <= 0) return { result: null, error: '取常用对数要求全部数据 > 0' };
        next = Math.log10(v);
        break;
    }
    if (!Number.isFinite(next)) return { result: null, error: '运算结果溢出或为无效数值' };
    out.push(next);
  }
  return { result: out, error: null };
}

/** 列主元高斯消元，同时计算逆矩阵以求取参数标准误差 */
function solveLinearSystem(A: number[][], b: number[]): { x: number[]; inv: number[][] } | null {
  const n = b.length;
  const mat = A.map((row) => [...row]);
  const rhs = [...b];
  const inv: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
  );

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(mat[col][col]);
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(mat[r][col]) > maxVal) {
        maxVal = Math.abs(mat[r][col]);
        pivotRow = r;
      }
    }
    if (maxVal < 1e-14) return null;

    if (pivotRow !== col) {
      [mat[col], mat[pivotRow]] = [mat[pivotRow], mat[col]];
      [rhs[col], rhs[pivotRow]] = [rhs[pivotRow], rhs[col]];
      [inv[col], inv[pivotRow]] = [inv[pivotRow], inv[col]];
    }

    const pivot = mat[col][col];
    for (let j = 0; j < n; j++) {
      mat[col][j] /= pivot;
      inv[col][j] /= pivot;
    }
    rhs[col] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = mat[r][col];
      if (Math.abs(factor) < 1e-18) continue;
      for (let j = 0; j < n; j++) {
        mat[r][j] -= factor * mat[col][j];
        inv[r][j] -= factor * inv[col][j];
      }
      rhs[r] -= factor * rhs[col];
    }
  }

  return { x: rhs, inv };
}

function evalPoly(coeffs: number[], x: number): number {
  let acc = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = acc * x + coeffs[i];
  }
  return acc;
}

interface PolyFitOutput {
  evaluation: NonNullable<FitMeta['evaluation']>;
  coeffs: number[];
  stdErr: number[];
  evalAt: (x: number) => number;
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) {
    r = (r * (n - k + i)) / i;
  }
  return r;
}

/**
 * 中心化 + 尺度标准化 + Householder QR 多项式最小二乘拟合：
 * - deg = 1 采用闭式中心化 OLS（在 X = 1.7e9 等大偏移时间戳下依然保持双精度无灾难性抵消）
 * - deg >= 2 采用标准化 Vandermonde 矩阵 Householder QR 分解 + 病态条件数检测 + 回代/协方差变换
 */
function polyFit(xs: number[], ys: number[], deg: number): PolyFitOutput | null {
  const n = xs.length;
  const m = deg + 1;
  if (n <= deg || deg < 1) return null;

  let muX = 0;
  let muY = 0;
  for (let k = 0; k < n; k++) {
    muX += xs[k];
    muY += ys[k];
  }
  muX /= n;
  muY /= n;

  let varX = 0;
  for (let k = 0; k < n; k++) {
    const dx = xs[k] - muX;
    varX += dx * dx;
  }
  const sX = Math.sqrt(varX / n);
  if (!Number.isFinite(sX) || sX <= 1e-15 * Math.max(1, Math.abs(muX))) {
    return null;
  }

  // 一阶线性回归：闭式中心化 OLS，彻底杜绝大横坐标偏移下的灾难性相消
  if (deg === 1) {
    let suu = 0;
    let suv = 0;
    for (let k = 0; k < n; k++) {
      const u = (xs[k] - muX) / sX;
      const v = ys[k] - muY;
      suu += u * u;
      suv += u * v;
    }
    if (!Number.isFinite(suu) || suu < 1e-14) return null;
    const slopeU = suv / suu;
    const kSlope = slopeU / sX;
    const bIntercept = muY - kSlope * muX;
    if (!Number.isFinite(kSlope) || !Number.isFinite(bIntercept)) return null;

    const evalAt = (x: number): number => muY + kSlope * (x - muX);
    let rss = 0;
    for (let i = 0; i < n; i++) {
      const diff = ys[i] - evalAt(xs[i]);
      rss += diff * diff;
    }
    const dof = Math.max(1, n - 2);
    const sigma2 = rss / dof;
    const denom = sX * sX * suu;
    const seK = Math.sqrt(Math.max(0, sigma2 / denom));
    const seB = Math.sqrt(Math.max(0, sigma2 * (1 / n + (muX * muX) / denom)));
    return {
      coeffs: [bIntercept, kSlope], stdErr: [seB, seK], evalAt,
      evaluation: { basis: 'centered-power', xCenter: muX, xScale: 1, yOffset: muY, coefficientsAscending: [0, kSlope] },
    };
  }

  // 高阶多项式：在归一化坐标 u = (x - muX) / sX 上执行 Householder QR 分解
  const A: number[][] = Array.from({ length: n }, (_, row) => {
    const u = (xs[row] - muX) / sX;
    const arr = new Array<number>(m);
    arr[0] = 1;
    for (let p = 1; p < m; p++) arr[p] = arr[p - 1] * u;
    return arr;
  });
  const rhs = ys.map((y) => y - muY);

  for (let col = 0; col < m; col++) {
    let normSq = 0;
    for (let r = col; r < n; r++) normSq += A[r][col] * A[r][col];
    const norm = Math.sqrt(normSq);
    if (!Number.isFinite(norm) || norm < 1e-14) return null;

    const sign = A[col][col] >= 0 ? 1 : -1;
    const v0 = A[col][col] + sign * norm;
    const vLen = n - col;
    const v = new Array<number>(vLen);
    v[0] = v0;
    let vNormSq = v0 * v0;
    for (let r = col + 1; r < n; r++) {
      v[r - col] = A[r][col];
      vNormSq += v[r - col] * v[r - col];
    }
    if (vNormSq < 1e-30) continue;
    const beta = 2 / vNormSq;

    for (let j = col; j < m; j++) {
      let dot = 0;
      for (let r = col; r < n; r++) dot += v[r - col] * A[r][j];
      const scale = beta * dot;
      for (let r = col; r < n; r++) A[r][j] -= scale * v[r - col];
    }
    let dotRhs = 0;
    for (let r = col; r < n; r++) dotRhs += v[r - col] * rhs[r];
    const scaleRhs = beta * dotRhs;
    for (let r = col; r < n; r++) rhs[r] -= scaleRhs * v[r - col];
  }

  let rMax = 0;
  let rMin = Infinity;
  for (let i = 0; i < m; i++) {
    const ad = Math.abs(A[i][i]);
    if (ad > rMax) rMax = ad;
    if (ad < rMin) rMin = ad;
  }
  if (!Number.isFinite(rMax) || rMax < 1e-14 || rMin / rMax < 1e-12) {
    return null;
  }

  // 回代求解 R * gamma = rhs[0..m]
  const gamma = new Array<number>(m).fill(0);
  for (let i = m - 1; i >= 0; i--) {
    let sum = rhs[i];
    for (let j = i + 1; j < m; j++) sum -= A[i][j] * gamma[j];
    gamma[i] = sum / A[i][i];
    if (!Number.isFinite(gamma[i])) return null;
  }

  const evalAt = (x: number): number => {
    const u = (x - muX) / sX;
    let acc = 0;
    for (let p = deg; p >= 0; p--) acc = acc * u + gamma[p];
    return muY + acc;
  };

  let rss = 0;
  for (let i = 0; i < n; i++) {
    const diff = ys[i] - evalAt(xs[i]);
    rss += diff * diff;
  }
  const dof = Math.max(1, n - m);
  const sigma2 = rss / dof;

  // 求上三角矩阵 R 的逆 R^-1 与归一化参数协方差 Sigma_u = sigma2 * R^-1 * (R^-1)^T
  const rInv: number[][] = Array.from({ length: m }, () => Array(m).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    rInv[i][i] = 1 / A[i][i];
    for (let j = i + 1; j < m; j++) {
      let s = 0;
      for (let k = i + 1; k <= j; k++) s -= A[i][k] * rInv[k][j];
      rInv[i][j] = s / A[i][i];
    }
  }
  const covU: number[][] = Array.from({ length: m }, () => Array(m).fill(0));
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      let s = 0;
      for (let k = Math.max(i, j); k < m; k++) s += rInv[i][k] * rInv[j][k];
      covU[i][j] = sigma2 * s;
    }
  }

  // 二项式变换矩阵 T：将 u=(x-muX)/sX 的系数映射回原始 x 的系数
  const T: number[][] = Array.from({ length: m }, () => Array(m).fill(0));
  for (let p = 0; p < m; p++) {
    const invSp = Math.pow(sX, -p);
    for (let j = 0; j <= p; j++) {
      T[j][p] = binomial(p, j) * Math.pow(-muX, p - j) * invSp;
    }
  }

  const coeffs = new Array<number>(m).fill(0);
  for (let j = 0; j < m; j++) {
    let s = 0;
    for (let p = j; p < m; p++) s += T[j][p] * gamma[p];
    coeffs[j] = s;
  }
  coeffs[0] += muY;
  if (coeffs.some((c) => !Number.isFinite(c))) {
    // 极端大偏移高阶情况下仍返回稳定 evalAt，但避免传出 NaN/Infinity
    return null;
  }

  const stdErr = new Array<number>(m).fill(0);
  for (let j = 0; j < m; j++) {
    let v = 0;
    for (let p = j; p < m; p++) {
      let rowDot = 0;
      for (let q = j; q < m; q++) rowDot += covU[p][q] * T[j][q];
      v += T[j][p] * rowDot;
    }
    stdErr[j] = Math.sqrt(Math.max(0, v));
  }

  return {
    coeffs, stdErr, evalAt,
    evaluation: { basis: 'centered-power', xCenter: muX, xScale: sX, yOffset: muY, coefficientsAscending: gamma },
  };
}

/** 自然三次样条插值（C² 连续） */
function evalNaturalCubicSpline(xs: number[], ys: number[], query: number[]): number[] {
  const n = xs.length;
  const h = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) h[i] = xs[i + 1] - xs[i];

  const alpha = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    alpha[i] = (3 / h[i]) * (ys[i + 1] - ys[i]) - (3 / h[i - 1]) * (ys[i] - ys[i - 1]);
  }

  const l = new Array<number>(n).fill(1);
  const mu = new Array<number>(n).fill(0);
  const z = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    l[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1];
    mu[i] = h[i] / l[i];
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
  }

  const c = new Array<number>(n).fill(0);
  const b = new Array<number>(n - 1).fill(0);
  const d = new Array<number>(n - 1).fill(0);
  for (let j = n - 2; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1];
    b[j] = (ys[j + 1] - ys[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3;
    d[j] = (c[j + 1] - c[j]) / (3 * h[j]);
  }

  return query.map((qx) => {
    let idx = 0;
    if (qx >= xs[n - 1]) {
      idx = n - 2;
    } else if (qx > xs[0]) {
      // 二分查找区间
      let lo = 0;
      let hi = n - 2;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (qx >= xs[mid] && qx <= xs[mid + 1]) {
          idx = mid;
          break;
        }
        if (qx < xs[mid]) hi = mid - 1;
        else lo = mid + 1;
      }
    }
    const dx = qx - xs[idx];
    return ys[idx] + b[idx] * dx + c[idx] * dx * dx + d[idx] * dx * dx * dx;
  });
}

function calcStats(ys: number[], preds: number[]): { r2: number; rmse: number } {
  const n = ys.length;
  if (n === 0) return { r2: 0, rmse: 0 };
  // Scale deviations, not absolute readings. Changing units must preserve R².
  let scale = 0;
  for (let i = 0; i < n; i++) {
    scale = Math.max(scale, Math.abs(ys[i] - ys[0]), Math.abs(ys[i] - preds[i]));
  }
  if (scale === 0) return { r2: 1, rmse: 0 };
  const mean = ys.reduce((sum, y) => sum + (y - ys[0]) / scale, 0) / n;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    ssTot += ((ys[i] - ys[0]) / scale - mean) ** 2;
    ssRes += ((ys[i] - preds[i]) / scale) ** 2;
  }
  const r2 = ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  const rmse = Math.sqrt(ssRes / n) * scale;
  return { r2, rmse };
}

export function fmtSci(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return '0';
  if (v === 0) return '0';
  if (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-3) {
    return v.toExponential(2);
  }
  return Number(v.toFixed(digits)).toString();
}

const T_CRIT_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
  2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

function tCritical95(dof: number): number {
  const d = Math.max(1, Math.round(dof));
  if (d <= T_CRIT_95.length) return T_CRIT_95[d - 1];
  const z = 1.959963984540054;
  return z + (z ** 3 + z) / (4 * d) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * d * d);
}

function makeParamEstimate(value: number, stdError: number | null, dof: number): FitParameterEstimate {
  if (stdError === null || !Number.isFinite(stdError) || dof < 1) {
    return { value, stdError: null };
  }
  const margin = tCritical95(dof) * stdError;
  return {
    value,
    stdError,
    ci95: [value - margin, value + margin],
  };
}

export interface DynamicFormulaDomain {
  xMin: number;
  xMax: number;
  interacting?: boolean;
}

export function computeCurveSync(
  curve: CurveSeries,
  config: PlotConfig,
  dynamicDomain?: DynamicFormulaDomain | null
): FitComputation {
  const emptyBase = {
    x: [] as number[],
    y: [] as number[],
    errY: [] as number[],
    fitX: [] as number[],
    fitY: [] as number[],
    residuals: [] as number[],
    formulaPlain: '',
    formulaLatex: '',
    r2: null as number | null,
    rmse: null as number | null,
    paramsSummary: '',
    warning: null as string | null,
    parseError: null as string | null,
  };

  // 解析函数 / 参数方程理论仿真曲线（留空定义域时自动随 2D 画布缩放/平移无限延伸，并自适应采样保性能）
  if (curve.kind === 'formula') {
    const mode = curve.formulaMode ?? 'explicit';
    const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
    const isPolar = config.coordMode === 'polar';

    if (mode === 'parametric') {
      const d0 = parseSingleConstant(curve.domainMin ?? '0', 0);
      const d1 = parseSingleConstant(curve.domainMax ?? '2p', Math.PI * 2);
      if (!Number.isFinite(d0) || !Number.isFinite(d1) || d0 >= d1) {
        return { ...emptyBase, parseError: '参数 t 范围无效：起点必须小于终点（支持 2p 等写法）' };
      }
      const cx = compileExpression(curve.exprX ?? '');
      const cy = compileExpression(curve.exprY ?? '');
      if (cx.error) return { ...emptyBase, parseError: `x(t) 错误：${cx.error}` };
      if (cy.error) return { ...emptyBase, parseError: `y(t) 错误：${cy.error}` };
      const fx = cx.fn!;
      const fy = cy.fn!;
      const samples = dynamicDomain?.interacting ? 200 : 360;
      const fitX: number[] = [];
      const fitY: number[] = [];
      for (let i = 0; i < samples; i++) {
        const t = d0 + ((d1 - d0) * i) / (samples - 1);
        const xv = fx({ t, x: t });
        const yv = fy({ t, x: t });
        fitX.push(Number.isFinite(xv) ? xv : NaN);
        fitY.push(Number.isFinite(yv) ? yv : NaN);
      }
      return {
        ...emptyBase,
        fitX,
        fitY,
        formulaPlain: `x(t)=${curve.exprX ?? ''}, y(t)=${curve.exprY ?? ''}`,
        formulaLatex: `\\begin{cases}${expressionToLatex(curve.exprX ?? '', 'x(t)')}\\\\${expressionToLatex(curve.exprY ?? '', 'y(t)')}\\end{cases}`,
        paramsSummary: `参数仿真 · t ∈ [${fmtSci(d0, 3)}, ${fmtSci(d1, 3)}]`,
      };
    }

    const compiled = compileExpression(curve.exprY ?? '');
    if (compiled.error || !compiled.fn) {
      return { ...emptyBase, parseError: compiled.error ?? '请输入函数表达式' };
    }
    const fn = compiled.fn;

    const hasMin = Boolean(curve.domainMin && curve.domainMin.trim() !== '');
    const hasMax = Boolean(curve.domainMax && curve.domainMax.trim() !== '');
    const isInfinite = !isPolar && (!hasMin || !hasMax);

    const fallbackMin = isPolar ? 0 : isLogX ? 0.1 : dynamicDomain ? dynamicDomain.xMin : -10;
    const fallbackMax = isPolar ? Math.PI * 2 : isLogX ? 100 : dynamicDomain ? dynamicDomain.xMax : 10;

    const rawMin = hasMin ? parseSingleConstant(curve.domainMin!, fallbackMin) : fallbackMin;
    const rawMax = hasMax ? parseSingleConstant(curve.domainMax!, fallbackMax) : fallbackMax;

    // 留空无限延伸时给当前视口左右额外多算 8% 缓冲，拖拽边缘绝不露白
    const span = rawMax - rawMin;
    const d0 = !hasMin && dynamicDomain && !isLogX ? rawMin - span * 0.08 : rawMin;
    const d1 = !hasMax && dynamicDomain && !isLogX ? rawMax + span * 0.08 : rawMax;

    if (!Number.isFinite(d0) || !Number.isFinite(d1) || d0 >= d1) {
      return { ...emptyBase, parseError: '定义域范围无效：起点必须小于终点（留空可无限延伸）' };
    }

    const startX = isLogX && d0 <= 0 ? 1e-4 : d0;
    // 自适应精度：交互或极大跨度缩放时适当减少采样点数保性能
    const absSpan = Math.abs(d1 - startX);
    const samples = dynamicDomain?.interacting
      ? 180
      : absSpan > 5000
        ? 220
        : absSpan > 500
          ? 280
          : 360;

    const yOffset = typeof curve.yOffset === 'number' && Number.isFinite(curve.yOffset) ? curve.yOffset : 0;
    const fitX: number[] = [];
    const fitY: number[] = [];
    for (let i = 0; i < samples; i++) {
      const xv =
        isLogX && startX > 0 && d1 > startX
          ? Math.pow(10, Math.log10(startX) + ((Math.log10(d1) - Math.log10(startX)) * i) / (samples - 1))
          : startX + ((d1 - startX) * i) / (samples - 1);
      const yv = fn({ x: xv, t: xv, theta: xv });
      fitX.push(xv);
      fitY.push(Number.isFinite(yv) ? yv + yOffset : NaN);
    }
    const lhs = isPolar ? '\\rho' : 'y';
    return {
      ...emptyBase,
      fitX,
      fitY,
      formulaPlain: `${isPolar ? 'ρ' : 'y'} = ${curve.exprY ?? ''}`,
      formulaLatex: expressionToLatex(curve.exprY ?? '', lhs),
      paramsSummary: isInfinite
        ? `无限延伸 · 当前 [${fmtSci(startX, 3)}, ${fmtSci(d1, 3)}]`
        : `解析仿真 · [${fmtSci(startX, 3)}, ${fmtSci(d1, 3)}]`,
    };
  }

  const px = parseSeriesWithConstants(curve.xText);
  if (px.error) return { ...emptyBase, parseError: `X 列：${px.error}` };
  const py = parseSeriesWithConstants(curve.yText);
  if (py.error) return { ...emptyBase, parseError: `Y 列：${py.error}` };

  if (px.values.length === 0 && py.values.length === 0) {
    return emptyBase;
  }
  if (px.values.length !== py.values.length) {
    return {
      ...emptyBase,
      x: px.values,
      y: py.values,
      parseError: `点数不匹配：X 有 ${px.values.length} 个，Y 有 ${py.values.length} 个`,
    };
  }

  // 解析误差棒：允许空、单值（统一误差）、或与点数等长的数组
  let errY: number[] = [];
  if (curve.errYText.trim()) {
    const pe = parseSeriesWithConstants(curve.errYText);
    if (pe.error || pe.values.some((v) => !Number.isFinite(v) || v < 0)
        || (pe.values.length !== 1 && pe.values.length !== px.values.length)) {
      return { ...emptyBase, parseError: '误差必须为非负有限数，且为单值或与数据点等长', fitErrorCode: 'INVALID_ERROR_BAR' };
    }
    errY = pe.values.length === 1 ? px.values.map(() => pe.values[0]) : pe.values;
  }

  const excludedSet = new Set(curve.excludedIndices);
  const hasRawAnalysis =
    Array.isArray(curve.analysisX) &&
    Array.isArray(curve.analysisY) &&
    curve.analysisX.length > 0 &&
    curve.analysisX.length === curve.analysisY.length &&
    curve.excludedIndices.length === 0;
  const activeX: number[] = [];
  const activeY: number[] = [];
  if (hasRawAnalysis) {
    for (let i = 0; i < curve.analysisX!.length; i++) {
      const ax = curve.analysisX![i];
      const ay = curve.analysisY![i];
      if (Number.isFinite(ax) && Number.isFinite(ay)) {
        activeX.push(ax);
        activeY.push(ay);
      }
    }
  } else {
    for (let i = 0; i < px.values.length; i++) {
      if (!excludedSet.has(i)) {
        activeX.push(px.values[i]);
        activeY.push(py.values[i]);
      }
    }
  }

  const rawPoints = curve.rawPointCount ?? (hasRawAnalysis ? activeX.length : px.values.length);
  const renderedPoints = px.values.length;
  const analysisPoints = activeX.length;
  const analysisSource: 'raw' | 'downsampled' =
    curve.analysisSource === 'downsampled' && !hasRawAnalysis && renderedPoints < rawPoints
      ? 'downsampled'
      : 'raw';

  const yOffset = typeof curve.yOffset === 'number' && Number.isFinite(curve.yOffset) ? curve.yOffset : 0;
  const isLogX = config.coordMode === 'log-x' || config.coordMode === 'log-xy';
  const isLogY = config.coordMode === 'log-y' || config.coordMode === 'log-xy';
  let invalidLogPoints = 0;
  if (isLogX || isLogY) {
    for (let i = 0; i < px.values.length; i++) {
      const yv = yOffset !== 0 ? py.values[i] + yOffset : py.values[i];
      if ((isLogX && px.values[i] <= 0) || (isLogY && yv <= 0)) {
        invalidLogPoints += 1;
      }
    }
  }
  const axisWarning =
    invalidLogPoints > 0 ? `对数坐标轴包含 ${invalidLogPoints} 个非正数点，已自动跳过绘制` : null;

  const logWarning = [axisWarning, (curve.missingRows || curve.invalidRows) ? '已跳过缺失或无效数据，请核对有效行数' : null].filter(Boolean).join('；') || null;
  const base: FitComputation = {
    ...emptyBase,
    x: px.values,
    y: yOffset !== 0 ? py.values.map((v) => v + yOffset) : py.values,
    errY,
    rawPoints,
    renderedPoints,
    analysisPoints,
    analysisSource,
    fitMeta: null,
    invalidLogPoints,
    fitErrorCode: null,
    warning: logWarning,
  };

  if (curve.fitType === 'line' || curve.fitType === 'step' || curve.fitType === 'scatter') {
    return base;
  }

  if (activeX.length < 2) {
    return {
      ...base,
      fitErrorCode: 'INSUFFICIENT_FIT_POINTS',
      warning: logWarning ? `${logWarning}；有效数据点不足 2 个，无法拟合` : '有效数据点不足 2 个，无法拟合',
    };
  }

  const extLeft = Math.max(0, parseSingleConstant(curve.extendLeft, 0));
  const extRight = Math.max(0, parseSingleConstant(curve.extendRight, 0));
  const minX = activeX.reduce((a,b) => Math.min(a,b), Infinity);
  const maxX = activeX.reduce((a,b) => Math.max(a,b), -Infinity);
  let x0 = minX - extLeft;
  const x1 = maxX + extRight;
  let warning: string | null = logWarning;

  // Compare span to the original magnitude, not the centered regression coordinates.
  if (maxX > minX && maxX - minX < 1e-9 * Math.max(Math.abs(minX), Math.abs(maxX))) {
    warning = [warning, '横坐标相对跨度极小，斜率对舍入误差敏感。建议在采集时使用相对坐标。'].filter(Boolean).join('；');
  }

  const needPosX = isLogX || curve.fitType === 'log' || curve.fitType === 'power';
  if (needPosX && x0 <= 0) {
    x0 = Math.max(minX, 1e-6) * 0.25;
    warning = warning ? `${warning}；前延伸触及 X ≤ 0，已在正半轴自动截断` : '前延伸触及 X ≤ 0，已在正半轴自动截断';
  }

  const samples = 240;
  const gridX: number[] = [];
  if (isLogX && x0 > 0 && x1 > x0) {
    const l0 = Math.log10(x0);
    const l1 = Math.log10(x1);
    for (let i = 0; i < samples; i++) {
      gridX.push(Math.pow(10, l0 + ((l1 - l0) * i) / (samples - 1)));
    }
  } else {
    const span = x1 - x0 || 1;
    for (let i = 0; i < samples; i++) {
      gridX.push(x0 + (span * i) / (samples - 1));
    }
  }

  if (curve.fitType === 'linear' || curve.fitType === 'poly') {
    const deg = curve.fitType === 'linear' ? 1 : Math.min(8, Math.max(1, Math.round(curve.degree || 2)));
    const uniqueX = new Set(activeX).size;
    if (uniqueX < deg + 1) {
      return {
        ...base,
        fitErrorCode: 'INSUFFICIENT_FIT_POINTS',
        warning: `至少需要 ${deg + 1} 个不重合的有效点才能拟合 ${deg} 次多项式（当前 ${uniqueX} 个）`,
      };
    }
    const fitted = polyFit(activeX, activeY, deg);
    if (!fitted) {
      return {
        ...base,
        fitErrorCode: 'SINGULAR_MATRIX',
        warning: `拟合矩阵病态或奇异，无法完成 ${deg} 次多项式拟合`,
      };
    }
    const { coeffs, stdErr, evalAt } = fitted;
    const dof = Math.max(0, activeX.length - (deg + 1));
    if (!dof) warning = [warning, '残差自由度为 0，无法估计标准误'].filter(Boolean).join('；');
    const fitY = gridX.map((gx) => evalAt(gx));
    const preds = activeX.map((ax) => evalAt(ax));
    const residuals = px.values.map((xv, i) => py.values[i] - evalAt(xv));
    const { r2, rmse } = calcStats(activeY, preds);

    let formulaPlain = '';
    let formulaLatex = '';
    let paramsSummary = '';
    const params: Record<string, FitParameterEstimate> = {};

    if (deg === 1) {
      const b = coeffs[0];
      const k = coeffs[1];
      const sign = b >= 0 ? '+' : '-';
      formulaPlain = `y = ${fmtSci(k)}x ${sign} ${fmtSci(Math.abs(b))}`;
      formulaLatex = `y = ${fmtSci(k)}x ${sign} ${fmtSci(Math.abs(b))}`;
      paramsSummary = `k = ${fmtSci(k)}${dof ? ' ± ' + fmtSci(stdErr[1], 3) : ' (SE 不可估)'}   b = ${fmtSci(b)}${dof ? ' ± ' + fmtSci(stdErr[0], 3) : ' (SE 不可估)'}`;
      params.slope = makeParamEstimate(k, stdErr[1], dof);
      params.intercept = makeParamEstimate(b, stdErr[0], dof);
    } else {
      const partsP: string[] = [];
      const partsL: string[] = [];
      for (let p = deg; p >= 0; p--) {
        const c = coeffs[p];
        params[`c${p}`] = makeParamEstimate(c, stdErr[p], dof);
        if (c === 0 && deg > 0) continue;
        const prefix =
          partsP.length === 0 ? (c < 0 ? '-' : '') : c < 0 ? ' - ' : ' + ';
        const mag = fmtSci(Math.abs(c), 3);
        if (p === 0) {
          partsP.push(`${prefix}${mag}`);
          partsL.push(`${prefix}${mag}`);
        } else if (p === 1) {
          partsP.push(`${prefix}${mag}x`);
          partsL.push(`${prefix}${mag}x`);
        } else {
          const sup = String(p)
            .split('')
            .map((ch) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(ch)] ?? ch)
            .join('');
          partsP.push(`${prefix}${mag}x${sup}`);
          partsL.push(`${prefix}${mag}x^{${p}}`);
        }
      }
      formulaPlain = `y = ${partsP.join('') || '0'}`;
      formulaLatex = `y = ${partsL.join('') || '0'}`;
      paramsSummary = `${deg} 阶多项式 · RMSE = ${fmtSci(rmse, 3)}`;
    }

    const fitMeta: FitMeta = {
      method: 'ordinary_least_squares',
      weighted: false,
      dof,
      parameters: params,
      evaluation: fitted.evaluation,
    };

    return {
      ...base,
      fitX: gridX,
      fitY,
      residuals,
      formulaPlain,
      formulaLatex,
      r2,
      rmse,
      paramsSummary,
      warning,
      fitMeta,
    };
  }

  if (curve.fitType === 'exp') {
    if (activeY.some((y) => y <= 0)) {
      return { ...base, fitErrorCode: 'INVALID_FIT_DOMAIN', warning: '指数拟合要求所有有效点 Y > 0' };
    }
    const lny = activeY.map((y) => Math.log(y));
    const fitted = polyFit(activeX, lny, 1);
    if (!fitted) return { ...base, fitErrorCode: 'SINGULAR_MATRIX', warning: '数据无法完成指数拟合' };
    const dof = Math.max(0, activeX.length - 2);
    if (!dof) warning = [warning, '残差自由度为 0，无法估计标准误'].filter(Boolean).join('；');
    const a = Math.exp(fitted.coeffs[0]);
    const b = fitted.coeffs[1];
    const aSe = a * fitted.stdErr[0];
    const fitY = gridX.map((gx) => Math.exp(fitted.evalAt(gx)));
    const preds = activeX.map((ax) => Math.exp(fitted.evalAt(ax)));
    const residuals = px.values.map((xv, i) => py.values[i] - Math.exp(fitted.evalAt(xv)));
    const { r2, rmse } = calcStats(activeY, preds);
    return {
      ...base,
      fitX: gridX,
      fitY,
      residuals,
      formulaPlain: `y = ${fmtSci(a)} · e^(${fmtSci(b)}x)`,
      formulaLatex: `y = ${fmtSci(a)} e^{${fmtSci(b)}x}`,
      r2,
      rmse,
      paramsSummary: `a = ${fmtSci(a)}   b = ${fmtSci(b)}${dof ? ' ± ' + fmtSci(fitted.stdErr[1], 3) : ' (SE 不可估)'}`,
      warning,
      fitMeta: {
        method: 'log_linearized_ols',
        weighted: false,
        dof,
        parameters: {
          a: makeParamEstimate(a, aSe, dof),
          b: makeParamEstimate(b, fitted.stdErr[1], dof),
        },
      },
    };
  }

  if (curve.fitType === 'log') {
    if (activeX.some((x) => x <= 0)) {
      return { ...base, fitErrorCode: 'INVALID_FIT_DOMAIN', warning: '对数拟合要求所有有效点 X > 0' };
    }
    const lnx = activeX.map((x) => Math.log(x));
    const fitted = polyFit(lnx, activeY, 1);
    if (!fitted) return { ...base, fitErrorCode: 'SINGULAR_MATRIX', warning: '数据无法完成对数拟合' };
    const dof = Math.max(0, activeX.length - 2);
    if (!dof) warning = [warning, '残差自由度为 0，无法估计标准误'].filter(Boolean).join('；');
    const b = fitted.coeffs[0];
    const a = fitted.coeffs[1];
    const fitY = gridX.map((gx) => fitted.evalAt(Math.log(gx)));
    const preds = activeX.map((ax) => fitted.evalAt(Math.log(ax)));
    const residuals = px.values.map((xv, i) => (xv > 0 ? py.values[i] - fitted.evalAt(Math.log(xv)) : 0));
    const { r2, rmse } = calcStats(activeY, preds);
    const sign = b >= 0 ? '+' : '-';
    return {
      ...base,
      fitX: gridX,
      fitY,
      residuals,
      formulaPlain: `y = ${fmtSci(a)} ln(x) ${sign} ${fmtSci(Math.abs(b))}`,
      formulaLatex: `y = ${fmtSci(a)} \\ln(x) ${sign} ${fmtSci(Math.abs(b))}`,
      r2,
      rmse,
      paramsSummary: `a = ${fmtSci(a)}${dof ? ' ± ' + fmtSci(fitted.stdErr[1], 3) : ' (SE 不可估)'}   b = ${fmtSci(b)}${dof ? ' ± ' + fmtSci(fitted.stdErr[0], 3) : ' (SE 不可估)'}`,
      warning,
      fitMeta: {
        method: 'ordinary_least_squares_log_x',
        weighted: false,
        dof,
        parameters: {
          a: makeParamEstimate(a, fitted.stdErr[1], dof),
          b: makeParamEstimate(b, fitted.stdErr[0], dof),
        },
      },
    };
  }

  if (curve.fitType === 'power') {
    if (activeX.some((x) => x <= 0) || activeY.some((y) => y <= 0)) {
      return { ...base, fitErrorCode: 'INVALID_FIT_DOMAIN', warning: '幂函数拟合要求所有有效点 X > 0 且 Y > 0' };
    }
    const lnx = activeX.map((x) => Math.log(x));
    const lny = activeY.map((y) => Math.log(y));
    const fitted = polyFit(lnx, lny, 1);
    if (!fitted) return { ...base, fitErrorCode: 'SINGULAR_MATRIX', warning: '数据无法完成幂函数拟合' };
    const dof = Math.max(0, activeX.length - 2);
    if (!dof) warning = [warning, '残差自由度为 0，无法估计标准误'].filter(Boolean).join('；');
    const a = Math.exp(fitted.coeffs[0]);
    const b = fitted.coeffs[1];
    const aSe = a * fitted.stdErr[0];
    const fitY = gridX.map((gx) => Math.exp(fitted.evalAt(Math.log(gx))));
    const preds = activeX.map((ax) => Math.exp(fitted.evalAt(Math.log(ax))));
    const residuals = px.values.map((xv, i) => (xv > 0 ? py.values[i] - Math.exp(fitted.evalAt(Math.log(xv))) : 0));
    const { r2, rmse } = calcStats(activeY, preds);
    return {
      ...base,
      fitX: gridX,
      fitY,
      residuals,
      formulaPlain: `y = ${fmtSci(a)} · x^(${fmtSci(b)})`,
      formulaLatex: `y = ${fmtSci(a)} x^{${fmtSci(b)}}`,
      r2,
      rmse,
      paramsSummary: `a = ${fmtSci(a)}   b = ${fmtSci(b)}${dof ? ' ± ' + fmtSci(fitted.stdErr[1], 3) : ' (SE 不可估)'}`,
      warning,
      fitMeta: {
        method: 'log_log_linearized_ols',
        weighted: false,
        dof,
        parameters: {
          a: makeParamEstimate(a, aSe, dof),
          b: makeParamEstimate(b, fitted.stdErr[1], dof),
        },
      },
    };
  }

  if (curve.fitType === 'spline') {
    const pairs = activeX
      .map((x, i) => ({ x, y: activeY[i] }))
      .sort((a, b) => a.x - b.x);
    const ux: number[] = [];
    const uy: number[] = [];
    for (const pt of pairs) {
      if (ux.length === 0 || Math.abs(pt.x - ux[ux.length - 1]) > 1e-12) {
        ux.push(pt.x);
        uy.push(pt.y);
      }
    }
    if (ux.length < 4) {
      return { ...base, fitErrorCode: 'INSUFFICIENT_FIT_POINTS', warning: '平滑样条需要至少 4 个不同 X 点，已自动以折线显示' };
    }
    const fitY = evalNaturalCubicSpline(ux, uy, gridX);
    return {
      ...base,
      fitX: gridX,
      fitY,
      residuals: px.values.map(() => 0),
      formulaPlain: '自然三次样条平滑插值 (C² 连续)',
      formulaLatex: 'S_3(x)\\;\\text{(Natural Cubic Spline)}',
      r2: null,
      rmse: null,
      paramsSummary: `${ux.length} 个插值节点 · 支持外推`,
      warning,
      fitMeta: {
        method: 'natural_cubic_spline',
        weighted: false,
        dof: 0,
        parameters: {
          knots: { value: ux.length, stdError: null },
        },
      },
    };
  }

  return base;
}
