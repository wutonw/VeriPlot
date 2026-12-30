//! Pure-Rust CPU headless renderer for `veriplot/v1` 2D and Stats charts.
//!
//! Generates a single publication-grade SVG scene and rasterizes it with `resvg`
//! + `tiny-skia` into PNG, grayscale PNG, RGB LZW TIFF, or grayscale LZW TIFF —
//! with zero WebView2 dependency and zero child process spawning.

pub mod expr;
pub mod field3d;
pub mod latex;
pub mod plot2d;
pub mod stats;

use crate::api::{validate_output_format, RenderJobInfo};
use crate::raster;
use resvg::{tiny_skia, usvg};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

pub const PALETTE_DEFAULT: &[&str] = &[
    "#1f77b4", "#d62728", "#2ca02c", "#ff7f0e", "#9467bd",
    "#17becf", "#e377c2", "#8c564b", "#bcbd22", "#3b5bdb",
];
pub const PALETTE_OKABE_ITO: &[&str] = &[
    "#0072b2", "#d55e00", "#009e73", "#e69f00", "#cc79a7",
    "#56b4e9", "#f0e442", "#000000",
];
pub const PALETTE_TOL_BRIGHT: &[&str] = &[
    "#4477aa", "#ee6677", "#228833", "#ccbb44", "#66ccee",
    "#aa3377", "#bbbbbb",
];
pub const PALETTE_NATURE: &[&str] = &[
    "#e64b35", "#4dbbd5", "#00a087", "#3c5488", "#f39b7f",
    "#8491b4", "#91d1c2", "#dc0000", "#7e6148",
];
pub const PALETTE_IEEE: &[&str] = &[
    "#004488", "#bb5566", "#ddaa33", "#000000", "#5588bb",
    "#882255", "#44aa99",
];
pub const PALETTE_GRAYSCALE: &[&str] = &[
    "#111111", "#555555", "#888888", "#333333", "#707070", "#9c9c9c",
];

pub fn resolve_palette_name(doc: &Value) -> &'static str {
    if let Some(p) = doc.get("palette").and_then(Value::as_str) {
        return match p {
            "okabe-ito" => "okabe-ito",
            "tol-bright" => "tol-bright",
            "nature" => "nature",
            "ieee" => "ieee",
            "grayscale" => "grayscale",
            _ => "default",
        };
    }
    match doc.get("style").and_then(Value::as_str).unwrap_or("paper") {
        "nature" | "acs" => "okabe-ito",
        "ieee" => "ieee",
        _ => "default",
    }
}

pub fn resolve_palette(doc: &Value) -> &'static [&'static str] {
    match resolve_palette_name(doc) {
        "okabe-ito" => PALETTE_OKABE_ITO,
        "tol-bright" => PALETTE_TOL_BRIGHT,
        "nature" => PALETTE_NATURE,
        "ieee" => PALETTE_IEEE,
        "grayscale" => PALETTE_GRAYSCALE,
        _ => PALETTE_DEFAULT,
    }
}

pub struct NativeArtifact {
    pub bytes: Vec<u8>,
    pub report: Value,
    pub analysis_ok: bool,
    #[allow(dead_code)]
    pub invalid_log_points: usize,
    pub strict_failed: bool,
}

/// Returns `true` when this JSON document can be rendered purely in Rust without WebView2.
pub fn handles(doc: &Value) -> bool {
    let api_ok = matches!(
        doc.get("apiVersion").and_then(Value::as_str),
        Some("veriplot/v1")
    );
    let mode = doc.get("mode").and_then(Value::as_str);
    api_ok && matches!(mode, Some("2d" | "stats" | "3d"))
}

/// Build a `RenderJobInfo` from MCP tool arguments while preserving omissions.
pub fn options_from_args(args: &Value, out: &Path, strict: bool) -> Result<RenderJobInfo, String> {
    let format = validate_output_format(out)?;
    let read_opt_u32 = |key: &str| -> Result<Option<u32>, String> {
        match args.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .map(Some)
                .ok_or_else(|| format!("{key} 必须是非负整数")),
        }
    };
    let read_opt_f64 = |key: &str| -> Result<Option<f64>, String> {
        match args.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v
                .as_f64()
                .filter(|x| x.is_finite())
                .map(Some)
                .ok_or_else(|| format!("{key} 必须是有限数字")),
        }
    };
    let grayscale = match args.get("grayscale") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        _ => return Err("grayscale 必须是布尔值".into()),
    };

    Ok(RenderJobInfo {
        format,
        width: read_opt_u32("width")?,
        height: read_opt_u32("height")?,
        scale: read_opt_f64("scale")?,
        width_mm: read_opt_f64("widthMm")?,
        dpi: read_opt_u32("dpi")?,
        grayscale,
        want_report: true,
        strict,
    })
}

