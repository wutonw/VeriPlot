//! Lightweight LaTeX-to-SVG `<tspan>` renderer matching the frontend journal style.
//!
//! Supports inline `$...$` mixed prose, pure math mode, Greek letters, operators,
//! sub/superscripts with proper baseline restoration, `\tilde`/`\bar`/`\hat`,
//! `\sqrt{}`, `\frac{}{}`, `\mathrm{}`/`\text{}`, and `\begin{cases}...\end{cases}`.

use std::fmt::Write;

pub const SERIF_FONT: &str = "'Times New Roman', 'KaTeX_Main', 'Noto Serif CJK SC', 'Noto Sans SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Microsoft YaHei', serif";
pub const SANS_FONT: &str = "'Microsoft YaHei', 'Noto Sans SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Arial', 'Liberation Sans', 'DejaVu Sans', sans-serif";

/// Strict validator for user-supplied CSS `fontFamily` names to prevent SVG attribute injection.
pub fn is_valid_font_family(raw: &str) -> bool {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > 80 {
        return false;
    }
    trimmed.chars().all(|c| {
        !c.is_control()
            && !matches!(c, '<' | '>' | '"' | '\'' | '&' | ';' | '\\' | '{' | '}')
    })
}

pub fn sanitize_font_family(raw: &str) -> Option<String> {
    if is_valid_font_family(raw) {
        Some(raw.trim().to_string())
    } else {
        None
    }
}

pub fn esc_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Debug, Clone)]
enum MathNode {
    Text(String, bool /* italic */, bool /* is_math_font */),
    Accent(String /* base */, bool /* italic */, char /* spacing accent */, f64 /* dy_em */, f64 /* dx_back_em */),
    Sup(Vec<MathNode>),
    Sub(Vec<MathNode>),
}

fn precompose_accent(ch: char, cmd: &str) -> Option<char> {
    Some(match (cmd, ch) {
        ("tilde", 'a') => 'ã',
        ("tilde", 'e') => 'ẽ',
        ("tilde", 'i') => 'ĩ',
        ("tilde", 'n') => 'ñ',
        ("tilde", 'o') => 'õ',
        ("tilde", 'u') => 'ũ',
        ("tilde", 'y') => 'ỹ',
        ("tilde", 'A') => 'Ã',
        ("tilde", 'N') => 'Ñ',
        ("tilde", 'O') => 'Õ',
        ("bar", 'a') => 'ā',
        ("bar", 'e') => 'ē',
        ("bar", 'i') => 'ī',
        ("bar", 'o') => 'ō',
        ("bar", 'u') => 'ū',
        ("bar", 'A') => 'Ā',
        ("bar", 'E') => 'Ē',
        ("bar", 'I') => 'Ī',
        ("bar", 'O') => 'Ō',
        ("bar", 'U') => 'Ū',
        ("hat", 'a') => 'â',
        ("hat", 'c') => 'ĉ',
        ("hat", 'e') => 'ê',
        ("hat", 'g') => 'ĝ',
        ("hat", 'h') => 'ĥ',
        ("hat", 'i') => 'î',
        ("hat", 'j') => 'ĵ',
        ("hat", 'o') => 'ô',
        ("hat", 's') => 'ŝ',
        ("hat", 'u') => 'û',
        ("hat", 'w') => 'ŵ',
        ("hat", 'y') => 'ŷ',
        ("hat", 'z') => 'ẑ',
        ("hat", 'A') => 'Â',
        ("hat", 'E') => 'Ê',
        ("hat", 'I') => 'Î',
        ("hat", 'O') => 'Ô',
        ("hat", 'U') => 'Û',
        ("hat", 'Y') => 'Ŷ',
        _ => return None,
    })
}

