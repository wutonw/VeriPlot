//! Publication-grade pure-Rust 2D SVG renderer matching `exporter.ts` + `plotLayout.ts`.

use super::expr::CompiledExpr;
use super::latex::{esc_xml, estimate_width, render_text_svg, sanitize_color, TextOpts};
use super::{resolve_palette, resolve_palette_name, PrintLayout};
use crate::math::{compute_fit, parse_series_with_constants, FitRequest};
use serde_json::{json, Value};
use std::f64::consts::{E, PI, TAU};
use std::fmt::Write;

const MARKERS: &[&str] = &["circle", "square", "triangle", "diamond", "cross"];
const GRAY_DASHES: &[&str] = &["solid", "dashed", "dotted"];

#[derive(Clone, Copy)]
struct ThemeColors {
    bg: &'static str,
    plot_bg: &'static str,
    grid: &'static str,
    axis: &'static str,
    zero_axis: &'static str,
    text_primary: &'static str,
    text_secondary: &'static str,
    badge_bg: &'static str,
    badge_border: &'static str,
}

fn resolve_colors(style: &str, ui_theme: &str) -> ThemeColors {
    match style {
        "paper" | "nature" | "ieee" | "acs" => ThemeColors {
            bg: "#ffffff",
            plot_bg: "#ffffff",
            grid: if style == "ieee" { "#d8d8da" } else { "#dbdbda" },
            axis: if style == "acs" { "#141413" } else { "#1e1e1c" },
            zero_axis: "#1e1e1c",
            text_primary: "#141413",
            text_secondary: "#2c2c29",
            badge_bg: "#ffffff",
            badge_border: "#cdcdcc",
        },
        "report" => ThemeColors {
            bg: "#ffffff",
            plot_bg: "#eaeaf2",
            grid: "#ffffff",
            axis: "#34343a",
            zero_axis: "#242428",
            text_primary: "#1a1a1d",
            text_secondary: "#3e3e46",
            badge_bg: "#ffffff",
            badge_border: "#dcdce0",
        },
        _ if ui_theme == "dark" => ThemeColors {
            bg: "#1a1a19",
            plot_bg: "#151515",
            grid: "#2f2f2e",
            axis: "#8d8d8a",
            zero_axis: "#bcbcb8",
            text_primary: "#ecece9",
            text_secondary: "#c4c4bd",
            badge_bg: "#1a1a19",
            badge_border: "#3b3b3a",
        },
        _ => ThemeColors {
            bg: "#fcfcfb",
            plot_bg: "#ffffff",
            grid: "#dddddc",
            axis: "#242422",
            zero_axis: "#1a1a18",
            text_primary: "#1a1a18",
            text_secondary: "#3d3d39",
            badge_bg: "#ffffff",
            badge_border: "#d3d3d2",
        },
    }
}

#[derive(Clone, Copy)]
struct Rect {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    right: f64,
    bottom: f64,
}

#[derive(Clone, Copy)]
struct Fonts {
    scale: f64,
    title: f64,
    axis_label: f64,
    tick: f64,
    formula: f64,
    legend: f64,
    point_label: f64,
}

fn compute_fonts(width: f64, height: f64, user_scale: f64) -> Fonts {
    let aspect_boost = if width / height.max(1.0) > 2.0 { 0.92 } else { 1.0 };
    let base = (width / 980.0).min(height / 660.0).clamp(0.76, 1.18) * aspect_boost;
    let s = base * if user_scale.is_finite() && user_scale > 0.0 { user_scale } else { 1.0 };
    Fonts {
        scale: s,
        title: (27.0 * s).round(),
        axis_label: (21.0 * s).round(),
        tick: (15.5 * s).round(),
        formula: (15.5 * s).round(),
        legend: (15.0 * s).round(),
        point_label: (13.0 * s).round(),
    }
}

fn parse_number_list(val: &Value) -> Result<Vec<f64>, String> {
    if val.is_null() {
        return Ok(Vec::new());
    }
    if let Some(s) = val.as_str() {
        if s.trim().is_empty() {
            return Ok(Vec::new());
        }
        return parse_series_with_constants(s);
    }
    if let Some(n) = val.as_f64() {
        return if n.is_finite() {
            Ok(vec![n])
        } else {
            Err("数值必须是有限数".into())
        };
    }
    if let Some(arr) = val.as_array() {
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            let n = item.as_f64().filter(|x| x.is_finite()).ok_or("数组元素必须是有限数字")?;
            out.push(n);
        }
        return Ok(out);
    }
    Err("无效的数值序列字段".into())
}

fn parse_range(val: &Value) -> Option<(f64, f64)> {
    if val.is_null() {
        return None;
    }
    let nums = parse_number_list(val).ok()?;
    if nums.len() == 2 && nums[0].is_finite() && nums[1].is_finite() && nums[0] < nums[1] {
        Some((nums[0], nums[1]))
    } else {
        None
    }
}

fn parse_log_base(val: &Value) -> f64 {
    if let Some(n) = val.as_f64() {
        if n > 0.0 && (n - 1.0).abs() > 1e-6 {
            return n;
        }
    }
    if let Some(s) = val.as_str() {
        let t = s.trim().to_ascii_lowercase();
        if t == "e" {
            return E;
        }
        if let Ok(n) = t.parse::<f64>() {
            if n > 0.0 && (n - 1.0).abs() > 1e-6 {
                return n;
            }
        }
    }
    10.0
}

fn fmt_tick(v: f64, step: f64, high_offset: bool) -> String {
    if v.abs() < step.abs() * 1e-6 && v.abs() < 1e-9 {
        return "0".into();
    }
    let abs = v.abs();
    if !high_offset && (abs >= 1e5 || (abs > 0.0 && abs < 1e-3)) {
        let prec = if step > 0.0 && step.is_finite() {
            ((abs / step).log10().ceil() as isize).clamp(2, 5) as usize
        } else {
            2
        };
        return format!("{v:.prec$e}");
    }
    let decimals = if step > 0.0 && step.is_finite() {
        let d = (-step.log10()).ceil() as isize;
        d.clamp(0, 15) as usize
    } else {
        4
    };
    let s = format!("{v:.*}", decimals);
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        s
    }
}

fn to_superscript_i32(n: i32) -> String {
    n.to_string()
        .chars()
        .map(|c| match c {
            '-' => '⁻',
            '0' => '⁰',
            '1' => '¹',
            '2' => '²',
            '3' => '³',
            '4' => '⁴',
            '5' => '⁵',
            '6' => '⁶',
            '7' => '⁷',
            '8' => '⁸',
            '9' => '⁹',
            _ => c,
        })
        .collect()
}

fn fmt_origin(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    let abs = v.abs();
    if abs >= 1e7 || abs < 1e-4 {
        let s = format!("{v:.12e}");
        if let Some((m, e)) = s.split_once('e') {
            let mt = m.trim_end_matches('0').trim_end_matches('.');
            format!("{mt}e{e}")
        } else {
            s
        }
    } else {
        format!("{v:.12}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

struct AxisTicks {
    ticks: Vec<Tick>,
    step: f64,
    suffix: String,
    transform: Option<Value>,
}

fn linear_axis(min: f64, max: f64, target: usize) -> AxisTicks {
    let span = max - min;
    let magnitude = min.abs().max(max.abs());
    if !span.is_finite() || span <= 0.0 || magnitude < span * 100.0 {
        let (ticks, step) = linear_ticks(min, max, target);
        return AxisTicks {
            ticks,
            step,
            suffix: String::new(),
            transform: None,
        };
    }

    let raw_pow = span.log10().floor() as i32;
    let display_pow = if (0..=2).contains(&raw_pow) { 0 } else { raw_pow };
    let unit = 10.0_f64.powi(display_pow);
    let origin_step = 10.0_f64.powi(raw_pow + 1);
    let origin_raw = (min / origin_step).round() * origin_step;
    let origin = fmt_origin(origin_raw).parse::<f64>().unwrap_or(origin_raw);

    let (local_ticks, local_step) = linear_ticks((min - origin) / unit, (max - origin) / unit, target);
    let mut ticks: Vec<Tick> = Vec::with_capacity(local_ticks.len());
    for lt in local_ticks {
        let val = origin + lt.value * unit;
        if val < min - span * 1e-6 || val > max + span * 1e-6 {
            continue;
        }
        let label = if lt.value.abs() < 1e-10 {
            "0".into()
        } else {
            lt.label
        };
        if ticks.last().is_some_and(|prev| prev.label == label || (prev.value - val).abs() <= span * 1e-12) {
            continue;
        }
        ticks.push(Tick { value: val, label });
    }
    if ticks.len() < 2 {
        let (fallback, step) = linear_ticks(min, max, target);
        return AxisTicks {
            ticks: fallback,
            step,
            suffix: String::new(),
            transform: None,
        };
    }
    let factor = if display_pow == 0 {
        String::new()
    } else {
        format!(" ×10{}", to_superscript_i32(display_pow))
    };
    let sign = if origin < 0.0 { " − " } else { " + " };
    let suffix = format!("  [tick{factor}{sign}{}]", fmt_origin(origin.abs()));
    let transform = Some(json!({
        "origin": origin,
        "scale": unit,
        "power": display_pow,
        "suffix": suffix.trim(),
    }));
    AxisTicks {
        ticks,
        step: local_step * unit,
        suffix,
        transform,
    }
}

fn nice_step(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return 1.0;
    }
    let pow = 10.0_f64.powf(raw.log10().floor());
    let frac = raw / pow;
    let nice = if frac <= 1.0 {
        1.0
    } else if frac <= 2.0 {
        2.0
    } else if frac <= 2.5 {
        2.5
    } else if frac <= 5.0 {
        5.0
    } else {
        10.0
    };
    nice * pow
}

#[derive(Clone)]
struct Tick {
    value: f64,
    label: String,
}

fn linear_ticks(min: f64, max: f64, target: usize) -> (Vec<Tick>, f64) {
    let span = max - min;
    if !span.is_finite() || span <= 0.0 {
        return (vec![Tick { value: min, label: fmt_tick(min, 1.0, false) }], 1.0);
    }
    let step = nice_step(span / target.max(2) as f64);
    let high_offset = min.abs().max(max.abs()) > 1e4 * span;
    let first = (min / step).ceil() * step;
    let mut out = Vec::new();
    let mut cur = first;
    for _ in 0..32 {
        if cur > max + step * 1e-6 {
            break;
        }
        if cur >= min - step * 1e-6 {
            out.push(Tick {
                value: cur,
                label: fmt_tick(cur, step, high_offset),
            });
        }
        cur += step;
    }
    (out, step)
}

fn minor_linear_ticks(step: f64, min: f64, max: f64) -> Vec<f64> {
    if !step.is_finite() || step <= 0.0 {
        return Vec::new();
    }
    let sub = step / 5.0;
    let start = (min / sub).ceil() * sub;
    let mut out = Vec::new();
    let mut cur = start;
    let mut guard = 0usize;
    while cur <= max + sub * 1e-6 && guard < 200 {
        let ratio = (cur / step).round();
        if (cur - ratio * step).abs() > sub * 0.1 {
            out.push(cur);
        }
        cur += sub;
        guard += 1;
    }
    out
}

fn log_ticks(min: f64, max: f64, base: f64) -> Vec<Tick> {
    let lo = min.max(1e-300).log(base).floor() as i32;
    let hi = max.max(1e-300).log(base).ceil() as i32;
    let stride = (((hi - lo).max(1)) as f64 / 8.0).ceil() as i32;
    let mut out = Vec::new();
    let base_lbl = if (base - 10.0).abs() < 1e-6 {
        "10".to_string()
    } else if (base - E).abs() < 1e-6 {
        "e".to_string()
    } else if (base - base.round()).abs() < 1e-6 {
        format!("{}", base.round() as i64)
    } else {
        format!("{base:.2}")
    };
    let mut k = lo;
    while k <= hi && out.len() < 24 {
        let val = base.powi(k);
        if val >= min * 0.999 && val <= max * 1.001 {
            let label = if (base - 10.0).abs() < 1e-6 && k >= -2 && k <= 3 {
                match k {
                    -2 => "0.01".into(),
                    -1 => "0.1".into(),
                    0 => "1".into(),
                    1 => "10".into(),
                    2 => "100".into(),
                    _ => "1000".into(),
                }
            } else {
                format!("${base_lbl}^{{{k}}}$")
            };
            out.push(Tick { value: val, label });
        }
        k += stride.max(1);
    }
    out
}

fn map_x(val: f64, rect: Rect, x_min: f64, x_max: f64, is_log: bool, invert: bool) -> f64 {
    let t = if is_log {
        let l0 = x_min.max(1e-300).ln();
        let l1 = x_max.max(1e-300).ln();
        let lv = val.max(1e-300).ln();
        if (l1 - l0).abs() < 1e-18 { 0.5 } else { (lv - l0) / (l1 - l0) }
    } else {
        let span = x_max - x_min;
        if span.abs() < 1e-300 { 0.5 } else { (val - x_min) / span }
    };
    let frac = if invert { 1.0 - t } else { t };
    rect.left + frac * rect.width
}

fn map_y(val: f64, rect: Rect, y_min: f64, y_max: f64, is_log: bool, invert: bool) -> f64 {
    let t = if is_log {
        let l0 = y_min.max(1e-300).ln();
        let l1 = y_max.max(1e-300).ln();
        let lv = val.max(1e-300).ln();
        if (l1 - l0).abs() < 1e-18 { 0.5 } else { (lv - l0) / (l1 - l0) }
    } else {
        let span = y_max - y_min;
        if span.abs() < 1e-300 { 0.5 } else { (val - y_min) / span }
    };
    let frac = if invert { 1.0 - t } else { t };
    rect.bottom - frac * rect.height
}

fn marker_svg(
    shape: &str,
    cx: f64,
    cy: f64,
    r: f64,
    fill: &str,
    stroke: &str,
    stroke_w: f64,
) -> String {
    match shape {
        "square" => {
            let s = r * 1.72;
            format!(
                "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{s:.2}\" height=\"{s:.2}\" fill=\"{fill}\" stroke=\"{stroke}\" stroke-width=\"{stroke_w:.2}\"/>",
                cx - s / 2.0,
                cy - s / 2.0
            )
        }
        "triangle" => {
            let h = r * 1.25;
            format!(
                "<polygon points=\"{:.2},{:.2} {:.2},{:.2} {:.2},{:.2}\" fill=\"{fill}\" stroke=\"{stroke}\" stroke-width=\"{stroke_w:.2}\"/>",
                cx,
                cy - h,
                cx - h * 0.95,
                cy + h * 0.72,
                cx + h * 0.95,
                cy + h * 0.72
            )
        }
        "diamond" => {
            let d = r * 1.28;
            format!(
                "<polygon points=\"{cx:.2},{:.2} {:.2},{cy:.2} {cx:.2},{:.2} {:.2},{cy:.2}\" fill=\"{fill}\" stroke=\"{stroke}\" stroke-width=\"{stroke_w:.2}\"/>",
                cy - d,
                cx + d,
                cy + d,
                cx - d
            )
        }
        "cross" => {
            let d = r * 1.0;
            format!(
                "<g stroke=\"{fill}\" stroke-width=\"{:.2}\" stroke-linecap=\"round\"><line x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\"/><line x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\"/></g>",
                stroke_w.max(2.0),
                cx - d,
                cy - d,
                cx + d,
                cy + d,
                cx - d,
                cy + d,
                cx + d,
                cy - d
            )
        }
        _ => format!(
            "<circle cx=\"{cx:.2}\" cy=\"{cy:.2}\" r=\"{r:.2}\" fill=\"{fill}\" stroke=\"{stroke}\" stroke-width=\"{stroke_w:.2}\"/>"
        ),
    }
}

fn eval_centered_model(model: &Value, x: f64) -> Option<f64> {
    let center = model.get("xCenter")?.as_f64()?;
    let scale = model.get("xScale")?.as_f64()?;
    let offset = model.get("yOffset")?.as_f64()?;
    let coeffs = model.get("coefficientsAscending")?.as_array()?;
    let u = (x - center) / scale;
    let mut acc = 0.0;
    for c in coeffs.iter().rev() {
        acc = acc * u + c.as_f64()?;
    }
    Some(offset + acc)
}

fn line_dash_attr(style: &str) -> &'static str {
    match style {
        "dashed" => " stroke-dasharray=\"8,5\"",
        "dotted" => " stroke-dasharray=\"2.5,4\"",
        _ => "",
    }
}

fn polar_angle_label(idx: usize) -> &'static str {
    match idx {
        0 => "0",
        1 => "π/6",
        2 => "π/3",
        3 => "π/2",
        4 => "2π/3",
        5 => "5π/6",
        6 => "π",
        7 => "7π/6",
        8 => "4π/3",
        9 => "3π/2",
        10 => "5π/3",
        11 => "11π/6",
        _ => "",
    }
}