/// Physical and logical export layout matching `src/engine/printLayout.ts`.
#[derive(Debug, Clone)]
pub struct PrintLayout {
    pub preset: String,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub dpi: Option<f64>,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub pixel_width: u32,
    pub pixel_height: u32,
}

impl PrintLayout {
    pub fn compute(doc: &Value, job: &RenderJobInfo) -> Result<Self, String> {
        let preset = doc
            .get("exportPreset")
            .and_then(Value::as_str)
            .unwrap_or("standard")
            .to_string();
        let (base_w, base_h) = match preset.as_str() {
            "ieee-single" => (1050.0, 750.0),
            "ieee-double" => (2148.0, 860.0),
            "square" => (1000.0, 1000.0),
            _ => (1200.0, 800.0),
        };
        let width = job.width.map(f64::from).unwrap_or(base_w);
        let height = job.height.map(f64::from).unwrap_or(base_h);

        if !(320.0..=4800.0).contains(&width) || !(240.0..=3600.0).contains(&height) {
            return Err("逻辑画布尺寸越界：width 需在 320–4800，height 需在 240–3600".into());
        }
        if let Some(d) = job.dpi {
            if !(36..=2400).contains(&d) {
                return Err("--dpi 必须是 36~2400 的整数".into());
            }
        }
        if job.width_mm.is_some() && job.scale.is_some() {
            return Err("--width-mm 已按 DPI 计算缩放，请省略 --scale".into());
        }
        let is_vec = matches!(job.format.as_str(), "svg" | "pdf");
        if is_vec && job.grayscale {
            return Err("--grayscale 仅支持 PNG 和 TIFF".into());
        }

        let ieee = preset == "ieee-single" || preset == "ieee-double";
        let target_mm = job
            .width_mm
            .or_else(|| (ieee && job.width.is_none()).then(|| base_w * 25.4 / 300.0));
        let auto_scale = target_mm.is_some() && (job.dpi.is_some() || job.width_mm.is_some());
        let scale = job.scale.unwrap_or_else(|| {
            if auto_scale {
                target_mm.unwrap() * job.dpi.unwrap_or(300) as f64 / (25.4 * width)
            } else {
                2.5
            }
        });
        if !((0.5 - 1e-9)..=(4.0 + 1e-9)).contains(&scale) {
            return Err(
                "目标印刷尺寸超出 0.5–4 倍画布范围，请同比调整 width 和 height，或修改 dpi".into(),
            );
        }

        let pixel_width = (width * scale).round() as u32;
        let pixel_height = (height * scale).round() as u32;
        if !is_vec && u64::from(pixel_width) * u64::from(pixel_height) > 64_000_000 {
            return Err("位图超过 6400 万像素，请降低尺寸或改用 SVG/PDF".into());
        }

        let dpi = job.dpi.map(f64::from).or_else(|| {
            if job.width_mm.is_some() {
                Some(300.0)
            } else if ieee {
                Some(300.0 * scale)
            } else if job.format == "tiff" {
                Some(300.0)
            } else {
                None
            }
        });
        let width_mm = if is_vec && target_mm.is_some() {
            target_mm
        } else {
            dpi.map(|d| 25.4 * pixel_width as f64 / d)
        };
        let height_mm = if is_vec && target_mm.is_some() {
            target_mm.map(|wm| wm * height / width)
        } else {
            dpi.map(|d| 25.4 * pixel_height as f64 / d)
        };

        Ok(Self {
            preset,
            width,
            height,
            scale,
            dpi,
            width_mm,
            height_mm,
            pixel_width,
            pixel_height,
        })
    }