fn latex_symbol(cmd: &str) -> Option<&'static str> {
    Some(match cmd {
        "alpha" => "α",
        "beta" => "β",
        "gamma" => "γ",
        "delta" => "δ",
        "epsilon" | "varepsilon" => "ε",
        "zeta" => "ζ",
        "eta" => "η",
        "theta" | "vartheta" => "θ",
        "iota" => "ι",
        "kappa" => "κ",
        "lambda" => "λ",
        "mu" => "μ",
        "nu" => "ν",
        "xi" => "ξ",
        "pi" | "varpi" => "π",
        "rho" | "varrho" => "ρ",
        "sigma" | "varsigma" => "σ",
        "tau" => "τ",
        "upsilon" => "υ",
        "phi" => "ϕ",
        "varphi" => "φ",
        "chi" => "χ",
        "psi" => "ψ",
        "omega" => "ω",
        "Gamma" => "Γ",
        "Delta" => "Δ",
        "Theta" => "Θ",
        "Lambda" => "Λ",
        "Xi" => "Ξ",
        "Pi" => "Π",
        "Sigma" => "Σ",
        "Phi" => "Φ",
        "Psi" => "Ψ",
        "Omega" => "Ω",
        "cdot" => "·",
        "times" => "×",
        "div" => "÷",
        "pm" => "±",
        "mp" => "∓",
        "leq" | "le" => "≤",
        "geq" | "ge" => "≥",
        "neq" | "ne" => "≠",
        "approx" => "≈",
        "equiv" => "≡",
        "infty" => "∞",
        "to" | "rightarrow" => "→",
        "leftarrow" => "←",
        "degree" | "circ" => "°",
        "partial" => "∂",
        "nabla" => "∇",
        "in" => "∈",
        "quad" | "qquad" => "  ",
        " " | ";" | "," | ":" => " ",
        "_" => "_",
        "%" => "%",
        "$" => "$",
        _ => return None,
    })
}