struct PreparedSeries {
    name: String,
    color: String,
    visible: bool,
    is_formula: bool,
    right_axis: bool,
    fit_type: String,
    line_style: String,
    line_width: f64,
    error_bar_width: f64,
    error_bar_custom: bool,
    marker_size: f64,
    marker_shape: String,
    show_formula: bool,
    x: Vec<f64>,
    y: Vec<f64>,
    err_y: Vec<f64>,
    fit_x: Vec<f64>,
    fit_y: Vec<f64>,
    residuals: Vec<f64>,
    formula_latex: String,
    r2: Option<f64>,
    invalid_log_points: usize,
    fit_error_code: Option<String>,
    report_json: Value,
}

fn prepare_series(
    raw: &Value,
    idx: usize,
    is_log_x: bool,
    is_log_y: bool,
    is_polar: bool,
    x_range_hint: Option<(f64, f64)>,
    palette: &[&str],
    grayscale_palette: bool,
) -> Result<PreparedSeries, String> {
    let is_param = raw.get("parametric").is_some_and(Value::is_object);
    let is_formula = is_param || raw.get("formula").and_then(Value::as_str).is_some();
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| {
            if is_formula {
                format!("仿真 {}", idx + 1)
            } else {
                format!("曲线 {}", idx + 1)
            }
        });
    let color = sanitize_color(
        raw.get("color")
            .and_then(Value::as_str)
            .unwrap_or(palette[idx % palette.len()]),
        palette[idx % palette.len()],
    );
    let visible = raw.get("visible").and_then(Value::as_bool).unwrap_or(true);
    let right_axis = !is_polar && raw.get("yAxis").and_then(Value::as_str) == Some("right");
    let fit_type = raw.get("fit").and_then(Value::as_str).unwrap_or("line").to_string();
    let line_style = raw
        .get("lineStyle")
        .and_then(Value::as_str)
        .unwrap_or(if grayscale_palette { GRAY_DASHES[idx % GRAY_DASHES.len()] } else { "solid" })
        .to_string();
    let line_width = raw.get("lineWidth").and_then(Value::as_f64).unwrap_or(2.2);
    let marker_shape = raw
        .get("markerShape")
        .and_then(Value::as_str)
        .unwrap_or(MARKERS[idx % MARKERS.len()])
        .to_string();
    let y_offset = raw.get("yOffset").and_then(Value::as_f64).unwrap_or(0.0);
    let show_formula = raw
        .get("showFormula")
        .and_then(Value::as_bool)
        .unwrap_or(fit_type != "spline");

    if is_formula {
        let samples = 360usize;
        let mut fit_x = Vec::with_capacity(samples);
        let mut fit_y = Vec::with_capacity(samples);
        let domain = raw.get("domain").and_then(Value::as_array);
        let d_min = domain.and_then(|d| d.first()).and_then(Value::as_f64);
        let d_max = domain.and_then(|d| d.get(1)).and_then(Value::as_f64);

        let (formula_plain, formula_latex) = if is_param {
            let p_obj = raw["parametric"].as_object().ok_or("parametric 必须是对象")?;
            let expr_x = p_obj.get("x").and_then(Value::as_str).unwrap_or("");
            let expr_y = p_obj.get("y").and_then(Value::as_str).unwrap_or("");
            let cx = CompiledExpr::compile(expr_x)?;
            let cy = CompiledExpr::compile(expr_y)?;
            let t0 = d_min.unwrap_or(0.0);
            let t1 = d_max.unwrap_or(TAU);
            if !t0.is_finite() || !t1.is_finite() || t0 >= t1 {
                return Err("参数 t 范围无效：起点必须小于终点".into());
            }
            for i in 0..samples {
                let t = t0 + (t1 - t0) * i as f64 / (samples - 1) as f64;
                let xv = cx.eval(t);
                let yv = cy.eval(t);
                fit_x.push(if xv.is_finite() { xv } else { f64::NAN });
                fit_y.push(if yv.is_finite() { yv + y_offset } else { f64::NAN });
            }
            let plain = format!("x(t) = {expr_x}, y(t) = {expr_y}");
            let tex = format!("\\begin{{cases}}x(t) &= {expr_x}\\\\y(t) &= {expr_y}\\end{{cases}}");
            (plain, tex)
        } else {
            let expr_y = raw.get("formula").and_then(Value::as_str).unwrap_or("");
            let cy = CompiledExpr::compile(expr_y)?;
            let x0 = d_min
                .or_else(|| x_range_hint.map(|r| r.0))
                .unwrap_or(if is_polar { 0.0 } else if is_log_x { 0.1 } else { -10.0 });
            let x1 = d_max
                .or_else(|| x_range_hint.map(|r| r.1))
                .unwrap_or(if is_polar { TAU } else if is_log_x { 100.0 } else { 10.0 });
            if !x0.is_finite() || !x1.is_finite() || x0 >= x1 {
                return Err("函数定义域无效：起点必须小于终点".into());
            }
            let sx0 = if is_log_x && x0 <= 0.0 { 1e-4 } else { x0 };
            for i in 0..samples {
                let xv = if is_log_x && sx0 > 0.0 && x1 > sx0 {
                    10.0_f64.powf(sx0.log10() + (x1.log10() - sx0.log10()) * i as f64 / (samples - 1) as f64)
                } else {
                    sx0 + (x1 - sx0) * i as f64 / (samples - 1) as f64
                };
                let yv = cy.eval(xv);
                fit_x.push(xv);
                fit_y.push(if yv.is_finite() { yv + y_offset } else { f64::NAN });
            }
            let lhs = if is_polar { "ρ" } else { "y" };
            let plain = format!("{lhs} = {expr_y}");
            let tex = format!("{lhs} = {expr_y}").replace('*', " \\cdot ");
            (plain, tex)
        };

        let marker_size = raw.get("markerSize").and_then(Value::as_f64).unwrap_or(0.0);
        let report_json = json!({
            "name": name,
            "kind": "formula",
            "yAxis": if right_axis { "right" } else { "left" },
            "points": 0,
            "sourceRows": 0,
            "validRows": 0,
            "missingRows": 0,
            "invalidRows": 0,
            "rawPoints": 0,
            "renderedPoints": 0,
            "analysisPoints": 0,
            "analysisSource": "raw",
            "excludedCount": 0,
            "fitType": fit_type,
            "fitErrorCode": null,
            "method": null,
            "weighted": false,
            "dof": null,
            "parameters": null,
            "evaluation": null,
            "formulaPlain": formula_plain,
            "formulaLatex": formula_latex,
            "r2": null,
            "rmse": null,
            "paramsSummary": null,
            "warning": null,
        });

        return Ok(PreparedSeries {
            name,
            color,
            visible,
            is_formula: true,
            right_axis,
            fit_type,
            line_style,
            line_width,
            error_bar_width: 1.4,
            error_bar_custom: false,
            marker_size,
            marker_shape,
            show_formula,
            x: Vec::new(),
            y: Vec::new(),
            err_y: Vec::new(),
            fit_x,
            fit_y,
            residuals: Vec::new(),
            formula_latex,
            r2: None,
            invalid_log_points: 0,
            fit_error_code: None,
            report_json,
        });
    }

    let x = parse_number_list(raw.get("x").unwrap_or(&Value::Null))?;
    let y_raw = parse_number_list(raw.get("y").unwrap_or(&Value::Null))?;
    if x.len() != y_raw.len() || x.is_empty() {
        return Err(format!("曲线 '{name}' 坐标为空或 X/Y 长度不一致"));
    }
    let err_y = if let Some(ev) = raw.get("errY") {
        let parsed = parse_number_list(ev)?;
        if let Some(bad) = parsed.iter().copied().find(|&e| !e.is_finite() || e < 0.0) {
            return Err(format!("曲线 '{name}' 误差值必须为非负有限数，收到 {bad}"));
        }
        if parsed.len() == 1 {
            vec![parsed[0]; x.len()]
        } else if parsed.len() == x.len() {
            parsed
        } else if parsed.is_empty() {
            Vec::new()
        } else {
            return Err(format!("曲线 '{name}' 误差棒数量与数据点数不匹配"));
        }
    } else {
        Vec::new()
    };

    let y_plot: Vec<f64> = if y_offset != 0.0 {
        y_raw.iter().map(|v| v + y_offset).collect()
    } else {
        y_raw.clone()
    };

    let marker_size = raw
        .get("markerSize")
        .and_then(Value::as_f64)
        .unwrap_or_else(|| {
            if fit_type != "scatter" && x.len() > 150 {
                0.0
            } else {
                5.0
            }
        });

    let c_log_y = !right_axis && is_log_y;
    let mut invalid_log_points = 0usize;
    if is_log_x || c_log_y {
        for i in 0..x.len() {
            if (is_log_x && x[i] <= 0.0) || (c_log_y && y_plot[i] <= 0.0) {
                invalid_log_points += 1;
            }
        }
    }

    let raw_points = raw
        .get("_rawPoints")
        .and_then(Value::as_u64)
        .unwrap_or(x.len() as u64) as usize;
    let source_rows = raw
        .get("_sourceRows")
        .and_then(Value::as_u64)
        .unwrap_or(raw_points as u64) as usize;
    let valid_rows = raw
        .get("_validRows")
        .and_then(Value::as_u64)
        .unwrap_or(raw_points as u64) as usize;
    let missing_rows = raw.get("_missingRows").and_then(Value::as_u64).unwrap_or(0) as usize;
    let invalid_rows = raw.get("_invalidRows").and_then(Value::as_u64).unwrap_or(0) as usize;
    let analysis_source = raw
        .get("_analysisSource")
        .and_then(Value::as_str)
        .unwrap_or("raw")
        .to_string();

    let mut warnings = Vec::new();
    if invalid_log_points > 0 {
        warnings.push(format!("对数坐标轴包含 {invalid_log_points} 个非正数点，已自动跳过绘制"));
    }

    let mut fit_x = Vec::new();
    let mut fit_y = Vec::new();
    let mut residuals = Vec::new();
    let mut formula_plain = String::new();
    let mut formula_latex = String::new();
    let mut params_summary = String::new();
    let mut r2 = None;
    let mut rmse = None;
    let mut fit_error_code: Option<String> = None;
    let mut method: Value = Value::Null;
    let mut dof: Value = Value::Null;
    let mut parameters: Value = Value::Null;
    let mut evaluation: Value = Value::Null;
    let mut chi2_val: Value = Value::Null;
    let mut reduced_chi2_val: Value = Value::Null;
    let want_weighted = raw.get("weighted").and_then(Value::as_bool).unwrap_or(false);
    let mut is_weighted = false;
    let mut analysis_points = x.len();
    let mut relative_x_span: Option<f64> = None;
    let mut precision_risk = false;

    let needs_fit = !matches!(fit_type.as_str(), "line" | "step" | "scatter");
    if needs_fit {
        let has_full = raw.get("_analysisX").is_some_and(Value::is_array)
            && raw.get("_analysisY").is_some_and(Value::is_array);
        let (ax, ay) = if has_full {
            (
                parse_number_list(&raw["_analysisX"])?,
                parse_number_list(&raw["_analysisY"])?,
            )
        } else {
            (x.clone(), y_raw.clone())
        };
        analysis_points = ax.len();

        let (x_min_a, x_max_a) = ax
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &v| (a.min(v), b.max(v)));
        if x_max_a > x_min_a {
            let max_abs = x_min_a.abs().max(x_max_a.abs());
            if max_abs > 0.0 {
                let rel = (x_max_a - x_min_a) / max_abs;
                relative_x_span = Some(rel);
                if rel < 1e-9 {
                    precision_risk = true;
                    warnings.push("横坐标相对跨度极小，斜率对浮点舍入误差敏感".into());
                }
            }
        }

        let degree = raw
            .get("degree")
            .and_then(Value::as_u64)
            .map(|d| d.clamp(1, 8) as usize)
            .unwrap_or(2);
        let ext_l = raw
            .get("extendLeft")
            .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
            .unwrap_or(0.0);
        let ext_r = raw
            .get("extendRight")
            .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
            .unwrap_or(0.0);

        let sigma_opt: Option<Vec<f64>> = if want_weighted {
            if !matches!(fit_type.as_str(), "linear" | "poly") {
                fit_error_code = Some("INVALID_WEIGHTS".into());
                warnings.push("加权最小二乘 (weighted: true) 目前仅支持 linear 与 poly 拟合".into());
                None
            } else {
                let ae = if has_full && raw.get("_analysisErrY").is_some_and(Value::is_array) {
                    parse_number_list(&raw["_analysisErrY"])?
                } else {
                    err_y.clone()
                };
                if ae.len() != ax.len() || ae.is_empty() || ae.iter().any(|&e| !e.is_finite() || e <= 0.0) {
                    fit_error_code = Some("INVALID_WEIGHTS".into());
                    warnings.push("启用 weighted: true 必须提供全部为正的误差列 (errCol 或 errY)".into());
                    None
                } else {
                    is_weighted = true;
                    Some(ae)
                }
            }
        } else {
            None
        };

        let fit = if fit_error_code.is_some() {
            crate::math::FitResult {
                fit_x: Vec::new(),
                fit_y: Vec::new(),
                residuals: Vec::new(),
                formula_plain: String::new(),
                formula_latex: String::new(),
                r2: None,
                rmse: None,
                params_summary: String::new(),
                warning: None,
                metadata: Value::Null,
            }
        } else {
            compute_fit(FitRequest {
                x: ax.clone(),
                y: ay.clone(),
                sigma: sigma_opt,
                excluded_indices: Vec::new(),
                fit_type: fit_type.clone(),
                degree,
                extend_left: ext_l,
                extend_right: ext_r,
                log_x: is_log_x,
                polar: is_polar,
                samples: Some(240),
            })
        };

        if fit_error_code.is_none() && (fit.fit_x.is_empty() || fit.fit_y.iter().any(|v| !v.is_finite())) {
            let code = match fit_type.as_str() {
                "exp" | "log" | "power" => {
                    if ay.iter().any(|&v| v <= 0.0) || ax.iter().any(|&v| v <= 0.0) {
                        "INVALID_FIT_DOMAIN"
                    } else {
                        "SINGULAR_MATRIX"
                    }
                }
                _ => {
                    let need = if fit_type == "spline" {
                        4
                    } else if fit_type == "linear" {
                        2
                    } else {
                        degree + 1
                    };
                    if ax.len() < need {
                        "INSUFFICIENT_FIT_POINTS"
                    } else {
                        "SINGULAR_MATRIX"
                    }
                }
            };
            fit_error_code = Some(code.into());
            if let Some(w) = fit.warning {
                warnings.push(w);
            }
        } else {
            fit_x = fit.fit_x;
            fit_y = if y_offset != 0.0 {
                fit.fit_y.iter().map(|v| v + y_offset).collect()
            } else {
                fit.fit_y
            };
            formula_plain = fit.formula_plain;
            formula_latex = fit.formula_latex;
            params_summary = fit.params_summary;
            r2 = fit.r2;
            rmse = fit.rmse;
            if let Some(w) = fit.warning {
                warnings.push(w);
            }
            if let Some(meta) = fit.metadata.as_object() {
                method = meta.get("method").cloned().unwrap_or(Value::Null);
                dof = meta.get("dof").cloned().unwrap_or(Value::Null);
                parameters = meta.get("parameters").cloned().unwrap_or(Value::Null);
                evaluation = meta.get("evaluation").cloned().unwrap_or(Value::Null);
                chi2_val = meta.get("chi2").cloned().unwrap_or(Value::Null);
                reduced_chi2_val = meta.get("reducedChi2").cloned().unwrap_or(Value::Null);
            }
            if precision_risk && fit_type == "linear" {
                let slope_opt = parameters.get("slope").and_then(|v| v.get("value")).and_then(Value::as_f64);
                let x0_opt = evaluation.get("xCenter").and_then(Value::as_f64);
                let y0_opt = evaluation
                    .get("coefficientsAscending")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(Value::as_f64);
                let y_off = evaluation.get("yOffset").and_then(Value::as_f64).unwrap_or(0.0);
                if let (Some(k), Some(x0), Some(c0)) = (slope_opt, x0_opt, y0_opt) {
                    let y0 = c0 + y_off;
                    let fmt_sci = |v: f64| -> String {
                        if v.abs() >= 1e4 || (v != 0.0 && v.abs() < 1e-3) {
                            format!("{v:.3e}")
                        } else {
                            format!("{v:.4}").trim_end_matches('0').trim_end_matches('.').to_string()
                        }
                    };
                    let sign_y = if y0 < 0.0 { " - " } else { " + " };
                    formula_latex = format!(
                        "y = {}(x - x_0){sign_y}{},\\; x_0 \\approx {}",
                        fmt_sci(k),
                        fmt_sci(y0.abs()),
                        fmt_sci(x0)
                    );
                }
            }
            if has_full && fit_type != "spline" {
                let a_val = parameters.get("a").and_then(|v| v.get("value")).and_then(Value::as_f64).unwrap_or(0.0);
                let b_val = parameters.get("b").and_then(|v| v.get("value")).and_then(Value::as_f64).unwrap_or(0.0);
                residuals = x
                    .iter()
                    .zip(y_raw.iter())
                    .map(|(&xv, &yv)| match fit_type.as_str() {
                        "exp" => yv - a_val * (b_val * xv).exp(),
                        "power" => if xv > 0.0 { yv - a_val * xv.powf(b_val) } else { 0.0 },
                        "log" => if xv > 0.0 { yv - (a_val * xv.ln() + b_val) } else { 0.0 },
                        _ => eval_centered_model(&evaluation, xv).map(|p| yv - p).unwrap_or(0.0),
                    })
                    .collect();
            } else {
                residuals = fit.residuals;
            }
        }
    }

    let warning_val = if warnings.is_empty() {
        Value::Null
    } else {
        Value::String(warnings.join("；"))
    };

    let report_json = json!({
        "name": name,
        "kind": "data",
        "yAxis": if right_axis { "right" } else { "left" },
        "points": x.len(),
        "sourceRows": source_rows,
        "validRows": valid_rows,
        "missingRows": missing_rows,
        "invalidRows": invalid_rows,
        "rawPoints": raw_points,
        "renderedPoints": x.len(),
        "analysisPoints": analysis_points,
        "analysisSource": analysis_source,
        "excludedCount": 0,
        "fitType": fit_type,
        "fitErrorCode": fit_error_code,
        "precisionRisk": precision_risk,
        "relativeXSpan": relative_x_span,
        "method": method,
        "weighted": is_weighted,
        "chi2": chi2_val,
        "reducedChi2": reduced_chi2_val,
        "dof": dof,
        "parameters": parameters,
        "evaluation": evaluation,
        "formulaPlain": if formula_plain.is_empty() { Value::Null } else { Value::String(formula_plain) },
        "formulaLatex": if formula_latex.is_empty() { Value::Null } else { Value::String(formula_latex.clone()) },
        "r2": r2,
        "rmse": rmse,
        "paramsSummary": if params_summary.is_empty() { Value::Null } else { Value::String(params_summary) },
        "warning": warning_val,
    });

    let error_bar_custom = raw.get("errorBarWidth").and_then(Value::as_f64).is_some();
    let error_bar_width = raw
        .get("errorBarWidth")
        .and_then(Value::as_f64)
        .filter(|w| w.is_finite())
        .map(|w| w.clamp(0.4, 6.0))
        .unwrap_or(1.4);

    Ok(PreparedSeries {
        name,
        color,
        visible,
        is_formula: false,
        right_axis,
        fit_type,
        line_style,
        line_width,
        error_bar_width,
        error_bar_custom,
        marker_size,
        marker_shape,
        show_formula,
        x,
        y: y_plot,
        err_y,
        fit_x,
        fit_y,
        residuals,
        formula_latex,
        r2,
        invalid_log_points,
        fit_error_code,
        report_json,
    })
}