    pub fn export_meta(&self, format: &str, grayscale: bool) -> Value {
        let mut meta = json!({
            "preset": self.preset,
            "width": self.width,
            "height": self.height,
            "scale": self.scale,
            "dpi": self.dpi,
            "widthMm": self.width_mm,
            "heightMm": self.height_mm,
        });
        if format == "svg" || format == "pdf" {
            meta["embeddedImages"] = json!(0);
        } else {
            meta["pixelWidth"] = json!(self.pixel_width);
            meta["pixelHeight"] = json!(self.pixel_height);
            meta["colorMode"] = json!(if grayscale {
                "gray"
            } else if format == "tiff" {
                "rgb"
            } else {
                "rgba"
            });
            meta["bitsPerChannel"] = json!(8);
            meta["compression"] = json!(if format == "tiff" { "lzw" } else { "deflate" });
        }
        meta
    }
}

static CLI_FONT_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_cli_font_dir(path: PathBuf) {
    let _ = CLI_FONT_DIR.set(path);
}

struct FontRegistry {
    db: Arc<usvg::fontdb::Database>,
    loaded_families: Vec<String>,
    custom_primary: Option<String>,
    default_sans: String,
    default_serif: String,
    sources: Vec<String>,
}

fn is_font_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "ttf" | "otf" | "ttc"))
}

fn load_font_path(
    db: &mut usvg::fontdb::Database,
    path: &Path,
    depth: usize,
    max_depth: usize,
    remaining: &mut usize,
    filter: &dyn Fn(&str) -> bool,
) -> usize {
    if *remaining == 0 || !path.exists() {
        return 0;
    }
    if path.is_file() {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if is_font_file(path) && filter(&name) {
            if let Ok(bytes) = std::fs::read(path) {
                db.load_font_data(bytes);
                *remaining -= 1;
                return 1;
            }
        }
        return 0;
    }
    if !path.is_dir() || depth > max_depth {
        return 0;
    }
    let Ok(rd) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|x| x.path())).collect();
    entries.sort_by(|a, b| {
        a.file_name()
            .unwrap_or_default()
            .cmp(b.file_name().unwrap_or_default())
    });
    let mut loaded = 0usize;
    for entry in entries {
        if *remaining == 0 {
            break;
        }
        if entry.is_file() {
            loaded += load_font_path(db, &entry, depth, max_depth, remaining, filter);
        } else if entry.is_dir() && depth < max_depth {
            loaded += load_font_path(db, &entry, depth + 1, max_depth, remaining, filter);
        }
    }
    loaded
}

fn collect_unique_families(db: &usvg::fontdb::Database) -> Vec<String> {
    let mut set = std::collections::BTreeSet::<String>::new();
    for face in db.faces() {
        for (fam, _) in &face.families {
            if !fam.trim().is_empty() {
                set.insert(fam.clone());
            }
        }
    }
    set.into_iter().collect()
}

fn pick_custom_primary(custom_families: &[String]) -> Option<String> {
    custom_families
        .iter()
        .find(|f| {
            let low = f.to_ascii_lowercase();
            !low.starts_with("katex") && (low.contains("noto") || low.contains("cjk") || low.contains("han") || low.contains("yahei") || low.contains("wqy") || low.contains("hei") || low.contains("song") || low.contains("sun"))
        })
        .or_else(|| custom_families.iter().find(|f| !f.to_ascii_lowercase().starts_with("katex")))
        .or_else(|| custom_families.first())
        .cloned()
}