fn read_braced(chars: &[char], pos: &mut usize) -> String {
    while *pos < chars.len() && chars[*pos].is_whitespace() {
        *pos += 1;
    }
    if *pos >= chars.len() {
        return String::new();
    }
    if chars[*pos] != '{' {
        let ch = chars[*pos];
        *pos += 1;
        return ch.to_string();
    }
    *pos += 1;
    let start = *pos;
    let mut depth = 1usize;
    while *pos < chars.len() && depth > 0 {
        match chars[*pos] {
            '\\' => {
                *pos += 2;
                continue;
            }
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        *pos += 1;
    }
    let end = if depth == 0 { *pos - 1 } else { *pos };
    chars[start..end.min(chars.len())].iter().collect()
}

fn normalize_math_input(input: &str) -> String {
    let mut s = input.to_string();
    // Clean `\begin{cases} a \\ b \end{cases}` into readable inline form instead of `begincases`.
    if s.contains("\\begin{cases}") {
        s = s
            .replace("\\begin{cases}", "")
            .replace("\\end{cases}", "")
            .replace("\\\\", ",  ");
    }
    s
}

fn parse_math(input: &str) -> Vec<MathNode> {
    let clean = normalize_math_input(input);
    let chars: Vec<char> = clean.chars().collect();
    let mut pos = 0usize;
    let mut nodes = Vec::new();

    while pos < chars.len() {
        let ch = chars[pos];
        if ch == '\\' {
            pos += 1;
            if pos >= chars.len() {
                break;
            }
            if !chars[pos].is_ascii_alphabetic() {
                let sym = chars[pos].to_string();
                pos += 1;
                let text = latex_symbol(&sym).unwrap_or(&sym).to_string();
                nodes.push(MathNode::Text(text, false, true));
                continue;
            }
            let start = pos;
            while pos < chars.len() && chars[pos].is_ascii_alphabetic() {
                pos += 1;
            }
            let cmd: String = chars[start..pos].iter().collect();
            match cmd.as_str() {
                "mathrm" | "text" | "operatorname" => {
                    let inner = read_braced(&chars, &mut pos);
                    nodes.push(MathNode::Text(inner, false, true));
                }
                "tilde" | "bar" | "hat" => {
                    let inner = read_braced(&chars, &mut pos);
                    let (accent_ch, dy_em, dx_back_em) = match cmd.as_str() {
                        "tilde" => ('˜', -0.06, -0.44),
                        "bar" => ('¯', -0.08, -0.50),
                        _ => ('ˆ', -0.06, -0.44),
                    };
                    let trimmed = inner.trim();
                    if let Some(sym_cmd) = trimmed.strip_prefix('\\') {
                        let resolved = latex_symbol(sym_cmd).unwrap_or(trimmed);
                        let is_italic = matches!(
                            sym_cmd,
                            "alpha"
                                | "beta"
                                | "gamma"
                                | "delta"
                                | "epsilon"
                                | "varepsilon"
                                | "theta"
                                | "vartheta"
                                | "lambda"
                                | "mu"
                                | "nu"
                                | "phi"
                                | "varphi"
                                | "rho"
                                | "sigma"
                                | "tau"
                                | "omega"
                                | "psi"
                        );
                        nodes.push(MathNode::Accent(resolved.into(), is_italic, accent_ch, dy_em, dx_back_em));
                    } else if trimmed.chars().count() == 1 {
                        let ch = trimmed.chars().next().unwrap();
                        if let Some(pre) = precompose_accent(ch, &cmd) {
                            nodes.push(MathNode::Text(pre.to_string(), ch.is_ascii_alphabetic(), true));
                        } else {
                            nodes.push(MathNode::Accent(ch.to_string(), ch.is_ascii_alphabetic(), accent_ch, dy_em, dx_back_em));
                        }
                    } else {
                        let is_var = trimmed.chars().all(|c| c.is_ascii_alphabetic());
                        let mut out_s = String::new();
                        let mut all_precomposed = true;
                        for c in trimmed.chars() {
                            if let Some(pre) = precompose_accent(c, &cmd) {
                                out_s.push(pre);
                            } else {
                                all_precomposed = false;
                                break;
                            }
                        }
                        if all_precomposed {
                            nodes.push(MathNode::Text(out_s, is_var, true));
                        } else {
                            nodes.push(MathNode::Accent(trimmed.into(), is_var, accent_ch, dy_em, dx_back_em));
                        }
                    }
                }
                "sqrt" => {
                    let inner = read_braced(&chars, &mut pos);
                    nodes.push(MathNode::Text("√(".into(), false, true));
                    nodes.extend(parse_math(&inner));
                    nodes.push(MathNode::Text(")".into(), false, true));
                }
                "frac" => {
                    let num = read_braced(&chars, &mut pos);
                    let den = read_braced(&chars, &mut pos);
                    nodes.push(MathNode::Text("(".into(), false, true));
                    nodes.extend(parse_math(&num));
                    nodes.push(MathNode::Text(")/(".into(), false, true));
                    nodes.extend(parse_math(&den));
                    nodes.push(MathNode::Text(")".into(), false, true));
                }
                "ln" | "log" | "sin" | "cos" | "tan" | "exp" | "sinc" | "max" | "min" => {
                    nodes.push(MathNode::Text(cmd, false, true));
                }
                "left" | "right" => {}
                _ => {
                    if let Some(sym) = latex_symbol(&cmd) {
                        let is_italic = matches!(
                            cmd.as_str(),
                            "alpha"
                                | "beta"
                                | "gamma"
                                | "delta"
                                | "epsilon"
                                | "varepsilon"
                                | "theta"
                                | "vartheta"
                                | "lambda"
                                | "mu"
                                | "nu"
                                | "phi"
                                | "varphi"
                                | "rho"
                                | "sigma"
                                | "tau"
                                | "omega"
                                | "psi"
                        );
                        nodes.push(MathNode::Text(sym.into(), is_italic, true));
                    } else {
                        nodes.push(MathNode::Text(cmd, false, true));
                    }
                }
            }
            continue;
        }
        if ch == '^' {
            pos += 1;
            let inner = read_braced(&chars, &mut pos);
            nodes.push(MathNode::Sup(parse_math(&inner)));
            continue;
        }
        if ch == '_' {
            pos += 1;
            let inner = read_braced(&chars, &mut pos);
            nodes.push(MathNode::Sub(parse_math(&inner)));
            continue;
        }
        if ch == '{' || ch == '}' {
            pos += 1;
            continue;
        }
        if ch == '-' {
            pos += 1;
            nodes.push(MathNode::Text("−".into(), false, true));
            continue;
        }
        if ch.is_ascii_alphabetic() {
            let start = pos;
            while pos < chars.len() && chars[pos].is_ascii_alphabetic() {
                pos += 1;
            }
            let word: String = chars[start..pos].iter().collect();
            let italic = word.len() <= 2;
            nodes.push(MathNode::Text(word, italic, true));
            continue;
        }
        let start = pos;
        pos += 1;
        while pos < chars.len()
            && !chars[pos].is_ascii_alphabetic()
            && !matches!(chars[pos], '\\' | '^' | '_' | '{' | '}' | '-')
        {
            pos += 1;
        }
        let chunk: String = chars[start..pos].iter().collect();
        nodes.push(MathNode::Text(chunk, false, true));
    }
    nodes
}

/// Strictly validate CSS color strings to block SVG attribute injection / XSS.
pub fn is_valid_css_color(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    let low = s.to_ascii_lowercase();
    for prefix in ["rgb(", "rgba(", "hsl(", "hsla("] {
        if let Some(rest) = low.strip_prefix(prefix) {
            if let Some(inner) = rest.strip_suffix(')') {
                return !inner.trim().is_empty()
                    && inner.bytes().all(|b| {
                        b.is_ascii_digit()
                            || matches!(b, b' ' | b',' | b'.' | b'%' | b'/' | b'+' | b'-')
                    });
            }
            return false;
        }
    }
    (3..=24).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphabetic())
}

