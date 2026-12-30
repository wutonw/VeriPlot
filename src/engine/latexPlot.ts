/**
 * 轻量级、纯离线 Canvas2D + SVG 科学数学 LaTeX 排版渲染器
 * 支持上下标 (x^{2}, U_{c}, e^{-0.3x})、希腊字母 (\theta, \rho, \pi, \Delta, \sigma, \omega, \lambda)、
 * 运算符号 (\pm, \cdot, \times, \leq, \geq)、函数名 (\ln, \log, \sin, \cos, \exp)、分式 (\frac{a}{b})
 * 以及混合中英文标题/坐标轴中的行内公式（例如 "距离 $r$ (cm)" 或 "电压 $U_{c}$ (V)"）。
 */

export type MathNode =
  | { kind: 'text'; value: string; italic?: boolean; roman?: boolean }
  | { kind: 'script'; base: MathNode; sup?: MathNode[]; sub?: MathNode[] }
  | { kind: 'frac'; num: MathNode[]; den: MathNode[] };

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  Gamma: 'Γ',
  delta: 'δ',
  Delta: 'Δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'θ',
  Theta: 'Θ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  Lambda: 'Λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  Xi: 'Ξ',
  pi: 'π',
  varpi: 'ϖ',
  Pi: 'Π',
  rho: 'ρ',
  varrho: 'ρ',
  sigma: 'σ',
  varsigma: 'ς',
  Sigma: 'Σ',
  tau: 'τ',
  upsilon: 'υ',
  Upsilon: 'Υ',
  phi: 'φ',
  varphi: 'φ',
  Phi: 'Φ',
  chi: 'χ',
  psi: 'ψ',
  Psi: 'Ψ',
  omega: 'ω',
  Omega: 'Ω',
  pm: '±',
  mp: '∓',
  cdot: '·',
  times: '×',
  div: '÷',
  ast: '∗',
  star: '⋆',
  leq: '≤',
  geq: '≥',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  propto: '∝',
  ll: '≪',
  gg: '≫',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  angle: '∠',
  perp: '⊥',
  parallel: '∥',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  circ: '°',
  degree: '°',
  ',': ' ',
  ';': ' ',
  quad: '  ',
};

const ROMAN_FUNCS = new Set([
  'ln', 'log', 'lg', 'sin', 'cos', 'tan', 'exp', 'max', 'min', 'lim',
  'sinc', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'abs', 'det', 'tr',
]);

function readGroup(src: string, start: number): { content: string; next: number } {
  if (start >= src.length) return { content: '', next: start };
  if (src[start] === '{') {
    let depth = 1;
    let i = start + 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    return { content: src.slice(start + 1, Math.max(start + 1, i - 1)), next: i };
  }
  if (src[start] === '\\') {
    let i = start + 1;
    while (i < src.length && /[a-zA-Z]/.test(src[i])) i++;
    if (i === start + 1 && i < src.length) i++;
    return { content: src.slice(start, i), next: i };
  }
  return { content: src[start], next: start + 1 };
}