/// Shared font registry cached across all renders in the process.
fn font_registry() -> Arc<FontRegistry> {
    static REG: OnceLock<Arc<FontRegistry>> = OnceLock::new();
    REG.get_or_init(|| {
        let mut db = usvg::fontdb::Database::new();
        let mut sources = Vec::<String>::new();

        // 1. CLI --font-dir
        let allow_all = |_: &str| true;
        if let Some(cli_dir) = CLI_FONT_DIR.get() {
            let mut rem = 32;
            if load_font_path(&mut db, cli_dir, 0, 2, &mut rem, &allow_all) > 0 {
                sources.push("cli".to_string());
            }
        }

        // 2. VERIPLOT_FONT_DIR env var
        if let Ok(env_dir) = std::env::var("VERIPLOT_FONT_DIR") {
            let trimmed = env_dir.trim();
            if !trimmed.is_empty() {
                let mut rem = 32;
                if load_font_path(&mut db, Path::new(trimmed), 0, 2, &mut rem, &allow_all) > 0 {
                    sources.push("env".to_string());
                }
            }
        }

        // 3. Bundled <exe_dir>/fonts/ directory
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let bundled = dir.join("fonts");
                if bundled.is_dir() {
                    let mut rem = 32;
                    if load_font_path(&mut db, &bundled, 0, 2, &mut rem, &allow_all) > 0 {
                        sources.push("bundled-dir".to_string());
                    }
                }
            }
        }

        let custom_families = collect_unique_families(&db);
        let custom_primary = pick_custom_primary(&custom_families);

        // 4. OS system fonts
        let mut sys_loaded = 0usize;
        #[cfg(target_os = "windows")]
        {
            let fonts_dir = PathBuf::from(
                std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()),
            )
            .join("Fonts");

            for name in [
                "msyh.ttc",
                "msyhbd.ttc",
                "times.ttf",
                "timesbd.ttf",
                "timesi.ttf",
                "timesbi.ttf",
                "arial.ttf",
                "arialbd.ttf",
                "seguisym.ttf",
                "simsun.ttc",
                "simhei.ttf",
                "simkai.ttf",
                "calibri.ttf",
                "calibrib.ttf",
                "cambria.ttc",
                "consola.ttf",
            ] {
                if let Ok(bytes) = std::fs::read(fonts_dir.join(name)) {
                    db.load_font_data(bytes);
                    sys_loaded += 1;
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            const MATCH_PATTERNS: &[&str] = &[
                "notosanscjk",
                "notosanssc",
                "notoserifcjk",
                "sourcehansans",
                "wqy-microhei",
                "wqy-zenhei",
                "droidsansfallback",
                "pingfang",
                "hiragino",
                "msyh",
                "simhei",
                "simsun",
                "sarasa",
                "harmonyos",
                "notosans-regular",
                "notosans-bold",
                "notoserif-regular",
                "notoserif-bold",
                "dejavusans",
                "dejavuserif",
                "liberationsans",
                "liberationserif",
                "freesans",
                "freeserif",
                "arial",
                "times",
            ];
            let sys_filter = |lower_name: &str| {
                MATCH_PATTERNS.iter().any(|pat| lower_name.contains(pat))
            };
            let mut roots: Vec<PathBuf> = vec![
                PathBuf::from("/usr/share/fonts"),
                PathBuf::from("/usr/local/share/fonts"),
                PathBuf::from("/Library/Fonts"),
                PathBuf::from("/System/Library/Fonts"),
            ];
            if let Ok(home) = std::env::var("HOME") {
                if !home.trim().is_empty() {
                    let h = PathBuf::from(home);
                    roots.push(h.join(".local/share/fonts"));
                    roots.push(h.join(".fonts"));
                }
            }
            let mut rem = 24;
            for root in roots {
                if rem == 0 {
                    break;
                }
                sys_loaded += load_font_path(&mut db, &root, 0, 4, &mut rem, &sys_filter);
            }
        }
        if sys_loaded > 0 {
            sources.push("system".to_string());
        }

        // 5. Embedded KaTeX math & Latin fonts (zero dependency on node_modules or OS fonts).
        db.load_font_data(include_bytes!("../../assets/fonts/KaTeX_Main-Regular.ttf").to_vec());
        db.load_font_data(include_bytes!("../../assets/fonts/KaTeX_Main-Bold.ttf").to_vec());
        db.load_font_data(include_bytes!("../../assets/fonts/KaTeX_Math-Italic.ttf").to_vec());
        db.load_font_data(
            include_bytes!("../../assets/fonts/KaTeX_SansSerif-Regular.ttf").to_vec(),
        );
        db.load_font_data(include_bytes!("../../assets/fonts/KaTeX_SansSerif-Bold.ttf").to_vec());
        sources.push("embedded-katex".to_string());

        let loaded_families = collect_unique_families(&db);
        let has_family = |target: &str| {
            loaded_families
                .iter()
                .any(|f| f.eq_ignore_ascii_case(target))
        };

        let default_sans = custom_primary
            .clone()
            .or_else(|| {
                [
                    "Microsoft YaHei",
                    "Noto Sans SC",
                    "Noto Sans CJK SC",
                    "Source Han Sans SC",
                    "WenQuanYi Micro Hei",
                    "WenQuanYi Zen Hei",
                    "PingFang SC",
                    "Arial",
                    "Liberation Sans",
                    "DejaVu Sans",
                    "Noto Sans",
                    "FreeSans",
                    "KaTeX_SansSerif",
                ]
                .into_iter()
                .find(|name| has_family(name))
                .map(str::to_string)
            })
            .unwrap_or_else(|| "KaTeX_SansSerif".to_string());

        let default_serif = [
            "Times New Roman",
            "Liberation Serif",
            "DejaVu Serif",
            "Noto Serif",
            "FreeSerif",
            "KaTeX_Main",
        ]
        .into_iter()
        .find(|name| has_family(name))
        .unwrap_or("KaTeX_Main")
        .to_string();

        db.set_sans_serif_family(&default_sans);
        db.set_serif_family(&default_serif);

        Arc::new(FontRegistry {
            db: Arc::new(db),
            loaded_families,
            custom_primary,
            default_sans,
            default_serif,
            sources,
        })
    })
    .clone()
}

