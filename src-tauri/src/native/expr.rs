//! Safe recursive-descent expression parser and evaluator for 1D formulas & parametric curves.

use std::f64::consts::{E, PI, TAU};

fn is_known_fn(lower: &str) -> bool {
    matches!(
        lower,
        "sin"
            | "cos"
            | "tan"
            | "asin"
            | "acos"
            | "atan"
            | "atan2"
            | "sinh"
            | "cosh"
            | "tanh"
            | "sqrt"
            | "abs"
            | "exp"
            | "ln"
            | "log"
            | "log10"
            | "lg"
            | "log2"
            | "floor"
            | "ceil"
            | "round"
            | "min"
            | "max"
            | "pow"
            | "hypot"
            | "sign"
            | "sinc"
    )
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Caret,
    LParen,
    RParen,
    Comma,
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() || ch == '.' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
                let save = i;
                i += 1;
                if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
                    i += 1;
                }
                let digits_start = i;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                if i == digits_start {
                    i = save;
                }
            }
            let raw: String = chars[start..i].iter().collect();
            let val = raw
                .parse::<f64>()
                .map_err(|_| format!("表达式中无效数字: {raw}"))?;
            tokens.push(Token::Number(val));
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' || ch == 'π' || ch == 'θ' {
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == 'π' || chars[i] == 'θ')
            {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            tokens.push(Token::Ident(ident));
            continue;
        }
        match ch {
            '+' => tokens.push(Token::Plus),
            '-' | '−' => tokens.push(Token::Minus),
            '*' | '×' | '·' => {
                if ch == '*' && i + 1 < chars.len() && chars[i + 1] == '*' {
                    tokens.push(Token::Caret);
                    i += 1;
                } else {
                    tokens.push(Token::Star);
                }
            }
            '/' | '÷' => tokens.push(Token::Slash),
            '^' => tokens.push(Token::Caret),
            '(' | '（' => tokens.push(Token::LParen),
            ')' | '）' => tokens.push(Token::RParen),
            ',' | '，' => tokens.push(Token::Comma),
            _ => return Err(format!("表达式含不支持的字符: '{ch}'")),
        }
        i += 1;
    }

    // 注入隐式乘法（与前端 expr.ts 保持一致）：2x -> 2*x、2pi -> 2*pi、3sin(x) -> 3*sin(x)、(x+1)(x-1) -> (x+1)*(x-1)
    let mut out = Vec::with_capacity(tokens.len());
    for cur in tokens {
        if let Some(prev) = out.last() {
            let prev_is_val = match prev {
                Token::Number(_) | Token::RParen => true,
                Token::Ident(name) => !is_known_fn(&name.to_ascii_lowercase()),
                _ => false,
            };
            let cur_starts_val = matches!(cur, Token::Ident(_) | Token::LParen);
            if prev_is_val && cur_starts_val {
                out.push(Token::Star);
            }
        }
        out.push(cur);
    }
    Ok(out)
}

#[derive(Debug, Clone)]
enum Expr {
    Num(f64),
    VarX,
    VarY,
    Neg(Box<Expr>),
    Bin(char, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}

impl Expr {
    fn eval(&self, x: f64, y: f64) -> f64 {
        match self {
            Expr::Num(v) => *v,
            Expr::VarX => x,
            Expr::VarY => y,
            Expr::Neg(a) => -a.eval(x, y),
            Expr::Bin('+', a, b) => a.eval(x, y) + b.eval(x, y),
            Expr::Bin('-', a, b) => a.eval(x, y) - b.eval(x, y),
            Expr::Bin('*', a, b) => a.eval(x, y) * b.eval(x, y),
            Expr::Bin('/', a, b) => a.eval(x, y) / b.eval(x, y),
            Expr::Bin('^', a, b) => a.eval(x, y).powf(b.eval(x, y)),
            Expr::Bin(_, _, _) => f64::NAN,
            Expr::Call(name, args) => {
                let a0 = args.first().map(|e| e.eval(x, y)).unwrap_or(f64::NAN);
                let a1 = args.get(1).map(|e| e.eval(x, y)).unwrap_or(f64::NAN);
                match name.as_str() {
                    "sin" => a0.sin(),
                    "cos" => a0.cos(),
                    "tan" => a0.tan(),
                    "asin" => a0.asin(),
                    "acos" => a0.acos(),
                    "atan" => a0.atan(),
                    "atan2" => a0.atan2(a1),
                    "sinh" => a0.sinh(),
                    "cosh" => a0.cosh(),
                    "tanh" => a0.tanh(),
                    "sqrt" => a0.sqrt(),
                    "abs" => a0.abs(),
                    "exp" => a0.exp(),
                    "ln" => a0.ln(),
                    "log" => {
                        if args.len() == 2 {
                            a0.ln() / a1.ln()
                        } else {
                            a0.ln()
                        }
                    }
                    "lg" | "log10" => a0.log10(),
                    "log2" => a0.log2(),
                    "floor" => a0.floor(),
                    "ceil" => a0.ceil(),
                    "round" => a0.round(),
                    "min" => args
                        .iter()
                        .map(|e| e.eval(x, y))
                        .fold(f64::INFINITY, f64::min),
                    "max" => args
                        .iter()
                        .map(|e| e.eval(x, y))
                        .fold(f64::NEG_INFINITY, f64::max),
                    "pow" => a0.powf(a1),
                    "hypot" => a0.hypot(a1),
                    "sign" => {
                        if a0 > 0.0 {
                            1.0
                        } else if a0 < 0.0 {
                            -1.0
                        } else {
                            0.0
                        }
                    }
                    "sinc" => {
                        if a0.abs() < 1e-12 {
                            1.0
                        } else {
                            a0.sin() / a0
                        }
                    }
                    _ => f64::NAN,
                }
            }
        }
    }
}

const MAX_EXPR_DEPTH: usize = 128;

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    allow_y: bool,
    depth: usize,
}