/** 将纯数学 LaTeX 字符串解析为排版节点列表 */
export function parseLatexMath(src: string): MathNode[] {
  const nodes: MathNode[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === '{') {
      const grp = readGroup(src, i);
      nodes.push(...parseLatexMath(grp.content));
      i = grp.next;
      continue;
    }

    if (ch === '^' || ch === '_') {
      const grp = readGroup(src, i + 1);
      const scriptNodes = parseLatexMath(grp.content);
      const prev = nodes.pop() ?? { kind: 'text', value: '' };
      if (prev.kind === 'script') {
        if (ch === '^') prev.sup = scriptNodes;
        else prev.sub = scriptNodes;
        nodes.push(prev);
      } else {
        nodes.push({
          kind: 'script',
          base: prev,
          sup: ch === '^' ? scriptNodes : undefined,
          sub: ch === '_' ? scriptNodes : undefined,
        });
      }
      i = grp.next;
      continue;
    }

    if (ch === '\\') {
      let j = i + 1;
      while (j < src.length && /[a-zA-Z]/.test(src[j])) j++;
      if (j === i + 1 && j < src.length) j++;
      const cmd = src.slice(i + 1, j);
      i = j;

      if (cmd === 'frac') {
        const g1 = readGroup(src, i);
        const g2 = readGroup(src, g1.next);
        nodes.push({
          kind: 'frac',
          num: parseLatexMath(g1.content),
          den: parseLatexMath(g2.content),
        });
        i = g2.next;
      } else if (cmd === 'sqrt') {
        const g = readGroup(src, i);
        const inner = parseLatexMath(g.content);
        const isSingle = g.content.trim().length <= 1;
        nodes.push({ kind: 'text', value: isSingle ? '√' : '√(', roman: true, italic: false });
        nodes.push(...inner);
        if (!isSingle) {
          nodes.push({ kind: 'text', value: ')', roman: true, italic: false });
        }
        i = g.next;
      } else if (cmd === 'tilde' || cmd === 'bar' || cmd === 'hat' || cmd === 'vec') {
        const g = readGroup(src, i);
        const inner = parseLatexMath(g.content);
        const comb = cmd === 'tilde' ? '\u0303' : cmd === 'bar' ? '\u0304' : cmd === 'hat' ? '\u0302' : '\u20D7';
        if (inner.length === 1 && inner[0].kind === 'text') {
          nodes.push({ ...inner[0], value: inner[0].value + comb });
        } else {
          nodes.push(...inner);
        }
        i = g.next;
      } else if (cmd === '_') {
        nodes.push({ kind: 'text', value: '_', roman: true, italic: false });
      } else if (cmd === 'text' || cmd === 'mathrm') {
        const g = readGroup(src, i);
        nodes.push({ kind: 'text', value: g.content, roman: true, italic: false });
        i = g.next;
      } else if (ROMAN_FUNCS.has(cmd)) {
        nodes.push({ kind: 'text', value: cmd, roman: true, italic: false });
      } else if (cmd in LATEX_SYMBOLS) {
        const sym = LATEX_SYMBOLS[cmd];
        const isGreekLower = /^[α-ω]$/.test(sym);
        nodes.push({ kind: 'text', value: sym, italic: isGreekLower });
      } else {
        nodes.push({ kind: 'text', value: cmd, roman: true });
      }
      continue;
    }

    if (ch === '-') {
      nodes.push({ kind: 'text', value: '−', roman: true });
      i++;
      continue;
    }

    if (/[a-zA-Z]/.test(ch)) {
      nodes.push({ kind: 'text', value: ch, italic: true });
      i++;
      continue;
    }

    // 连续数字、小数点、空格、括号等归并成一个普通节点
    let j = i + 1;
    while (
      j < src.length &&
      !/[a-zA-Z\\^_{}-]/.test(src[j])
    ) {
      j++;
    }
    nodes.push({ kind: 'text', value: src.slice(i, j), roman: true, italic: false });
    i = j;
  }

  return nodes;
}

/** 支持混合文本中的行内公式，如 "距离 $r$ (cm)" 或 "功率 $P_0$ (dBm)" */
export function parseMixedLatex(input: string): MathNode[] {
  if (!input.includes('$')) {
    return [{ kind: 'text', value: input, roman: true, italic: false }];
  }
  const segments = input.split('$');
  const out: MathNode[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    if (i % 2 === 1) {
      out.push(...parseLatexMath(seg));
    } else {
      out.push({ kind: 'text', value: seg, roman: true, italic: false });
    }
  }
  return out;
}

const MATH_SERIF_FONT = "'Times New Roman', 'Cambria Math', 'STIX Two Math', Georgia, 'Microsoft YaHei UI', serif";
const UI_SANS_FONT = "'Microsoft YaHei UI', 'PingFang SC', 'Inter Variable', sans-serif";
const BASE_TICK_FONT = "'Times New Roman', 'Cambria Math', Georgia, serif";

let activeFontFamily: string | undefined;