fn load_fonts() -> Arc<usvg::fontdb::Database> {
    font_registry().db.clone()
}

/// Resolve effective `(sans_font, serif_font)` CSS stacks for a document.
pub fn resolve_doc_fonts(doc: &Value) -> (String, String) {
    if let Some(name) = doc
        .get("fontFamily")
        .and_then(Value::as_str)
        .and_then(latex::sanitize_font_family)
    {
        return (
            format!("'{name}', {}", latex::SANS_FONT),
            format!("'{name}', {}", latex::SERIF_FONT),
        );
    }
    let reg = font_registry();
    if let Some(ref fam) = reg.custom_primary {
        if latex::is_valid_font_family(fam) {
            return (
                format!("'{fam}', {}", latex::SANS_FONT),
                format!("'Times New Roman', 'KaTeX_Main', '{fam}', {}", latex::SERIF_FONT),
            );
        }
    }
    (latex::SANS_FONT.to_string(), latex::SERIF_FONT.to_string())
}

/// Report loaded font families and active defaults for `--fonts` / diagnostics.
pub fn fonts_info() -> Value {
    let reg = font_registry();
    json!({
        "ok": true,
        "defaultSans": reg.default_sans,
        "defaultSerif": reg.default_serif,
        "customPrimary": reg.custom_primary,
        "sources": reg.sources,
        "fonts": reg.loaded_families,
    })
}

fn size_svg_root(svg: &str, layout: &PrintLayout) -> String {
    let (Some(wm), Some(hm)) = (layout.width_mm, layout.height_mm) else {
        return svg.to_string();
    };
    let Some(end) = svg.find('>') else {
        return svg.to_string();
    };
    let root = &svg[..end];
    let updated = root
        .replacen(
            &format!("width=\"{}\"", layout.width),
            &format!("width=\"{wm:.5}mm\""),
            1,
        )
        .replacen(
            &format!("height=\"{}\"", layout.height),
            &format!("height=\"{hm:.5}mm\""),
            1,
        );
    format!("{updated}{}", &svg[end..])
}

fn encode_png(pixmap: &tiny_skia::Pixmap, dpi: Option<f64>) -> Result<Vec<u8>, String> {
    let mut png_bytes = Vec::with_capacity((pixmap.width() * pixmap.height()) as usize / 2);
    {
        let mut enc = png::Encoder::new(&mut png_bytes, pixmap.width(), pixmap.height());
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Default);
        if let Some(d) = dpi {
            let ppm = (d / 0.0254).round() as u32;
            enc.set_pixel_dims(Some(png::PixelDimensions {
                xppu: ppm,
                yppu: ppm,
                unit: png::Unit::Meter,
            }));
        }
        let mut writer = enc.write_header().map_err(|e| format!("PNG 头写入失败: {e}"))?;
        writer
            .write_image_data(pixmap.data())
            .map_err(|e| format!("PNG 像素写入失败: {e}"))?;
        writer.finish().map_err(|e| format!("PNG 编码结束失败: {e}"))?;
    }
    Ok(png_bytes)
}

fn make_usvg_opts() -> usvg::Options<'static> {
    let mut opt = usvg::Options {
        fontdb: load_fonts(),
        ..Default::default()
    };
    opt.image_href_resolver.resolve_string = Box::new(|_, _| None);
    opt
}

fn rasterize_svg(svg: &str, layout: &PrintLayout, job: &RenderJobInfo) -> Result<Vec<u8>, String> {
    let opt = make_usvg_opts();
    let tree = usvg::Tree::from_str(svg, &opt).map_err(|e| format!("SVG 解析失败: {e}"))?;
    let mut pixmap = tiny_skia::Pixmap::new(layout.pixel_width, layout.pixel_height)
        .ok_or("无法分配渲染画布内存")?;
    let sx = layout.pixel_width as f32 / tree.size().width();
    let sy = layout.pixel_height as f32 / tree.size().height();
    resvg::render(&tree, tiny_skia::Transform::from_scale(sx, sy), &mut pixmap.as_mut());

    let png_bytes = encode_png(&pixmap, layout.dpi)?;
    drop(pixmap);

    raster::encode(png_bytes, job.format == "tiff", job.grayscale)
}