fn pad_range(min: f64, max: f64, is_log: bool, pad_top_extra: f64) -> (f64, f64) {
    if !min.is_finite() || !max.is_finite() || min > max {
        return if is_log { (0.1, 10.0) } else { (0.0, 10.0) };
    }
    if is_log {
        let lo = min.max(1e-300).ln();
        let hi = max.max(1e-300).ln();
        let span = (hi - lo).max(0.5);
        return ((lo - span * 0.1).exp(), (hi + span * (0.1 + pad_top_extra)).exp());
    }
    let span = if (max - min).abs() < 1e-18 * max.abs().max(1.0) {
        if max.abs() > 0.0 { max.abs() * 0.2 } else { 1.0 }
    } else {
        max - min
    };
    (min - span * 0.08, max + span * (0.08 + pad_top_extra))
}

pub fn render_plot2d(doc: &Value, layout: &PrintLayout) -> Result<(String, Value, bool, usize), String> {
    let p = doc.get("plot2d").and_then(Value::as_object).ok_or("缺少 plot2d 配置")?;
    let coord_mode = p.get("coordMode").and_then(Value::as_str).unwrap_or("cartesian");
    let is_polar = coord_mode == "polar";
    let is_log_x = matches!(coord_mode, "log-x" | "log-xy");
    let is_log_y = matches!(coord_mode, "log-y" | "log-xy");
    let polar_clip = p.get("polarNegative").and_then(Value::as_str) == Some("clip");
    let log_base = p.get("logBase").map(parse_log_base).unwrap_or(10.0);
    let inv_x = p.get("invertX").and_then(Value::as_bool).unwrap_or(false);
    let inv_y = p.get("invertY").and_then(Value::as_bool).unwrap_or(false);
    let inv_y2 = p.get("invertY2").and_then(Value::as_bool).unwrap_or(false);
    let show_residuals = !is_polar && p.get("showResiduals").and_then(Value::as_bool).unwrap_or(false);
    let bold_zero = p.get("boldZeroAxis").and_then(Value::as_bool).unwrap_or(false);
    let style = doc.get("style").and_then(Value::as_str).unwrap_or("paper");
    let show_grid = doc
        .get("showGrid")
        .and_then(Value::as_bool)
        .unwrap_or(!matches!(style, "nature" | "acs"));
    let box_frame = doc
        .get("boxFrame")
        .and_then(Value::as_bool)
        .unwrap_or(style != "nature");
    let show_legend = doc.get("showLegend").and_then(Value::as_bool).unwrap_or(true);
    let title = doc.get("title").and_then(Value::as_str).unwrap_or("");
    let ui_theme = doc.get("theme").and_then(Value::as_str).unwrap_or("light");
    let font_scale = doc.get("fontScale").and_then(Value::as_f64).unwrap_or(1.0);
    let legend_pos = p.get("legendPos").and_then(Value::as_str).unwrap_or("top-right");
    let x_label = p.get("xLabel").and_then(Value::as_str).unwrap_or("");
    let y_label = p.get("yLabel").and_then(Value::as_str).unwrap_or("");
    let y2_label = p.get("y2Label").and_then(Value::as_str).unwrap_or("Y2");
    let x_range_opt = p.get("xRange").and_then(parse_range);
    let y_range_opt = p.get("yRange").and_then(parse_range);
    let y2_range_opt = p.get("y2Range").and_then(parse_range);

    let palette = resolve_palette(doc);
    let grayscale_pal = resolve_palette_name(doc) == "grayscale";
    let series_arr = p.get("series").and_then(Value::as_array).ok_or("plot2d.series 必须是数组")?;
    let mut series = Vec::with_capacity(series_arr.len());
    for (idx, item) in series_arr.iter().enumerate() {
        series.push(prepare_series(
            item,
            idx,
            is_log_x,
            is_log_y,
            is_polar,
            x_range_opt,
            palette,
            grayscale_pal,
        )?);
    }

    let has_right = !is_polar && series.iter().any(|s| s.visible && s.right_axis);
    let colors = resolve_colors(style, ui_theme);
    let fonts = compute_fonts(layout.width, layout.height, font_scale);
    let s = fonts.scale;

    let pad_left = if is_polar { (52.0 * s).round() } else { (110.0 * s).round() };
    let pad_right = if is_polar {
        (52.0 * s).round()
    } else if has_right {
        (110.0 * s).round()
    } else {
        (36.0 * s).round()
    };
    let pad_top = if !title.trim().is_empty() { (70.0 * s).round() } else { (28.0 * s).round() };
    let pad_bottom = if is_polar { (48.0 * s).round() } else { (86.0 * s).round() };

    let (mut main, mut residual) = if show_residuals && layout.height > 360.0 {
        let avail_h = layout.height - pad_top - pad_bottom;
        let gap = (24.0 * s).round();
        let main_h = ((avail_h - gap) * 0.74).round().max(130.0);
        let res_h = (avail_h - gap - main_h).max(66.0);
        let main_w = (layout.width - pad_left - pad_right).max(100.0);
        let m = Rect {
            left: pad_left,
            top: pad_top,
            width: main_w,
            height: main_h,
            right: layout.width - pad_right,
            bottom: pad_top + main_h,
        };
        let rt = m.bottom + gap;
        let r = Rect {
            left: pad_left,
            top: rt,
            width: main_w,
            height: res_h,
            right: m.right,
            bottom: rt + res_h,
        };
        (m, Some(r))
    } else {
        let m = Rect {
            left: pad_left,
            top: pad_top,
            width: (layout.width - pad_left - pad_right).max(100.0),
            height: (layout.height - pad_top - pad_bottom).max(100.0),
            right: layout.width - pad_right,
            bottom: layout.height - pad_bottom,
        };
        (m, None)
    };

    // Compute auto viewport across visible series
    let mut x_min = f64::INFINITY;
    let mut x_max = f64::NEG_INFINITY;
    let mut y_min = f64::INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    let mut y2_min = f64::INFINITY;
    let mut y2_max = f64::NEG_INFINITY;
    let mut r_max = 0.0_f64;

    let mut invalid_log_points = 0usize;
    let mut analysis_ok = true;
    let mut error_code: Option<String> = None;

    for ser in &series {
        if !ser.visible {
            continue;
        }
        invalid_log_points += ser.invalid_log_points;
        if let Some(ref code) = ser.fit_error_code {
            analysis_ok = false;
            if error_code.is_none() {
                error_code = Some(code.clone());
            }
        }
        for i in 0..ser.x.len() {
            let xv = ser.x[i];
            let yv = ser.y[i];
            if !xv.is_finite() || !yv.is_finite() {
                continue;
            }
            if is_polar {
                let rv = if polar_clip { yv.max(0.0) } else { yv.abs() };
                r_max = r_max.max(rv);
                continue;
            }
            if is_log_x && xv <= 0.0 {
                continue;
            }
            if !ser.right_axis && is_log_y && yv <= 0.0 {
                continue;
            }
            x_min = x_min.min(xv);
            x_max = x_max.max(xv);
            let e = ser.err_y.get(i).copied().unwrap_or(0.0);
            if ser.right_axis {
                y2_min = y2_min.min(yv - e);
                y2_max = y2_max.max(yv + e);
            } else {
                let lo = if is_log_y && yv - e <= 0.0 { yv } else { yv - e };
                y_min = y_min.min(lo);
                y_max = y_max.max(yv + e);
            }
        }
        for i in 0..ser.fit_x.len() {
            let xv = ser.fit_x[i];
            let yv = ser.fit_y[i];
            if !xv.is_finite() || !yv.is_finite() {
                continue;
            }
            if is_polar {
                let rv = if polar_clip { yv.max(0.0) } else { yv.abs() };
                r_max = r_max.max(rv);
                continue;
            }
            if is_log_x && xv <= 0.0 {
                continue;
            }
            if !ser.right_axis && is_log_y && yv <= 0.0 {
                continue;
            }
            x_min = x_min.min(xv);
            x_max = x_max.max(xv);
            if ser.right_axis {
                y2_min = y2_min.min(yv);
                y2_max = y2_max.max(yv);
            } else {
                y_min = y_min.min(yv);
                y_max = y_max.max(yv);
            }
        }
    }

    let (x_min, x_max) = x_range_opt.unwrap_or_else(|| pad_range(x_min, x_max, is_log_x, 0.0));
    let (y_min, y_max) = y_range_opt.unwrap_or_else(|| pad_range(y_min, y_max, is_log_y, 0.08));
    let (y2_min, y2_max) = y2_range_opt.unwrap_or_else(|| pad_range(y2_min, y2_max, false, 0.08));
    if is_polar {
        if let Some((_, rm)) = y_range_opt {
            if rm > 0.0 {
                r_max = rm;
            }
        } else {
            r_max = if r_max > 0.0 { r_max * 1.15 } else { 1.0 };
        }
    }

    // 2D Legend & Formula planner (ported from src/engine/plotPlan.ts)
    #[derive(Clone, Copy)]
    struct PlanBox {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    }
    struct SamplePt {
        x: f64,
        y: f64,
        pad: f64,
        weight: f64,
    }
    struct FormulaRow<'a> {
        color: &'a str,
        text: String,
        indent: usize,
        brace: usize,
    }
    let hits_box = |b: PlanBox, pts: &[SamplePt]| -> f64 {
        if b.h <= 0.0 {
            return 0.0;
        }
        pts.iter()
            .filter(|pt| {
                pt.x + pt.pad >= b.x
                    && pt.x - pt.pad <= b.x + b.w
                    && pt.y + pt.pad >= b.y
                    && pt.y - pt.pad <= b.y + b.h
            })
            .map(|pt| pt.weight)
            .sum()
    };
    let boxes_overlap_fn = |a: PlanBox, b: PlanBox| -> bool {
        a.h > 0.0
            && b.h > 0.0
            && a.x < b.x + b.w + 6.0
            && b.x < a.x + a.w + 6.0
            && a.y < b.y + b.h + 6.0
            && b.y < a.y + a.h + 6.0
    };

    let vis_legend: Vec<&PreparedSeries> = series
        .iter()
        .filter(|sr| {
            show_legend
                && sr.visible
                && (if sr.is_formula { !sr.fit_x.is_empty() } else { !sr.x.is_empty() })
        })
        .collect();

    let mut formula_rows: Vec<FormulaRow<'_>> = Vec::new();
    for sr in &series {
        if !sr.visible || !sr.show_formula || sr.formula_latex.is_empty() {
            continue;
        }
        let raw_tex = sr.formula_latex.trim();
        let is_cases = raw_tex.starts_with("\\begin{cases}") && raw_tex.ends_with("\\end{cases}");
        let mut lines: Vec<String> = if is_cases {
            let inner = raw_tex
                .trim_start_matches("\\begin{cases}")
                .trim_end_matches("\\end{cases}");
            inner
                .split("\\\\")
                .map(|ln| ln.trim().replace("&=", "="))
                .filter(|ln| !ln.is_empty())
                .collect()
        } else {
            vec![raw_tex.to_string()]
        };
        if lines.is_empty() {
            continue;
        }
        if let Some(r) = sr.r2 {
            let r_str = if r < 1.0 && r > 0.99995 {
                format!("{r:.6}")
            } else {
                format!("{r:.4}")
            };
            if let Some(last) = lines.last_mut() {
                last.push_str(&format!(",\\;\\; R^{{2}} = {r_str}"));
            }
        }
        let n_lines = lines.len();
        for (i, line) in lines.into_iter().enumerate() {
            formula_rows.push(FormulaRow {
                color: sr.color.as_str(),
                text: line,
                indent: usize::from(is_cases),
                brace: if is_cases && i == 0 { n_lines } else { 0 },
            });
        }
    }

    let l_row_h = (fonts.legend * 1.62).round();
    let f_line_h = (fonts.formula * 1.65).round();
    let raw_lw = if vis_legend.is_empty() {
        0.0
    } else {
        vis_legend
            .iter()
            .map(|sr| estimate_width(&sr.name, fonts.legend, false))
            .fold(60.0_f64, f64::max)
            + 62.0 * s
    };
    let raw_fw = if formula_rows.is_empty() {
        0.0
    } else {
        formula_rows
            .iter()
            .map(|row| {
                estimate_width(&row.text, fonts.formula, true) + row.indent as f64 * fonts.formula
            })
            .fold(80.0_f64, f64::max)
            + 26.0 * s
    };
    let lh = if vis_legend.is_empty() {
        0.0
    } else {
        vis_legend.len() as f64 * l_row_h + 14.0 * s
    };
    let fh = if formula_rows.is_empty() {
        0.0
    } else {
        formula_rows.len() as f64 * f_line_h + 14.0 * s
    };

    // Sample plot obstacles (curves + annotation labels) in initial main rect
    let mut samples: Vec<SamplePt> = Vec::new();
    if lh > 0.0 || fh > 0.0 {
        let pol_cx = main.left + main.width / 2.0;
        let pol_cy = main.top + main.height / 2.0 + 4.0;
        let pol_rad = main.width.min(main.height) * 0.42;
        for ser in &series {
            if !ser.visible {
                continue;
            }
            let (cy0, cy1) = if ser.right_axis { (y2_min, y2_max) } else { (y_min, y_max) };
            let c_log_y = !ser.right_axis && is_log_y;
            let c_inv_y = if ser.right_axis { inv_y2 } else { inv_y };
            for (xs, ys) in [(&ser.x, &ser.y), (&ser.fit_x, &ser.fit_y)] {
                if xs.is_empty() || ys.is_empty() {
                    continue;
                }
                let step = (xs.len().min(ys.len()) + 255) / 256;
                let mut prev: Option<(f64, f64)> = None;
                let mut idx = 0usize;
                while idx < xs.len().min(ys.len()) {
                    let xv = xs[idx];
                    let yv = ys[idx];
                    idx += step.max(1);
                    if !xv.is_finite() || !yv.is_finite() {
                        prev = None;
                        continue;
                    }
                    let (px, py) = if is_polar {
                        let rr = if polar_clip { yv.max(0.0) } else { yv.abs() };
                        let r_px = rr / r_max.max(1e-12) * pol_rad;
                        let th = if polar_clip || yv >= 0.0 { xv } else { xv + PI };
                        (pol_cx + th.cos() * r_px, pol_cy - th.sin() * r_px)
                    } else {
                        if (is_log_x && xv <= 0.0) || (c_log_y && yv <= 0.0) {
                            prev = None;
                            continue;
                        }
                        (
                            map_x(xv, main, x_min, x_max, is_log_x, inv_x),
                            map_y(yv, main, cy0, cy1, c_log_y, c_inv_y),
                        )
                    };
                    if let Some((ox, oy)) = prev {
                        if ser.fit_type != "scatter" {
                            let seg_n = (((px - ox).hypot(py - oy) / 16.0).ceil() as usize).min(24);
                            for k in 1..seg_n {
                                let t = k as f64 / seg_n as f64;
                                samples.push(SamplePt {
                                    x: ox + (px - ox) * t,
                                    y: oy + (py - oy) * t,
                                    pad: 4.0,
                                    weight: 1.0,
                                });
                            }
                        }
                    }
                    samples.push(SamplePt { x: px, y: py, pad: 4.0, weight: 1.0 });
                    prev = Some((px, py));
                }
            }
        }
        if !is_polar {
            if let Some(anns) = p.get("annotations").and_then(Value::as_array) {
                for ann in anns {
                    let lbl = ann.get("label").and_then(Value::as_str).unwrap_or("");
                    if lbl.trim().is_empty() {
                        continue;
                    }
                    let ax = ann
                        .get("x")
                        .and_then(Value::as_f64)
                        .filter(|xv| !(is_log_x && *xv <= 0.0))
                        .map(|xv| map_x(xv, main, x_min, x_max, is_log_x, inv_x))
                        .unwrap_or(main.left + 20.0);
                    let use_r = has_right && ann.get("yAxis").and_then(Value::as_str) == Some("right");
                    let (cy0, cy1) = if use_r { (y2_min, y2_max) } else { (y_min, y_max) };
                    let c_log_y = !use_r && is_log_y;
                    let c_inv_y = if use_r { inv_y2 } else { inv_y };
                    let ay = ann
                        .get("y")
                        .and_then(Value::as_f64)
                        .filter(|yv| !(c_log_y && *yv <= 0.0))
                        .map(|yv| map_y(yv, main, cy0, cy1, c_log_y, c_inv_y))
                        .unwrap_or(main.top + 16.0);
                    samples.push(SamplePt {
                        x: ax,
                        y: ay,
                        pad: (12.0 + lbl.chars().count() as f64 * 6.0).min(120.0),
                        weight: 500.0,
                    });
                }
            }
        }
        samples.retain(|pt| pt.x >= main.left && pt.x <= main.right && pt.y >= main.top && pt.y <= main.bottom);
    }

    let box_pad = 12.0 * s;
    let corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
    let corner_box = |pos: &str, w: f64, h: f64| -> PlanBox {
        PlanBox {
            x: if pos.ends_with("left") { main.left + box_pad } else { main.right - w - box_pad },
            y: if pos.starts_with("bottom") { main.bottom - h - box_pad } else { main.top + box_pad },
            w,
            h,
        }
    };
    let opposite = if legend_pos.ends_with("right") { "top-left" } else { "top-right" };
    let mut l_order = vec![legend_pos];
    for c in corners {
        if !l_order.contains(&c) {
            l_order.push(c);
        }
    }
    let mut f_order = vec![opposite];
    for c in corners {
        if !f_order.contains(&c) {
            f_order.push(c);
        }
    }
    let l_opts: Vec<(PlanBox, f64)> = l_order
        .into_iter()
        .map(|pos| {
            let b = corner_box(pos, raw_lw, lh);
            (b, hits_box(b, &samples))
        })
        .collect();
    let f_opts: Vec<(PlanBox, f64)> = f_order
        .into_iter()
        .map(|pos| {
            let b = corner_box(pos, raw_fw, fh);
            (b, hits_box(b, &samples))
        })
        .collect();
    let mut l_box = l_opts[0].0;
    let mut f_box = f_opts[0].0;
    let mut best_cost = f64::INFINITY;
    for &(ab, ascore) in &l_opts {
        for &(bb, bscore) in &f_opts {
            let cost = ascore + bscore + if boxes_overlap_fn(ab, bb) { 1e6 } else { 0.0 };
            if cost < best_cost {
                best_cost = cost;
                l_box = ab;
                f_box = bb;
            }
        }
    }

    let rail = (if lh > 0.0 { raw_lw } else { 0.0 }).max(if fh > 0.0 { raw_fw } else { 0.0 }) + 26.0 * s;
    let outside = !is_polar
        && best_cost > 0.0
        && fh + lh + 12.0 * s <= main.height
        && main.width - rail >= 200.0_f64.max(main.width * 0.5);
    if outside {
        main.width -= rail;
        main.right -= rail;
        if let Some(ref mut res) = residual {
            res.width -= rail;
            res.right -= rail;
        }
        l_box = PlanBox {
            x: layout.width - rail + 10.0 * s,
            y: main.top,
            w: raw_lw,
            h: lh,
        };
        f_box = PlanBox {
            x: l_box.x,
            y: l_box.y + lh + if lh > 0.0 { 12.0 * s } else { 0.0 },
            w: raw_fw,
            h: fh,
        };
    } else {
        let max_lw = (main.width * 0.65).min(layout.width * 0.56);
        let max_fw = main.width * 0.62;
        if lh > 0.0 && l_box.w > max_lw {
            let right_aligned = l_box.x + l_box.w > main.left + main.width * 0.55;
            l_box.w = max_lw;
            if right_aligned {
                l_box.x = main.right - l_box.w - box_pad;
            }
        }
        if fh > 0.0 && f_box.w > max_fw {
            let right_aligned = f_box.x + f_box.w > main.left + main.width * 0.55;
            f_box.w = max_fw;
            if right_aligned {
                f_box.x = main.right - f_box.w - box_pad;
            }
        }
    }

    let axis_width = if outside { layout.width - rail } else { layout.width };
    let box_clipped = [l_box, f_box].iter().any(|b| {
        b.h > 0.0 && (b.x < 0.0 || b.x + b.w > layout.width || b.y < 0.0 || b.y + b.h > layout.height)
    });
    let legend_overlap = !outside && hits_box(l_box, &samples) > 0.0;
    let formula_overlap = !outside && hits_box(f_box, &samples) > 0.0;
    let boxes_overlap = boxes_overlap_fn(l_box, f_box);

    let (sans_font, serif_font) = super::resolve_doc_fonts(doc);
    let mut parts = Vec::<String>::with_capacity(256);
    parts.push(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\" font-family=\"{sans_font}\">",
        layout.width, layout.height, layout.width, layout.height
    ));
    parts.push(format!(
        "<defs><clipPath id=\"mainClip\"><rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\"/></clipPath>",
        main.left, main.top, main.width, main.height
    ));
    if let Some(r) = residual {
        parts.push(format!(
            "<clipPath id=\"resClip\"><rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\"/></clipPath>",
            r.left, r.top, r.width, r.height
        ));
    }
    parts.push("</defs>".into());
    parts.push(format!(
        "<rect x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" fill=\"{}\"/>",
        layout.width, layout.height, colors.bg
    ));

    if !title.trim().is_empty() {
        parts.push(render_text_svg(
            title,
            layout.width / 2.0,
            (main.top * 0.56).round(),
            fonts.title,
            colors.text_primary,
            TextOpts {
                align: "center",
                bold: true,
                font_family: &sans_font,
                serif_font: &serif_font,
                ..Default::default()
            },
        ));
    }

    let major_len = (6.5 * s).round();
    let minor_len = (3.5 * s).round();
    let mut axis_transform_map = serde_json::Map::new();
    let mut points_outside = 0usize;
    let mut x_full_label = x_label.to_string();
    let mut y_full_label = y_label.to_string();
    let mut y2_full_label = y2_label.to_string();
    let mut y2_label_x: Option<f64> = None;

    if is_polar {
        let cx = main.left + main.width / 2.0;
        let cy = main.top + main.height / 2.0 + 4.0;
        let radius = main.width.min(main.height) * 0.42;
        parts.push(format!(
            "<circle cx=\"{cx:.2}\" cy=\"{cy:.2}\" r=\"{radius:.2}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1.5\"/>",
            colors.plot_bg, colors.axis
        ));
        for ring in 1..=4 {
            let rr = radius * ring as f64 / 4.0;
            if ring < 4 && show_grid {
                parts.push(format!(
                    "<circle cx=\"{cx:.2}\" cy=\"{cy:.2}\" r=\"{rr:.2}\" fill=\"none\" stroke=\"{}\" stroke-dasharray=\"4,4\" stroke-width=\"1\"/>",
                    colors.grid
                ));
            }
            let lbl = fmt_tick(r_max * ring as f64 / 4.0, r_max / 4.0, false);
            parts.push(format!(
                "<text x=\"{:.2}\" y=\"{:.2}\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{:.1}\">{}</text>",
                cx + 4.0,
                cy - rr + fonts.tick * 0.95,
                colors.text_secondary,
                fonts.tick * 0.85,
                esc_xml(&lbl)
            ));
        }
        for i in 0..12 {
            let th = TAU * i as f64 / 12.0;
            let ex = cx + th.cos() * radius;
            let ey = cy - th.sin() * radius;
            if show_grid {
                parts.push(format!(
                    "<line x1=\"{cx:.2}\" y1=\"{cy:.2}\" x2=\"{ex:.2}\" y2=\"{ey:.2}\" stroke=\"{}\" stroke-dasharray=\"4,4\" stroke-width=\"1\"/>",
                    colors.grid
                ));
            }
            let lx = cx + th.cos() * (radius + 20.0 * s);
            let ly = cy - th.sin() * (radius + 20.0 * s) + fonts.tick * 0.34;
            parts.push(format!(
                "<text x=\"{lx:.2}\" y=\"{ly:.2}\" text-anchor=\"middle\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{:.1}\">{}</text>",
                colors.text_primary,
                fonts.tick,
                polar_angle_label(i)
            ));
        }

        // Polar curves (signed radius shifts angle by π by default!)
        let polar_xy = |theta: f64, r_val: f64| -> (f64, f64) {
            let signed_r = if polar_clip { r_val.max(0.0) } else { r_val };
            let rr = (signed_r / r_max) * radius;
            (cx + theta.cos() * rr, cy - theta.sin() * rr)
        };
        for ser in &series {
            if !ser.visible {
                continue;
            }
            let lw = ser.line_width * s.max(1.0);
            let dash = line_dash_attr(&ser.line_style);
            let (px_arr, py_arr) = if ser.fit_x.len() > 1 {
                (&ser.fit_x, &ser.fit_y)
            } else {
                (&ser.x, &ser.y)
            };
            if (ser.fit_x.len() > 1 || ser.fit_type == "line") && px_arr.len() > 1 {
                let mut d = String::new();
                let mut pen = false;
                for i in 0..px_arr.len() {
                    if !px_arr[i].is_finite() || !py_arr[i].is_finite() {
                        pen = false;
                        continue;
                    }
                    let (px, py) = polar_xy(px_arr[i], py_arr[i]);
                    let _ = write!(d, "{}{px:.2},{py:.2} ", if pen { 'L' } else { 'M' });
                    pen = true;
                }
                if !d.is_empty() {
                    parts.push(format!(
                        "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{lw:.2}\" stroke-linejoin=\"round\"{dash}/>",
                        d.trim(),
                        ser.color
                    ));
                }
            }
            let mr = if ser.is_formula { 0.0 } else { ser.marker_size * s.max(0.95) };
            if mr > 0.0 {
                for i in 0..ser.x.len() {
                    let (px, py) = polar_xy(ser.x[i], ser.y[i]);
                    parts.push(marker_svg(&ser.marker_shape, px, py, mr, &ser.color, colors.plot_bg, 1.3));
                }
            }
        }
    } else {
        parts.push(format!(
            "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{}\"/>",
            main.left, main.top, main.width, main.height, colors.plot_bg
        ));

        let x_axis = if is_log_x {
            AxisTicks {
                ticks: log_ticks(x_min, x_max, log_base),
                step: 0.0,
                suffix: String::new(),
                transform: None,
            }
        } else {
            linear_axis(x_min, x_max, 7)
        };
        let y_axis = if is_log_y {
            AxisTicks {
                ticks: log_ticks(y_min, y_max, log_base),
                step: 0.0,
                suffix: String::new(),
                transform: None,
            }
        } else {
            linear_axis(y_min, y_max, 6)
        };
        let y2_axis = if has_right {
            linear_axis(y2_min, y2_max, 6)
        } else {
            AxisTicks {
                ticks: Vec::new(),
                step: 1.0,
                suffix: String::new(),
                transform: None,
            }
        };
        if let Some(t) = x_axis.transform.clone() {
            axis_transform_map.insert("x".into(), t);
        }
        if let Some(t) = y_axis.transform.clone() {
            axis_transform_map.insert("y".into(), t);
        }
        if let Some(t) = y2_axis.transform.clone() {
            axis_transform_map.insert("y2".into(), t);
        }
        let x_ticks = x_axis.ticks;
        let x_step = x_axis.step;
        let y_ticks = y_axis.ticks;
        let y_step = y_axis.step;
        let y2_ticks = y2_axis.ticks;
        let x_minors = if !is_log_x { minor_linear_ticks(x_step, x_min, x_max) } else { Vec::new() };
        let y_minors = if !is_log_y { minor_linear_ticks(y_step, y_min, y_max) } else { Vec::new() };

        if show_grid {
            let dash = if style == "report" { "" } else { " stroke-dasharray=\"4,4\"" };
            let gw = if style == "report" { "1.4" } else { "1.0" };
            for t in &x_ticks {
                let sx = map_x(t.value, main, x_min, x_max, is_log_x, inv_x);
                parts.push(format!(
                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\"{dash} stroke-width=\"{gw}\"/>",
                    main.top, main.bottom, colors.grid
                ));
            }
            for t in &y_ticks {
                let sy = map_y(t.value, main, y_min, y_max, is_log_y, inv_y);
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\"{dash} stroke-width=\"{gw}\"/>",
                    main.left, main.right, colors.grid
                ));
            }
        }

        if bold_zero {
            if !is_log_x && x_min <= 0.0 && x_max >= 0.0 {
                let sx = map_x(0.0, main, x_min, x_max, false, inv_x);
                parts.push(format!(
                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.8\"/>",
                    main.top, main.bottom, colors.zero_axis
                ));
            }
            if !is_log_y && y_min <= 0.0 && y_max >= 0.0 {
                let sy = map_y(0.0, main, y_min, y_max, false, inv_y);
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.8\"/>",
                    main.left, main.right, colors.zero_axis
                ));
            }
        }

        // Clipped data & curve paths
        parts.push("<g clip-path=\"url(#mainClip)\">".into());
        for ser in &series {
            if !ser.visible {
                continue;
            }
            let c_log_y = !ser.right_axis && is_log_y;
            let c_inv_y = if ser.right_axis { inv_y2 } else { inv_y };
            let (cy_min, cy_max) = if ser.right_axis { (y2_min, y2_max) } else { (y_min, y_max) };
            let dash = line_dash_attr(&ser.line_style);
            let lw = ser.line_width * s.max(1.0);

            if ser.fit_x.len() > 1 {
                let mut d = String::new();
                let mut pen = false;
                let mut prev_sy = f64::NAN;
                for i in 0..ser.fit_x.len() {
                    let xv = ser.fit_x[i];
                    let yv = ser.fit_y[i];
                    if (is_log_x && xv <= 0.0) || (c_log_y && yv <= 0.0) || !xv.is_finite() || !yv.is_finite() {
                        pen = false;
                        prev_sy = f64::NAN;
                        continue;
                    }
                    let sx = map_x(xv, main, x_min, x_max, is_log_x, inv_x);
                    let sy = map_y(yv, main, cy_min, cy_max, c_log_y, c_inv_y);
                    if prev_sy.is_finite() && (sy - prev_sy).abs() > main.height * 2.2 {
                        pen = false;
                    }
                    let _ = write!(d, "{}{sx:.2},{sy:.2} ", if pen { 'L' } else { 'M' });
                    pen = true;
                    prev_sy = sy;
                }
                if !d.is_empty() {
                    parts.push(format!(
                        "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{lw:.2}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"{dash}/>",
                        d.trim(),
                        ser.color
                    ));
                }
            } else if matches!(ser.fit_type.as_str(), "line" | "step") && ser.x.len() > 1 {
                let mut d = String::new();
                let mut pen = false;
                let mut prev_sy = f64::NAN;
                for i in 0..ser.x.len() {
                    let xv = ser.x[i];
                    let yv = ser.y[i];
                    if (is_log_x && xv <= 0.0) || (c_log_y && yv <= 0.0) || !xv.is_finite() || !yv.is_finite() {
                        pen = false;
                        prev_sy = f64::NAN;
                        continue;
                    }
                    let sx = map_x(xv, main, x_min, x_max, is_log_x, inv_x);
                    let sy = map_y(yv, main, cy_min, cy_max, c_log_y, c_inv_y);
                    if pen && ser.fit_type == "step" {
                        let _ = write!(d, "L{sx:.2},{prev_sy:.2} L{sx:.2},{sy:.2} ");
                    } else {
                        let _ = write!(d, "{}{sx:.2},{sy:.2} ", if pen { 'L' } else { 'M' });
                    }
                    pen = true;
                    prev_sy = sy;
                }
                if !d.is_empty() {
                    parts.push(format!(
                        "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{lw:.2}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"{dash}/>",
                        d.trim(),
                        ser.color
                    ));
                }
            }

            let mr = if ser.is_formula { 0.0 } else { (ser.marker_size * s.max(0.95)).max(0.0) };
            for i in 0..ser.x.len() {
                let xv = ser.x[i];
                let yv = ser.y[i];
                if (is_log_x && xv <= 0.0) || (c_log_y && yv <= 0.0) || !xv.is_finite() || !yv.is_finite() {
                    continue;
                }
                if xv < x_min || xv > x_max || yv < cy_min || yv > cy_max {
                    points_outside += 1;
                }
                let sx = map_x(xv, main, x_min, x_max, is_log_x, inv_x);
                let sy = map_y(yv, main, cy_min, cy_max, c_log_y, c_inv_y);
                let err = ser.err_y.get(i).copied().unwrap_or(0.0);
                if err > 0.0 {
                    let y_top = map_y(yv + err, main, cy_min, cy_max, c_log_y, c_inv_y);
                    let y_bot_val = if c_log_y { (yv - err).max(1e-9) } else { yv - err };
                    let y_bot = map_y(y_bot_val, main, cy_min, cy_max, c_log_y, c_inv_y);
                    let cap = 4.5 * s;
                    let ebw = ser.error_bar_width * s.max(0.95);
                    let eb_op = if ser.error_bar_custom { "0.82" } else { "0.72" };
                    parts.push(format!(
                        "<g stroke=\"{}\" stroke-width=\"{ebw:.2}\" opacity=\"{eb_op}\"><line x1=\"{sx:.2}\" y1=\"{y_top:.2}\" x2=\"{sx:.2}\" y2=\"{y_bot:.2}\"/><line x1=\"{:.2}\" y1=\"{y_top:.2}\" x2=\"{:.2}\" y2=\"{y_top:.2}\"/><line x1=\"{:.2}\" y1=\"{y_bot:.2}\" x2=\"{:.2}\" y2=\"{y_bot:.2}\"/></g>",
                        ser.color,
                        sx - cap,
                        sx + cap,
                        sx - cap,
                        sx + cap
                    ));
                }
                if mr > 0.0 {
                    parts.push(marker_svg(&ser.marker_shape, sx, sy, mr, &ser.color, colors.plot_bg, 1.35));
                }
            }
        }
        parts.push("</g>".into());

        // Annotations (vline / hline / point)
        if let Some(anns) = p.get("annotations").and_then(Value::as_array) {
            for (idx, ann) in anns.iter().enumerate() {
                let kind = ann.get("type").and_then(Value::as_str).unwrap_or("");
                let label = ann.get("label").and_then(Value::as_str).unwrap_or("");
                let ac_storage = sanitize_color(
                    ann.get("color").and_then(Value::as_str).unwrap_or(colors.text_secondary),
                    colors.text_secondary,
                );
                let ac = ac_storage.as_str();
                let ann_fs = (fonts.point_label * 0.96).round();
                match kind {
                    "vline" => {
                        if let Some(xv) = ann.get("x").and_then(Value::as_f64) {
                            if !(is_log_x && xv <= 0.0) {
                                let sx = map_x(xv, main, x_min, x_max, is_log_x, inv_x);
                                parts.push(format!(
                                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{ac}\" stroke-width=\"1.25\" stroke-dasharray=\"5,4\" opacity=\"0.85\"/>",
                                    main.top, main.bottom
                                ));
                                if !label.trim().is_empty() {
                                    let ly = main.top + 16.0 + (idx % 3) as f64 * (ann_fs * 1.35);
                                    let near_right = sx > main.right - 90.0;
                                    parts.push(render_text_svg(
                                        label,
                                        sx + if near_right { -6.0 } else { 6.0 },
                                        ly,
                                        ann_fs,
                                        ac,
                                        TextOpts {
                                            align: if near_right { "right" } else { "left" },
                                            font_family: &sans_font,
                                            serif_font: &serif_font,
                                            ..Default::default()
                                        },
                                    ));
                                }
                            }
                        }
                    }
                    "hline" => {
                        if let Some(yv) = ann.get("y").and_then(Value::as_f64) {
                            let use_r = has_right && ann.get("yAxis").and_then(Value::as_str) == Some("right");
                            let (cy0, cy1) = if use_r { (y2_min, y2_max) } else { (y_min, y_max) };
                            let c_log_y = !use_r && is_log_y;
                            let c_inv_y = if use_r { inv_y2 } else { inv_y };
                            if !(c_log_y && yv <= 0.0) {
                                let sy = map_y(yv, main, cy0, cy1, c_log_y, c_inv_y);
                                parts.push(format!(
                                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{ac}\" stroke-width=\"1.25\" stroke-dasharray=\"5,4\" opacity=\"0.85\"/>",
                                    main.left, main.right
                                ));
                                if !label.trim().is_empty() {
                                    let lx = if use_r { main.right - 8.0 } else { main.left + 8.0 };
                                    parts.push(render_text_svg(
                                        label,
                                        lx,
                                        sy - 6.0,
                                        ann_fs,
                                        ac,
                                        TextOpts {
                                            align: if use_r { "right" } else { "left" },
                                            font_family: &sans_font,
                                            serif_font: &serif_font,
                                            ..Default::default()
                                        },
                                    ));
                                }
                            }
                        }
                    }
                    "point" => {
                        if let (Some(xv), Some(yv)) = (ann.get("x").and_then(Value::as_f64), ann.get("y").and_then(Value::as_f64)) {
                            let use_r = has_right && ann.get("yAxis").and_then(Value::as_str) == Some("right");
                            let (cy0, cy1) = if use_r { (y2_min, y2_max) } else { (y_min, y_max) };
                            let c_log_y = !use_r && is_log_y;
                            let c_inv_y = if use_r { inv_y2 } else { inv_y };
                            let sx = map_x(xv, main, x_min, x_max, is_log_x, inv_x);
                            let sy = map_y(yv, main, cy0, cy1, c_log_y, c_inv_y);
                            parts.push(format!(
                                "<circle cx=\"{sx:.2}\" cy=\"{sy:.2}\" r=\"4\" fill=\"{}\" stroke=\"{ac}\" stroke-width=\"1.8\"/>",
                                colors.plot_bg
                            ));
                            if !label.trim().is_empty() {
                                let near_right = sx > main.right - 90.0;
                                parts.push(render_text_svg(
                                    label,
                                    sx + if near_right { -8.0 } else { 8.0 },
                                    sy - 8.0,
                                    ann_fs,
                                    ac,
                                    TextOpts {
                                        align: if near_right { "right" } else { "left" },
                                        font_family: &sans_font,
                                        serif_font: &serif_font,
                                        ..Default::default()
                                    },
                                ));
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        // Frame & inward ticks
        let frame_w = if style == "acs" { "1.8" } else { "1.6" };
        if box_frame {
            parts.push(format!(
                "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{frame_w}\"/>",
                main.left, main.top, main.width, main.height, colors.axis
            ));
        } else {
            parts.push(format!(
                "<polyline points=\"{:.2},{:.2} {:.2},{:.2} {:.2},{:.2}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{frame_w}\"/>",
                main.left, main.top, main.left, main.bottom, main.right, main.bottom, colors.axis
            ));
        }

        for mx in &x_minors {
            let sx = map_x(*mx, main, x_min, x_max, false, inv_x);
            parts.push(format!(
                "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.0\"/>",
                main.bottom,
                main.bottom - minor_len,
                colors.axis
            ));
            if box_frame {
                parts.push(format!(
                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.0\"/>",
                    main.top,
                    main.top + minor_len,
                    colors.axis
                ));
            }
        }
        for my in &y_minors {
            let sy = map_y(*my, main, y_min, y_max, false, inv_y);
            parts.push(format!(
                "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.0\"/>",
                main.left,
                main.left + minor_len,
                colors.axis
            ));
            if box_frame && !has_right {
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.0\"/>",
                    main.right,
                    main.right - minor_len,
                    colors.axis
                ));
            }
        }

        for t in &x_ticks {
            let sx = map_x(t.value, main, x_min, x_max, is_log_x, inv_x);
            parts.push(format!(
                "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.4\"/>",
                main.bottom,
                main.bottom - major_len,
                colors.axis
            ));
            if box_frame {
                parts.push(format!(
                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.4\"/>",
                    main.top,
                    main.top + major_len,
                    colors.axis
                ));
            }
            if residual.is_none() {
                parts.push(render_text_svg(
                    &t.label,
                    sx,
                    main.bottom + fonts.tick * 1.35,
                    fonts.tick,
                    colors.text_primary,
                    TextOpts {
                        align: "center",
                        font_family: &serif_font,
                        serif_font: &serif_font,
                        math_mode: false,
                        ..Default::default()
                    },
                ));
            }
        }

        for t in &y_ticks {
            let sy = map_y(t.value, main, y_min, y_max, is_log_y, inv_y);
            parts.push(format!(
                "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.4\"/>",
                main.left,
                main.left + major_len,
                colors.axis
            ));
            if box_frame && !has_right {
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.4\"/>",
                    main.right,
                    main.right - major_len,
                    colors.axis
                ));
            }
            parts.push(render_text_svg(
                &t.label,
                main.left - 9.0,
                sy + fonts.tick * 0.34,
                fonts.tick,
                colors.text_primary,
                TextOpts {
                    align: "right",
                    font_family: &serif_font,
                    serif_font: &serif_font,
                    math_mode: false,
                    ..Default::default()
                },
            ));
        }

        // Right Y axis
        if has_right {
            let right_series: Vec<&PreparedSeries> = series
                .iter()
                .filter(|sr| sr.visible && sr.right_axis)
                .collect();
            let r_color = if right_series.len() == 1 {
                right_series[0].color.as_str()
            } else {
                colors.axis
            };
            parts.push(format!(
                "<line x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\" stroke=\"{r_color}\" stroke-width=\"1.6\"/>",
                main.right, main.top, main.right, main.bottom
            ));
            for t in &y2_ticks {
                let sy = map_y(t.value, main, y2_min, y2_max, false, inv_y2);
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{sy:.2}\" x2=\"{:.2}\" y2=\"{sy:.2}\" stroke=\"{r_color}\" stroke-width=\"1.4\"/>",
                    main.right,
                    main.right - major_len
                ));
                parts.push(format!(
                    "<text x=\"{:.2}\" y=\"{:.2}\" text-anchor=\"start\" fill=\"{r_color}\" font-family=\"{serif_font}\" font-size=\"{:.1}\">{}</text>",
                    main.right + 9.0,
                    sy + fonts.tick * 0.34,
                    fonts.tick,
                    esc_xml(&t.label)
                ));
            }
            let r_x = axis_width - ((axis_width - main.right) * 0.24).max(20.0);
            y2_label_x = Some(r_x);
            let y2_full = format!("{y2_label}{}", y2_axis.suffix);
            y2_full_label = y2_full.clone();
            if !y2_full.trim().is_empty() {
                parts.push(render_text_svg(
                    &y2_full,
                    r_x,
                    main.top + main.height / 2.0,
                    fonts.axis_label,
                    r_color,
                    TextOpts {
                        align: "center",
                        bold: true,
                        rotate: Some(90.0),
                        font_family: &sans_font,
                        serif_font: &serif_font,
                        ..Default::default()
                    },
                ));
            }
        }

        // Residual subplot with symmetric ±rTick labels
        if let Some(res) = residual {
            parts.push(format!(
                "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{}\"/>",
                res.left, res.top, res.width, res.height, colors.plot_bg
            ));
            let mut max_abs_r = 0.0_f64;
            for ser in &series {
                if !ser.visible {
                    continue;
                }
                for &rv in &ser.residuals {
                    if rv.is_finite() {
                        max_abs_r = max_abs_r.max(rv.abs());
                    }
                }
            }
            let r_lim = if max_abs_r > 0.0 { max_abs_r * 1.28 } else { 1.0 };
            let r_pow = 10.0_f64.powf((if max_abs_r > 0.0 { max_abs_r } else { 1.0 }).log10().floor());
            let r_step = r_pow * 0.2;
            let r_tick = if max_abs_r > 0.0 {
                (((max_abs_r * 0.85) / r_step).round() * r_step)
                    .max(r_step)
                    .min(r_lim * 0.9)
            } else {
                0.5
            };
            let res_fs = (fonts.tick * 0.84).round();
            let y_zero = map_y(0.0, res, -r_lim, r_lim, false, false);
            parts.push(format!(
                "<line x1=\"{:.2}\" y1=\"{y_zero:.2}\" x2=\"{:.2}\" y2=\"{y_zero:.2}\" stroke=\"{}\" stroke-dasharray=\"4,4\" stroke-width=\"1.1\"/>",
                res.left, res.right, colors.axis
            ));
            for tv in [r_tick, 0.0, -r_tick] {
                let ty = map_y(tv, res, -r_lim, r_lim, false, false);
                parts.push(format!(
                    "<line x1=\"{:.2}\" y1=\"{ty:.2}\" x2=\"{:.2}\" y2=\"{ty:.2}\" stroke=\"{}\" stroke-width=\"1.2\"/>",
                    res.left,
                    res.left + major_len * 0.72,
                    colors.axis
                ));
                if box_frame {
                    parts.push(format!(
                        "<line x1=\"{:.2}\" y1=\"{ty:.2}\" x2=\"{:.2}\" y2=\"{ty:.2}\" stroke=\"{}\" stroke-width=\"1.2\"/>",
                        res.right,
                        res.right - major_len * 0.72,
                        colors.axis
                    ));
                }
                let lbl = if tv == 0.0 || tv.abs() < r_lim * 1e-9 {
                    "0".to_string()
                } else {
                    fmt_tick(tv, r_step, false)
                };
                parts.push(format!(
                    "<text x=\"{:.2}\" y=\"{:.2}\" text-anchor=\"end\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{res_fs:.1}\">{}</text>",
                    res.left - 9.0,
                    ty + res_fs * 0.34,
                    colors.text_primary,
                    esc_xml(&lbl)
                ));
            }
            parts.push(render_text_svg(
                "残差 $\\Delta y$",
                res.left + 10.0,
                res.top + fonts.tick * 0.9,
                (fonts.tick * 0.85).round(),
                colors.text_secondary,
                TextOpts { align: "left", font_family: &sans_font, serif_font: &serif_font, ..Default::default() },
            ));
            parts.push("<g clip-path=\"url(#resClip)\">".into());
            for ser in &series {
                if !ser.visible || ser.residuals.is_empty() {
                    continue;
                }
                for i in 0..ser.x.len().min(ser.residuals.len()) {
                    if is_log_x && ser.x[i] <= 0.0 {
                        continue;
                    }
                    let sx = map_x(ser.x[i], res, x_min, x_max, is_log_x, inv_x);
                    let sy = map_y(ser.residuals[i], res, -r_lim, r_lim, false, false);
                    parts.push(format!(
                        "<line x1=\"{sx:.2}\" y1=\"{y_zero:.2}\" x2=\"{sx:.2}\" y2=\"{sy:.2}\" stroke=\"{}\" stroke-width=\"1.5\" opacity=\"0.65\"/>",
                        ser.color
                    ));
                    parts.push(format!(
                        "<circle cx=\"{sx:.2}\" cy=\"{sy:.2}\" r=\"3.8\" fill=\"{}\"/>",
                        ser.color
                    ));
                }
            }
            parts.push("</g>".into());
            if box_frame {
                parts.push(format!(
                    "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"none\" stroke=\"{}\" stroke-width=\"1.5\"/>",
                    res.left, res.top, res.width, res.height, colors.axis
                ));
            } else {
                parts.push(format!(
                    "<polyline points=\"{:.2},{:.2} {:.2},{:.2} {:.2},{:.2}\" fill=\"none\" stroke=\"{}\" stroke-width=\"1.5\"/>",
                    res.left, res.top, res.left, res.bottom, res.right, res.bottom, colors.axis
                ));
            }
            for t in &x_ticks {
                let sx = map_x(t.value, res, x_min, x_max, is_log_x, inv_x);
                parts.push(format!(
                    "<line x1=\"{sx:.2}\" y1=\"{:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{}\" stroke-width=\"1.4\"/>",
                    res.bottom,
                    res.bottom - major_len,
                    colors.axis
                ));
                parts.push(render_text_svg(
                    &t.label,
                    sx,
                    res.bottom + fonts.tick * 1.35,
                    fonts.tick,
                    colors.text_primary,
                    TextOpts {
                        align: "center",
                        font_family: &serif_font,
                        serif_font: &serif_font,
                        math_mode: false,
                        ..Default::default()
                    },
                ));
            }
        }

        let x_axis_bottom = residual.map(|r| r.bottom).unwrap_or(main.bottom);
        let x_full = format!("{x_label}{}", x_axis.suffix);
        x_full_label = x_full.clone();
        if !x_full.trim().is_empty() {
            parts.push(render_text_svg(
                &x_full,
                main.left + main.width / 2.0,
                x_axis_bottom + (fonts.tick * 1.85 + fonts.axis_label * 0.9).round(),
                fonts.axis_label,
                colors.text_primary,
                TextOpts {
                    align: "center",
                    bold: true,
                    ..Default::default()
                },
            ));
        }
        let y_full = format!("{y_label}{}", y_axis.suffix);
        y_full_label = y_full.clone();
        if !y_full.trim().is_empty() {
            let y_lbl_x = (main.left * 0.24).round().max(22.0);
            parts.push(render_text_svg(
                &y_full,
                y_lbl_x,
                main.top + main.height / 2.0,
                fonts.axis_label,
                colors.text_primary,
                TextOpts {
                    align: "center",
                    bold: true,
                    rotate: Some(-90.0),
                    font_family: &sans_font,
                    serif_font: &serif_font,
                    ..Default::default()
                },
            ));
        }
    }

    // Legend & Formula badge (positioned by 2D planner above)
    let mut label_clipped = box_clipped;
    if !title.trim().is_empty() && estimate_width(title, fonts.title, false) > layout.width - 16.0 {
        label_clipped = true;
    }
    if !x_full_label.trim().is_empty() && estimate_width(&x_full_label, fonts.axis_label, false) > layout.width - 16.0 {
        label_clipped = true;
    }
    if !y_full_label.trim().is_empty() && estimate_width(&y_full_label, fonts.axis_label, false) > layout.height - 16.0 {
        label_clipped = true;
    }
    if has_right && !y2_full_label.trim().is_empty() && estimate_width(&y2_full_label, fonts.axis_label, false) > layout.height - 16.0 {
        label_clipped = true;
    }
    if outside && has_right && lh > 0.0 {
        if let Some(rx) = y2_label_x {
            if rx + fonts.axis_label * 0.55 > l_box.x {
                label_clipped = true;
            }
        }
    }
    if lh > 0.0 && (raw_lw > l_box.w + 1.0 || (!outside && lh > main.height - 16.0)) {
        label_clipped = true;
    }
    if fh > 0.0 && raw_fw > f_box.w + 1.0 {
        label_clipped = true;
    }

    if lh > 0.0 {
        let (lx, ly, box_w, box_h) = (l_box.x, l_box.y, l_box.w, l_box.h);
        parts.push(format!(
            "<rect x=\"{lx:.2}\" y=\"{ly:.2}\" width=\"{box_w:.2}\" height=\"{box_h:.2}\" rx=\"6\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
            colors.badge_bg, colors.badge_border
        ));
        for (i, ser) in vis_legend.iter().enumerate() {
            let cy = ly + 7.0 * s + l_row_h * (i as f64 + 0.5);
            let x0 = lx + 12.0 * s;
            let x1 = x0 + 24.0 * s;
            if ser.fit_type != "scatter" {
                let dash = line_dash_attr(&ser.line_style);
                parts.push(format!(
                    "<line x1=\"{x0:.2}\" y1=\"{cy:.2}\" x2=\"{x1:.2}\" y2=\"{cy:.2}\" stroke=\"{}\" stroke-width=\"{:.2}\"{dash}/>",
                    ser.color,
                    ser.line_width.min(2.6) * s.max(0.9)
                ));
            }
            if !ser.is_formula && (ser.marker_size > 0.0 || ser.fit_type == "scatter") {
                parts.push(marker_svg(
                    &ser.marker_shape,
                    (x0 + x1) / 2.0,
                    cy,
                    (ser.marker_size.max(3.5) * 0.72 * s).min(4.8 * s),
                    &ser.color,
                    colors.badge_bg,
                    1.1,
                ));
            }
            parts.push(render_text_svg(
                &ser.name,
                x1 + 9.0 * s,
                cy + fonts.legend * 0.35,
                fonts.legend,
                colors.text_primary,
                TextOpts { align: "left", font_family: &sans_font, serif_font: &serif_font, ..Default::default() },
            ));
        }
    }

    if fh > 0.0 {
        let (fx, fy, box_w, box_h) = (f_box.x, f_box.y, f_box.w, f_box.h);
        parts.push(format!(
            "<rect x=\"{fx:.2}\" y=\"{fy:.2}\" width=\"{box_w:.2}\" height=\"{box_h:.2}\" rx=\"6\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
            colors.badge_bg, colors.badge_border
        ));
        for (i, row) in formula_rows.iter().enumerate() {
            let ty = fy + 7.0 * s + f_line_h * (i as f64 + 0.68);
            if row.brace > 0 {
                let brace_h = row.brace as f64 * f_line_h;
                let brace_y = fy + 7.0 * s + brace_h * 0.72;
                let brace_fs = (brace_h * 0.85).round();
                parts.push(format!(
                    "<text x=\"{:.2}\" y=\"{brace_y:.2}\" font-family=\"{serif_font}\" font-size=\"{brace_fs:.1}\" fill=\"{}\">{{</text>",
                    fx + 9.0 * s,
                    row.color
                ));
            }
            let tx = fx + 13.0 * s + row.indent as f64 * fonts.formula;
            parts.push(render_text_svg(
                &row.text,
                tx,
                ty,
                fonts.formula,
                row.color,
                TextOpts {
                    align: "left",
                    math_mode: true,
                    font_family: &serif_font,
                    serif_font: &serif_font,
                    ..Default::default()
                },
            ));
        }
    }

    parts.push("</svg>".into());
    let svg = parts.join("\n");

    let mut report = json!({
        "mode": "2d",
        "code": if analysis_ok { Value::Null } else { json!(error_code.unwrap_or_else(|| "ANALYSIS_FAILED".into())) },
        "title": title,
        "viewport": {
            "xMin": x_min,
            "xMax": x_max,
            "yMin": y_min,
            "yMax": y_max,
            "y2Min": y2_min,
            "y2Max": y2_max,
        },
        "quality": {
            "outside": outside,
            "legendOverlap": legend_overlap,
            "formulaOverlap": formula_overlap,
            "boxesOverlap": boxes_overlap,
            "boxClipped": box_clipped,
            "labelClipped": label_clipped,
            "pointsOutsideViewport": points_outside,
            "invalidLogPoints": invalid_log_points,
        },
        "series": series.into_iter().map(|sr| sr.report_json).collect::<Vec<_>>(),
    });
    if is_polar {
        report["polarNegative"] = json!(if polar_clip { "clip" } else { "signed" });
    }
    if !axis_transform_map.is_empty() {
        report["axisTransform"] = Value::Object(axis_transform_map);
    }

    Ok((svg, report, analysis_ok, invalid_log_points))
}

