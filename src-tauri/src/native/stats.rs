//! Publication-grade pure-Rust SVG renderer for statistical charts (`bar`, `histogram`, `pie`).

use super::latex::{esc_xml, estimate_width, render_text_svg, sanitize_color, TextOpts};
use super::{resolve_palette, PrintLayout};
use crate::math::parse_series_with_constants;
use serde_json::{json, Value};
use std::f64::consts::{PI, TAU};
use std::fmt::Write;

fn read_f64_vec(val: &Value) -> Result<Vec<f64>, String> {
    if val.is_null() {
        return Ok(Vec::new());
    }
    if let Some(s) = val.as_str() {
        if s.trim().is_empty() {
            return Ok(Vec::new());
        }
        return parse_series_with_constants(s);
    }
    if let Some(arr) = val.as_array() {
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            let v = item.as_f64().filter(|x| x.is_finite()).ok_or("统计数据必须为有限数字")?;
            out.push(v);
        }
        return Ok(out);
    }
    Err("无效的统计数值序列".into())
}

fn nice_step(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return 1.0;
    }
    let pow = 10.0_f64.powf(raw.log10().floor());
    let f = raw / pow;
    let m = if f <= 1.0 { 1.0 } else if f <= 2.0 { 2.0 } else if f <= 2.5 { 2.5 } else if f <= 5.0 { 5.0 } else { 10.0 };
    m * pow
}

fn fmt_val(v: f64) -> String {
    if v == 0.0 || v.abs() < 1e-300 {
        return "0".into();
    }
    if v.abs() >= 1e5 || v.abs() < 1e-3 {
        format!("{v:.2e}")
    } else {
        format!("{v:.4}").trim_end_matches('0').trim_end_matches('.').into()
    }
}