fn rasterize_field3d(scene: &field3d::Field3DScene, layout: &PrintLayout, job: &RenderJobInfo) -> Result<Vec<u8>, String> {
    let opt = make_usvg_opts();
    let back_tree = usvg::Tree::from_str(&scene.back_svg, &opt).map_err(|e| format!("3D 背景 SVG 解析失败: {e}"))?;
    let front_tree = usvg::Tree::from_str(&scene.front_svg, &opt).map_err(|e| format!("3D 前景 SVG 解析失败: {e}"))?;

    let mut pixmap = tiny_skia::Pixmap::new(layout.pixel_width, layout.pixel_height)
        .ok_or("无法分配 3D 渲染画布内存")?;
    let sx = layout.pixel_width as f32 / back_tree.size().width();
    let sy = layout.pixel_height as f32 / back_tree.size().height();
    resvg::render(&back_tree, tiny_skia::Transform::from_scale(sx, sy), &mut pixmap.as_mut());

    if let Some(overlay) = &scene.overlay {
        overlay.composite_into(&mut pixmap, sx as f64, sy as f64);
    }

    resvg::render(&front_tree, tiny_skia::Transform::from_scale(sx, sy), &mut pixmap.as_mut());
    let png_bytes = encode_png(&pixmap, layout.dpi)?;
    drop(pixmap);

    raster::encode(png_bytes, job.format == "tiff", job.grayscale)
}

fn assemble_field3d_svg(
    scene: &field3d::Field3DScene,
    layout: &PrintLayout,
    sans_font: &str,
) -> Result<String, String> {
    fn strip_outer(s: &str) -> &str {
        let start = s.find('>').map(|i| i + 1).unwrap_or(0);
        let end = s.rfind("</svg>").unwrap_or(s.len());
        &s[start..end]
    }
    let mut inner = String::new();
    inner.push_str(strip_outer(&scene.back_svg));
    if let Some(overlay) = &scene.overlay {
        let s_cap = layout.scale.min(2.0);
        let rw = ((layout.width * s_cap).round() as u32).max(64);
        let rh = ((layout.height * s_cap).round() as u32).max(64);
        let uri = overlay.to_png_data_uri(rw, rh, rw as f64 / layout.width, rh as f64 / layout.height)?;
        inner.push_str(&format!(
            "\n<image x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" href=\"{uri}\"/>\n",
            layout.width, layout.height
        ));
    }
    inner.push_str(strip_outer(&scene.front_svg));
    Ok(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\" font-family=\"{sans_font}\">{inner}</svg>",
        layout.width, layout.height, layout.width, layout.height
    ))
}

fn svg_to_pdf(svg: &str, layout: &PrintLayout) -> Result<Vec<u8>, String> {
    let opt = make_usvg_opts();
    let tree = usvg::Tree::from_str(svg, &opt).map_err(|e| format!("SVG 转 PDF 解析失败: {e}"))?;
    let dpi = if let Some(wm) = layout.width_mm {
        (layout.width / (wm / 25.4)) as f32
    } else {
        96.0
    };
    svg2pdf::to_pdf(
        &tree,
        svg2pdf::ConversionOptions::default(),
        svg2pdf::PageOptions { dpi },
    )
    .map_err(|e| format!("PDF 生成失败: {e}"))
}