pub fn sanitize_color(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if is_valid_css_color(trimmed) {
        trimmed.to_string()
    } else {
        fallback.to_string()
    }
}

fn parse_mixed(input: &str) -> Vec<MathNode> {
    if !input.contains('$') && !input.contains("\\$") {
        return vec![MathNode::Text(input.to_string(), false, false)];
    }
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut nodes = Vec::new();
    let mut plain = String::new();
    let mut i = 0usize;

    while i < len {
        // Escaped dollar `\$` stays literal plain text.
        if chars[i] == '\\' && i + 1 < len && chars[i + 1] == '$' {
            plain.push('$');
            i += 2;
            continue;
        }
        // Pandoc-style inline math `$...$`:
        // - opening `$` must not be followed by whitespace
        // - closing unescaped `$` must not be preceded by whitespace and not followed by ASCII digit
        if chars[i] == '$' && i + 1 < len && !chars[i + 1].is_whitespace() {
            let mut j = i + 1;
            let mut found = None;
            while j < len {
                if chars[j] == '\\' && j + 1 < len && chars[j + 1] == '$' {
                    j += 2;
                    continue;
                }
                if chars[j] == '$' {
                    let prev_ok = !chars[j - 1].is_whitespace();
                    let next_ok = j + 1 >= len || !chars[j + 1].is_ascii_digit();
                    if prev_ok && next_ok {
                        found = Some(j);
                        break;
                    }
                }
                j += 1;
            }
            if let Some(close) = found {
                if !plain.is_empty() {
                    nodes.push(MathNode::Text(std::mem::take(&mut plain), false, false));
                }
                let inner: String = chars[i + 1..close].iter().collect();
                if !inner.is_empty() {
                    nodes.extend(parse_math(&inner));
                }
                i = close + 1;
                continue;
            }
        }
        plain.push(chars[i]);
        i += 1;
    }
    if !plain.is_empty() {
        nodes.push(MathNode::Text(plain, false, false));
    }
    nodes
}