pub fn render_stats(doc: &Value, layout: &PrintLayout) -> Result<(String, Value, bool, usize), String> {
    let st = doc.get("stats").and_then(Value::as_object).ok_or("缺少 stats 配置")?;
    let kind = st.get("kind").and_then(Value::as_str).unwrap_or("bar");
    let title = doc.get("title").and_then(Value::as_str).unwrap_or("");
    let style = doc.get("style").and_then(Value::as_str).unwrap_or("paper");
    let palette = resolve_palette(doc);
    let ui_theme = doc.get("theme").and_then(Value::as_str).unwrap_or("light");
    let font_scale = doc.get("fontScale").and_then(Value::as_f64).unwrap_or(1.0);
    let default_grid = !matches!(style, "nature" | "acs");
    let default_box = style != "nature";
    let show_grid = doc.get("showGrid").and_then(Value::as_bool).unwrap_or(default_grid);
    let box_frame = doc.get("boxFrame").and_then(Value::as_bool).unwrap_or(default_box);
    let frame_w = if style == "acs" { 1.8 } else { 1.5 };
    let show_legend = doc.get("showLegend").and_then(Value::as_bool).unwrap_or(true);

    let (bg, plot_bg, grid, axis, text_primary, text_secondary, badge_bg, badge_border) = match style {
        "paper" | "nature" | "ieee" | "acs" => ("#ffffff", "#ffffff", "#dbdbda", "#1e1e1c", "#141413", "#2c2c29", "#ffffff", "#cdcdcc"),
        "report" => ("#ffffff", "#eaeaf2", "#ffffff", "#34343a", "#1a1a1d", "#3e3e46", "#ffffff", "#dcdce0"),
        _ if ui_theme == "dark" => ("#1a1a19", "#151515", "#2f2f2e", "#8d8d8a", "#ecece9", "#c4c4bd", "#1a1a19", "#3b3b3a"),
        _ => ("#fcfcfb", "#ffffff", "#dddddc", "#242422", "#1a1a18", "#3d3d39", "#ffffff", "#d3d3d2"),
    };

    let s = (layout.width / 980.0).min(layout.height / 660.0).clamp(0.76, 1.18) * font_scale;
    let fs_title = (26.0 * s).round();
    let fs_axis = (20.0 * s).round();
    let fs_tick = (15.0 * s).round();
    let fs_lbl = (13.5 * s).round();
    let pad_top = if !title.trim().is_empty() { (70.0 * s).round() } else { (28.0 * s).round() };
    let pad_left = (104.0 * s).round();
    let pad_right = (38.0 * s).round();
    let pad_bottom = (82.0 * s).round();
    let left = pad_left;
    let top = pad_top;
    let right = layout.width - pad_right;
    let bottom = layout.height - pad_bottom;
    let pw = (right - left).max(100.0);
    let ph = (bottom - top).max(100.0);

    let (sans_font, serif_font) = super::resolve_doc_fonts(doc);
    let mut parts = Vec::<String>::with_capacity(128);
    parts.push(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\" font-family=\"{sans_font}\">",
        layout.width, layout.height, layout.width, layout.height
    ));
    parts.push(format!(
        "<rect x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" fill=\"{bg}\"/>",
        layout.width, layout.height
    ));
    if !title.trim().is_empty() {
        parts.push(render_text_svg(
            title,
            layout.width / 2.0,
            (top * 0.56).round(),
            fs_title,
            text_primary,
            TextOpts { align: "center", bold: true, font_family: &sans_font, serif_font: &serif_font, ..Default::default() },
        ));
    }

    let x_label = st.get("xLabel").and_then(Value::as_str).unwrap_or("");
    let y_label = st.get("yLabel").and_then(Value::as_str).unwrap_or("");

    let report = match kind {
        "histogram" => {
            let values = read_f64_vec(st.get("values").unwrap_or(&Value::Null))?;
            if values.is_empty() {
                return Err("直方图没有有效数值数据".into());
            }
            let n = values.len();
            let mean = values.iter().sum::<f64>() / n as f64;
            let var = if n > 1 {
                values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (n - 1) as f64
            } else {
                0.0
            };
            let std = var.sqrt();
            let ua = if n > 0 { std / (n as f64).sqrt() } else { 0.0 };
            let min_v = values.iter().copied().fold(f64::INFINITY, f64::min);
            let max_v = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let requested_bins = st.get("bins").and_then(Value::as_u64).unwrap_or(0) as usize;
            let raw_span = (max_v - min_v).abs();
            let scale_ref = max_v.abs().max(min_v.abs());
            let is_const = raw_span <= 1e-12 * scale_ref || raw_span <= f64::MIN_POSITIVE;
            let bin_count = if requested_bins > 0 {
                requested_bins.clamp(1, 60)
            } else if is_const {
                5
            } else {
                ((n as f64).log2().ceil() as usize + 1).clamp(5, 30)
            };
            let (lo, hi) = if is_const {
                let half = if min_v.abs() > 0.0 {
                    (min_v.abs() * 0.1).min(0.5)
                } else {
                    0.5
                };
                (min_v - half, min_v + half)
            } else {
                (min_v, max_v)
            };
            let span = hi - lo;
            let bw = span / bin_count as f64;
            let mut counts = vec![0usize; bin_count];
            for &v in &values {
                let mut idx = ((v - lo) / bw).floor() as isize;
                if idx < 0 { idx = 0; }
                if idx as usize >= bin_count { idx = (bin_count - 1) as isize; }
                counts[idx as usize] += 1;
            }
            let max_count = counts.iter().copied().max().unwrap_or(1).max(1) as f64;
            let y_max = max_count * 1.18;
            let show_normal = st.get("showNormal").and_then(Value::as_bool).unwrap_or(true);
            let hist_color = sanitize_color(
                st.get("histColor").and_then(Value::as_str).unwrap_or(palette[0]),
                palette[0],
            );

            parts.push(format!("<rect x=\"{left:.2}\" y=\"{top:.2}\" width=\"{pw:.2}\" height=\"{ph:.2}\" fill=\"{plot_bg}\"/>"));
            let y_step = nice_step(y_max / 5.0).max(1.0);
            let mut yt = 0.0;
            while yt <= y_max + 1e-9 {
                let sy = bottom - (yt / y_max) * ph;
                if show_grid && yt > 0.0 {
                    let dash = if style == "report" { "" } else { " stroke-dasharray=\"4,4\"" };
                    parts.push(format!("<line x1=\"{left:.2}\" y1=\"{sy:.2}\" x2=\"{right:.2}\" y2=\"{sy:.2}\" stroke=\"{grid}\"{dash} stroke-width=\"1.1\"/>"));
                }
                parts.push(format!("<text x=\"{:.2}\" y=\"{:.2}\" text-anchor=\"end\" fill=\"{text_primary}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>", left - 9.0, sy + fs_tick * 0.34, fmt_val(yt)));
                yt += y_step;
            }

            let bar_w = pw / bin_count as f64;
            let mut hist_rects: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(bin_count);
            for (i, &c) in counts.iter().enumerate() {
                let bx = left + i as f64 * bar_w;
                let bh = (c as f64 / y_max) * ph;
                let by = bottom - bh;
                if c > 0 {
                    hist_rects.push((bx + 0.5, by, bx + (bar_w - 0.5).max(1.0), bottom));
                }
                parts.push(format!(
                    "<rect x=\"{:.2}\" y=\"{by:.2}\" width=\"{:.2}\" height=\"{bh:.2}\" fill=\"{hist_color}\" fill-opacity=\"0.78\" stroke=\"{plot_bg}\" stroke-width=\"1.0\"/>",
                    bx + 0.5,
                    (bar_w - 1.0).max(1.0)
                ));
            }

            if show_normal && std > 1e-12 {
                let mut d = String::new();
                let samples = 160usize;
                for i in 0..samples {
                    let xv = lo + span * i as f64 / (samples - 1) as f64;
                    let pdf = (-0.5 * ((xv - mean) / std).powi(2)).exp() / (std * (2.0 * PI).sqrt());
                    let yv = pdf * n as f64 * bw;
                    let sx = left + ((xv - lo) / span) * pw;
                    let sy = bottom - (yv / y_max) * ph;
                    let _ = write!(d, "{}{sx:.2},{sy:.2} ", if i == 0 { 'M' } else { 'L' });
                }
                parts.push(format!("<path d=\"{}\" fill=\"none\" stroke=\"#d62728\" stroke-width=\"{:.2}\"/>", d.trim(), 2.3 * s.max(1.0)));
            }

            // X ticks
            let x_step = nice_step(span / 6.0);
            let mut xt = (lo / x_step).ceil() * x_step;
            while xt <= hi + x_step * 1e-6 {
                if xt >= lo - x_step * 1e-6 {
                    let sx = left + ((xt - lo) / span) * pw;
                    parts.push(format!("<line x1=\"{sx:.2}\" y1=\"{bottom:.2}\" x2=\"{sx:.2}\" y2=\"{:.2}\" stroke=\"{axis}\" stroke-width=\"1.3\"/>", bottom - 5.5 * s));
                    parts.push(format!("<text x=\"{sx:.2}\" y=\"{:.2}\" text-anchor=\"middle\" fill=\"{text_primary}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>", bottom + fs_tick * 1.32, fmt_val(xt)));
                }
                xt += x_step;
            }

            if box_frame {
                parts.push(format!("<rect x=\"{left:.2}\" y=\"{top:.2}\" width=\"{pw:.2}\" height=\"{ph:.2}\" fill=\"none\" stroke=\"{axis}\" stroke-width=\"{frame_w}\"/>"));
            } else {
                parts.push(format!("<polyline points=\"{left:.2},{top:.2} {left:.2},{bottom:.2} {right:.2},{bottom:.2}\" fill=\"none\" stroke=\"{axis}\" stroke-width=\"{frame_w}\"/>"));
            }

            // Stats card
            let stats_lines = [
                format!("N = {n}"),
                format!("μ = {}", fmt_val(mean)),
                format!("s = {}", fmt_val(std)),
                format!("uₐ = {}", fmt_val(ua)),
            ];
            let cw = (128.0 * s).max(fs_lbl * 9.0);
            let ch = stats_lines.len() as f64 * (fs_lbl * 1.55) + 12.0 * s;
            let cx = right - cw - 12.0 * s;
            let cy = top + 12.0 * s;
            let legend_overlap = hist_rects.iter().any(|&(x0, y0, x1, y1)| {
                x0 < cx + cw && x1 > cx && y0 < cy + ch && y1 > cy
            });
            parts.push(format!("<rect x=\"{cx:.2}\" y=\"{cy:.2}\" width=\"{cw:.2}\" height=\"{ch:.2}\" rx=\"6\" fill=\"{badge_bg}\" stroke=\"{badge_border}\" stroke-width=\"1.1\"/>"));
            for (i, ln) in stats_lines.iter().enumerate() {
                parts.push(format!(
                    "<text x=\"{:.2}\" y=\"{:.2}\" fill=\"{text_primary}\" font-family=\"{serif_font}\" font-size=\"{fs_lbl:.1}\">{}</text>",
                    cx + 12.0 * s,
                    cy + 6.0 * s + fs_lbl * 1.55 * (i as f64 + 0.7),
                    esc_xml(ln)
                ));
            }

            if !x_label.trim().is_empty() {
                parts.push(render_text_svg(x_label, left + pw / 2.0, bottom + (fs_tick * 1.85 + fs_axis * 0.9).round(), fs_axis, text_primary, TextOpts { align: "center", bold: true, font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
            }
            if !y_label.trim().is_empty() {
                parts.push(render_text_svg(y_label, (left * 0.25).max(22.0), top + ph / 2.0, fs_axis, text_primary, TextOpts { align: "center", bold: true, rotate: Some(-90.0), font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
            }

            let label_clipped = (!title.trim().is_empty() && estimate_width(title, fs_title, false) > layout.width - 16.0)
                || (!x_label.trim().is_empty() && estimate_width(x_label, fs_axis, false) > layout.width - 16.0)
                || (!y_label.trim().is_empty() && estimate_width(y_label, fs_axis, false) > layout.height - 16.0);

            json!({
                "mode": "stats",
                "kind": "histogram",
                "code": null,
                "title": title,
                "sourceRows": st.get("_sourceRows").and_then(Value::as_u64).unwrap_or(n as u64),
                "validRows": st.get("_validRows").and_then(Value::as_u64).unwrap_or(n as u64),
                "missingRows": st.get("_missingRows").and_then(Value::as_u64).unwrap_or(0),
                "invalidRows": st.get("_invalidRows").and_then(Value::as_u64).unwrap_or(0),
                "count": n,
                "mean": mean,
                "std": std,
                "ua": ua,
                "min": min_v,
                "max": max_v,
                "binCount": bin_count,
                "error": null,
                "quality": {
                    "legendOverlap": legend_overlap,
                    "labelClipped": label_clipped,
                    "pointsOutsideViewport": 0,
                    "invalidLogPoints": 0,
                },
            })
        }

        "pie" => {
            let values = read_f64_vec(st.get("values").unwrap_or(&Value::Null))?;
            if values.is_empty() {
                return Err("饼图没有有效数据".into());
            }
            if values.iter().any(|&v| v < 0.0) {
                return Err("饼图数值不能为负数".into());
            }
            let total: f64 = values.iter().sum();
            if !total.is_finite() || total <= 0.0 {
                return Err("饼图数值总和必须大于 0".into());
            }
            let cats: Vec<String> = st
                .get("categories")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect())
                .unwrap_or_default();
            if !cats.is_empty() && cats.len() != values.len() {
                return Err(format!("饼图类别数 ({}) 与数值数 ({}) 不一致", cats.len(), values.len()));
            }
            let colors_custom: Vec<String> = st
                .get("pieColors")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let donut = st.get("donut").and_then(Value::as_bool).unwrap_or(false);
            let show_pct = st.get("showPercent").and_then(Value::as_bool).unwrap_or(true);

            let cx = left + pw * if show_legend { 0.42 } else { 0.5 };
            let cy = top + ph * 0.5;
            let r_outer = (pw * 0.34).min(ph * 0.42);
            let r_inner = if donut { r_outer * 0.54 } else { 0.0 };
            let mut angle = -PI / 2.0;
            let mut slices = Vec::with_capacity(values.len());

            for (i, &v) in values.iter().enumerate() {
                let ratio = v / total;
                let sweep = ratio * TAU;
                let end = angle + sweep;
                let col = sanitize_color(
                    colors_custom.get(i).map(String::as_str).unwrap_or(palette[i % palette.len()]),
                    palette[i % palette.len()],
                );
                let large = if sweep > PI { 1 } else { 0 };
                let x0 = cx + r_outer * angle.cos();
                let y0 = cy + r_outer * angle.sin();
                let x1 = cx + r_outer * end.cos();
                let y1 = cy + r_outer * end.sin();
                if donut && ratio >= 0.999999 {
                    let ox_l = cx - r_outer;
                    let ox_r = cx + r_outer;
                    let ix_l = cx - r_inner;
                    let ix_r = cx + r_inner;
                    parts.push(format!(
                        "<path d=\"M{ox_r:.2},{cy:.2} A{r_outer:.2},{r_outer:.2} 0 1 0 {ox_l:.2},{cy:.2} A{r_outer:.2},{r_outer:.2} 0 1 0 {ox_r:.2},{cy:.2} Z M{ix_r:.2},{cy:.2} A{r_inner:.2},{r_inner:.2} 0 1 1 {ix_l:.2},{cy:.2} A{r_inner:.2},{r_inner:.2} 0 1 1 {ix_r:.2},{cy:.2} Z\" fill=\"{col}\" fill-rule=\"evenodd\" stroke=\"{bg}\" stroke-width=\"1.6\"/>"
                    ));
                } else if donut {
                    let ix0 = cx + r_inner * end.cos();
                    let iy0 = cy + r_inner * end.sin();
                    let ix1 = cx + r_inner * angle.cos();
                    let iy1 = cy + r_inner * angle.sin();
                    parts.push(format!(
                        "<path d=\"M{x0:.2},{y0:.2} A{r_outer:.2},{r_outer:.2} 0 {large} 1 {x1:.2},{y1:.2} L{ix0:.2},{iy0:.2} A{r_inner:.2},{r_inner:.2} 0 {large} 0 {ix1:.2},{iy1:.2} Z\" fill=\"{col}\" stroke=\"{bg}\" stroke-width=\"1.6\"/>"
                    ));
                } else if ratio >= 0.999999 {
                    parts.push(format!("<circle cx=\"{cx:.2}\" cy=\"{cy:.2}\" r=\"{r_outer:.2}\" fill=\"{col}\" stroke=\"{bg}\" stroke-width=\"1.6\"/>"));
                } else {
                    parts.push(format!(
                        "<path d=\"M{cx:.2},{cy:.2} L{x0:.2},{y0:.2} A{r_outer:.2},{r_outer:.2} 0 {large} 1 {x1:.2},{y1:.2} Z\" fill=\"{col}\" stroke=\"{bg}\" stroke-width=\"1.6\"/>"
                    ));
                }
                if show_pct && ratio >= 0.05 {
                    let mid = angle + sweep / 2.0;
                    let lr = if donut { (r_outer + r_inner) / 2.0 } else { r_outer * 0.64 };
                    parts.push(format!(
                        "<text x=\"{:.2}\" y=\"{:.2}\" text-anchor=\"middle\" fill=\"#ffffff\" font-size=\"{fs_lbl:.1}\" font-weight=\"600\">{:.1}%</text>",
                        cx + lr * mid.cos(),
                        cy + lr * mid.sin() + fs_lbl * 0.35,
                        ratio * 100.0
                    ));
                }
                let lbl = cats.get(i).filter(|c| !c.is_empty()).cloned().unwrap_or_else(|| format!("分项 {}", i + 1));
                slices.push(json!({ "label": lbl, "value": v, "ratio": ratio }));
                angle = end;
            }

            let mut pie_legend_clipped = false;
            if show_legend {
                let lx = cx + r_outer + 38.0 * s;
                let row_h = fs_tick * 1.75;
                let start_y = cy - (slices.len() as f64 * row_h) / 2.0 + row_h * 0.5;
                for (i, sl) in slices.iter().enumerate() {
                    let col = sanitize_color(
                        colors_custom.get(i).map(String::as_str).unwrap_or(palette[i % palette.len()]),
                        palette[i % palette.len()],
                    );
                    let ry = start_y + i as f64 * row_h;
                    parts.push(format!("<rect x=\"{lx:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" rx=\"3\" fill=\"{col}\"/>", ry - 7.0 * s, 14.0 * s, 14.0 * s));
                    let lbl = sl["label"].as_str().unwrap_or("");
                    let pct = sl["ratio"].as_f64().unwrap_or(0.0) * 100.0;
                    let text_s = format!("{lbl}  ({pct:.1}%)");
                    if lx + 22.0 * s + estimate_width(&text_s, fs_tick, false) > layout.width - 8.0 {
                        pie_legend_clipped = true;
                    }
                    parts.push(render_text_svg(&text_s, lx + 22.0 * s, ry + fs_tick * 0.34, fs_tick, text_primary, TextOpts { align: "left", font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
                }
            }
            let label_clipped = pie_legend_clipped
                || (!title.trim().is_empty() && estimate_width(title, fs_title, false) > layout.width - 16.0);

            json!({
                "mode": "stats",
                "kind": "pie",
                "code": null,
                "title": title,
                "total": total,
                "slices": slices,
                "quality": {
                    "legendOverlap": false,
                    "labelClipped": label_clipped,
                    "pointsOutsideViewport": 0,
                    "invalidLogPoints": 0,
                },
            })
        }

        _ => {
            // Grouped bar chart (vertical or horizontal)
            let series_arr = st.get("series").and_then(Value::as_array).ok_or("柱状图缺少 series 数组")?;
            if series_arr.is_empty() {
                return Err("柱状图 series 不能为空".into());
            }
            let cats: Vec<String> = st
                .get("categories")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect())
                .unwrap_or_default();
            let horizontal = st.get("horizontal").and_then(Value::as_bool).unwrap_or(false);
            let show_vals = st.get("showValues").and_then(Value::as_bool).unwrap_or(false);

            let mut parsed_series = Vec::with_capacity(series_arr.len());
            let mut max_cats = cats.len();
            let mut v_min = 0.0_f64;
            let mut v_max = 0.0_f64;

            for (i, item) in series_arr.iter().enumerate() {
                let name = item.get("name").and_then(Value::as_str).unwrap_or("系列").to_string();
                let col = sanitize_color(
                    item.get("color").and_then(Value::as_str).unwrap_or(palette[i % palette.len()]),
                    palette[i % palette.len()],
                );
                let vals = read_f64_vec(item.get("values").unwrap_or(&Value::Null))?;
                if vals.is_empty() {
                    return Err(format!("柱状图系列 '{name}' 没有有效数值"));
                }
                let errs = if let Some(ev) = item.get("err") {
                    read_f64_vec(ev)?
                } else {
                    Vec::new()
                };
                max_cats = max_cats.max(vals.len());
                for (j, &v) in vals.iter().enumerate() {
                    let e = errs.get(j).copied().unwrap_or(0.0).abs();
                    v_min = v_min.min(v - e);
                    v_max = v_max.max(v + e);
                }
                parsed_series.push((name, col, vals, errs));
            }
            let v_span = if v_max > v_min { v_max - v_min } else { 1.0 };
            if v_max > 0.0 {
                v_max += v_span * 0.14;
            }
            if v_min < 0.0 {
                v_min -= v_span * 0.14;
            }
            if v_max <= v_min {
                v_max = v_min + 1.0;
            }

            parts.push(format!("<rect x=\"{left:.2}\" y=\"{top:.2}\" width=\"{pw:.2}\" height=\"{ph:.2}\" fill=\"{plot_bg}\"/>"));
            let step = nice_step((v_max - v_min) / 5.0);
            let mut tick = (v_min / step).ceil() * step;
            while tick <= v_max + step * 1e-6 {
                if horizontal {
                    let sx = left + ((tick - v_min) / (v_max - v_min)) * pw;
                    if show_grid {
                        let dash = if style == "report" { "" } else { " stroke-dasharray=\"4,4\"" };
                        parts.push(format!("<line x1=\"{sx:.2}\" y1=\"{top:.2}\" x2=\"{sx:.2}\" y2=\"{bottom:.2}\" stroke=\"{grid}\"{dash} stroke-width=\"1.1\"/>"));
                    }
                    parts.push(format!("<text x=\"{sx:.2}\" y=\"{:.2}\" text-anchor=\"middle\" fill=\"{text_primary}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>", bottom + fs_tick * 1.32, fmt_val(tick)));
                } else {
                    let sy = bottom - ((tick - v_min) / (v_max - v_min)) * ph;
                    if show_grid {
                        let dash = if style == "report" { "" } else { " stroke-dasharray=\"4,4\"" };
                        parts.push(format!("<line x1=\"{left:.2}\" y1=\"{sy:.2}\" x2=\"{right:.2}\" y2=\"{sy:.2}\" stroke=\"{grid}\"{dash} stroke-width=\"1.1\"/>"));
                    }
                    parts.push(format!("<text x=\"{:.2}\" y=\"{:.2}\" text-anchor=\"end\" fill=\"{text_primary}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>", left - 9.0, sy + fs_tick * 0.34, fmt_val(tick)));
                }
                tick += step;
            }

            let m = parsed_series.len() as f64;
            let group_span = if horizontal { ph } else { pw } / max_cats.max(1) as f64;
            let inner_span = group_span * 0.72;
            let bw = inner_span / m.max(1.0);
            let zero_t = (0.0 - v_min) / (v_max - v_min);

            let mut bar_rects: Vec<(f64, f64, f64, f64)> = Vec::new();
            for ci in 0..max_cats {
                let lbl = cats.get(ci).cloned().unwrap_or_else(|| format!("{}", ci + 1));
                let g_start = (if horizontal { top } else { left }) + ci as f64 * group_span + (group_span - inner_span) / 2.0;
                if horizontal {
                    let cy = g_start + inner_span / 2.0;
                    parts.push(render_text_svg(&lbl, left - 9.0, cy + fs_tick * 0.34, fs_tick, text_primary, TextOpts { align: "right", font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
                } else {
                    let cx = g_start + inner_span / 2.0;
                    parts.push(render_text_svg(&lbl, cx, bottom + fs_tick * 1.32, fs_tick, text_primary, TextOpts { align: "center", font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
                }
                for (si, (_, col, vals, errs)) in parsed_series.iter().enumerate() {
                    let Some(&val) = vals.get(ci) else { continue };
                    let err = errs.get(ci).copied().unwrap_or(0.0).abs();
                    if horizontal {
                        let by = g_start + si as f64 * bw;
                        let x_zero = left + zero_t * pw;
                        let x_val = left + ((val - v_min) / (v_max - v_min)) * pw;
                        let rx = x_zero.min(x_val);
                        let rw = (x_val - x_zero).abs().max(1.0);
                        let ry = by + 1.0;
                        let rh = (bw - 2.0).max(2.0);
                        bar_rects.push((rx, ry, rx + rw, ry + rh));
                        parts.push(format!("<rect x=\"{rx:.2}\" y=\"{ry:.2}\" width=\"{rw:.2}\" height=\"{rh:.2}\" fill=\"{col}\"/>"));
                        let x_lo = left + ((val - err - v_min) / (v_max - v_min)) * pw;
                        let x_hi = left + ((val + err - v_min) / (v_max - v_min)) * pw;
                        if err > 0.0 {
                            let cy = by + bw / 2.0;
                            let cap = (bw * 0.24).clamp(3.0, 7.0);
                            parts.push(format!("<g stroke=\"{text_secondary}\" stroke-width=\"1.4\"><line x1=\"{x_lo:.2}\" y1=\"{cy:.2}\" x2=\"{x_hi:.2}\" y2=\"{cy:.2}\"/><line x1=\"{x_lo:.2}\" y1=\"{:.2}\" x2=\"{x_lo:.2}\" y2=\"{:.2}\"/><line x1=\"{x_hi:.2}\" y1=\"{:.2}\" x2=\"{x_hi:.2}\" y2=\"{:.2}\"/></g>", cy - cap, cy + cap, cy - cap, cy + cap));
                        }
                        if show_vals {
                            if val >= 0.0 {
                                let lx = if err > 0.0 { x_hi + 6.0 } else { x_val + 6.0 };
                                parts.push(format!("<text x=\"{lx:.2}\" y=\"{:.2}\" fill=\"{text_secondary}\" font-size=\"{fs_lbl:.1}\">{}</text>", by + bw / 2.0 + fs_lbl * 0.34, fmt_val(val)));
                            } else {
                                let lx = if err > 0.0 { x_lo - 6.0 } else { x_val - 6.0 };
                                parts.push(format!("<text x=\"{lx:.2}\" y=\"{:.2}\" text-anchor=\"end\" fill=\"{text_secondary}\" font-size=\"{fs_lbl:.1}\">{}</text>", by + bw / 2.0 + fs_lbl * 0.34, fmt_val(val)));
                            }
                        }
                    } else {
                        let bx = g_start + si as f64 * bw;
                        let y_zero = bottom - zero_t * ph;
                        let y_val = bottom - ((val - v_min) / (v_max - v_min)) * ph;
                        let ry = y_zero.min(y_val);
                        let rh = (y_val - y_zero).abs().max(1.0);
                        let rx = bx + 1.0;
                        let rw = (bw - 2.0).max(2.0);
                        bar_rects.push((rx, ry, rx + rw, ry + rh));
                        parts.push(format!("<rect x=\"{rx:.2}\" y=\"{ry:.2}\" width=\"{rw:.2}\" height=\"{rh:.2}\" fill=\"{col}\"/>"));
                        if err > 0.0 {
                            let cx = bx + bw / 2.0;
                            let y_top = bottom - ((val + err - v_min) / (v_max - v_min)) * ph;
                            let y_bot = bottom - ((val - err - v_min) / (v_max - v_min)) * ph;
                            let cap = (bw * 0.24).clamp(3.0, 7.0);
                            parts.push(format!("<g stroke=\"{text_secondary}\" stroke-width=\"1.4\"><line x1=\"{cx:.2}\" y1=\"{y_top:.2}\" x2=\"{cx:.2}\" y2=\"{y_bot:.2}\"/><line x1=\"{:.2}\" y1=\"{y_top:.2}\" x2=\"{:.2}\" y2=\"{y_top:.2}\"/><line x1=\"{:.2}\" y1=\"{y_bot:.2}\" x2=\"{:.2}\" y2=\"{y_bot:.2}\"/></g>", cx - cap, cx + cap, cx - cap, cx + cap));
                        }
                        if show_vals {
                            if val >= 0.0 {
                                let ly = if err > 0.0 { bottom - ((val + err - v_min) / (v_max - v_min)) * ph - 6.0 } else { y_val - 6.0 };
                                parts.push(format!("<text x=\"{:.2}\" y=\"{ly:.2}\" text-anchor=\"middle\" fill=\"{text_secondary}\" font-size=\"{fs_lbl:.1}\">{}</text>", bx + bw / 2.0, fmt_val(val)));
                            } else {
                                let ly = if err > 0.0 { bottom - ((val - err - v_min) / (v_max - v_min)) * ph + fs_lbl + 4.0 } else { y_val + fs_lbl + 4.0 };
                                parts.push(format!("<text x=\"{:.2}\" y=\"{ly:.2}\" text-anchor=\"middle\" fill=\"{text_secondary}\" font-size=\"{fs_lbl:.1}\">{}</text>", bx + bw / 2.0, fmt_val(val)));
                            }
                        }
                    }
                }
            }

            if box_frame {
                parts.push(format!("<rect x=\"{left:.2}\" y=\"{top:.2}\" width=\"{pw:.2}\" height=\"{ph:.2}\" fill=\"none\" stroke=\"{axis}\" stroke-width=\"{frame_w}\"/>"));
            } else {
                parts.push(format!("<polyline points=\"{left:.2},{top:.2} {left:.2},{bottom:.2} {right:.2},{bottom:.2}\" fill=\"none\" stroke=\"{axis}\" stroke-width=\"{frame_w}\"/>"));
            }

            let mut bar_legend_clipped = false;
            let mut bar_legend_overlap = false;
            if show_legend && parsed_series.len() > 1 {
                let max_w = parsed_series.iter().map(|(n, _, _, _)| estimate_width(n, fs_lbl, false)).fold(40.0_f64, f64::max);
                let row_h = fs_lbl * 1.65;
                let lw = max_w + 38.0 * s;
                let lh = parsed_series.len() as f64 * row_h + 12.0 * s;
                if lw > pw - 16.0 || lh > ph - 16.0 {
                    bar_legend_clipped = true;
                }
                let lx = right - lw - 12.0 * s;
                let ly = top + 12.0 * s;
                bar_legend_overlap = bar_rects.iter().any(|&(x0, y0, x1, y1)| {
                    x0 < lx + lw && x1 > lx && y0 < ly + lh && y1 > ly
                });
                parts.push(format!("<rect x=\"{lx:.2}\" y=\"{ly:.2}\" width=\"{lw:.2}\" height=\"{lh:.2}\" rx=\"6\" fill=\"{badge_bg}\" stroke=\"{badge_border}\" stroke-width=\"1.1\"/>"));
                for (i, (name, col, _, _)) in parsed_series.iter().enumerate() {
                    let cy = ly + 6.0 * s + row_h * (i as f64 + 0.5);
                    parts.push(format!("<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" rx=\"2\" fill=\"{col}\"/>", lx + 10.0 * s, cy - 5.5 * s, 12.0 * s, 11.0 * s));
                    parts.push(render_text_svg(name, lx + 28.0 * s, cy + fs_lbl * 0.34, fs_lbl, text_primary, TextOpts { align: "left", font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
                }
            }

            if !x_label.trim().is_empty() {
                parts.push(render_text_svg(x_label, left + pw / 2.0, bottom + (fs_tick * 1.85 + fs_axis * 0.9).round(), fs_axis, text_primary, TextOpts { align: "center", bold: true, font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
            }
            if !y_label.trim().is_empty() {
                parts.push(render_text_svg(y_label, (left * 0.25).max(22.0), top + ph / 2.0, fs_axis, text_primary, TextOpts { align: "center", bold: true, rotate: Some(-90.0), font_family: &sans_font, serif_font: &serif_font, ..Default::default() }));
            }
            let label_clipped = bar_legend_clipped
                || (!title.trim().is_empty() && estimate_width(title, fs_title, false) > layout.width - 16.0)
                || (!x_label.trim().is_empty() && estimate_width(x_label, fs_axis, false) > layout.width - 16.0)
                || (!y_label.trim().is_empty() && estimate_width(y_label, fs_axis, false) > layout.height - 16.0);

            json!({
                "mode": "stats",
                "kind": "bar",
                "code": null,
                "title": title,
                "series": parsed_series.iter().map(|(name, _, vals, _)| {
                    let n = vals.len();
                    let sum: f64 = vals.iter().sum();
                    let min_v = vals.iter().copied().fold(f64::INFINITY, f64::min);
                    let max_v = vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                    json!({
                        "name": name,
                        "count": n,
                        "mean": if n > 0 { Some(sum / n as f64) } else { None },
                        "min": if n > 0 { Some(min_v) } else { None },
                        "max": if n > 0 { Some(max_v) } else { None },
                    })
                }).collect::<Vec<_>>(),
                "quality": {
                    "legendOverlap": bar_legend_overlap,
                    "labelClipped": label_clipped,
                    "pointsOutsideViewport": 0,
                    "invalidLogPoints": 0,
                },
            })
        }
    };

    parts.push("</svg>".into());
    Ok((parts.join("\n"), report, true, 0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::options_from_args;
    use std::path::Path;

    #[test]
    fn horizontal_bar_renders_error_bars() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "bar",
                "horizontal": true,
                "showValues": true,
                "categories": ["A", "B"],
                "series": [{ "name": "S1", "values": [10, 20], "err": [1.5, 2.5] }]
            }
        });
        let job = options_from_args(&json!({"width": 800, "height": 500, "scale": 1}), Path::new("hb.svg"), true).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, _, ok, _) = render_stats(&doc, &layout).unwrap();
        assert!(ok);
        // Each error bar emits a <g stroke=...><line .../><line .../><line .../></g>
        assert!(svg.contains("<g stroke=\"") && svg.matches("<line x1=\"").count() >= 6, "expected horizontal error bars in svg: {svg}");
    }

    #[test]
    fn all_negative_bar_stays_inside_plot_and_labels_below_bars() {
        let doc = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "title": "All Negative Bars",
            "stats": {
                "kind": "bar",
                "showValues": true,
                "categories": ["A", "B", "C"],
                "series": [{ "name": "S1", "values": [-10, -25, -15], "color": "#1f77b4\" onclick=\"alert(1)" }]
            }
        });
        let job = options_from_args(&json!({"width": 800, "height": 500, "scale": 1}), Path::new("neg.svg"), true).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        let (svg, _, ok, _) = render_stats(&doc, &layout).unwrap();
        assert!(ok);
        assert!(!svg.contains("onclick="), "color XSS leaked into svg: {svg}");
        // Bars must anchor strictly at the plot top (y = top = 53.00), never overflowing above the title.
        assert!(svg.contains("y=\"53.00\" width=\"164.08\" height=\"135.09\""), "expected bars anchored at plot top: {svg}");
        assert!(svg.contains(">-10</text>") && svg.contains(">-25</text>") && svg.contains(">-15</text>"));
    }

    #[test]
    fn single_slice_donut_and_constant_histogram_render_cleanly() {
        let donut = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "pie",
                "donut": true,
                "categories": ["Only"],
                "values": [100],
                "pieColors": ["red\" onmouseover=\"x"]
            }
        });
        let job = options_from_args(&json!({"width": 600, "height": 400, "scale": 1}), Path::new("d.svg"), true).unwrap();
        let layout = PrintLayout::compute(&donut, &job).unwrap();
        let (svg, _, ok, _) = render_stats(&donut, &layout).unwrap();
        assert!(ok);
        assert!(svg.contains("fill-rule=\"evenodd\""), "expected full ring path: {svg}");
        assert!(!svg.contains("onmouseover="), "XSS leaked into donut svg: {svg}");

        let chist = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "histogram",
                "values": [5, 5, 5, 5]
            }
        });
        let (hsvg, rep, ok2, _) = render_stats(&chist, &layout).unwrap();
        assert!(ok2);
        assert_eq!(rep["binCount"], 5);
        assert!(hsvg.contains(">4.6</text>") && hsvg.contains(">5</text>") && hsvg.contains(">5.4</text>"), "expected centered constant histogram ticks: {hsvg}");

        let tiny = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "title": "A very very very very very very very very very very long histogram title exceeding viewport width easily",
            "stats": {
                "kind": "histogram",
                "values": [1e-20, 1e-20]
            }
        });
        let (tsvg, trep, ok3, _) = render_stats(&tiny, &layout).unwrap();
        assert!(ok3);
        assert_eq!(trep["quality"]["labelClipped"], true, "expected labelClipped=true: {}", trep["quality"]);
        assert!(tsvg.contains("e-20"), "expected tiny-scale ticks around 1e-20: {tsvg}");
    }

    #[test]
    fn stats_reports_real_legend_and_stats_card_overlap() {
        let bar_hit = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "bar",
                "categories": ["A", "B", "C"],
                "series": [
                    { "name": "LongSeriesNameOne", "values": [1, 2, 100] },
                    { "name": "LongSeriesNameTwo", "values": [1, 2, 95] }
                ]
            }
        });
        let job = options_from_args(&json!({"width": 600, "height": 400, "scale": 1}), Path::new("bo.svg"), true).unwrap();
        let layout = PrintLayout::compute(&bar_hit, &job).unwrap();
        let (_, rep_hit, ok1, _) = render_stats(&bar_hit, &layout).unwrap();
        assert!(ok1);
        assert_eq!(rep_hit["quality"]["legendOverlap"], true, "expected bar legendOverlap=true: {}", rep_hit["quality"]);

        let bar_clear = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "bar",
                "categories": ["A", "B", "C"],
                "series": [
                    { "name": "S1", "values": [100, 10, 5] },
                    { "name": "S2", "values": [90, 8, 4] }
                ]
            }
        });
        let (_, rep_clear, ok2, _) = render_stats(&bar_clear, &layout).unwrap();
        assert!(ok2);
        assert_eq!(rep_clear["quality"]["legendOverlap"], false, "expected bar legendOverlap=false: {}", rep_clear["quality"]);

        let hist_hit = json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "stats": {
                "kind": "histogram",
                "values": [0, 1, 10, 10, 10, 10, 10, 10]
            }
        });
        let (_, hrep, ok3, _) = render_stats(&hist_hit, &layout).unwrap();
        assert!(ok3);
        assert_eq!(hrep["quality"]["legendOverlap"], true, "expected histogram stats card overlap=true: {}", hrep["quality"]);
    }
}
