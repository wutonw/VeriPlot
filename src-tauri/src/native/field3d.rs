//! Pure-Rust CPU headless renderer for `veriplot/v1` 3D & Field charts
//! (`surface`, `scatter3`, `heatmap`).
//!
//! Matches `src/engine/camera3d.ts`, `src/engine/colormaps.ts`, `src/engine/soft3d.ts`,
//! and `src/engine/field3dPlot.ts` using pure SVG 1.1 vector chrome + direct CPU
//! Z-buffer / bilinear / depth-sorted rasterization onto `tiny_skia::Pixmap`.

use super::expr::CompiledExpr2D;
use super::latex::{esc_xml, estimate_width, render_text_svg, TextOpts};
use super::PrintLayout;
use crate::math::parse_series_with_constants;
use base64::{engine::general_purpose, Engine as _};
use resvg::tiny_skia;
use serde_json::{json, Value};
use std::f64::consts::PI;
use std::fmt::Write;

type Rgb = [u8; 3];
type V3 = [f64; 3];

const STOPS_PARULA: &[Rgb] = &[
    [53, 42, 135],
    [20, 99, 214],
    [6, 156, 207],
    [55, 184, 157],
    [165, 190, 106],
    [248, 186, 67],
    [249, 251, 14],
];
const STOPS_VIRIDIS: &[Rgb] = &[
    [68, 1, 84],
    [72, 40, 120],
    [62, 74, 137],
    [49, 104, 142],
    [38, 130, 142],
    [53, 183, 121],
    [180, 222, 44],
    [253, 231, 37],
];
const STOPS_PLASMA: &[Rgb] = &[
    [13, 8, 135],
    [84, 2, 163],
    [139, 10, 165],
    [185, 50, 137],
    [219, 92, 104],
    [244, 136, 73],
    [254, 188, 43],
    [240, 249, 33],
];
const STOPS_COOLWARM: &[Rgb] = &[
    [59, 76, 192],
    [103, 136, 238],
    [154, 186, 255],
    [221, 221, 221],
    [246, 165, 132],
    [221, 95, 75],
    [180, 4, 38],
];
const STOPS_GRAY: &[Rgb] = &[[28, 28, 30], [125, 125, 128], [238, 238, 240]];

fn hex_to_rgb(hex: &str) -> Rgb {
    let clean = hex.trim().trim_start_matches('#');
    let full = if clean.len() == 3 {
        let mut s = String::with_capacity(6);
        for c in clean.chars() {
            s.push(c);
            s.push(c);
        }
        s
    } else {
        clean.to_string()
    };
    if full.len() == 6 {
        if let Ok(n) = u32::from_str_radix(&full, 16) {
            return [((n >> 16) & 255) as u8, ((n >> 8) & 255) as u8, (n & 255) as u8];
        }
    }
    [31, 119, 180]
}

fn resolve_stops(name: &str, custom: &Option<[Rgb; 3]>) -> Vec<Rgb> {
    match name {
        "viridis" => STOPS_VIRIDIS.to_vec(),
        "plasma" => STOPS_PLASMA.to_vec(),
        "coolwarm" => STOPS_COOLWARM.to_vec(),
        "gray" => STOPS_GRAY.to_vec(),
        "custom" => custom
            .unwrap_or([[29, 53, 87], [42, 157, 143], [244, 162, 97]])
            .to_vec(),
        _ => STOPS_PARULA.to_vec(),
    }
}