// Keep unused PI warning away on platforms where only TAU is referenced.
#[allow(dead_code)]
const _PI_REF: f64 = PI;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::options_from_args;
    use std::path::Path;

    #[test]
    fn picoampere_residual_ticks_do_not_collapse_to_zero() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "showResiduals": true,
                "series": [{
                    "name": "leak",
                    "x": [0, 1, 2, 3, 4],
                    "y": [0.0, 1.2e-12, 1.9e-12, 3.1e-12, 4.0e-12],
                    "fit": "linear"
                }]
            }
        });
        let job = options_from_args(&json!({"width": 800, "height": 560, "scale": 1}), Path::new("p.svg"), false).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, _, ok, _) = render_plot2d(&doc, &layout).unwrap();
        assert!(ok);
        assert!(svg.contains("e-13") || svg.contains("e-12"), "expected scientific residual tick in svg: {svg}");
    }

    #[test]
    fn zoomed_microsecond_window_uses_local_origin_not_collapsed_sci() {
        let ax = linear_axis(615290.0, 615350.0, 7);
        assert!(ax.transform.is_some(), "expected local origin transform");
        assert!(ax.suffix.contains("[tick + 615300]"), "suffix={}", ax.suffix);
        let labels: Vec<&str> = ax.ticks.iter().map(|t| t.label.as_str()).collect();
        let uniq: std::collections::HashSet<&str> = labels.iter().copied().collect();
        assert_eq!(labels.len(), uniq.len(), "duplicate ticks: {labels:?}");
        assert!(!labels.iter().any(|l| l.contains("6.15e5")), "collapsed sci labels: {labels:?}");
    }

    #[test]
    fn narrow_picosecond_offset_axis_has_unique_labels_and_transform() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "xLabel": "时间 $t$ (s)",
                "series": [{
                    "name": "delay",
                    "x": [1.0, 1.0 + 1e-12, 1.0 + 2e-12, 1.0 + 3e-12],
                    "y": [0.0, 1.0, 2.0, 3.0],
                    "fit": "linear"
                }]
            }
        });
        let job = options_from_args(&json!({"width": 900, "height": 600, "scale": 1}), Path::new("d.svg"), false).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, rep, ok, _) = render_plot2d(&doc, &layout).unwrap();
        assert!(ok);
        assert!(svg.contains("×10⁻¹² + 1"), "expected offset suffix in svg");
        assert!(rep["axisTransform"]["x"]["origin"].as_f64().is_some_and(|o| (o - 1.0).abs() < 1e-15));
    }

    #[test]
    fn crowd_plot_flags_label_clipped_and_crowded_curves_move_outside() {
        let crowd = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "title": "Influence of processing conditions on the measured response of specimen 1 and specimen 2",
            "plot2d": {
                "xLabel": "Normalized fluorescence intensity (arbitrary units) measured at a calibrated detector position 48 hours after exposure",
                "yLabel": "Signal (a.u.)",
                "series": [{
                    "name": "A control sample with an extremely long specimen identifier exceeding the plot area at final size",
                    "x": [0, 1, 2, 3],
                    "y": [1, 2, 3, 4]
                }]
            }
        });
        let job_small = options_from_args(&json!({"width": 500, "height": 350, "scale": 1}), Path::new("c.png"), false).unwrap();
        let layout_small = PrintLayout::compute(&crowd, &job_small).unwrap();
        let (_, rep_crowd, ok, _) = render_plot2d(&crowd, &layout_small).unwrap();
        assert!(ok);
        assert_eq!(rep_crowd["quality"]["labelClipped"], true, "quality={}", rep_crowd["quality"]);

        let xs: Vec<f64> = (0..=100).map(|i| i as f64 / 10.0).collect();
        let mut sers: Vec<Value> = (0..10)
            .map(|i| json!({
                "name": format!("Channel {}", i + 1),
                "x": xs,
                "y": xs.iter().map(|x| i as f64 + x.sin()).collect::<Vec<_>>(),
                "fit": "line",
                "markerSize": 0
            }))
            .collect();
        sers.push(json!({
            "name": "Orbit",
            "parametric": {"x": "4.5+2*cos(t)", "y": "5+2*sin(t)"},
            "showFormula": true
        }));
        let crowded = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "legendPos": "top-left",
                "annotations": [{"type": "point", "x": 1, "y": 9, "label": "Peak"}],
                "series": sers
            }
        });
        let job_lg = options_from_args(&json!({"width": 1200, "height": 800, "scale": 1}), Path::new("cr.svg"), true).unwrap();
        let layout_lg = PrintLayout::compute(&crowded, &job_lg).unwrap();
        let (svg, rep_lg, ok2, _) = render_plot2d(&crowded, &layout_lg).unwrap();
        assert!(ok2);
        let q = &rep_lg["quality"];
        assert_eq!(q["outside"], true, "q={q}");
        assert_eq!(q["legendOverlap"], false, "q={q}");
        assert_eq!(q["formulaOverlap"], false, "q={q}");
        assert_eq!(q["boxesOverlap"], false, "q={q}");
        assert_eq!(q["boxClipped"], false, "q={q}");
        let mut plain = String::new();
        let mut in_tag = false;
        for ch in svg.chars() {
            match ch {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => plain.push(ch),
                _ => {}
            }
        }
        assert!(!plain.contains("begincases") && plain.contains('{') && plain.contains("x(t)") && plain.contains("y(t)"), "plain={plain}");
    }

    #[test]
    fn sanitizes_malicious_series_and_annotation_colors() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "annotations": [{
                    "type": "vline", "x": 1.0, "label": "Ref",
                    "color": "#ff0000\" onmouseover=\"alert(1)"
                }],
                "series": [{
                    "name": "XSS",
                    "color": "#1f77b4\" onclick=\"alert(1)",
                    "x": [0, 1, 2], "y": [1, 2, 3]
                }]
            }
        });
        let job = options_from_args(&json!({"width": 600, "height": 400, "scale": 1}), Path::new("xss.svg"), false).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, _, ok, _) = render_plot2d(&doc, &layout).unwrap();
        assert!(ok);
        assert!(!svg.contains("onclick=") && !svg.contains("onmouseover="), "XSS leaked into plot2d svg: {svg}");
    }

    #[test]
    fn dual_y_outside_legend_does_not_overlap_right_axis_label_and_multi_right_is_neutral() {
        let xs: Vec<f64> = (0..=100).map(|i| i as f64 / 10.0).collect();
        let mut sers: Vec<Value> = (0..8)
            .map(|i| json!({
                "name": format!("LeftCh {}", i + 1),
                "x": xs,
                "y": xs.iter().map(|x| i as f64 + x.sin()).collect::<Vec<_>>(),
                "fit": "line",
                "markerSize": 0
            }))
            .collect();
        sers.push(json!({
            "name": "Power",
            "color": "#ff7f0e",
            "yAxis": "right",
            "x": [0, 2, 4, 6, 8, 10],
            "y": [10, 20, 30, 40, 50, 60],
            "fit": "spline"
        }));
        sers.push(json!({
            "name": "Efficiency",
            "color": "#2ca02c",
            "yAxis": "right",
            "x": [0, 2, 4, 6, 8, 10],
            "y": [0, 45, 72, 80, 65, 40],
            "fit": "spline"
        }));
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "yLabel": "Head (m)",
                "y2Label": "RIGHT_AXIS_TITLE",
                "series": sers
            }
        });
        let job = options_from_args(&json!({"width": 1200, "height": 800, "scale": 1}), Path::new("dualy.svg"), true).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, rep, ok, _) = render_plot2d(&doc, &layout).unwrap();
        assert!(ok);
        assert_eq!(rep["quality"]["outside"], true, "expected outside=true: {}", rep["quality"]);
        assert_eq!(rep["quality"]["labelClipped"], false, "expected labelClipped=false: {}", rep["quality"]);
        // Default spline must not render redundant Natural Cubic Spline badge
        assert!(!svg.contains("Natural Cubic Spline"), "spline should default showFormula=false");
        // Multi-series right axis must use neutral axis color (#1e1e1c), not #ff7f0e
        assert!(svg.contains("stroke=\"#1e1e1c\" stroke-width=\"1.6\""), "expected neutral right axis");
        assert!(svg.contains("fill=\"#1e1e1c\"") && svg.contains("RIGHT_AXIS_TITLE"));
        // Verify y2Label x < legend rect x
        let y2_pos = svg.find("RIGHT_AXIS_TITLE").unwrap();
        let y2_line = svg[..y2_pos].rfind("<text ").unwrap();
        let y2_x_str = svg[y2_line..].split("x=\"").nth(1).unwrap().split('"').next().unwrap();
        let y2_x: f64 = y2_x_str.parse().unwrap();
        let leg_pos = svg.find("LeftCh 1").unwrap();
        let leg_rect = svg[..leg_pos].rfind("<rect ").unwrap();
        let leg_x_str = svg[leg_rect..].split("x=\"").nth(1).unwrap().split('"').next().unwrap();
        let leg_x: f64 = leg_x_str.parse().unwrap();
        assert!(y2_x < leg_x - 10.0, "y2Label x={y2_x} overlaps outside legend x={leg_x}");
    }

    #[test]
    fn spline_explicit_show_formula_still_renders() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "series": [{
                    "name": "Sp",
                    "x": [0, 1, 2, 3, 4],
                    "y": [0, 1, 0, 1, 0],
                    "fit": "spline",
                    "showFormula": true
                }]
            }
        });
        let job = options_from_args(&json!({"width": 800, "height": 500, "scale": 1}), Path::new("sp.svg"), true).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, _, ok, _) = render_plot2d(&doc, &layout).unwrap();
        assert!(ok);
        assert!(svg.contains("Natural Cubic Spline"), "explicit showFormula=true should render badge");
    }
}