impl Parser {
    fn enter(&mut self) -> Result<(), String> {
        self.depth += 1;
        if self.depth > MAX_EXPR_DEPTH {
            return Err(format!("表达式嵌套层级过深（上限 {MAX_EXPR_DEPTH} 层）"));
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        let tok = self.tokens.get(self.pos).cloned();
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn parse_add_sub(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_mul_div()?;
        loop {
            match self.peek() {
                Some(Token::Plus) => {
                    self.next();
                    let right = self.parse_mul_div()?;
                    left = Expr::Bin('+', Box::new(left), Box::new(right));
                }
                Some(Token::Minus) => {
                    self.next();
                    let right = self.parse_mul_div()?;
                    left = Expr::Bin('-', Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_mul_div(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(Token::Star) => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = Expr::Bin('*', Box::new(left), Box::new(right));
                }
                Some(Token::Slash) => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = Expr::Bin('/', Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        match self.peek() {
            Some(Token::Plus) => {
                self.enter()?;
                self.next();
                let res = self.parse_unary();
                self.leave();
                res
            }
            Some(Token::Minus) => {
                self.enter()?;
                self.next();
                let res = self.parse_unary().map(|e| Expr::Neg(Box::new(e)));
                self.leave();
                res
            }
            _ => self.parse_power(),
        }
    }

    fn parse_power(&mut self) -> Result<Expr, String> {
        let base = self.parse_primary()?;
        if matches!(self.peek(), Some(Token::Caret)) {
            self.next();
            let exp = self.parse_unary()?;
            return Ok(Expr::Bin('^', Box::new(base), Box::new(exp)));
        }
        Ok(base)
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        match self.next() {
            Some(Token::Number(v)) => Ok(Expr::Num(v)),
            Some(Token::Ident(name)) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.enter()?;
                    self.next();
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Token::RParen)) {
                        loop {
                            match self.parse_add_sub() {
                                Ok(arg) => args.push(arg),
                                Err(e) => {
                                    self.leave();
                                    return Err(e);
                                }
                            }
                            if matches!(self.peek(), Some(Token::Comma)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    self.leave();
                    if !matches!(self.next(), Some(Token::RParen)) {
                        return Err(format!("函数 {name} 缺少右括号 ')'"));
                    }
                    let lower = name.to_ascii_lowercase();
                    if !is_known_fn(&lower) {
                        return Err(format!("不支持的函数: {name}"));
                    }
                    let argc = args.len();
                    let arity_ok = match lower.as_str() {
                        "log" => matches!(argc, 1 | 2),
                        "atan2" | "pow" | "hypot" => argc == 2,
                        "min" | "max" => argc >= 1,
                        _ => argc == 1,
                    };
                    if !arity_ok {
                        let expected = match lower.as_str() {
                            "log" => "1 或 2",
                            "atan2" | "pow" | "hypot" => "2",
                            "min" | "max" => "至少 1",
                            _ => "1",
                        };
                        return Err(format!("函数 {name}() 需要 {expected} 个参数，当前为 {argc} 个"));
                    }
                    Ok(Expr::Call(lower, args))
                } else {
                    match name.to_ascii_lowercase().as_str() {
                        "x" => Ok(Expr::VarX),
                        "y" if self.allow_y => Ok(Expr::VarY),
                        "t" | "theta" | "θ" if !self.allow_y => Ok(Expr::VarX),
                        "pi" | "p" | "π" => Ok(Expr::Num(PI)),
                        "tau" => Ok(Expr::Num(TAU)),
                        "e" => Ok(Expr::Num(E)),
                        _ => Err(format!("未知变量或常量: {name}")),
                    }
                }
            }
            Some(Token::LParen) => {
                self.enter()?;
                let inner = self.parse_add_sub();
                self.leave();
                let inner = inner?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("表达式缺少右括号 ')'".into());
                }
                Ok(inner)
            }
            Some(tok) => Err(format!("表达式语法错误，遇到意外符号: {tok:?}")),
            None => Err("表达式意外结束".into()),
        }
    }
}

pub struct CompiledExpr(Expr);

impl CompiledExpr {
    pub fn compile(source: &str) -> Result<Self, String> {
        let trimmed = source.trim();
        if trimmed.is_empty() {
            return Err("表达式不能为空".into());
        }
        let tokens = tokenize(trimmed)?;
        let mut parser = Parser {
            tokens,
            pos: 0,
            allow_y: false,
            depth: 0,
        };
        let expr = parser.parse_add_sub()?;
        if parser.pos < parser.tokens.len() {
            return Err(format!("表达式存在多余内容: {:?}", &parser.tokens[parser.pos..]));
        }
        Ok(Self(expr))
    }

    pub fn eval(&self, x: f64) -> f64 {
        self.0.eval(x, 0.0)
    }
}

pub struct CompiledExpr2D(Expr);

impl CompiledExpr2D {
    pub fn compile(source: &str) -> Result<Self, String> {
        let trimmed = source.trim();
        if trimmed.is_empty() {
            return Err("表达式不能为空".into());
        }
        let tokens = tokenize(trimmed)?;
        let mut parser = Parser {
            tokens,
            pos: 0,
            allow_y: true,
            depth: 0,
        };
        let expr = parser.parse_add_sub()?;
        if parser.pos < parser.tokens.len() {
            return Err(format!("表达式存在多余内容: {:?}", &parser.tokens[parser.pos..]));
        }
        Ok(Self(expr))
    }

    pub fn eval(&self, x: f64, y: f64) -> f64 {
        self.0.eval(x, y)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_common_scientific_expressions() {
        let e = CompiledExpr::compile("-10*log10((1-(x/10000)^2)^2 + (1.414*x/10000)^2)").unwrap();
        let val = e.eval(10000.0);
        assert!((val - (-3.008)).abs() < 0.01, "val={val}");
        let p = CompiledExpr::compile("4.5 + 2*cos(t)").unwrap();
        assert!((p.eval(0.0) - 6.5).abs() < 1e-12);
    }

    #[test]
    fn evaluates_2d_surface_expressions() {
        let dipole = CompiledExpr2D::compile(
            "1/sqrt((x-1.5)^2 + y^2 + 0.35) - 1/sqrt((x+1.5)^2 + y^2 + 0.35)",
        )
        .unwrap();
        assert!((dipole.eval(0.0, 0.0)).abs() < 1e-12);
        assert!(dipole.eval(1.5, 0.0) > 1.0);
        assert!(dipole.eval(-1.5, 0.0) < -1.0);

        let wave = CompiledExpr2D::compile("sin(x)*cos(y)").unwrap();
        assert!((wave.eval(PI / 2.0, 0.0) - 1.0).abs() < 1e-12);
        assert!((wave.eval(0.0, PI / 2.0)).abs() < 1e-12);

        let h = CompiledExpr2D::compile("sinc(hypot(x, y))").unwrap();
        assert!((h.eval(0.0, 0.0) - 1.0).abs() < 1e-12);
    }

    #[test]
    fn matches_frontend_log_base_implicit_mul_constants_and_fullwidth() {
        let log10_2 = CompiledExpr2D::compile("log(x, 10)").unwrap().eval(2.0, 0.0);
        assert!((log10_2 - 2.0_f64.log10()).abs() < 1e-12, "got {log10_2}");
        assert!((CompiledExpr::compile("log(100, 10)").unwrap().eval(0.0) - 2.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("log(e)").unwrap().eval(0.0) - 1.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("lg(1000)").unwrap().eval(0.0) - 3.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("log（x，10）").unwrap().eval(100.0) - 2.0).abs() < 1e-12);

        assert!((CompiledExpr::compile("2x").unwrap().eval(3.5) - 7.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("2pi").unwrap().eval(0.0) - TAU).abs() < 1e-12);
        assert!((CompiledExpr::compile("2p").unwrap().eval(0.0) - TAU).abs() < 1e-12);
        assert!((CompiledExpr::compile("tau").unwrap().eval(0.0) - TAU).abs() < 1e-12);
        assert!((CompiledExpr::compile("3sin(x)").unwrap().eval(PI / 2.0) - 3.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("(x+1)(x-1)").unwrap().eval(4.0) - 15.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("min(5, 2, 9, 3)").unwrap().eval(0.0) - 2.0).abs() < 1e-12);
        assert!((CompiledExpr::compile("max(5, 2, 9, 3)").unwrap().eval(0.0) - 9.0).abs() < 1e-12);

        assert!(CompiledExpr::compile("log(1, 2, 3)").is_err());
        assert!(CompiledExpr::compile("sin(1, 2)").is_err());
        assert!(CompiledExpr::compile("pow(2)").is_err());
        assert!(CompiledExpr::compile("min()").is_err());
    }

    #[test]
    fn rejects_excessively_nested_expression_without_stack_overflow() {
        let deep = format!("{}x{}", "(".repeat(3000), ")".repeat(3000));
        let err = CompiledExpr::compile(&deep).err().unwrap_or_default();
        assert!(err.contains("嵌套"), "expected depth error, got: {err}");
        let deep_unary = format!("{}x", "-".repeat(500));
        assert!(CompiledExpr::compile(&deep_unary).is_err());
    }
}