fn sample_colormap_rgb(stops: &[Rgb], t_raw: f64) -> Rgb {
    let t = if t_raw.is_finite() {
        t_raw.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if stops.len() < 2 {
        return stops.first().copied().unwrap_or([31, 119, 180]);
    }
    let scaled = t * (stops.len() - 1) as f64;
    let idx = (scaled.floor() as usize).min(stops.len() - 2);
    let frac = scaled - idx as f64;
    let a = stops[idx];
    let b = stops[idx + 1];
    [
        (a[0] as f64 + (b[0] as f64 - a[0] as f64) * frac).round() as u8,
        (a[1] as f64 + (b[1] as f64 - a[1] as f64) * frac).round() as u8,
        (a[2] as f64 + (b[2] as f64 - a[2] as f64) * frac).round() as u8,
    ]
}

fn rgb_hex(c: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

fn build_gradient_svg(id: &str, stops: &[Rgb]) -> String {
    let mut s = format!("<linearGradient id=\"{id}\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\">");
    let denom = (stops.len().saturating_sub(1)).max(1) as f64;
    for (i, c) in stops.iter().enumerate().rev() {
        let pct = (1.0 - i as f64 / denom) * 100.0;
        let _ = write!(s, "<stop offset=\"{pct:.1}%\" stop-color=\"{}\"/>", rgb_hex(*c));
    }
    s.push_str("</linearGradient>");
    s
}

#[derive(Clone, Copy)]
struct ThemeColors {
    bg: &'static str,
    bg_rgb: Rgb,
    plot_bg: &'static str,
    grid: &'static str,
    axis: &'static str,
    axis_rgb: Rgb,
    text_primary: &'static str,
    text_secondary: &'static str,
    text_muted: &'static str,
    badge_bg: &'static str,
}

fn resolve_colors(style: &str, ui_theme: &str) -> ThemeColors {
    match style {
        "paper" | "nature" | "ieee" | "acs" => ThemeColors {
            bg: "#ffffff",
            bg_rgb: [255, 255, 255],
            plot_bg: "#ffffff",
            grid: "#dbdbda",
            axis: "#1e1e1c",
            axis_rgb: [30, 30, 28],
            text_primary: "#141413",
            text_secondary: "#2c2c29",
            text_muted: "#6b6b66",
            badge_bg: "#ffffff",
        },
        "report" => ThemeColors {
            bg: "#ffffff",
            bg_rgb: [255, 255, 255],
            plot_bg: "#eaeaf2",
            grid: "#ffffff",
            axis: "#34343a",
            axis_rgb: [52, 52, 58],
            text_primary: "#1a1a1d",
            text_secondary: "#3e3e46",
            text_muted: "#6b6b73",
            badge_bg: "#ffffff",
        },
        _ if ui_theme == "dark" => ThemeColors {
            bg: "#1a1a19",
            bg_rgb: [26, 26, 25],
            plot_bg: "#151515",
            grid: "#2f2f2e",
            axis: "#8d8d8a",
            axis_rgb: [141, 141, 138],
            text_primary: "#ecece9",
            text_secondary: "#c4c4bd",
            text_muted: "#9a9a94",
            badge_bg: "#1a1a19",
        },
        _ => ThemeColors {
            bg: "#fcfcfb",
            bg_rgb: [252, 252, 251],
            plot_bg: "#ffffff",
            grid: "#dddddc",
            axis: "#242422",
            axis_rgb: [36, 36, 34],
            text_primary: "#1a1a18",
            text_secondary: "#3d3d39",
            text_muted: "#6d6d68",
            badge_bg: "#ffffff",
        },
    }
}

fn sub3(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross3(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot3(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm3(v: V3) -> V3 {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    let d = if len > 0.0 { len } else { 1.0 };
    [v[0] / d, v[1] / d, v[2] / d]
}

fn mul_mat4(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for col in 0..4 {
        let b0 = b[col * 4];
        let b1 = b[col * 4 + 1];
        let b2 = b[col * 4 + 2];
        let b3 = b[col * 4 + 3];
        out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    out
}

#[derive(Clone, Copy)]
struct Projected {
    sx: f64,
    sy: f64,
    depth: f64,
}

struct Camera3D {
    width: f64,
    height: f64,
    mvp: [f64; 16],
    view: [f64; 16],
    eye: V3,
}

impl Camera3D {
    fn new(
        width: f64,
        height: f64,
        cx: f64,
        cy: f64,
        azimuth_deg: f64,
        elevation_deg: f64,
        zoom: f64,
        pan_x: f64,
        pan_y: f64,
        full_bleed: bool,
    ) -> Self {
        let width = width.max(1.0);
        let height = height.max(1.0);
        let el_clamped = if elevation_deg.is_finite() {
            elevation_deg.clamp(-89.0, 89.0)
        } else {
            28.0
        };
        let zoom_clamped = if zoom.is_finite() {
            zoom.clamp(0.35, 4.5)
        } else {
            1.0
        };
        let az = (if azimuth_deg.is_finite() { azimuth_deg } else { -38.0 }) * PI / 180.0;
        let el = el_clamped * PI / 180.0;
        let (sin_el, cos_el) = el.sin_cos();
        let (sin_az, cos_az) = az.sin_cos();

        let dist = (if full_bleed { 3.2 } else { 5.55 }) / zoom_clamped;
        let eye_dir = norm3([cos_el * sin_az, -cos_el * cos_az, sin_el]);
        let eye = [eye_dir[0] * dist, eye_dir[1] * dist, eye_dir[2] * dist];
        let forward = [-eye_dir[0], -eye_dir[1], -eye_dir[2]];
        let world_up = if el_clamped.abs() > 88.5 {
            [-sin_az, cos_az, 0.0]
        } else {
            [0.0, 0.0, 1.0]
        };
        let right = norm3(cross3(forward, world_up));
        let up = norm3(cross3(right, forward));

        let view = [
            right[0], up[0], -forward[0], 0.0,
            right[1], up[1], -forward[1], 0.0,
            right[2], up[2], -forward[2], 0.0,
            -dot3(right, eye), -dot3(up, eye), dot3(forward, eye), 1.0,
        ];

        let fov_y = 34.0 * PI / 180.0;
        let f = 1.0 / (fov_y * 0.5).tan();
        let aspect = width / height;
        let near = 0.05;
        let far = 100.0;
        let nf = 1.0 / (near - far);
        let off_x = (2.0 * (cx + pan_x)) / width - 1.0;
        let off_y = 1.0 - (2.0 * (cy + pan_y)) / height;
        let proj = [
            f / aspect, 0.0, 0.0, 0.0,
            0.0, f, 0.0, 0.0,
            -off_x, -off_y, (far + near) * nf, -1.0,
            0.0, 0.0, 2.0 * far * near * nf, 0.0,
        ];
        let mvp = mul_mat4(&proj, &view);
        Self {
            width,
            height,
            mvp,
            view,
            eye,
        }
    }

    fn project(&self, x: f64, y: f64, z: f64) -> Projected {
        let m = &self.mvp;
        let clip_x = m[0] * x + m[4] * y + m[8] * z + m[12];
        let clip_y = m[1] * x + m[5] * y + m[9] * z + m[13];
        let clip_w = m[3] * x + m[7] * y + m[11] * z + m[15];
        let safe_w = if clip_w.abs() < 1e-6 { 1e-6 } else { clip_w };
        let ndc_x = clip_x / safe_w;
        let ndc_y = clip_y / safe_w;
        let v = &self.view;
        let view_z = v[2] * x + v[6] * y + v[10] * z + v[14];
        Projected {
            sx: (ndc_x * 0.5 + 0.5) * self.width,
            sy: (0.5 - ndc_y * 0.5) * self.height,
            depth: -view_z,
        }
    }

    fn is_back_face(&self, normal: V3, point: V3) -> bool {
        dot3(normal, sub3(self.eye, point)) < 0.0
    }
}

fn nice_step(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return 1.0;
    }
    let pow = 10.0_f64.powf(raw.log10().floor());
    let f = raw / pow;
    let m = if f <= 1.0 {
        1.0
    } else if f <= 2.0 {
        2.0
    } else if f <= 2.5 {
        2.5
    } else if f <= 5.0 {
        5.0
    } else {
        10.0
    };
    m * pow
}

fn fmt_tick(v: f64) -> String {
    if !v.is_finite() || v.abs() < 1e-12 {
        return "0".into();
    }
    if v.abs() >= 1000.0 || v.abs() < 1e-3 {
        let s = format!("{v:.1e}");
        s.replace(".0e", "e")
    } else {
        format!("{v:.3}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .into()
    }
}

fn linear_ticks(min: f64, max: f64, target: usize) -> Vec<(f64, String)> {
    let span = max - min;
    if !span.is_finite() || span <= 0.0 {
        return vec![(min, fmt_tick(min))];
    }
    let step = nice_step(span / target.max(2) as f64);
    let mut cur = (min / step).ceil() * step;
    let mut out = Vec::new();
    for _ in 0..24 {
        if cur > max + step * 1e-6 {
            break;
        }
        if cur >= min - step * 1e-6 {
            out.push((cur, fmt_tick(cur)));
        }
        cur += step;
    }
    if out.is_empty() {
        out.push((min, fmt_tick(min)));
        out.push((max, fmt_tick(max)));
    }
    out
}

#[derive(Clone, Copy)]
pub struct SoftVertex {
    sx: f64,
    sy: f64,
    elevation: f64,
    depth: f64,
    r: f32,
    g: f32,
    b: f32,
    valid: bool,
}

#[derive(Clone, Copy)]
pub struct ScatterPt {
    sx: f64,
    sy: f64,
    bx: f64,
    by: f64,
    depth: f64,
    color: Rgb,
}

pub enum RasterOverlay {
    Surface {
        verts: Vec<SoftVertex>,
        n: usize,
        wire_segs: Vec<(f64, f64, f64, f64, f64, f64, Rgb)>,
        contour_segs: Vec<(f64, f64, f64, f64, f64, f64)>,
    },
    Heatmap {
        zs: Vec<f64>,
        n: usize,
        z_min: f64,
        z_max: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        stops: Vec<Rgb>,
    },
    Scatter3 {
        pts: Vec<ScatterPt>,
        drop_lines: bool,
        connect: bool,
        bg_rgb: Rgb,
        axis_rgb: Rgb,
        radius: f64,
    },
}

#[inline]
fn blend_premul(dst: &mut [u8], r: u8, g: u8, b: u8, a: u8) {
    if a == 0 {
        return;
    }
    if a == 255 {
        dst[0] = r;
        dst[1] = g;
        dst[2] = b;
        dst[3] = 255;
        return;
    }
    let sa = a as u32;
    let inv = 255 - sa;
    let sr = (r as u32 * sa + 127) / 255;
    let sg = (g as u32 * sa + 127) / 255;
    let sb = (b as u32 * sa + 127) / 255;
    dst[0] = (sr + (dst[0] as u32 * inv + 127) / 255).min(255) as u8;
    dst[1] = (sg + (dst[1] as u32 * inv + 127) / 255).min(255) as u8;
    dst[2] = (sb + (dst[2] as u32 * inv + 127) / 255).min(255) as u8;
    dst[3] = (sa + (dst[3] as u32 * inv + 127) / 255).min(255) as u8;
}

fn draw_line_z(
    data: &mut [u8],
    zbuf: Option<&mut [f32]>,
    rw: usize,
    rh: usize,
    x0: f64,
    y0: f64,
    z0: f64,
    x1: f64,
    y1: f64,
    z1: f64,
    color: Rgb,
    alpha: u8,
    bias: f32,
) {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let steps = dx.abs().max(dy.abs()).ceil() as i32;
    if steps <= 0 {
        return;
    }
    let inv = 1.0 / steps as f64;
    let mut zbuf = zbuf;
    for s in 0..=steps {
        let t = s as f64 * inv;
        let px = (x0 + dx * t).round() as i32;
        let py = (y0 + dy * t).round() as i32;
        if px < 0 || py < 0 || px >= rw as i32 || py >= rh as i32 {
            continue;
        }
        let pidx = py as usize * rw + px as usize;
        if let Some(zb) = zbuf.as_deref_mut() {
            let z = (z0 + (z1 - z0) * t) as f32 - bias;
            if z > zb[pidx] {
                continue;
            }
        }
        let off = pidx * 4;
        blend_premul(&mut data[off..off + 4], color[0], color[1], color[2], alpha);
    }
}

fn draw_disc(data: &mut [u8], rw: usize, rh: usize, cx: f64, cy: f64, r: f64, fill: Rgb, border: Rgb, border_w: f64) {
    let outer = r + border_w;
    let min_x = (cx - outer - 1.0).floor().max(0.0) as i32;
    let max_x = (cx + outer + 1.0).ceil().min((rw - 1) as f64) as i32;
    let min_y = (cy - outer - 1.0).floor().max(0.0) as i32;
    let max_y = (cy + outer + 1.0).ceil().min((rh - 1) as f64) as i32;
    for py in min_y..=max_y {
        let dy = py as f64 + 0.5 - cy;
        let row = py as usize * rw;
        for px in min_x..=max_x {
            let dx = px as f64 + 0.5 - cx;
            let d = (dx * dx + dy * dy).sqrt();
            if d > outer + 0.7 {
                continue;
            }
            let off = (row + px as usize) * 4;
            if d <= r - 0.4 {
                blend_premul(&mut data[off..off + 4], fill[0], fill[1], fill[2], 255);
            } else if border_w > 0.05 && d <= outer + 0.5 {
                let cov_outer = (outer + 0.5 - d).clamp(0.0, 1.0);
                if d < r + 0.5 {
                    let t_fill = (r + 0.5 - d).clamp(0.0, 1.0);
                    let rr = (fill[0] as f64 * t_fill + border[0] as f64 * (1.0 - t_fill)).round() as u8;
                    let gg = (fill[1] as f64 * t_fill + border[1] as f64 * (1.0 - t_fill)).round() as u8;
                    let bb = (fill[2] as f64 * t_fill + border[2] as f64 * (1.0 - t_fill)).round() as u8;
                    blend_premul(&mut data[off..off + 4], rr, gg, bb, (cov_outer * 255.0).round() as u8);
                } else {
                    blend_premul(&mut data[off..off + 4], border[0], border[1], border[2], (cov_outer * 255.0).round() as u8);
                }
            } else {
                let cov = (r + 0.6 - d).clamp(0.0, 1.0);
                blend_premul(&mut data[off..off + 4], fill[0], fill[1], fill[2], (cov * 255.0).round() as u8);
            }
        }
    }
}

impl RasterOverlay {
    pub fn composite_into(&self, pixmap: &mut tiny_skia::Pixmap, sx: f64, sy: f64) {
        let rw = pixmap.width() as usize;
        let rh = pixmap.height() as usize;
        let data = pixmap.data_mut();

        match self {
            RasterOverlay::Surface {
                verts,
                n,
                wire_segs,
                contour_segs,
            } => {
                let mut zbuf = vec![f32::INFINITY; rw * rh];
                let plot_px = |data: &mut [u8], zbuf: &mut [f32], px: i32, py: i32, z: f32, r: f32, g: f32, b: f32| {
                    if px < 0 || py < 0 || px >= rw as i32 || py >= rh as i32 {
                        return;
                    }
                    let pidx = py as usize * rw + px as usize;
                    if z < zbuf[pidx] {
                        zbuf[pidx] = z;
                        let off = pidx * 4;
                        data[off] = r.clamp(0.0, 255.0) as u8;
                        data[off + 1] = g.clamp(0.0, 255.0) as u8;
                        data[off + 2] = b.clamp(0.0, 255.0) as u8;
                        data[off + 3] = 255;
                    }
                };
                let draw_tri = |data: &mut [u8], zbuf: &mut [f32], a: SoftVertex, b: SoftVertex, c: SoftVertex| {
                    let ax = a.sx * sx;
                    let ay = a.sy * sy;
                    let bx = b.sx * sx;
                    let by = b.sy * sy;
                    let cx = c.sx * sx;
                    let cy = c.sy * sy;

                    let mut min_x = (ax.min(bx).min(cx) - 0.5).floor() as i32;
                    let mut max_x = (ax.max(bx).max(cx) + 0.5).ceil() as i32;
                    let mut min_y = (ay.min(by).min(cy) - 0.5).floor() as i32;
                    let mut max_y = (ay.max(by).max(cy) + 0.5).ceil() as i32;
                    if max_x < 0 || min_x >= rw as i32 || max_y < 0 || min_y >= rh as i32 {
                        return;
                    }
                    min_x = min_x.max(0);
                    max_x = max_x.min(rw as i32 - 1);
                    min_y = min_y.max(0);
                    max_y = max_y.min(rh as i32 - 1);

                    let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
                    let abs_area = area.abs();
                    if abs_area < 0.02 {
                        let avg_z = ((a.depth + b.depth + c.depth) / 3.0) as f32;
                        let avg_r = (a.r + b.r + c.r) / 3.0;
                        let avg_g = (a.g + b.g + c.g) / 3.0;
                        let avg_b = (a.b + b.b + c.b) / 3.0;
                        let steps = (max_x - min_x).max(max_y - min_y).clamp(1, 12);
                        for s in 0..=steps {
                            let t = s as f64 / steps as f64;
                            plot_px(data, zbuf, (ax + (bx - ax) * t).round() as i32, (ay + (by - ay) * t).round() as i32, avg_z, avg_r, avg_g, avg_b);
                            plot_px(data, zbuf, (bx + (cx - bx) * t).round() as i32, (by + (cy - by) * t).round() as i32, avg_z, avg_r, avg_g, avg_b);
                            plot_px(data, zbuf, (cx + (ax - cx) * t).round() as i32, (cy + (ay - cy) * t).round() as i32, avg_z, avg_r, avg_g, avg_b);
                        }
                        return;
                    }

                    let inv_area = 1.0 / area;
                    let e0dx = by - cy;
                    let e0dy = cx - bx;
                    let e1dx = cy - ay;
                    let e1dy = ax - cx;
                    let e2dx = ay - by;
                    let e2dy = bx - ax;
                    let pad = 0.45;
                    let eps0 = pad * e0dx.hypot(e0dy) / abs_area;
                    let eps1 = pad * e1dx.hypot(e1dy) / abs_area;
                    let eps2 = pad * e2dx.hypot(e2dy) / abs_area;

                    let px0 = min_x as f64 + 0.5;
                    let py0 = min_y as f64 + 0.5;
                    let mut w0_row = (px0 - bx) * e0dx + (py0 - by) * e0dy;
                    let mut w1_row = (px0 - cx) * e1dx + (py0 - cy) * e1dy;

                    for py in min_y..=max_y {
                        let mut w0_raw = w0_row;
                        let mut w1_raw = w1_row;
                        let row_off = py as usize * rw;
                        for px in min_x..=max_x {
                            let l0 = w0_raw * inv_area;
                            let l1 = w1_raw * inv_area;
                            let l2 = 1.0 - l0 - l1;
                            if l0 >= -eps0 && l1 >= -eps1 && l2 >= -eps2 {
                                let c0 = l0.clamp(0.0, 1.0);
                                let c1 = l1.clamp(0.0, 1.0);
                                let c2 = l2.clamp(0.0, 1.0);
                                let sum = c0 + c1 + c2;
                                let inv_s = if sum > 0.0 { 1.0 / sum } else { 1.0 };
                                let n0 = (c0 * inv_s) as f32;
                                let n1 = (c1 * inv_s) as f32;
                                let n2 = (c2 * inv_s) as f32;
                                let z = n0 * a.depth as f32 + n1 * b.depth as f32 + n2 * c.depth as f32;
                                let pidx = row_off + px as usize;
                                if z < zbuf[pidx] {
                                    zbuf[pidx] = z;
                                    let off = pidx * 4;
                                    let rr = n0 * a.r + n1 * b.r + n2 * c.r;
                                    let gg = n0 * a.g + n1 * b.g + n2 * c.g;
                                    let bb = n0 * a.b + n1 * b.b + n2 * c.b;
                                    data[off] = rr.clamp(0.0, 255.0) as u8;
                                    data[off + 1] = gg.clamp(0.0, 255.0) as u8;
                                    data[off + 2] = bb.clamp(0.0, 255.0) as u8;
                                    data[off + 3] = 255;
                                }
                            }
                            w0_raw += e0dx;
                            w1_raw += e1dx;
                        }
                        w0_row += e0dy;
                        w1_row += e1dy;
                    }
                };

                for j in 0..n.saturating_sub(1) {
                    let r0 = j * n;
                    let r1 = (j + 1) * n;
                    for i in 0..n.saturating_sub(1) {
                        let v00 = verts[r0 + i];
                        let v10 = verts[r0 + i + 1];
                        let v11 = verts[r1 + i + 1];
                        let v01 = verts[r1 + i];
                        if !v00.valid || !v10.valid || !v11.valid || !v01.valid {
                            continue;
                        }
                        let main_d = (v00.elevation - v11.elevation).abs();
                        let cross_d = (v10.elevation - v01.elevation).abs();
                        if main_d < cross_d || (main_d == cross_d && ((i + j) & 1) == 0) {
                            draw_tri(data, &mut zbuf, v00, v10, v11);
                            draw_tri(data, &mut zbuf, v00, v11, v01);
                        } else {
                            draw_tri(data, &mut zbuf, v00, v10, v01);
                            draw_tri(data, &mut zbuf, v10, v11, v01);
                        }
                    }
                }

                for &(x0, y0, z0, x1, y1, z1, col) in wire_segs {
                    draw_line_z(
                        data,
                        Some(&mut zbuf),
                        rw,
                        rh,
                        x0 * sx,
                        y0 * sy,
                        z0,
                        x1 * sx,
                        y1 * sy,
                        z1,
                        col,
                        92,
                        0.008,
                    );
                }
                for &(x0, y0, z0, x1, y1, z1) in contour_segs {
                    draw_line_z(
                        data,
                        Some(&mut zbuf),
                        rw,
                        rh,
                        x0 * sx,
                        y0 * sy,
                        z0,
                        x1 * sx,
                        y1 * sy,
                        z1,
                        [24, 24, 28],
                        155,
                        0.012,
                    );
                }
            }
            RasterOverlay::Heatmap {
                zs,
                n,
                z_min,
                z_max,
                left,
                top,
                width,
                height,
                stops,
            } => {
                if *n < 2 {
                    return;
                }
                let x0 = (left * sx).floor().max(0.0) as usize;
                let y0 = (top * sy).floor().max(0.0) as usize;
                let x1 = ((left + width) * sx).ceil().min(rw as f64) as usize;
                let y1 = ((top + height) * sy).ceil().min(rh as f64) as usize;
                let z_span = if (*z_max - *z_min).abs() > 1e-18 {
                    z_max - z_min
                } else {
                    1.0
                };
                let nf = (*n - 1) as f64;
                for py in y0..y1 {
                    let v = 1.0 - ((py as f64 + 0.5) / sy - top) / height;
                    let gy = v.clamp(0.0, 1.0) * nf;
                    let j0 = (gy.floor() as usize).min(n - 2);
                    let fy = gy - j0 as f64;
                    let row_off = py * rw;
                    for px in x0..x1 {
                        let u = ((px as f64 + 0.5) / sx - left) / width;
                        let gx = u.clamp(0.0, 1.0) * nf;
                        let i0 = (gx.floor() as usize).min(n - 2);
                        let fx = gx - i0 as f64;
                        let z00 = zs[j0 * n + i0];
                        let z10 = zs[j0 * n + i0 + 1];
                        let z01 = zs[(j0 + 1) * n + i0];
                        let z11 = zs[(j0 + 1) * n + i0 + 1];
                        if !z00.is_finite() || !z10.is_finite() || !z01.is_finite() || !z11.is_finite() {
                            continue;
                        }
                        let za = z00 + (z10 - z00) * fx;
                        let zb = z01 + (z11 - z01) * fx;
                        let zv = za + (zb - za) * fy;
                        let rgb = sample_colormap_rgb(stops, (zv - z_min) / z_span);
                        let off = (row_off + px) * 4;
                        data[off] = rgb[0];
                        data[off + 1] = rgb[1];
                        data[off + 2] = rgb[2];
                        data[off + 3] = 255;
                    }
                }
            }
            RasterOverlay::Scatter3 {
                pts,
                drop_lines,
                connect,
                bg_rgb,
                axis_rgb,
                radius,
            } => {
                if *drop_lines {
                    for pt in pts {
                        draw_line_z(
                            data,
                            None,
                            rw,
                            rh,
                            pt.sx * sx,
                            pt.sy * sy,
                            0.0,
                            pt.bx * sx,
                            pt.by * sy,
                            0.0,
                            *axis_rgb,
                            72,
                            0.0,
                        );
                    }
                }
                if *connect && pts.len() > 1 {
                    for pair in pts.windows(2) {
                        let a = pair[0];
                        let b = pair[1];
                        let avg = [
                            ((a.color[0] as u16 + b.color[0] as u16) / 2) as u8,
                            ((a.color[1] as u16 + b.color[1] as u16) / 2) as u8,
                            ((a.color[2] as u16 + b.color[2] as u16) / 2) as u8,
                        ];
                        draw_line_z(
                            data,
                            None,
                            rw,
                            rh,
                            a.sx * sx,
                            a.sy * sy,
                            0.0,
                            b.sx * sx,
                            b.sy * sy,
                            0.0,
                            avg,
                            230,
                            0.0,
                        );
                    }
                }
                let r_px = (radius * (sx + sy) * 0.5).max(1.2);
                let bw = if pts.len() > 25_000 {
                    0.0
                } else if pts.len() > 4_000 {
                    (0.55 * sx).min(1.0)
                } else {
                    (1.1 * sx).min(2.2)
                };
                for pt in pts {
                    draw_disc(data, rw, rh, pt.sx * sx, pt.sy * sy, r_px, pt.color, *bg_rgb, bw);
                }
            }
        }
    }

    pub fn to_png_data_uri(&self, width: u32, height: u32, sx: f64, sy: f64) -> Result<String, String> {
        let mut pix = tiny_skia::Pixmap::new(width, height).ok_or("无法分配 3D 图层缓冲")?;
        self.composite_into(&mut pix, sx, sy);
        // Un-premultiply RGBA for standard PNG encoding.
        let mut straight = pix.data().to_vec();
        for px in straight.chunks_exact_mut(4) {
            let a = px[3];
            if a > 0 && a < 255 {
                let af = 255.0 / a as f32;
                px[0] = (px[0] as f32 * af).round().min(255.0) as u8;
                px[1] = (px[1] as f32 * af).round().min(255.0) as u8;
                px[2] = (px[2] as f32 * af).round().min(255.0) as u8;
            }
        }
        let mut png_bytes = Vec::with_capacity((width * height) as usize / 2);
        {
            let mut enc = png::Encoder::new(&mut png_bytes, width, height);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Default);
            let mut writer = enc.write_header().map_err(|e| format!("PNG 头写入失败: {e}"))?;
            writer
                .write_image_data(&straight)
                .map_err(|e| format!("PNG 像素写入失败: {e}"))?;
            writer.finish().map_err(|e| format!("PNG 编码结束失败: {e}"))?;
        }
        Ok(format!(
            "data:image/png;base64,{}",
            general_purpose::STANDARD.encode(png_bytes)
        ))
    }
}

pub struct Field3DScene {
    pub back_svg: String,
    pub front_svg: String,
    pub overlay: Option<RasterOverlay>,
    pub embedded_images: usize,
    pub report: Value,
    pub analysis_ok: bool,
}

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
            let v = item
                .as_f64()
                .filter(|x| x.is_finite())
                .ok_or("三维散点数据必须为有限数字")?;
            out.push(v);
        }
        return Ok(out);
    }
    Err("无效的三维数值序列".into())
}

fn read_range(val: Option<&Value>, fallback: (f64, f64)) -> (f64, f64) {
    if let Some(arr) = val.and_then(Value::as_array) {
        if arr.len() == 2 {
            if let (Some(a), Some(b)) = (arr[0].as_f64(), arr[1].as_f64()) {
                if a.is_finite() && b.is_finite() {
                    return (a, b);
                }
            }
        }
    }
    fallback
}

struct ContourLevel {
    t: f64,
    iso: f64,
    segs: Vec<(f64, f64, f64, f64)>,
}

fn extract_contours(
    xs: &[f64],
    ys: &[f64],
    zs: &[f64],
    n: usize,
    z_min: f64,
    z_max: f64,
    levels: usize,
) -> Vec<ContourLevel> {
    let count = levels.clamp(3, 24);
    let stride = if n > 110 { 2 } else { 1 };
    let z_span = if (z_max - z_min).abs() > 1e-18 {
        z_max - z_min
    } else {
        1.0
    };
    let mut result = Vec::with_capacity(count);
    let interp = |a: f64, b: f64, va: f64, vb: f64| {
        let d = vb - va;
        let k = if d.abs() < 1e-12 { 0.5 } else { (0.0 - va) / d };
        a + k * (b - a)
    };
    for lv in 1..count {
        let t = lv as f64 / count as f64;
        let iso = z_min + z_span * t;
        let mut segs = Vec::new();
        let mut j = 0;
        while j + 1 < n {
            let jn = (j + stride).min(n - 1);
            let mut i = 0;
            while i + 1 < n {
                let i_n = (i + stride).min(n - 1);
                let z00 = zs[j * n + i];
                let z10 = zs[j * n + i_n];
                let z11 = zs[jn * n + i_n];
                let z01 = zs[jn * n + i];
                if !z00.is_finite() || !z10.is_finite() || !z11.is_finite() || !z01.is_finite() {
                    i += stride;
                    continue;
                }
                let mut pts = [(0.0, 0.0); 4];
                let mut pcount = 0usize;
                if (z00 < iso) != (z10 < iso) {
                    pts[pcount] = (interp(xs[i], xs[i_n], z00 - iso, z10 - iso), ys[j]);
                    pcount += 1;
                }
                if (z10 < iso) != (z11 < iso) {
                    pts[pcount] = (xs[i_n], interp(ys[j], ys[jn], z10 - iso, z11 - iso));
                    pcount += 1;
                }
                if (z11 < iso) != (z01 < iso) {
                    pts[pcount] = (interp(xs[i_n], xs[i], z11 - iso, z01 - iso), ys[jn]);
                    pcount += 1;
                }
                if (z01 < iso) != (z00 < iso) {
                    pts[pcount] = (xs[i], interp(ys[jn], ys[j], z01 - iso, z00 - iso));
                    pcount += 1;
                }
                if pcount == 2 {
                    segs.push((pts[0].0, pts[0].1, pts[1].0, pts[1].1));
                } else if pcount == 4 {
                    segs.push((pts[0].0, pts[0].1, pts[1].0, pts[1].1));
                    segs.push((pts[2].0, pts[2].1, pts[3].0, pts[3].1));
                }
                i += stride;
            }
            j += stride;
        }
        result.push(ContourLevel { t, iso, segs });
    }
    result
}

struct BoxWall {
    normal: V3,
    center: V3,
    corners: [V3; 4],
    axis_type: u8, // 0=xy, 1=xz, 2=yz
}

fn box_walls(z_half: f64) -> [BoxWall; 6] {
    [
        BoxWall {
            normal: [0.0, 0.0, 1.0],
            center: [0.0, 0.0, -z_half],
            corners: [
                [-1.0, -1.0, -z_half],
                [1.0, -1.0, -z_half],
                [1.0, 1.0, -z_half],
                [-1.0, 1.0, -z_half],
            ],
            axis_type: 0,
        },
        BoxWall {
            normal: [0.0, 0.0, -1.0],
            center: [0.0, 0.0, z_half],
            corners: [
                [-1.0, -1.0, z_half],
                [1.0, -1.0, z_half],
                [1.0, 1.0, z_half],
                [-1.0, 1.0, z_half],
            ],
            axis_type: 0,
        },
        BoxWall {
            normal: [1.0, 0.0, 0.0],
            center: [-1.0, 0.0, 0.0],
            corners: [
                [-1.0, -1.0, -z_half],
                [-1.0, 1.0, -z_half],
                [-1.0, 1.0, z_half],
                [-1.0, -1.0, z_half],
            ],
            axis_type: 2,
        },
        BoxWall {
            normal: [-1.0, 0.0, 0.0],
            center: [1.0, 0.0, 0.0],
            corners: [
                [1.0, -1.0, -z_half],
                [1.0, 1.0, -z_half],
                [1.0, 1.0, z_half],
                [1.0, -1.0, z_half],
            ],
            axis_type: 2,
        },
        BoxWall {
            normal: [0.0, 1.0, 0.0],
            center: [0.0, -1.0, 0.0],
            corners: [
                [-1.0, -1.0, -z_half],
                [1.0, -1.0, -z_half],
                [1.0, -1.0, z_half],
                [-1.0, -1.0, z_half],
            ],
            axis_type: 1,
        },
        BoxWall {
            normal: [0.0, -1.0, 0.0],
            center: [0.0, 1.0, 0.0],
            corners: [
                [-1.0, 1.0, -z_half],
                [1.0, 1.0, -z_half],
                [1.0, 1.0, z_half],
                [-1.0, 1.0, z_half],
            ],
            axis_type: 1,
        },
    ]
}

fn front_anchors(cam: &Camera3D, z_half: f64) -> (f64, f64, [f64; 2]) {
    let front_y_sign = if cam.project(0.0, -1.0, -z_half).depth < cam.project(0.0, 1.0, -z_half).depth {
        -1.0
    } else {
        1.0
    };
    let front_x_sign = if cam.project(-1.0, 0.0, -z_half).depth < cam.project(1.0, 0.0, -z_half).depth {
        -1.0
    } else {
        1.0
    };
    let corners = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];
    let mut best = corners[0];
    let mut min_sx = f64::INFINITY;
    for c in corners {
        let p = cam.project(c[0], c[1], 0.0);
        if p.sx < min_sx {
            min_sx = p.sx;
            best = c;
        }
    }
    (front_x_sign, front_y_sign, best)
}

fn push_back_walls_svg(
    out: &mut Vec<String>,
    cam: &Camera3D,
    z_half: f64,
    x_min: f64,
    x_max: f64,
    y_min: f64,
    y_max: f64,
    z_min: f64,
    z_max: f64,
    colors: ThemeColors,
    show_grid: bool,
    is_report: bool,
) {
    let x_ticks = linear_ticks(x_min, x_max, 5);
    let y_ticks = linear_ticks(y_min, y_max, 5);
    let z_ticks = linear_ticks(z_min, z_max, 5);
    let nx = |v: f64| -1.0 + ((v - x_min) / (x_max - x_min).max(1e-18)) * 2.0;
    let ny = |v: f64| -1.0 + ((v - y_min) / (y_max - y_min).max(1e-18)) * 2.0;
    let nz = |v: f64| -z_half + ((v - z_min) / (z_max - z_min).max(1e-18)) * (2.0 * z_half);
    let wall_fill = if is_report {
        "#eaeaf2"
    } else if colors.plot_bg == "#ffffff" {
        "#f7f8fa"
    } else {
        colors.plot_bg
    };
    let grid_col = if is_report { "#ffffff" } else { colors.grid };
    let dash = if is_report { "" } else { " stroke-dasharray=\"3,3\"" };

    for w in box_walls(z_half) {
        if cam.is_back_face(w.normal, w.center) {
            continue;
        }
        let pts: Vec<Projected> = w.corners.iter().map(|c| cam.project(c[0], c[1], c[2])).collect();
        let poly = pts
            .iter()
            .map(|p| format!("{:.1},{:.1}", p.sx, p.sy))
            .collect::<Vec<_>>()
            .join(" ");
        let op = if is_report {
            "0.92"
        } else if w.axis_type == 0 {
            "0.95"
        } else {
            "0.72"
        };
        out.push(format!(
            "<polygon points=\"{poly}\" fill=\"{wall_fill}\" fill-opacity=\"{op}\" stroke=\"{}\" stroke-opacity=\"0.32\" stroke-width=\"1\"/>",
            colors.axis
        ));
        if show_grid {
            let gw = if is_report { "1.2" } else { "0.95" };
            match w.axis_type {
                0 => {
                    let z = w.center[2];
                    for (t, _) in &x_ticks {
                        let a = nx(*t);
                        if a.abs() > 0.999 {
                            continue;
                        }
                        let p0 = cam.project(a, -1.0, z);
                        let p1 = cam.project(a, 1.0, z);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                    for (t, _) in &y_ticks {
                        let a = ny(*t);
                        if a.abs() > 0.999 {
                            continue;
                        }
                        let p0 = cam.project(-1.0, a, z);
                        let p1 = cam.project(1.0, a, z);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                }
                1 => {
                    let y = w.center[1];
                    for (t, _) in &x_ticks {
                        let a = nx(*t);
                        if a.abs() > 0.999 {
                            continue;
                        }
                        let p0 = cam.project(a, y, -z_half);
                        let p1 = cam.project(a, y, z_half);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                    for (t, _) in &z_ticks {
                        let a = nz(*t);
                        if a.abs() > z_half - 1e-3 {
                            continue;
                        }
                        let p0 = cam.project(-1.0, y, a);
                        let p1 = cam.project(1.0, y, a);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                }
                _ => {
                    let x = w.center[0];
                    for (t, _) in &y_ticks {
                        let a = ny(*t);
                        if a.abs() > 0.999 {
                            continue;
                        }
                        let p0 = cam.project(x, a, -z_half);
                        let p1 = cam.project(x, a, z_half);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                    for (t, _) in &z_ticks {
                        let a = nz(*t);
                        if a.abs() > z_half - 1e-3 {
                            continue;
                        }
                        let p0 = cam.project(x, -1.0, a);
                        let p1 = cam.project(x, 1.0, a);
                        out.push(format!(
                            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{grid_col}\"{dash} stroke-width=\"{gw}\"/>",
                            p0.sx, p0.sy, p1.sx, p1.sy
                        ));
                    }
                }
            }
        }
    }
}

fn push_axes_labels_svg(
    out: &mut Vec<String>,
    cam: &Camera3D,
    z_half: f64,
    x_min: f64,
    x_max: f64,
    y_min: f64,
    y_max: f64,
    z_min: f64,
    z_max: f64,
    elevation_deg: f64,
    x_label: &str,
    y_label: &str,
    z_label: &str,
    colors: ThemeColors,
    scale: f64,
    fs_tick: f64,
    fs_axis: f64,
    sans_font: &str,
    serif_font: &str,
) {
    let (fx_sign, fy_sign, zc) = front_anchors(cam, z_half);
    let nx = |v: f64| -1.0 + ((v - x_min) / (x_max - x_min).max(1e-18)) * 2.0;
    let ny = |v: f64| -1.0 + ((v - y_min) / (y_max - y_min).max(1e-18)) * 2.0;
    let nz = |v: f64| -z_half + ((v - z_min) / (z_max - z_min).max(1e-18)) * (2.0 * z_half);
    let show_z = elevation_deg.abs() < 76.0;

    let xa = cam.project(-1.0, fy_sign, -z_half);
    let xb = cam.project(1.0, fy_sign, -z_half);
    let ya = cam.project(fx_sign, -1.0, -z_half);
    let yb = cam.project(fx_sign, 1.0, -z_half);
    out.push(format!(
        "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.85\" stroke-width=\"1.35\"/>",
        xa.sx, xa.sy, xb.sx, xb.sy, colors.axis
    ));
    out.push(format!(
        "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.85\" stroke-width=\"1.35\"/>",
        ya.sx, ya.sy, yb.sx, yb.sy, colors.axis
    ));
    if show_z {
        let za = cam.project(zc[0], zc[1], -z_half);
        let zb = cam.project(zc[0], zc[1], z_half);
        out.push(format!(
            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.85\" stroke-width=\"1.35\"/>",
            za.sx, za.sy, zb.sx, zb.sy, colors.axis
        ));
    }

    let tf = (fs_tick * 0.84).round();
    let z_off = if show_z { 0.03 } else { 0.0 };
    for (t, lbl) in linear_ticks(x_min, x_max, 5) {
        let u = nx(t);
        let p0 = cam.project(u, fy_sign, -z_half);
        let p1 = cam.project(u, fy_sign * 1.045, -z_half);
        let lp = cam.project(u, fy_sign * 1.15, -z_half - z_off);
        out.push(format!(
            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
            p0.sx, p0.sy, p1.sx, p1.sy, colors.axis
        ));
        out.push(format!(
            "<text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"middle\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{tf:.1}\">{}</text>",
            lp.sx,
            lp.sy + tf * 0.34,
            colors.text_secondary,
            esc_xml(&lbl)
        ));
    }
    for (t, lbl) in linear_ticks(y_min, y_max, 5) {
        let u = ny(t);
        let p0 = cam.project(fx_sign, u, -z_half);
        let p1 = cam.project(fx_sign * 1.045, u, -z_half);
        let lp = cam.project(fx_sign * 1.15, u, -z_half - z_off);
        out.push(format!(
            "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
            p0.sx, p0.sy, p1.sx, p1.sy, colors.axis
        ));
        out.push(format!(
            "<text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"middle\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{tf:.1}\">{}</text>",
            lp.sx,
            lp.sy + tf * 0.34,
            colors.text_secondary,
            esc_xml(&lbl)
        ));
    }
    if show_z {
        for (t, lbl) in linear_ticks(z_min, z_max, 5) {
            let u = nz(t);
            let p0 = cam.project(zc[0], zc[1], u);
            out.push(format!(
                "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
                p0.sx, p0.sy, p0.sx - 5.0, p0.sy, colors.axis
            ));
            out.push(format!(
                "<text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"end\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{tf:.1}\">{}</text>",
                p0.sx - 9.0,
                p0.sy + tf * 0.34,
                colors.text_secondary,
                esc_xml(&lbl)
            ));
        }
    }

    let lbl_fs = (fs_axis * 0.84).round();
    if !x_label.trim().is_empty() {
        let lp = cam.project(0.0, fy_sign * 1.38, -z_half - 0.05);
        out.push(render_text_svg(
            x_label,
            lp.sx,
            lp.sy + lbl_fs * 0.32,
            lbl_fs,
            colors.text_primary,
            TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
        ));
    }
    if !y_label.trim().is_empty() {
        let lp = cam.project(fx_sign * 1.38, 0.0, -z_half - 0.05);
        out.push(render_text_svg(
            y_label,
            lp.sx,
            lp.sy + lbl_fs * 0.32,
            lbl_fs,
            colors.text_primary,
            TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
        ));
    }
    if show_z && !z_label.trim().is_empty() {
        let lp = cam.project(zc[0], zc[1], 0.0);
        let zx = (lp.sx - 54.0 * scale).max(20.0);
        out.push(render_text_svg(
            z_label,
            zx,
            lp.sy,
            (fs_axis * 0.82).round(),
            colors.text_primary,
            TextOpts { align: "center", bold: true, rotate: Some(-90.0), font_family: sans_font, serif_font, ..Default::default() },
        ));
    }
}

fn push_colorbar_svg(
    out: &mut Vec<String>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    z_min: f64,
    z_max: f64,
    z_label: &str,
    colors: ThemeColors,
    fs_tick: f64,
    sans_font: &str,
    serif_font: &str,
) {
    out.push(format!(
        "<rect x=\"{x:.1}\" y=\"{y:.1}\" width=\"{w:.1}\" height=\"{h:.1}\" fill=\"url(#cmapGrad)\" stroke=\"{}\" stroke-width=\"1.2\"/>",
        colors.axis
    ));
    let tf = (fs_tick * 0.9).round();
    let span = (z_max - z_min).max(1e-18);
    for (t, lbl) in linear_ticks(z_min, z_max, 5) {
        let ty = y + (1.0 - (t - z_min) / span) * h;
        out.push(format!(
            "<line x1=\"{:.1}\" y1=\"{ty:.1}\" x2=\"{:.1}\" y2=\"{ty:.1}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
            x + w, x + w + 4.0, colors.axis
        ));
        out.push(format!(
            "<text x=\"{:.1}\" y=\"{:.1}\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{tf:.1}\">{}</text>",
            x + w + 8.0,
            ty + tf * 0.34,
            colors.text_primary,
            esc_xml(&lbl)
        ));
    }
    if !z_label.trim().is_empty() {
        out.push(render_text_svg(
            z_label,
            x + w / 2.0,
            y - (fs_tick * 0.95).round(),
            (fs_tick * 0.92).round(),
            colors.text_primary,
            TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
        ));
    }
}

fn push_title_svg(out: &mut Vec<String>, title: &str, width: f64, fs_title: f64, scale: f64, full_bleed: bool, colors: ThemeColors, sans_font: &str, serif_font: &str) {
    if title.trim().is_empty() {
        return;
    }
    if full_bleed {
        let bw = (estimate_width(title, fs_title, false) + 48.0).min(width - 40.0);
        let bh = (fs_title * 1.65).round();
        let top_y = (16.0 * scale).round();
        out.push(format!(
            "<rect x=\"{:.1}\" y=\"{top_y:.1}\" width=\"{bw:.1}\" height=\"{bh:.1}\" rx=\"8\" fill=\"{}\" fill-opacity=\"0.88\"/>",
            (width - bw) / 2.0,
            colors.badge_bg
        ));
        out.push(render_text_svg(
            title,
            width / 2.0,
            top_y + bh * 0.54 + fs_title * 0.32,
            fs_title,
            colors.text_primary,
            TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
        ));
    } else {
        out.push(render_text_svg(
            title,
            width / 2.0,
            (46.0 * scale).round(),
            fs_title,
            colors.text_primary,
            TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
        ));
    }
}

fn wrap_svg(width: f64, height: f64, body: &[String], sans_font: &str) -> String {
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\" font-family=\"{sans_font}\">\n{}\n</svg>",
        body.join("\n")
    )
}

fn empty_quality() -> Value {
    json!({
        "legendOverlap": false,
        "labelClipped": false,
        "pointsOutsideViewport": 0,
        "invalidLogPoints": 0,
    })
}

pub fn render_field3d(doc: &Value, layout: &PrintLayout, for_svg: bool) -> Result<Field3DScene, String> {
    let f = doc.get("field3d").and_then(Value::as_object).ok_or("缺少 field3d 配置")?;
    let (sans_font, serif_font) = super::resolve_doc_fonts(doc);
    let sans_font = sans_font.as_str();
    let serif_font = serif_font.as_str();
    let kind = f.get("kind").and_then(Value::as_str).unwrap_or("surface");
    let title = doc.get("title").and_then(Value::as_str).unwrap_or("");
    let style = doc.get("style").and_then(Value::as_str).unwrap_or("paper");
    let ui_theme = doc.get("theme").and_then(Value::as_str).unwrap_or("light");
    let font_scale = doc.get("fontScale").and_then(Value::as_f64).unwrap_or(1.0);
    let default_grid = !matches!(style, "nature" | "acs");
    let default_box = !(kind == "heatmap" && style == "nature");
    let show_grid = doc.get("showGrid").and_then(Value::as_bool).unwrap_or(default_grid);
    let box_frame = doc.get("boxFrame").and_then(Value::as_bool).unwrap_or(default_box);
    let is_report = style == "report";
    let colors = resolve_colors(style, ui_theme);

    let x_label = f.get("xLabel").and_then(Value::as_str).unwrap_or("$x$");
    let y_label = f.get("yLabel").and_then(Value::as_str).unwrap_or("$y$");
    let z_label = f.get("zLabel").and_then(Value::as_str).unwrap_or("$z$");
    let colormap = f.get("colormap").and_then(Value::as_str).unwrap_or("parula");
    let custom_stops: Option<[Rgb; 3]> = f
        .get("customColormap")
        .and_then(Value::as_array)
        .filter(|a| a.len() == 3)
        .map(|a| {
            [
                hex_to_rgb(a[0].as_str().unwrap_or("#1d3557")),
                hex_to_rgb(a[1].as_str().unwrap_or("#2a9d8f")),
                hex_to_rgb(a[2].as_str().unwrap_or("#f4a261")),
            ]
        });
    let stops = resolve_stops(colormap, &custom_stops);
    let full_bleed = f.get("fullBleed").and_then(Value::as_bool).unwrap_or(false) && kind != "scatter3";

    let cam_obj = f.get("camera").and_then(Value::as_object);
    let azimuth = cam_obj.and_then(|c| c.get("azimuth")).and_then(Value::as_f64).unwrap_or(-38.0);
    let elevation = cam_obj.and_then(|c| c.get("elevation")).and_then(Value::as_f64).unwrap_or(28.0);
    let zoom = cam_obj.and_then(|c| c.get("zoom")).and_then(Value::as_f64).unwrap_or(1.0);
    let pan_x = cam_obj.and_then(|c| c.get("panScreenX")).and_then(Value::as_f64).unwrap_or(0.0);
    let pan_y = cam_obj.and_then(|c| c.get("panScreenY")).and_then(Value::as_f64).unwrap_or(0.0);

    let w = layout.width;
    let h = layout.height;
    let s = (w / 980.0).min(h / 660.0).clamp(0.76, 1.18) * font_scale;
    let fs_title = (28.0 * s).round();
    let fs_axis = (22.0 * s).round();
    let fs_tick = (16.0 * s).round();
    let cb_space = (108.0 * s).round();

    let mut back = vec![
        format!("<defs>{}</defs>", build_gradient_svg("cmapGrad", &stops)),
        format!("<rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"{}\"/>", colors.bg),
    ];
    let mut front = vec![format!("<defs>{}</defs>", build_gradient_svg("cmapGrad", &stops))];

    let cb_backdrop = |out: &mut Vec<String>| {
        let fade_w = cb_space + 36.0;
        let offset = (48.0 / fade_w).clamp(0.1, 0.9);
        out.push(format!(
            "<defs><linearGradient id=\"cbFade\"><stop offset=\"0\" stop-color=\"{}\" stop-opacity=\"0\"/><stop offset=\"{offset:.3}\" stop-color=\"{}\"/></linearGradient></defs>",
            colors.bg, colors.bg
        ));
        out.push(format!(
            "<rect x=\"{:.1}\" y=\"0\" width=\"{fade_w:.1}\" height=\"{h}\" fill=\"url(#cbFade)\" fill-opacity=\"0.86\"/>",
            w - cb_space - 36.0
        ));
    };

    if kind == "scatter3" {
        let sc = f.get("scatter").and_then(Value::as_object).ok_or("scatter3 缺少 scatter 配置")?;
        let xs = read_f64_vec(sc.get("x").unwrap_or(&Value::Null))?;
        let ys = read_f64_vec(sc.get("y").unwrap_or(&Value::Null))?;
        let zs = read_f64_vec(sc.get("z").unwrap_or(&Value::Null))?;
        if xs.len() != ys.len() || xs.len() != zs.len() || xs.is_empty() {
            return Err("三维散点数据为空或 X/Y/Z 长度不一致".into());
        }
        let len = xs.len();
        let drop_lines = sc.get("dropLines").and_then(Value::as_bool).unwrap_or(false);
        let connect = sc.get("connect").and_then(Value::as_bool).unwrap_or(false);

        let (mut x_min, mut x_max) = xs.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &v| (a.min(v), b.max(v)));
        let (mut y_min, mut y_max) = ys.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &v| (a.min(v), b.max(v)));
        let (mut z_min, mut z_max) = zs.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &v| (a.min(v), b.max(v)));
        if x_max - x_min < 1e-9 { x_min -= 1.0; x_max += 1.0; }
        if y_max - y_min < 1e-9 { y_min -= 1.0; y_max += 1.0; }
        if z_max - z_min < 1e-9 { z_min -= 1.0; z_max += 1.0; }

        let cx = (w - cb_space) / 2.0 + 34.0;
        let cy = h / 2.0 + 14.0;
        let z_half = 0.66;
        let cam = Camera3D::new(w, h, cx, cy, azimuth, elevation, zoom, pan_x, pan_y, false);

        push_back_walls_svg(&mut back, &cam, z_half, x_min, x_max, y_min, y_max, z_min, z_max, colors, show_grid, is_report);

        let mut pts = Vec::with_capacity(len);
        for i in 0..len {
            let nx = -1.0 + ((xs[i] - x_min) / (x_max - x_min)) * 2.0;
            let ny = -1.0 + ((ys[i] - y_min) / (y_max - y_min)) * 2.0;
            let nz = -z_half + ((zs[i] - z_min) / (z_max - z_min)) * (2.0 * z_half);
            let p = cam.project(nx, ny, nz);
            let b = cam.project(nx, ny, -z_half);
            let color = sample_colormap_rgb(&stops, (zs[i] - z_min) / (z_max - z_min));
            pts.push(ScatterPt {
                sx: p.sx,
                sy: p.sy,
                bx: b.sx,
                by: b.sy,
                depth: p.depth,
                color,
            });
        }
        pts.sort_by(|a, b| b.depth.partial_cmp(&a.depth).unwrap_or(std::cmp::Ordering::Equal));

        let radius = if len <= 500 {
            5.0 * s.max(0.85)
        } else if len <= 5_000 {
            3.2 * s.max(0.8)
        } else if len <= 25_000 {
            2.1 * s.max(0.78)
        } else {
            1.45
        };

        let mut embedded_images = 0usize;
        let overlay = if for_svg && len <= 4_000 {
            if drop_lines {
                for pt in &pts {
                    front.push(format!(
                        "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.28\" stroke-dasharray=\"3,3\" stroke-width=\"1\"/>",
                        pt.sx, pt.sy, pt.bx, pt.by, colors.axis
                    ));
                }
            }
            if connect && pts.len() > 1 {
                for pair in pts.windows(2) {
                    let a = pair[0];
                    let b = pair[1];
                    let avg = [
                        ((a.color[0] as u16 + b.color[0] as u16) / 2) as u8,
                        ((a.color[1] as u16 + b.color[1] as u16) / 2) as u8,
                        ((a.color[2] as u16 + b.color[2] as u16) / 2) as u8,
                    ];
                    front.push(format!(
                        "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"2.2\"/>",
                        a.sx, a.sy, b.sx, b.sy, rgb_hex(avg)
                    ));
                }
            }
            for pt in &pts {
                front.push(format!(
                    "<circle cx=\"{:.1}\" cy=\"{:.1}\" r=\"{radius:.2}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1.1\"/>",
                    pt.sx, pt.sy, rgb_hex(pt.color), colors.bg
                ));
            }
            None
        } else {
            if for_svg {
                embedded_images = 1;
            }
            Some(RasterOverlay::Scatter3 {
                pts,
                drop_lines,
                connect,
                bg_rgb: colors.bg_rgb,
                axis_rgb: colors.axis_rgb,
                radius,
            })
        };

        push_axes_labels_svg(
            &mut front, &cam, z_half, x_min, x_max, y_min, y_max, z_min, z_max,
            elevation, x_label, y_label, z_label, colors, s, fs_tick, fs_axis, sans_font, serif_font,
        );
        let cb_h = (h * 0.56).min(360.0);
        push_colorbar_svg(&mut front, w - cb_space + 10.0, (h - cb_h) / 2.0 + 16.0, 18.0, cb_h, z_min, z_max, z_label, colors, fs_tick, sans_font, serif_font);
        push_title_svg(&mut front, title, w, fs_title, s, false, colors, sans_font, serif_font);

        let report = json!({
            "mode": "3d",
            "kind": "scatter3",
            "code": null,
            "title": title,
            "pointsCount": len,
            "sourceRows": sc.get("_sourceRows").and_then(Value::as_u64).unwrap_or(len as u64),
            "validRows": sc.get("_validRows").and_then(Value::as_u64).unwrap_or(len as u64),
            "missingRows": sc.get("_missingRows").and_then(Value::as_u64).unwrap_or(0),
            "invalidRows": sc.get("_invalidRows").and_then(Value::as_u64).unwrap_or(0),
            "xRange": { "xMin": x_min, "xMax": x_max },
            "yRange": { "yMin": y_min, "yMax": y_max },
            "zRange": { "zMin": z_min, "zMax": z_max },
            "quality": empty_quality(),
        });

        return Ok(Field3DScene {
            back_svg: wrap_svg(w, h, &back, sans_font),
            front_svg: wrap_svg(w, h, &front, sans_font),
            overlay,
            embedded_images,
            report,
            analysis_ok: true,
        });
    }

    // Surface / Heatmap share expression evaluation
    let expr_str = f.get("expr").and_then(Value::as_str).unwrap_or("");
    let span = f.get("viewSpan").and_then(Value::as_f64).unwrap_or(10.0).clamp(0.05, 1e5);
    let (x_min, x_max) = read_range(f.get("xRange"), (-span, span));
    let (y_min, y_max) = read_range(f.get("yRange"), (-span, span));
    let requested_n = f.get("gridN").and_then(Value::as_u64).unwrap_or(112).clamp(48, 180) as usize;
    let n = requested_n.max(144).min(180);

    let eval_res: Result<(Vec<f64>, Vec<f64>, Vec<f64>, f64, f64), String> = (|| {
        if x_min >= x_max || y_min >= y_max {
            return Err("X 或 Y 范围无效：最小值必须小于最大值".into());
        }
        let compiled = CompiledExpr2D::compile(expr_str)?;
        let xs: Vec<f64> = (0..n).map(|i| x_min + (x_max - x_min) * i as f64 / (n - 1) as f64).collect();
        let ys: Vec<f64> = (0..n).map(|j| y_min + (y_max - y_min) * j as f64 / (n - 1) as f64).collect();
        let mut zs = Vec::with_capacity(n * n);
        let mut z_min = f64::INFINITY;
        let mut z_max = f64::NEG_INFINITY;
        for &yv in &ys {
            for &xv in &xs {
                let val = compiled.eval(xv, yv);
                let clamped = if val.is_finite() { val.clamp(-1e6, 1e6) } else { f64::NAN };
                zs.push(clamped);
                if clamped.is_finite() {
                    z_min = z_min.min(clamped);
                    z_max = z_max.max(clamped);
                }
            }
        }
        if !z_min.is_finite() || !z_max.is_finite() {
            return Err("该定义域内函数无有效实数值".into());
        }
        if z_max - z_min < 1e-9 {
            z_min -= 0.5;
            z_max += 0.5;
        }
        Ok((xs, ys, zs, z_min, z_max))
    })();

    let (xs, ys, zs, z_min, z_max) = match eval_res {
        Ok(data) => data,
        Err(err_msg) => {
            front.push(render_text_svg(
                &err_msg,
                w / 2.0,
                h / 2.0,
                16.0 * s,
                colors.text_muted,
                TextOpts { align: "center", font_family: sans_font, serif_font, ..Default::default() },
            ));
            push_title_svg(&mut front, title, w, fs_title, s, false, colors, sans_font, serif_font);
            let report = json!({
                "mode": "3d",
                "kind": kind,
                "code": "ANALYSIS_FAILED",
                "title": title,
                "domain": { "xMin": x_min, "xMax": x_max, "yMin": y_min, "yMax": y_max },
                "zRange": { "zMin": 0.0, "zMax": 1.0 },
                "gridN": 0,
                "error": err_msg,
                "quality": empty_quality(),
            });
            return Ok(Field3DScene {
                back_svg: wrap_svg(w, h, &back, sans_font),
                front_svg: wrap_svg(w, h, &front, sans_font),
                overlay: None,
                embedded_images: 0,
                report,
                analysis_ok: false,
            });
        }
    };

    let contour_levels = f.get("contourLevels").and_then(Value::as_u64).unwrap_or(10).clamp(4, 24) as usize;

    if kind == "heatmap" {
        let pad_left = if full_bleed { 0.0 } else { (108.0 * s).round() };
        let pad_right = if full_bleed { 0.0 } else { (118.0 * s).round() };
        let pad_top = if full_bleed { 0.0 } else { if title.trim().is_empty() { (30.0 * s).round() } else { (72.0 * s).round() } };
        let pad_bottom = if full_bleed { 0.0 } else { (86.0 * s).round() };
        let pw = (w - pad_left - pad_right).max(120.0);
        let ph = (h - pad_top - pad_bottom).max(120.0);
        let right = pad_left + pw;
        let bottom = pad_top + ph;

        if f.get("showContours").and_then(Value::as_bool).unwrap_or(true) {
            let contours = extract_contours(&xs, &ys, &zs, n, z_min, z_max, contour_levels);
            let mx = |x: f64| pad_left + ((x - x_min) / (x_max - x_min)) * pw;
            let my = |y: f64| bottom - ((y - y_min) / (y_max - y_min)) * ph;
            let mut d = String::new();
            for lv in &contours {
                for &(x0, y0, x1, y1) in &lv.segs {
                    let _ = write!(d, "M{:.1},{:.1}L{:.1},{:.1} ", mx(x0), my(y0), mx(x1), my(y1));
                }
            }
            if !d.is_empty() {
                front.push(format!(
                    "<path d=\"{}\" fill=\"none\" stroke=\"#141416\" stroke-opacity=\"0.52\" stroke-width=\"1.05\"/>",
                    d.trim()
                ));
            }
        }

        if full_bleed {
            cb_backdrop(&mut front);
            let cb_h = (h * 0.56).min(340.0);
            push_colorbar_svg(&mut front, w - cb_space + 8.0, (h - cb_h) / 2.0 + 12.0, 18.0, cb_h, z_min, z_max, z_label, colors, fs_tick, sans_font, serif_font);
        } else {
            front.push(format!(
                "<rect x=\"{pad_left:.1}\" y=\"{pad_top:.1}\" width=\"{pw:.1}\" height=\"{ph:.1}\" fill=\"none\" stroke=\"{}\" stroke-width=\"1.5\"/>",
                colors.axis
            ));
            let tick_len = (6.0 * s).round();
            for (t, lbl) in linear_ticks(x_min, x_max, 6) {
                let sx = pad_left + ((t - x_min) / (x_max - x_min)) * pw;
                front.push(format!("<line x1=\"{sx:.1}\" y1=\"{bottom:.1}\" x2=\"{sx:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"1.3\"/>", bottom - tick_len, colors.axis));
                if box_frame {
                    front.push(format!("<line x1=\"{sx:.1}\" y1=\"{pad_top:.1}\" x2=\"{sx:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-width=\"1.3\"/>", pad_top + tick_len, colors.axis));
                }
                front.push(format!(
                    "<text x=\"{sx:.1}\" y=\"{:.1}\" text-anchor=\"middle\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>",
                    bottom + fs_tick * 1.32, colors.text_primary, esc_xml(&lbl)
                ));
            }
            for (t, lbl) in linear_ticks(y_min, y_max, 6) {
                let sy = bottom - ((t - y_min) / (y_max - y_min)) * ph;
                front.push(format!("<line x1=\"{pad_left:.1}\" y1=\"{sy:.1}\" x2=\"{:.1}\" y2=\"{sy:.1}\" stroke=\"{}\" stroke-width=\"1.3\"/>", pad_left + tick_len, colors.axis));
                if box_frame {
                    front.push(format!("<line x1=\"{right:.1}\" y1=\"{sy:.1}\" x2=\"{:.1}\" y2=\"{sy:.1}\" stroke=\"{}\" stroke-width=\"1.3\"/>", right - tick_len, colors.axis));
                }
                front.push(format!(
                    "<text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"end\" fill=\"{}\" font-family=\"{serif_font}\" font-size=\"{fs_tick:.1}\">{}</text>",
                    pad_left - 10.0, sy + fs_tick * 0.34, colors.text_primary, esc_xml(&lbl)
                ));
            }
            if !x_label.trim().is_empty() {
                front.push(render_text_svg(
                    x_label,
                    pad_left + pw / 2.0,
                    bottom + (fs_tick * 1.85 + fs_axis * 0.9).round(),
                    fs_axis,
                    colors.text_primary,
                    TextOpts { align: "center", bold: true, font_family: sans_font, serif_font, ..Default::default() },
                ));
            }
            if !y_label.trim().is_empty() {
                front.push(render_text_svg(
                    y_label,
                    (pad_left * 0.24).max(22.0),
                    pad_top + ph / 2.0,
                    fs_axis,
                    colors.text_primary,
                    TextOpts { align: "center", bold: true, rotate: Some(-90.0), font_family: sans_font, serif_font, ..Default::default() },
                ));
            }
            push_colorbar_svg(&mut front, right + 20.0, pad_top, 18.0, ph, z_min, z_max, z_label, colors, fs_tick, sans_font, serif_font);
        }
        push_title_svg(&mut front, title, w, fs_title, s, full_bleed, colors, sans_font, serif_font);

        let report = json!({
            "mode": "3d",
            "kind": "heatmap",
            "code": null,
            "title": title,
            "domain": { "xMin": x_min, "xMax": x_max, "yMin": y_min, "yMax": y_max },
            "zRange": { "zMin": z_min, "zMax": z_max },
            "gridN": n,
            "error": null,
            "quality": empty_quality(),
        });

        return Ok(Field3DScene {
            back_svg: wrap_svg(w, h, &back, sans_font),
            front_svg: wrap_svg(w, h, &front, sans_font),
            overlay: Some(RasterOverlay::Heatmap {
                zs,
                n,
                z_min,
                z_max,
                left: pad_left,
                top: pad_top,
                width: pw,
                height: ph,
                stops,
            }),
            embedded_images: usize::from(for_svg),
            report,
            analysis_ok: true,
        });
    }

    // 3D Surface
    let cx = if full_bleed { w / 2.0 } else { (w - cb_space) / 2.0 + 34.0 };
    let cy = h / 2.0 + 12.0;
    let world_half = if full_bleed { 1.55 } else { 1.0 };
    let z_half = if full_bleed { 0.72 } else { 0.66 };
    let cam = Camera3D::new(w, h, cx, cy, azimuth, elevation, zoom, pan_x, pan_y, full_bleed);

    if !full_bleed {
        push_back_walls_svg(&mut back, &cam, z_half, x_min, x_max, y_min, y_max, z_min, z_max, colors, show_grid, is_report);
        if f.get("showFloorContours").and_then(Value::as_bool).unwrap_or(true) && elevation > -20.0 {
            let contours = extract_contours(&xs, &ys, &zs, n, z_min, z_max, contour_levels);
            let floor_z = -z_half + 0.002;
            for lv in &contours {
                if lv.segs.is_empty() {
                    continue;
                }
                let mut d = String::new();
                for &(x0, y0, x1, y1) in &lv.segs {
                    let a = cam.project(-1.0 + ((x0 - x_min) / (x_max - x_min)) * 2.0, -1.0 + ((y0 - y_min) / (y_max - y_min)) * 2.0, floor_z);
                    let b = cam.project(-1.0 + ((x1 - x_min) / (x_max - x_min)) * 2.0, -1.0 + ((y1 - y_min) / (y_max - y_min)) * 2.0, floor_z);
                    let _ = write!(d, "M{:.1},{:.1}L{:.1},{:.1} ", a.sx, a.sy, b.sx, b.sy);
                }
                let col = sample_colormap_rgb(&stops, lv.t);
                back.push(format!(
                    "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-opacity=\"0.78\" stroke-width=\"1.05\"/>",
                    d.trim(),
                    rgb_hex(col)
                ));
            }
        }
    } else if show_grid {
        let floor_z = -z_half;
        for k in (-6..=6).step_by(2) {
            let t = (k as f64 / 6.0) * world_half;
            let a = cam.project(t, -world_half, floor_z);
            let b = cam.project(t, world_half, floor_z);
            let c = cam.project(-world_half, t, floor_z);
            let d = cam.project(world_half, t, floor_z);
            back.push(format!(
                "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.08\" stroke-width=\"0.9\"/>",
                a.sx, a.sy, b.sx, b.sy, colors.axis
            ));
            back.push(format!(
                "<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{}\" stroke-opacity=\"0.08\" stroke-width=\"0.9\"/>",
                c.sx, c.sy, d.sx, d.sy, colors.axis
            ));
        }
    }

    let shading = f.get("shading").and_then(Value::as_str).unwrap_or("smooth");
    let z_span = z_max - z_min;
    let inv_span = 1.0 / z_span;
    let norm_z = |zv: f64| -z_half + (zv - z_min) * inv_span * (2.0 * z_half);

    let mut verts = Vec::with_capacity(n * n);
    for j in 0..n {
        let jm = j.saturating_sub(1);
        let jp = (j + 1).min(n - 1);
        let ny = -world_half + (2.0 * world_half * j as f64) / (n - 1) as f64;
        for i in 0..n {
            let zv = zs[j * n + i];
            if !zv.is_finite() {
                verts.push(SoftVertex {
                    sx: 0.0, sy: 0.0, elevation: 0.0, depth: 1e9, r: 0.0, g: 0.0, b: 0.0, valid: false,
                });
                continue;
            }
            let im = i.saturating_sub(1);
            let ip = (i + 1).min(n - 1);
            let zl = zs[j * n + im];
            let zr = zs[j * n + ip];
            let zd = zs[jm * n + i];
            let zu = zs[jp * n + i];
            let shade = if zl.is_finite() && zr.is_finite() && zd.is_finite() && zu.is_finite() {
                let gx = (zr - zl) * inv_span * (n as f64 * 0.24);
                let gy = (zu - zd) * inv_span * (n as f64 * 0.24);
                let len = (gx * gx + gy * gy + 1.0).sqrt();
                let ndotl = (-0.42 * gx - 0.28 * gy + 0.86) / len;
                if shading == "matte" {
                    0.86 + 0.16 * ndotl.max(0.0)
                } else {
                    0.80 + 0.26 * ndotl.max(0.0)
                }
            } else {
                1.0
            };
            let spec = if shading == "smooth" && shade > 0.96 {
                (shade - 0.96) * 145.0
            } else {
                0.0
            };
            let nx = -world_half + (2.0 * world_half * i as f64) / (n - 1) as f64;
            let p = cam.project(nx, ny, norm_z(zv));
            let base = sample_colormap_rgb(&stops, (zv - z_min) * inv_span);
            verts.push(SoftVertex {
                sx: p.sx,
                sy: p.sy,
                elevation: zv,
                depth: p.depth,
                r: (base[0] as f64 * shade + spec).min(255.0) as f32,
                g: (base[1] as f64 * shade + spec).min(255.0) as f32,
                b: (base[2] as f64 * shade + spec).min(255.0) as f32,
                valid: true,
            });
        }
    }

    let mut wire_segs = Vec::new();
    if f.get("showWireframe").and_then(Value::as_bool).unwrap_or(false) {
        let step = (n / 18).max(4);
        for j in (0..n).step_by(step) {
            for i in 0..n - 1 {
                let a = verts[j * n + i];
                let b = verts[j * n + i + 1];
                if a.valid && b.valid {
                    wire_segs.push((a.sx, a.sy, a.depth, b.sx, b.sy, b.depth, [30, 30, 34]));
                }
            }
        }
        for i in (0..n).step_by(step) {
            for j in 0..n - 1 {
                let a = verts[j * n + i];
                let b = verts[(j + 1) * n + i];
                if a.valid && b.valid {
                    wire_segs.push((a.sx, a.sy, a.depth, b.sx, b.sy, b.depth, [30, 30, 34]));
                }
            }
        }
    }

    let mut contour_segs = Vec::new();
    if f.get("showSurfaceContours").and_then(Value::as_bool).unwrap_or(false) {
        let contours = extract_contours(&xs, &ys, &zs, n, z_min, z_max, contour_levels);
        for lv in &contours {
            let nz = norm_z(lv.iso);
            for &(x0, y0, x1, y1) in &lv.segs {
                let a = cam.project(-world_half + ((x0 - x_min) / (x_max - x_min)) * 2.0 * world_half, -world_half + ((y0 - y_min) / (y_max - y_min)) * 2.0 * world_half, nz);
                let b = cam.project(-world_half + ((x1 - x_min) / (x_max - x_min)) * 2.0 * world_half, -world_half + ((y1 - y_min) / (y_max - y_min)) * 2.0 * world_half, nz);
                contour_segs.push((a.sx, a.sy, a.depth, b.sx, b.sy, b.depth));
            }
        }
    }

    if !full_bleed {
        push_axes_labels_svg(
            &mut front, &cam, z_half, x_min, x_max, y_min, y_max, z_min, z_max,
            elevation, x_label, y_label, z_label, colors, s, fs_tick, fs_axis, sans_font, serif_font,
        );
    } else {
        cb_backdrop(&mut front);
    }
    let cb_h = (h * 0.56).min(350.0);
    push_colorbar_svg(&mut front, w - cb_space + 10.0, (h - cb_h) / 2.0 + 16.0, 18.0, cb_h, z_min, z_max, z_label, colors, fs_tick, sans_font, serif_font);
    push_title_svg(&mut front, title, w, fs_title, s, full_bleed, colors, sans_font, serif_font);

    let report = json!({
        "mode": "3d",
        "kind": "surface",
        "code": null,
        "title": title,
        "domain": { "xMin": x_min, "xMax": x_max, "yMin": y_min, "yMax": y_max },
        "zRange": { "zMin": z_min, "zMax": z_max },
        "gridN": n,
        "error": null,
        "quality": empty_quality(),
    });

    Ok(Field3DScene {
        back_svg: wrap_svg(w, h, &back, sans_font),
        front_svg: wrap_svg(w, h, &front, sans_font),
        overlay: Some(RasterOverlay::Surface {
            verts,
            n,
            wire_segs,
            contour_segs,
        }),
        embedded_images: usize::from(for_svg),
        report,
        analysis_ok: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::{options_from_args, render};
    use std::path::Path;

    #[test]
    fn renders_surface_scatter_and_heatmap_pure_rust() {
        let surface = json!({
            "apiVersion": "veriplot/v1",
            "mode": "3d",
            "title": "Dipole",
            "field3d": {
                "kind": "surface",
                "expr": "1/sqrt((x-1.5)^2 + y^2 + 0.35) - 1/sqrt((x+1.5)^2 + y^2 + 0.35)",
                "xRange": [-4, 4],
                "yRange": [-4, 4],
                "showFloorContours": true
            }
        });
        let job = options_from_args(&json!({"width": 640, "height": 420, "scale": 1}), Path::new("s.png"), true).unwrap();
        let art = render(&surface, &job).unwrap();
        assert!(art.analysis_ok && !art.strict_failed);
        assert_eq!(art.report["engine"], "rust-cpu");
        assert!(art.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        let svg_job = options_from_args(&json!({"width": 640, "height": 420, "scale": 1}), Path::new("s.svg"), true).unwrap();
        let svg_art = render(&surface, &svg_job).unwrap();
        assert_eq!(svg_art.report["outputKind"], "hybrid");
        assert_eq!(svg_art.report["export"]["embeddedImages"], 1);

        let scatter = json!({
            "apiVersion": "veriplot/v1",
            "mode": "3d",
            "field3d": {
                "kind": "scatter3",
                "scatter": { "x": [0, 1, 2], "y": [0, 2, 1], "z": [1, 3, 2], "dropLines": true }
            }
        });
        let sc_svg = render(&scatter, &svg_job).unwrap();
        assert_eq!(sc_svg.report["outputKind"], "vector");
        assert_eq!(sc_svg.report["export"]["embeddedImages"], 0);
        assert_eq!(sc_svg.report["pointsCount"], 3);

        let hm = json!({
            "apiVersion": "veriplot/v1",
            "mode": "3d",
            "field3d": { "kind": "heatmap", "expr": "sin(x)*cos(y)", "xRange": [-3, 3], "yRange": [-3, 3], "showContours": true }
        });
        let hm_art = render(&hm, &job).unwrap();
        assert!(hm_art.analysis_ok);
        assert_eq!(hm_art.report["kind"], "heatmap");
        assert!(hm_art.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