export function sanitizeFontFamily(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 80) return undefined;
  if (/[\x00-\x1f\x7f<>"'&;\\{}]/.test(trimmed)) return undefined;
  return trimmed;
}

export function getActiveSansFont(): string {
  return activeFontFamily ? `'${activeFontFamily}', ${UI_SANS_FONT}` : UI_SANS_FONT;
}

export function getActiveSerifFont(): string {
  return activeFontFamily ? `'${activeFontFamily}', ${MATH_SERIF_FONT}` : MATH_SERIF_FONT;
}

export function getActiveTickFont(): string {
  return activeFontFamily ? `'${activeFontFamily}', ${BASE_TICK_FONT}` : BASE_TICK_FONT;
}

export function withPlotFont<T>(fontFamily: string | undefined, fn: () => T): T {
  const prev = activeFontFamily;
  activeFontFamily = sanitizeFontFamily(fontFamily);
  try {
    return fn();
  } finally {
    activeFontFamily = prev;
  }
}

function buildCanvasFont(
  fontSize: number,
  bold: boolean,
  italic: boolean,
  mathSerif: boolean
): string {
  const style = italic ? 'italic ' : '';
  const weight = bold ? '600 ' : '400 ';
  const family = mathSerif ? getActiveSerifFont() : getActiveSansFont();
  return `${style}${weight}${fontSize.toFixed(1)}px ${family}`;
}

function hasCjk(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}

/** 测量排版节点总宽度（Canvas2D） */
export function measureMathNodes(
  ctx: CanvasRenderingContext2D,
  nodes: MathNode[],
  fontSize: number,
  bold = false,
  mathMode = true
): number {
  let w = 0;
  for (const node of nodes) {
    if (node.kind === 'text') {
      const useSerif = mathMode && !hasCjk(node.value);
      ctx.font = buildCanvasFont(fontSize, bold, Boolean(node.italic), useSerif);
      w += ctx.measureText(node.value).width;
    } else if (node.kind === 'script') {
      const bw = measureMathNodes(ctx, [node.base], fontSize, bold, mathMode);
      const subSize = fontSize * 0.7;
      const supW = node.sup ? measureMathNodes(ctx, node.sup, subSize, bold, true) : 0;
      const subW = node.sub ? measureMathNodes(ctx, node.sub, subSize, bold, true) : 0;
      w += bw + Math.max(supW, subW) + 1;
    } else if (node.kind === 'frac') {
      const fSize = fontSize * 0.78;
      const nw = measureMathNodes(ctx, node.num, fSize, bold, true);
      const dw = measureMathNodes(ctx, node.den, fSize, bold, true);
      w += Math.max(nw, dw) + 8;
    }
  }
  return w;
}

/** 在 Canvas2D 上以数学基线绘制 LaTeX 节点（支持 left / center / right 对齐） */
export function drawMathNodesCanvas(
  ctx: CanvasRenderingContext2D,
  nodes: MathNode[],
  x: number,
  y: number,
  fontSize: number,
  color: string,
  options?: { align?: 'left' | 'center' | 'right'; bold?: boolean; mathMode?: boolean }
): number {
  const align = options?.align ?? 'left';
  const bold = options?.bold ?? false;
  const mathMode = options?.mathMode ?? true;

  const totalW = measureMathNodes(ctx, nodes, fontSize, bold, mathMode);
  let curX = align === 'center' ? x - totalW / 2 : align === 'right' ? x - totalW : x;

  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const drawList = (list: MathNode[], sx: number, sy: number, fs: number, isMath: boolean): number => {
    let cx = sx;
    for (const node of list) {
      if (node.kind === 'text') {
        const useSerif = isMath && !hasCjk(node.value);
        ctx.font = buildCanvasFont(fs, bold, Boolean(node.italic), useSerif);
        ctx.fillText(node.value, cx, sy);
        cx += ctx.measureText(node.value).width;
      } else if (node.kind === 'script') {
        cx = drawList([node.base], cx, sy, fs, isMath);
        const subSize = fs * 0.7;
        let maxEnd = cx;
        if (node.sup) {
          const endSup = drawList(node.sup, cx + 0.5, sy - fs * 0.4, subSize, true);
          maxEnd = Math.max(maxEnd, endSup);
        }
        if (node.sub) {
          const endSub = drawList(node.sub, cx + 0.5, sy + fs * 0.22, subSize, true);
          maxEnd = Math.max(maxEnd, endSub);
        }
        cx = maxEnd + 1;
      } else if (node.kind === 'frac') {
        const fSize = fs * 0.78;
        const nw = measureMathNodes(ctx, node.num, fSize, bold, true);
        const dw = measureMathNodes(ctx, node.den, fSize, bold, true);
        const fw = Math.max(nw, dw) + 6;
        const barY = sy - fs * 0.32;
        drawList(node.num, cx + (fw - nw) / 2, barY - fs * 0.16, fSize, true);
        ctx.lineWidth = Math.max(1, fs * 0.06);
        ctx.beginPath();
        ctx.moveTo(cx + 1, barY);
        ctx.lineTo(cx + fw - 1, barY);
        ctx.stroke();
        drawList(node.den, cx + (fw - dw) / 2, barY + fSize * 0.92, fSize, true);
        cx += fw + 2;
      }
    }
    return cx;
  };

  // 将传入的视觉垂直中心 y 换算为排版基线（约 +0.34 * fontSize）
  drawList(nodes, curX, y + fontSize * 0.34, fontSize, mathMode);
  ctx.restore();
  return totalW;
}

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 粗略估算字符宽度（供纯矢量 SVG 居中排版使用） */
function estimateSvgWidth(nodes: MathNode[], fontSize: number): number {
  let w = 0;
  for (const node of nodes) {
    if (node.kind === 'text') {
      for (const ch of node.value) {
        if (hasCjk(ch)) w += fontSize * 1.0;
        else if (ch === ' ') w += fontSize * 0.3;
        else if (/[.,:;!|iIl1]/.test(ch)) w += fontSize * 0.32;
        else if (/[WMmw]/.test(ch)) w += fontSize * 0.78;
        else w += fontSize * 0.54;
      }
    } else if (node.kind === 'script') {
      const bw = estimateSvgWidth([node.base], fontSize);
      const sw = Math.max(
        node.sup ? estimateSvgWidth(node.sup, fontSize * 0.7) : 0,
        node.sub ? estimateSvgWidth(node.sub, fontSize * 0.7) : 0
      );
      w += bw + sw + 1;
    } else if (node.kind === 'frac') {
      const nw = estimateSvgWidth(node.num, fontSize * 0.78);
      const dw = estimateSvgWidth(node.den, fontSize * 0.78);
      w += Math.max(nw, dw) + 8;
    }
  }
  return w;
}

/** 生成矢量 SVG `<text>` 片段，保留数学斜体与真实上下标 */
export function renderMathNodesSvg(
  nodes: MathNode[],
  x: number,
  y: number,
  fontSize: number,
  color: string,
  options?: { align?: 'left' | 'center' | 'right'; bold?: boolean; mathMode?: boolean; rotate?: number }
): string {
  const align = options?.align ?? 'left';
  const bold = options?.bold ?? false;
  const mathMode = options?.mathMode ?? true;
  const weight = bold ? '600' : '400';

  const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
  const transformAttr = options?.rotate ? ` transform="rotate(${options.rotate} ${x.toFixed(1)} ${y.toFixed(1)})"` : '';

  const buildTspans = (list: MathNode[], fs: number, isMath: boolean, dyOffset = 0): string => {
    let out = '';
    for (const node of list) {
      if (node.kind === 'text') {
        const useSerif = isMath && !hasCjk(node.value);
        const fam = (useSerif ? getActiveSerifFont() : getActiveSansFont()).replace(/"/g, "'");
        const styleAttr = node.italic ? ' font-style="italic"' : ' font-style="normal"';
        const dyAttr = dyOffset !== 0 ? ` dy="${dyOffset.toFixed(1)}"` : '';
        out += `<tspan font-family="${fam}" font-size="${fs.toFixed(1)}"${styleAttr}${dyAttr}>${escXml(node.value)}</tspan>`;
        dyOffset = 0;
      } else if (node.kind === 'script') {
        out += buildTspans([node.base], fs, isMath, dyOffset);
        dyOffset = 0;
        const subFs = fs * 0.7;
        if (node.sup) {
          const shift = -fs * 0.38;
          out += buildTspans(node.sup, subFs, true, shift);
          out += `<tspan font-size="${fs.toFixed(1)}" dy="${(-shift).toFixed(1)}">&#8203;</tspan>`;
        }
        if (node.sub) {
          const shift = fs * 0.24;
          out += buildTspans(node.sub, subFs, true, shift);
          out += `<tspan font-size="${fs.toFixed(1)}" dy="${(-shift).toFixed(1)}">&#8203;</tspan>`;
        }
      } else if (node.kind === 'frac') {
        out += buildTspans(node.num, fs * 0.85, true, dyOffset);
        out += `<tspan font-size="${fs.toFixed(1)}">/</tspan>`;
        out += buildTspans(node.den, fs * 0.85, true, 0);
        dyOffset = 0;
      }
    }
    return out;
  };

  const baselineY = y + fontSize * 0.34;
  return `<text x="${x.toFixed(1)}" y="${baselineY.toFixed(1)}" text-anchor="${anchor}" fill="${color}" font-weight="${weight}"${transformAttr}>${buildTspans(nodes, fontSize, mathMode)}</text>`;
}

export function estimateMathSvgWidth(nodes: MathNode[], fontSize: number): number {
  return estimateSvgWidth(nodes, fontSize);
}