fn node_width(node: &MathNode, font_size: f64) -> f64 {
    match node {
        MathNode::Text(t, italic, is_math) => {
            t.chars()
                .map(|c| {
                    if ('\u{0300}'..='\u{036f}').contains(&c) {
                        0.0
                    } else if !*is_math {
                        // Sans-serif (Microsoft YaHei) metrics used in legends & prose.
                        if matches!(c, ' ' | '.' | ',' | ':' | ';' | '!' | '|' | '\'' | 'i' | 'l' | 'I') {
                            font_size * 0.34
                        } else if matches!(c, '(' | ')' | '[' | ']' | '/' | '-' | '+' | '=' | '_') {
                            font_size * 0.48
                        } else if c.is_ascii_uppercase() {
                            font_size * 0.68
                        } else if c.is_ascii_lowercase() || c.is_ascii_digit() {
                            font_size * 0.58
                        } else if c.is_ascii() {
                            font_size * 0.56
                        } else if ('\u{4e00}'..='\u{9fff}').contains(&c)
                            || ('\u{3000}'..='\u{303f}').contains(&c)
                            || ('\u{ff00}'..='\u{ffef}').contains(&c)
                        {
                            font_size * 1.02
                        } else {
                            font_size * 0.64
                        }
                    } else if matches!(c, ' ' | '.' | ',' | ':' | ';' | '!' | '|' | '\'' | 'i' | 'l' | 'I') {
                        font_size * 0.30
                    } else if matches!(c, '(' | ')' | '[' | ']' | '/' | '-' | '+' | '=') {
                        font_size * 0.42
                    } else if c.is_ascii_digit() {
                        font_size * 0.48
                    } else if c.is_ascii() {
                        font_size * if *italic { 0.52 } else { 0.50 }
                    } else if ('\u{4e00}'..='\u{9fff}').contains(&c)
                        || ('\u{3000}'..='\u{303f}').contains(&c)
                        || ('\u{ff00}'..='\u{ffef}').contains(&c)
                    {
                        font_size * 1.0
                    } else {
                        font_size * 0.58
                    }
                })
                .sum()
        }
        MathNode::Accent(base, italic, _, _, _) => {
            node_width(&MathNode::Text(base.clone(), *italic, true), font_size)
        }
        MathNode::Sup(children) | MathNode::Sub(children) => {
            children.iter().map(|c| node_width(c, font_size * 0.72)).sum()
        }
    }
}

pub fn estimate_width(text: &str, font_size: f64, math_mode: bool) -> f64 {
    let nodes = if math_mode {
        parse_math(text)
    } else {
        parse_mixed(text)
    };
    nodes.iter().map(|n| node_width(n, font_size)).sum()
}

