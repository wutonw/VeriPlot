/**
 * 零 eval / 零外部依赖的科研数学表达式解析与求值器
 * 支持：+ - * / ^ **、一元负号、隐式乘法 (2x, 2pi, 3sin(x))、括号
 * 常量：pi / p / π、e、tau
 * 函数：sin, cos, tan, asin, acos, atan, atan2, sinh, cosh, tanh,
 *      exp, ln, log, log10, lg, log2, sqrt, abs, pow, min, max, sign, sinc
 */

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

type AstNode =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: string; arg: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; fn: string; args: AstNode[] };

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  p: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sin: (a) => Math.sin(a),
  cos: (a) => Math.cos(a),
  tan: (a) => Math.tan(a),
  asin: (a) => Math.asin(a),
  acos: (a) => Math.acos(a),
  atan: (a) => Math.atan(a),
  atan2: (a, b) => Math.atan2(a, b),
  sinh: (a) => Math.sinh(a),
  cosh: (a) => Math.cosh(a),
  tanh: (a) => Math.tanh(a),
  exp: (a) => Math.exp(a),
  ln: (a) => Math.log(a),
  log: (a, b) => (b !== undefined ? Math.log(a) / Math.log(b) : Math.log(a)),
  log10: (a) => Math.log10(a),
  lg: (a) => Math.log10(a),
  log2: (a) => Math.log2(a),
  sqrt: (a) => Math.sqrt(a),
  abs: (a) => Math.abs(a),
  pow: (a, b) => Math.pow(a, b),
  hypot: (a, b) => Math.hypot(a, b),
  floor: (a) => Math.floor(a),
  ceil: (a) => Math.ceil(a),
  round: (a) => Math.round(a),
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  sign: (a) => Math.sign(a),
  sinc: (a) => (Math.abs(a) < 1e-12 ? 1 : Math.sin(a) / a),
};