pub fn render(doc: &Value, job: &RenderJobInfo) -> Result<NativeArtifact, String> {
    let layout = PrintLayout::compute(doc, job)?;
    let mode = doc.get("mode").and_then(Value::as_str).unwrap_or("2d");
    let is_svg = job.format == "svg";
    let is_pdf = job.format == "pdf";
    let is_vec = is_svg || is_pdf;

    let (sans_font, _serif_font) = resolve_doc_fonts(doc);
    let (bytes, mut report, analysis_ok, invalid_log_points, embedded_images) = if mode == "3d" {
        let scene = field3d::render_field3d(doc, &layout, is_vec)?;
        let out_bytes = if is_svg {
            let combined = assemble_field3d_svg(&scene, &layout, &sans_font)?;
            size_svg_root(&combined, &layout).into_bytes()
        } else if is_pdf {
            let combined = assemble_field3d_svg(&scene, &layout, &sans_font)?;
            svg_to_pdf(&combined, &layout)?
        } else {
            rasterize_field3d(&scene, &layout, job)?
        };
        (out_bytes, scene.report, scene.analysis_ok, 0, if is_vec { scene.embedded_images } else { 0 })
    } else {
        let (svg, rep, ok, inv) = if mode == "stats" {
            stats::render_stats(doc, &layout)?
        } else {
            plot2d::render_plot2d(doc, &layout)?
        };
        let out_bytes = if is_svg {
            size_svg_root(&svg, &layout).into_bytes()
        } else if is_pdf {
            svg_to_pdf(&svg, &layout)?
        } else {
            rasterize_svg(&svg, &layout, job)?
        };
        (out_bytes, rep, ok, inv, 0)
    };

    let strict_failed = job.strict && (!analysis_ok || invalid_log_points > 0);
    let mut export_meta = layout.export_meta(&job.format, job.grayscale);
    if is_vec {
        export_meta["embeddedImages"] = json!(embedded_images);
    }
    let output_kind = if !is_vec {
        "raster"
    } else if embedded_images > 0 {
        "hybrid"
    } else {
        "vector"
    };

    let api_ver = doc
        .get("apiVersion")
        .and_then(Value::as_str)
        .filter(|s| *s == "veriplot/v1")
        .unwrap_or("veriplot/v1");
    if let Some(obj) = report.as_object_mut() {
        obj.insert("apiVersion".into(), json!(api_ver));
        obj.insert("engine".into(), json!("rust-cpu"));
        obj.insert("outputFormat".into(), json!(job.format));
        obj.insert("outputKind".into(), json!(output_kind));
        obj.insert("export".into(), export_meta);
        obj.insert("renderOk".into(), json!(true));
        obj.insert("analysisOk".into(), json!(analysis_ok));
        obj.insert("ok".into(), json!(analysis_ok));
        if strict_failed && obj.get("code").is_none_or(Value::is_null) {
            obj.insert("code".into(), json!("INVALID_LOG_VALUES"));
        }
    }

    Ok(NativeArtifact {
        bytes,
        report,
        analysis_ok,
        invalid_log_points,
        strict_failed,
    })
}