fn render_nodes_tspans(nodes: &[MathNode], font_size: f64, serif_font: &str, out: &mut String) {
    let mut pending_dy: f64 = 0.0;
    let mut pending_dx: f64 = 0.0;
    for node in nodes {
        match node {
            MathNode::Text(t, italic, is_math) => {
                let mut attrs = String::new();
                if pending_dx.abs() > 0.01 {
                    let _ = write!(attrs, " dx=\"{pending_dx:.2}\"");
                    pending_dx = 0.0;
                }
                if pending_dy.abs() > 0.01 {
                    let _ = write!(attrs, " dy=\"{pending_dy:.2}\"");
                    pending_dy = 0.0;
                }
                if *is_math {
                    let _ = write!(attrs, " font-family=\"{serif_font}\"");
                }
                if *italic {
                    attrs.push_str(" font-style=\"italic\"");
                }
                let _ = write!(out, "<tspan{attrs}>{}</tspan>", esc_xml(t));
            }
            MathNode::Accent(base, italic, accent_ch, dy_em, dx_back_em) => {
                let mut attrs = String::new();
                if pending_dx.abs() > 0.01 {
                    let _ = write!(attrs, " dx=\"{pending_dx:.2}\"");
                }
                if pending_dy.abs() > 0.01 {
                    let _ = write!(attrs, " dy=\"{pending_dy:.2}\"");
                }
                let _ = write!(attrs, " font-family=\"{serif_font}\"");
                if *italic {
                    attrs.push_str(" font-style=\"italic\"");
                }
                let _ = write!(out, "<tspan{attrs}>{}</tspan>", esc_xml(base));
                let dy = dy_em * font_size;
                let dx_back = dx_back_em * font_size;
                let _ = write!(
                    out,
                    "<tspan font-family=\"{serif_font}\" font-style=\"normal\" dx=\"{dx_back:.2}\" dy=\"{dy:.2}\">{accent_ch}</tspan>"
                );
                // Restore baseline and advance past the accent glyph width (~0.34em for small tilde/macron/hat).
                pending_dy = -dy;
                pending_dx = (-(dx_back_em) - 0.34).max(0.0) * font_size;
            }
            MathNode::Sup(children) => {
                let sub_fs = font_size * 0.72;
                let shift = -font_size * 0.36;
                let dx_attr = if pending_dx.abs() > 0.01 {
                    let s = format!(" dx=\"{pending_dx:.2}\"");
                    pending_dx = 0.0;
                    s
                } else {
                    String::new()
                };
                let _ = write!(
                    out,
                    "<tspan font-family=\"{serif_font}\" font-size=\"{sub_fs:.2}\"{dx_attr} dy=\"{:.2}\">",
                    pending_dy + shift
                );
                for c in children {
                    match c {
                        MathNode::Text(t, it, _) => {
                            if *it {
                                let _ = write!(out, "<tspan font-style=\"italic\">{}</tspan>", esc_xml(t));
                            } else {
                                out.push_str(&esc_xml(t));
                            }
                        }
                        _ => render_nodes_tspans(std::slice::from_ref(c), sub_fs, serif_font, out),
                    }
                }
                out.push_str("</tspan>");
                pending_dy = -shift;
            }
            MathNode::Sub(children) => {
                let sub_fs = font_size * 0.72;
                let shift = font_size * 0.22;
                let dx_attr = if pending_dx.abs() > 0.01 {
                    let s = format!(" dx=\"{pending_dx:.2}\"");
                    pending_dx = 0.0;
                    s
                } else {
                    String::new()
                };
                let _ = write!(
                    out,
                    "<tspan font-family=\"{serif_font}\" font-size=\"{sub_fs:.2}\"{dx_attr} dy=\"{:.2}\">",
                    pending_dy + shift
                );
                for c in children {
                    match c {
                        MathNode::Text(t, it, _) => {
                            if *it {
                                let _ = write!(out, "<tspan font-style=\"italic\">{}</tspan>", esc_xml(t));
                            } else {
                                out.push_str(&esc_xml(t));
                            }
                        }
                        _ => render_nodes_tspans(std::slice::from_ref(c), sub_fs, serif_font, out),
                    }
                }
                out.push_str("</tspan>");
                pending_dy = -shift;
            }
        }
    }
    if pending_dy.abs() > 0.01 || pending_dx.abs() > 0.01 {
        let _ = write!(out, "<tspan dx=\"{pending_dx:.2}\" dy=\"{pending_dy:.2}\"> </tspan>");
    }
}

pub struct TextOpts<'a> {
    pub align: &'a str,
    pub bold: bool,
    pub math_mode: bool,
    pub rotate: Option<f64>,
    pub font_family: &'a str,
    pub serif_font: &'a str,
}

impl<'a> Default for TextOpts<'a> {
    fn default() -> Self {
        Self {
            align: "left",
            bold: false,
            math_mode: false,
            rotate: None,
            font_family: SANS_FONT,
            serif_font: SERIF_FONT,
        }
    }
}