function tokenize(raw: string): Token[] {
  const s = raw
    .trim()
    .replace(/π/g, 'pi')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',');

  const tokens: Token[] = [];
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // 数字（含小数和科学计数法 1e-3）
    if (/\d/.test(ch) || (ch === '.' && i + 1 < s.length && /\d/.test(s[i + 1]))) {
      let j = i;
      while (j < s.length && /[\d.]/.test(s[j])) j++;
      if (j < s.length && (s[j] === 'e' || s[j] === 'E')) {
        const next = s[j + 1];
        if (/\d/.test(next ?? '') || ((next === '+' || next === '-') && /\d/.test(s[j + 2] ?? ''))) {
          j++;
          if (s[j] === '+' || s[j] === '-') j++;
          while (j < s.length && /\d/.test(s[j])) j++;
        }
      }
      const val = Number(s.slice(i, j));
      if (!Number.isFinite(val)) throw new Error(`无效数字：${s.slice(i, j)}`);
      tokens.push({ type: 'num', value: val });
      i = j;
      continue;
    }

    // 标识符（函数名、变量名、常量）
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < s.length && /[a-zA-Z0-9_]/.test(s[j])) j++;
      tokens.push({ type: 'ident', value: s.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }

    if (ch === '*' && s[i + 1] === '*') {
      tokens.push({ type: 'op', value: '^' });
      i += 2;
      continue;
    }

    if ('+-*/^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }

    throw new Error(`无法识别的符号：${ch}`);
  }

  // 注入隐式乘法，如 2x -> 2 * x、2pi -> 2 * pi、(x+1)(x-1) -> (x+1)*(x-1)、2sin(x) -> 2 * sin(x)
  const out: Token[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const cur = tokens[k];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      const prevIsVal = prev.type === 'num' || prev.type === 'rparen' || (prev.type === 'ident' && !(prev.value in FUNCTIONS));
      const curStartsVal = cur.type === 'ident' || cur.type === 'lparen';
      if (prevIsVal && curStartsVal) {
        out.push({ type: 'op', value: '*' });
      }
    }
    out.push(cur);
  }
  return out;
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }
  private consume(): Token {
    return this.tokens[this.pos++];
  }

  parse(): AstNode {
    const node = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error('表达式末尾存在多余符号');
    }
    return node;
  }

  private parseAddSub(): AstNode {
    let left = this.parseMulDiv();
    while (true) {
      const t = this.peek();
      if (t?.type === 'op' && (t.value === '+' || t.value === '-')) {
        this.consume();
        const right = this.parseMulDiv();
        left = { kind: 'binary', op: t.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseMulDiv(): AstNode {
    let left = this.parseUnary();
    while (true) {
      const t = this.peek();
      if (t?.type === 'op' && (t.value === '*' || t.value === '/')) {
        this.consume();
        const right = this.parseUnary();
        left = { kind: 'binary', op: t.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(): AstNode {
    const t = this.peek();
    if (t?.type === 'op' && (t.value === '+' || t.value === '-')) {
      this.consume();
      return { kind: 'unary', op: t.value, arg: this.parseUnary() };
    }
    return this.parsePower();
  }

  private parsePower(): AstNode {
    const base = this.parsePrimary();
    const t = this.peek();
    if (t?.type === 'op' && t.value === '^') {
      this.consume();
      // 右结合：2^3^2 = 2^(3^2)，且允许 2^-x
      const exp = this.parseUnary();
      return { kind: 'binary', op: '^', left: base, right: exp };
    }
    return base;
  }

  private parsePrimary(): AstNode {
    const t = this.peek();
    if (!t) throw new Error('表达式不完整');

    if (t.type === 'num') {
      this.consume();
      return { kind: 'num', value: t.value };
    }

    if (t.type === 'ident') {
      this.consume();
      if (this.peek()?.type === 'lparen') {
        if (!(t.value in FUNCTIONS)) {
          throw new Error(`未知函数：${t.value}()`);
        }
        this.consume(); // '('
        const args: AstNode[] = [];
        if (this.peek()?.type !== 'rparen') {
          args.push(this.parseAddSub());
          while (this.peek()?.type === 'comma') {
            this.consume();
            args.push(this.parseAddSub());
          }
        }
        if (this.peek()?.type !== 'rparen') {
          throw new Error(`函数 ${t.value}() 缺少右括号`);
        }
        this.consume();
        const argc = args.length;
        const arityOk =
          t.value === 'log'
            ? argc === 1 || argc === 2
            : t.value === 'atan2' || t.value === 'pow' || t.value === 'hypot'
              ? argc === 2
              : t.value === 'min' || t.value === 'max'
                ? argc >= 1
                : argc === 1;
        if (!arityOk) {
          const expected =
            t.value === 'log'
              ? '1 或 2'
              : t.value === 'atan2' || t.value === 'pow' || t.value === 'hypot'
                ? '2'
                : t.value === 'min' || t.value === 'max'
                  ? '至少 1'
                  : '1';
          throw new Error(`函数 ${t.value}() 需要 ${expected} 个参数，当前为 ${argc} 个`);
        }
        return { kind: 'call', fn: t.value, args };
      }
      if (t.value in CONSTANTS) {
        return { kind: 'num', value: CONSTANTS[t.value] };
      }
      return { kind: 'var', name: t.value };
    }

    if (t.type === 'lparen') {
      this.consume();
      const inner = this.parseAddSub();
      if (this.peek()?.type !== 'rparen') throw new Error('括号未闭合');
      this.consume();
      return inner;
    }

    throw new Error('表达式语法错误');
  }
}

export type CompiledExpr = (vars: Record<string, number>) => number;

function compileAst(node: AstNode): CompiledExpr {
  switch (node.kind) {
    case 'num': {
      const v = node.value;
      return () => v;
    }
    case 'var': {
      const k = node.name;
      return (vars) => (k in vars ? vars[k] : NaN);
    }
    case 'unary': {
      const fn = compileAst(node.arg);
      return node.op === '-' ? (vars) => -fn(vars) : fn;
    }
    case 'binary': {
      const l = compileAst(node.left);
      const r = compileAst(node.right);
      switch (node.op) {
        case '+':
          return (vars) => l(vars) + r(vars);
        case '-':
          return (vars) => l(vars) - r(vars);
        case '*':
          return (vars) => l(vars) * r(vars);
        case '/':
          return (vars) => l(vars) / r(vars);
        case '^':
          return (vars) => Math.pow(l(vars), r(vars));
        default:
          return () => NaN;
      }
    }
    case 'call': {
      const target = FUNCTIONS[node.fn];
      const argFns = node.args.map(compileAst);
      return (vars) => target(...argFns.map((f) => f(vars)));
    }
  }
}

export function compileExpression(
  expr: string
): { fn: CompiledExpr | null; error: string | null } {
  const cleaned = expr.trim().replace(/^([yz]\s*=)/i, '').trim();
  if (!cleaned) return { fn: null, error: '请输入函数表达式' };
  try {
    const tokens = tokenize(cleaned);
    if (tokens.length === 0) return { fn: null, error: '请输入函数表达式' };
    const ast = new Parser(tokens).parse();
    return { fn: compileAst(ast), error: null };
  } catch (err) {
    return { fn: null, error: err instanceof Error ? err.message : '表达式语法错误' };
  }
}

/** 将带嵌套括号的 sqrt(...) 正确转为 \sqrt{...} */
function replaceBalancedSqrt(src: string): string {
  let out = src;
  let guard = 0;
  while (guard++ < 16) {
    const idx = out.search(/\bsqrt\(/i);
    if (idx < 0) break;
    const openPos = out.indexOf('(', idx);
    let depth = 1;
    let p = openPos + 1;
    while (p < out.length && depth > 0) {
      if (out[p] === '(') depth++;
      else if (out[p] === ')') depth--;
      p++;
    }
    if (depth !== 0) break;
    const inner = out.slice(openPos + 1, p - 1);
    out = out.slice(0, idx) + `\\sqrt{${inner}}` + out.slice(p);
  }
  return out;
}

/** 将常见仿真公式转为优雅的 LaTeX 字符串用于展示 */
export function expressionToLatex(expr: string, lhs = 'y'): string {
  const cleaned = expr.trim().replace(/^([yz]\s*=)/i, '').trim();
  if (!cleaned) return '';
  let tex = replaceBalancedSqrt(cleaned)
    .replace(/\*\*/g, '^')
    .replace(/\bpi\b/gi, '\\pi')
    .replace(/\bsin\(/gi, '\\sin(')
    .replace(/\bcos\(/gi, '\\cos(')
    .replace(/\btan\(/gi, '\\tan(')
    .replace(/\bexp\(/gi, '\\exp(')
    .replace(/\bln\(/gi, '\\ln(')
    .replace(/\blog10\(/gi, '\\log_{10}(')
    .replace(/\blg\(/gi, '\\lg(')
    .replace(/\*/g, ' \\cdot ');
  tex = tex.replace(/\^\(([^()]+)\)/g, '^{$1}');
  return lhs ? `${lhs} = ${tex}` : tex;
}