/// Fast in-process health check for CLI `--doctor` and MCP `check_renderer`.
pub fn diagnostic() -> Value {
    let spec = json!({
        "apiVersion": "veriplot/v1",
        "mode": "2d",
        "plot2d": {
            "series": [{ "x": [0, 1, 2], "y": [1, 3, 5], "fit": "linear" }]
        }
    });
    let start = Instant::now();
    let job = match options_from_args(
        &json!({ "width": 480, "height": 320, "scale": 1 }),
        Path::new("probe.png"),
        true,
    ) {
        Ok(j) => j,
        Err(e) => return json!({ "ok": false, "code": "PROBE_ERROR", "message": e }),
    };
    match render(&spec, &job) {
        Ok(art) => {
            let slope_ok = art.report["series"][0]["parameters"]["slope"]["value"]
                .as_f64()
                .is_some_and(|k| (k - 2.0).abs() < 1e-8);
            let png_ok = art.bytes.starts_with(b"\x89PNG\r\n\x1a\n");
            let reg = font_registry();
            json!({
                "ok": png_ok && art.analysis_ok && slope_ok,
                "renderOk": png_ok,
                "analysisOk": art.analysis_ok,
                "engine": "rust-cpu",
                "webviewRequired": false,
                "note": "2D、统计图与 3D/场图无头导出均已由纯 Rust CPU 渲染（零 WebView2 依赖）；仅交互式桌面 GUI 按需使用 WebView2。",
                "pngBytes": art.bytes.len(),
                "elapsedMs": start.elapsed().as_millis(),
                "defaultSans": reg.default_sans,
                "defaultSerif": reg.default_serif,
                "fonts": reg.loaded_families,
            })
        }
        Err(e) => json!({ "ok": false, "code": "PROBE_FAILED", "engine": "rust-cpu", "message": e }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_runs_pure_rust() {
        let diag = diagnostic();
        assert_eq!(diag["ok"], true, "diag={diag}");
        assert_eq!(diag["engine"], "rust-cpu");
        assert_eq!(diag["webviewRequired"], false);
    }

    #[test]
    fn print_layout_ieee_single_600dpi() {
        let doc = json!({ "apiVersion": "veriplot/v1", "mode": "2d", "exportPreset": "ieee-single" });
        let job = options_from_args(&json!({ "widthMm": 89, "dpi": 600, "grayscale": true }), Path::new("f.tif"), true).unwrap();
        let layout = PrintLayout::compute(&doc, &job).unwrap();
        assert_eq!(layout.pixel_width, 2102);
        assert_eq!(layout.dpi, Some(600.0));
        let meta = layout.export_meta("tiff", true);
        assert_eq!(meta["colorMode"], "gray");
        assert_eq!(meta["compression"], "lzw");
    }

    #[test]
    fn vector_pdf_export_2d_stats_and_3d() {
        let doc2d = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "style": "nature",
            "title": "Nature Style PDF",
            "plot2d": {
                "xLabel": "电流 $I$ (mA)",
                "yLabel": "电压 $U$ (V)",
                "series": [{ "name": "实测", "x": [0, 1, 2, 3], "y": [1, 3, 5, 7], "fit": "linear" }]
            }
        });
        let job = options_from_args(&json!({ "widthMm": 89 }), Path::new("fig.pdf"), true).unwrap();
        let art = render(&doc2d, &job).unwrap();
        assert!(art.bytes.starts_with(b"%PDF-"), "expected PDF header");
        assert_eq!(art.report["outputKind"], "vector");
        assert_eq!(art.report["outputFormat"], "pdf");
        assert!((art.report["export"]["widthMm"].as_f64().unwrap() - 89.0).abs() < 0.01);

        let doc3d = json!({
            "apiVersion": "veriplot/v1",
            "mode": "3d",
            "field3d": { "kind": "surface", "expr": "sin(x)*cos(y)", "xRange": [-3, 3], "yRange": [-3, 3] }
        });
        let art3 = render(&doc3d, &job).unwrap();
        assert!(art3.bytes.starts_with(b"%PDF-"));
        assert_eq!(art3.report["outputKind"], "hybrid");
    }

    #[test]
    fn fonts_info_lists_embedded_katex_fonts() {
        let info = fonts_info();
        assert_eq!(info["ok"], true);
        let fonts: Vec<&str> = info["fonts"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(
            fonts.iter().any(|f| f.eq_ignore_ascii_case("KaTeX_Main")),
            "fonts={fonts:?}"
        );
        assert!(
            fonts.iter().any(|f| f.eq_ignore_ascii_case("KaTeX_SansSerif")),
            "fonts={fonts:?}"
        );
    }

    #[test]
    fn custom_font_family_applies_to_svg_and_renders_png() {
        for fam in ["Arial", "SimSun"] {
            let doc2d = json!({
                "apiVersion": "veriplot/v1",
                "mode": "2d",
                "fontFamily": fam,
                "title": "Font Test",
                "plot2d": {
                    "xLabel": "X",
                    "yLabel": "Y",
                    "series": [{ "name": "S", "x": [0, 1, 2], "y": [1, 2, 3], "fit": "linear" }]
                }
            });
            let svg_job = options_from_args(&json!({ "width": 640, "height": 420 }), Path::new("f.svg"), true).unwrap();
            let svg_art = render(&doc2d, &svg_job).unwrap();
            let svg = String::from_utf8(svg_art.bytes).unwrap();
            assert!(svg.contains(&format!("'{fam}'")), "expected '{fam}' in 2D svg");

            let png_job = options_from_args(&json!({ "width": 640, "height": 420, "scale": 1 }), Path::new("f.png"), true).unwrap();
            let png_art = render(&doc2d, &png_job).unwrap();
            assert!(png_art.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

            let doc_stats = json!({
                "apiVersion": "veriplot/v1",
                "mode": "stats",
                "fontFamily": fam,
                "title": "Stats Font",
                "stats": {
                    "kind": "bar",
                    "categories": ["A", "B"],
                    "series": [{ "name": "V", "values": [1, 2] }]
                }
            });
            let s_art = render(&doc_stats, &svg_job).unwrap();
            let s_svg = String::from_utf8(s_art.bytes).unwrap();
            assert!(s_svg.contains(&format!("'{fam}'")), "expected '{fam}' in stats svg");
        }
    }
}