pub fn render_text_svg(
    text: &str,
    x: f64,
    y: f64,
    font_size: f64,
    fill: &str,
    opts: TextOpts<'_>,
) -> String {
    if text.is_empty() {
        return String::new();
    }
    let anchor = match opts.align {
        "center" | "middle" => "middle",
        "right" | "end" => "end",
        _ => "start",
    };
    let weight = if opts.bold { "700" } else { "400" };
    let nodes = if opts.math_mode {
        parse_math(text)
    } else {
        parse_mixed(text)
    };
    let mut inner = String::new();
    render_nodes_tspans(&nodes, font_size, opts.serif_font, &mut inner);
    let safe_fill = esc_xml(&sanitize_color(fill, "#141413"));
    let transform = opts
        .rotate
        .map(|deg| format!(" transform=\"rotate({deg:.1} {x:.2} {y:.2})\""))
        .unwrap_or_default();
    format!(
        "<text x=\"{x:.2}\" y=\"{y:.2}\" text-anchor=\"{anchor}\" fill=\"{safe_fill}\" font-family=\"{}\" font-size=\"{font_size:.2}\" font-weight=\"{weight}\"{transform}>{inner}</text>",
        opts.font_family
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cases_environment_does_not_leak_literal_command() {
        let out = render_text_svg(
            "\\begin{cases}x(t)=4.5+2\\cdot\\cos(t)\\\\y(t)=5+2\\cdot\\sin(t)\\end{cases}",
            0.0,
            0.0,
            14.0,
            "#000",
            TextOpts { math_mode: true, ..Default::default() },
        );
        assert!(!out.contains("begincases"), "out={out}");
        assert!(!out.contains("endcases"), "out={out}");
        assert!(out.contains("cos"), "out={out}");
    }

    #[test]
    fn tilde_greek_symbol_and_superscript() {
        let out = render_text_svg(
            "波数 $\\tilde{\\nu}$ (cm$^{-1}$)",
            0.0,
            0.0,
            18.0,
            "#111",
            TextOpts::default(),
        );
        assert!(out.contains(">ν</tspan>"), "expected standalone italic nu, got: {out}");
        assert!(out.contains("˜"), "expected spacing tilde accent, got: {out}");
        assert!(!out.contains("\\ñũ"), "unexpected raw escape, got: {out}");
        assert!(out.contains("−1"), "expected superscript minus-one, got: {out}");
    }

    #[test]
    fn dollar_prices_and_escaped_dollars_stay_plain_text() {
        let price = render_text_svg("Price $10 to $20 (a-b)", 0.0, 0.0, 14.0, "#111", TextOpts::default());
        assert!(!price.contains("font-style=\"italic\""), "price became italic: {price}");
        assert!(!price.contains('−'), "price hyphen replaced with minus: {price}");
        assert!(price.contains("Price $10 to $20 (a-b)"), "price altered: {price}");

        let esc = render_text_svg("Cost \\$5 (a-b)", 0.0, 0.0, 14.0, "#111", TextOpts::default());
        assert!(!esc.contains("font-style=\"italic\""), "escaped dollar became italic: {esc}");
        assert!(esc.contains("Cost $5 (a-b)"), "escaped dollar altered: {esc}");

        let math = render_text_svg("Current $I$ (mA), $-3$ dB, $f_c = 10$ kHz", 0.0, 0.0, 14.0, "#111", TextOpts::default());
        assert!(math.contains("font-style=\"italic\">I</tspan>"), "math I lost: {math}");
        assert!(math.contains(">−</tspan>") && math.contains(">3</tspan>"), "math -3 lost: {math}");
    }

    #[test]
    fn rejects_injected_svg_color_attributes() {
        assert!(is_valid_css_color("#1f77b4"));
        assert!(is_valid_css_color("#abc"));
        assert!(is_valid_css_color("rgb(31, 119, 180)"));
        assert!(is_valid_css_color("steelblue"));
        assert!(!is_valid_css_color("#1f77b4\" onclick=\"alert(1)"));
        assert!(!is_valid_css_color("url(javascript:alert(1))"));
        assert_eq!(sanitize_color("#1f77b4\" onclick=\"alert(1)", "#000000"), "#000000");
    }
}
