use crate::schema_doc::FULL_API_SCHEMA_JSON;
use crate::validate::validate_spec_text;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub const CLI_HELP: &str = "\
VeriPlot 2.1 (画个图吧) - 面向 AI Agent 的轻量级确定性科研绘图与定量分析引擎

用法:
  veriplot                               启动桌面工作台（仅桌面 GUI 版）
  veriplot <file.json>                   打开工程或 veriplot/v1 JSON（支持热重载）
  veriplot --open <file.json>            同上（AI 改写磁盘 JSON 后窗口自动刷新）
  veriplot --render <spec.json|-> --out <plot.png|plot.svg|plot.pdf|plot.tif> [--report <metrics.json>] [--strict] [--width 1200] [--height 800] [--scale 2.5] [--width-mm 89 --dpi 600] [--grayscale] [--font-dir <dir|file>]
  veriplot --batch <manifest.json> [--strict] [--font-dir <dir|file>]  单进程批量静默渲染多张图表（支持每项 report）
  veriplot --validate <spec.json|-> [--strict] 纯 Rust 快速结构化校验（不启动界面）
  veriplot --inspect <data.csv|data.xlsx> [--sheet <name|idx>] [--sample-rows 5] [--column-filter <kw>] [--offset 0] [--limit 16]  查看表格列名、类型、范围与样本行
  veriplot --example <task>              输出最小可用示例（iv_fit/bode/ftir/waveform/histogram/bar/surface3d）
  veriplot --schema [--mode 2d|stats|3d] [--feature fit|annotations|csv|camera|axes|export] [--out <schema.json>]
  veriplot --fonts [--font-dir <dir|file>] 列出当前可用字体族及默认字体
  veriplot --mcp [--font-dir <dir|file>] 启动零端口 stdio MCP Server（暴露 10 个工具）
  veriplot --doctor [--font-dir <dir|file>] 实测纯 Rust CPU 无头渲染、拟合与 PNG 导出，不保留文件
  veriplot --version | -V
  veriplot --help | -h

字体加载顺序（跨平台 Windows / Linux）:
  1. --font-dir <dir|file>    2. VERIPLOT_FONT_DIR 环境变量    3. <exe_dir>/fonts/
  4. 系统常见字体             5. 内置 KaTeX 数学/拉丁字体（零依赖兜底）
";

#[allow(dead_code)]
pub const API_SCHEMA_JSON: &str = FULL_API_SCHEMA_JSON;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderJobInfo {
    pub format: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub scale: Option<f64>,
    pub width_mm: Option<f64>,
    pub dpi: Option<u32>,
    pub grayscale: bool,
    pub want_report: bool,
    pub strict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenderItem {
    pub index: usize,
    pub label: String,
    pub content: String,
    pub format: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub scale: Option<f64>,
    pub width_mm: Option<f64>,
    pub dpi: Option<u32>,
    pub grayscale: bool,
    pub want_report: bool,
    pub strict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupTask {
    pub mode: String,
    pub filename: String,
    pub content: String,
    pub render_job: Option<RenderJobInfo>,
    pub batch_items: Option<Vec<BatchRenderItem>>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedFileUpdate {
    pub filename: String,
    pub content: String,
}

pub enum CliAction {
    ShowHelp,
    ShowVersion,
    ListFonts,
    Doctor,
    RunMcp,
    DumpSchema {
        mode: Option<String>,
        feature: Option<String>,
        out_path: Option<PathBuf>,
    },
    Validate {
        input_spec: String,
        strict: bool,
    },
    Inspect {
        csv_path: PathBuf,
        sample_rows: usize,
        offset: usize,
        limit: Option<usize>,
        column_filter: Option<String>,
        sheet: Option<Value>,
    },
    Example {
        task: String,
    },
    GuiOpen {
        path: Option<PathBuf>,
    },
    HeadlessRender {
        input_spec: String,
        output_path: PathBuf,
        report_path: Option<PathBuf>,
        format: String,
        width: Option<u32>,
        height: Option<u32>,
        scale: Option<f64>,
        width_mm: Option<f64>,
        dpi: Option<u32>,
        grayscale: bool,
        strict: bool,
    },
    HeadlessBatch {
        manifest_path: PathBuf,
        strict: bool,
    },
    Error(String),
}

#[allow(dead_code)]
pub struct AppApiState {
    pub startup_task: Mutex<Option<StartupTask>>,
    pub render_output_path: Mutex<Option<PathBuf>>,
    pub render_report_path: Mutex<Option<PathBuf>>,
    pub batch_output_paths: Mutex<Vec<PathBuf>>,
    pub batch_report_paths: Mutex<Vec<Option<PathBuf>>>,
    pub watched_file: Mutex<Option<(PathBuf, u64)>>,
    pub pending_batch: Mutex<Vec<crate::output::Pending>>,
    pub render_completed: Mutex<bool>,
}

#[allow(dead_code)]
impl AppApiState {
    pub fn new(
        task: Option<StartupTask>,
        render_output_path: Option<PathBuf>,
        render_report_path: Option<PathBuf>,
        batch_output_paths: Vec<PathBuf>,
        batch_report_paths: Vec<Option<PathBuf>>,
        watched_file: Option<(PathBuf, u64)>,
    ) -> Self {
        Self {
            startup_task: Mutex::new(task),
            render_output_path: Mutex::new(render_output_path),
            render_report_path: Mutex::new(render_report_path),
            batch_output_paths: Mutex::new(batch_output_paths),
            batch_report_paths: Mutex::new(batch_report_paths),
            watched_file: Mutex::new(watched_file),
            pending_batch: Mutex::new(Vec::new()),
            render_completed: Mutex::new(false),
        }
    }
}

pub struct CliParseResult {
    pub font_dir: Option<PathBuf>,
    pub action: CliAction,
}

pub fn parse_cli_args() -> CliParseResult {
    let args: Vec<String> = env::args().skip(1).collect();
    parse_cli_args_from(&args)
}

fn parse_cli_args_from(args: &[String]) -> CliParseResult {
    if args.is_empty() {
        return CliParseResult {
            font_dir: None,
            action: CliAction::GuiOpen { path: None },
        };
    }

    let mut font_dir: Option<PathBuf> = None;
    let mut list_fonts = false;
    let mut open_path: Option<PathBuf> = None;
    let mut render_in: Option<String> = None;
    let mut validate_in: Option<String> = None;
    let mut inspect_in: Option<PathBuf> = None;
    let mut example_task: Option<String> = None;
    let mut batch_in: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;
    let mut report_path: Option<PathBuf> = None;
    let mut schema_mode: Option<String> = None;
    let mut schema_feature: Option<String> = None;
    let mut dump_schema = false;
    let mut run_mcp = false;
    let mut run_doctor = false;
    let mut strict = false;
    let mut sample_rows: usize = 5;
    let mut inspect_offset: usize = 0;
    let mut inspect_limit: Option<usize> = None;
    let mut inspect_filter: Option<String> = None;
    let mut inspect_sheet: Option<Value> = None;
    let mut width = None;
    let mut height = None;
    let mut dpi = None;
    let mut grayscale = false;
    let mut scale = None;
    let mut width_mm = None;

    let wrap = |font_dir: Option<PathBuf>, action: CliAction| CliParseResult { font_dir, action };

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => return wrap(font_dir, CliAction::ShowHelp),
            "--doctor" => run_doctor = true,
            "--fonts" => list_fonts = true,
            "--font-dir" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --font-dir 缺少目录或字体文件路径".to_string()));
                }
                font_dir = Some(PathBuf::from(&args[i]));
            }
            "-V" | "--version" => return wrap(font_dir, CliAction::ShowVersion),
            "--mcp" => run_mcp = true,
            "--schema" => dump_schema = true,
            "--strict" => strict = true,
            "--mode" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --mode 缺少值 (2d|stats|3d)".to_string()));
                }
                schema_mode = Some(args[i].clone());
            }
            "--feature" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --feature 缺少值".to_string()));
                }
                schema_feature = Some(args[i].clone());
            }
            "--validate" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --validate 缺少输入 JSON 文件路径或 '-'".to_string()));
                }
                validate_in = Some(args[i].clone());
            }
            "--inspect" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --inspect 缺少 CSV 文件路径".to_string()));
                }
                inspect_in = Some(PathBuf::from(&args[i]));
            }
            "--sample-rows" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    Some(v) if (1..=20).contains(&v) => sample_rows = v,
                    _ => return wrap(None, CliAction::Error("--sample-rows 必须是 1~20 的整数".to_string())),
                }
            }
            "--column-filter" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --column-filter 缺少匹配关键词".to_string()));
                }
                inspect_filter = Some(args[i].clone());
            }
            "--offset" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    Some(v) => inspect_offset = v,
                    _ => return wrap(None, CliAction::Error("--offset 必须是非负整数".to_string())),
                }
            }
            "--limit" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    Some(v) if (1..=10_000).contains(&v) => inspect_limit = Some(v),
                    _ => return wrap(None, CliAction::Error("--limit 必须是 1~10000 的整数".to_string())),
                }
            }
            "--sheet" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --sheet 缺少工作表名称或索引".to_string()));
                }
                let raw_s = &args[i];
                inspect_sheet = Some(if let Ok(n) = raw_s.parse::<u64>() {
                    Value::from(n)
                } else {
                    Value::String(raw_s.clone())
                });
            }
            "--example" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --example 缺少任务名".to_string()));
                }
                example_task = Some(args[i].clone());
            }
            "--open" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --open 缺少文件路径".to_string()));
                }
                open_path = Some(PathBuf::from(&args[i]));
            }
            "--render" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --render 缺少输入 JSON 文件路径或 '-'".to_string()));
                }
                render_in = Some(args[i].clone());
            }
            "--batch" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --batch 缺少清单 JSON 文件路径".to_string()));
                }
                batch_in = Some(PathBuf::from(&args[i]));
            }
            "--out" | "-o" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --out 缺少输出文件路径".to_string()));
                }
                out_path = Some(PathBuf::from(&args[i]));
            }
            "--report" => {
                i += 1;
                if i >= args.len() {
                    return wrap(None, CliAction::Error("参数 --report 缺少报告 JSON 输出路径".to_string()));
                }
                report_path = Some(PathBuf::from(&args[i]));
            }
            "--width" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<u32>().ok()) {
                    Some(v) if (320..=4800).contains(&v) => width = Some(v),
                    _ => return wrap(None, CliAction::Error("--width 必须是 320~4800 的整数".to_string())),
                }
            }
            "--height" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<u32>().ok()) {
                    Some(v) if (240..=3600).contains(&v) => height = Some(v),
                    _ => return wrap(None, CliAction::Error("--height 必须是 240~3600 的整数".to_string())),
                }
            }
            "--width-mm" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<f64>().ok()) {
                    Some(v) if v.is_finite() && v > 0.0 => width_mm = Some(v),
                    _ => return wrap(None, CliAction::Error("--width-mm 必须是正数".into())),
                }
            }
            "--grayscale" => grayscale = true,
            "--dpi" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<u32>().ok()) {
                    Some(v @ 36..=2400) => dpi = Some(v),
                    _ => return wrap(None, CliAction::Error("--dpi 必须是 36~2400 的整数".into())),
                }
            }
            "--scale" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<f64>().ok()) {
                    Some(v) if (0.5..=4.0).contains(&v) => scale = Some(v),
                    _ => return wrap(None, CliAction::Error("--scale 必须是 0.5~4.0 的数字".to_string())),
                }
            }
            other if !other.starts_with('-') => {
                if open_path.is_none() && render_in.is_none() && batch_in.is_none() {
                    open_path = Some(PathBuf::from(other));
                } else {
                    return wrap(None, CliAction::Error(format!("多余的位置参数: {} (使用 --help 查看用法)", other)));
                }
            }
            unknown => {
                return wrap(None, CliAction::Error(format!("未知参数: {} (使用 --help 查看用法)", unknown)));
            }
        }
        i += 1;
    }

    if [
        run_mcp,
        run_doctor,
        list_fonts,
        dump_schema,
        validate_in.is_some(),
        inspect_in.is_some(),
        example_task.is_some(),
        batch_in.is_some(),
        render_in.is_some(),
        open_path.is_some(),
    ]
    .into_iter()
    .filter(|v| *v)
    .count()
        > 1
    {
        return wrap(None, CliAction::Error("一次只能指定一个操作，例如 --validate 或 --render".into()));
    }
    if run_doctor {
        return wrap(font_dir, CliAction::Doctor);
    }
    if list_fonts {
        return wrap(font_dir, CliAction::ListFonts);
    }
    if batch_in.is_some()
        && (width.is_some()
            || height.is_some()
            || scale.is_some()
            || dpi.is_some()
            || width_mm.is_some()
            || grayscale
            || out_path.is_some()
            || report_path.is_some())
    {
        return wrap(None, CliAction::Error("请将导出参数写入每个批处理项，使用 widthMm、dpi、grayscale 等字段".into()));
    }
    if run_mcp {
        return wrap(font_dir, CliAction::RunMcp);
    }
    if dump_schema {
        return wrap(
            font_dir,
            CliAction::DumpSchema {
                mode: schema_mode,
                feature: schema_feature,
                out_path,
            },
        );
    }
    if let Some(input_spec) = validate_in {
        return wrap(font_dir, CliAction::Validate { input_spec, strict });
    }
    if let Some(csv_path) = inspect_in {
        return wrap(
            font_dir,
            CliAction::Inspect {
                csv_path,
                sample_rows,
                offset: inspect_offset,
                limit: inspect_limit,
                column_filter: inspect_filter,
                sheet: inspect_sheet,
            },
        );
    }
    if let Some(task) = example_task {
        return wrap(font_dir, CliAction::Example { task });
    }
    if let Some(manifest_path) = batch_in {
        return wrap(
            font_dir,
            CliAction::HeadlessBatch {
                manifest_path,
                strict,
            },
        );
    }
    if let Some(input_spec) = render_in {
        let Some(output_path) = out_path else {
            return wrap(None, CliAction::Error("--render 必须配合 --out <plot.png|plot.svg|plot.tif> 使用".to_string()));
        };
        let format = match validate_output_format(&output_path) {
            Ok(f) => f,
            Err(e) => return wrap(None, CliAction::Error(e)),
        };
        if grayscale && matches!(format.as_str(), "svg" | "pdf") {
            return wrap(None, CliAction::Error("--grayscale 仅支持 PNG 和 TIFF".into()));
        }
        if width_mm.is_some() && scale.is_some() {
            return wrap(None, CliAction::Error("--width-mm 已按 DPI 计算缩放，请省略 --scale".into()));
        }
        if let Err(e) = check_output_paths(
            (input_spec != "-").then(|| Path::new(&input_spec)),
            std::iter::once(output_path.as_path()).chain(report_path.as_deref()),
        ) {
            return wrap(None, CliAction::Error(e));
        }
        return wrap(
            font_dir,
            CliAction::HeadlessRender {
                input_spec,
                output_path,
                report_path,
                format,
                width,
                height,
                scale,
                width_mm,
                dpi,
                grayscale,
                strict,
            },
        );
    }

    wrap(font_dir, CliAction::GuiOpen { path: open_path })
}

// Compare resolved paths before writing. Outputs can be new files, so also
// normalize the parent when canonicalizing the file itself is not possible.
fn path_key(path: &Path) -> Result<String, String> {
    let path = std::path::absolute(path).map_err(|e| format!("无效路径: {e}"))?;
    let resolved = path
        .canonicalize()
        .ok()
        .or_else(|| Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?)))
        .unwrap_or(path);
    let key = resolved.to_string_lossy().into_owned();
    Ok(if cfg!(windows) { key.to_lowercase() } else { key })
}

pub fn check_output_paths<'a>(
    inputs: impl IntoIterator<Item = &'a Path>,
    outputs: impl IntoIterator<Item = &'a Path>,
) -> Result<(), String> {
    let mut used = std::collections::HashSet::new();
    for path in inputs {
        used.insert(path_key(path)?);
    }
    for path in outputs {
        if path.as_os_str().is_empty() || !used.insert(path_key(path)?) {
            return Err(format!("输出路径为空、重复或与输入文件冲突: {}", path.display()));
        }
    }
    Ok(())
}

pub(crate) fn validate_output_format(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "svg" => Ok("svg".to_string()),
        "pdf" => Ok("pdf".to_string()),
        "png" => Ok("png".to_string()),
        "tif" | "tiff" => Ok("tiff".to_string()),
        _ => Err(format!(
            "输出文件扩展名仅支持 .png、.svg、.pdf、.tif 或 .tiff: {}",
            path.display()
        )),
    }
}

pub fn read_text_strip_bom(path: &Path) -> Result<String, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("读取文件失败 ({}): {}", path.display(), e))?;
    Ok(raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_string())
}

#[allow(dead_code)]
pub fn file_mtime_ms(path: &Path) -> Option<u64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let dur = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(dur.as_millis() as u64)
}

/* ========================= CSV 零 Token 直连解析器 ========================= */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellValue {
    Finite,
    Missing,
    Invalid,
}

pub struct ParsedCsv {
    pub headers: Vec<String>,
    pub columns: Vec<Vec<f64>>,
    pub cell_states: Vec<Vec<CellValue>>,
    pub source_rows: usize,
}

pub fn parse_csv_file_sheet(path: &Path, sheet: Option<&Value>) -> Result<ParsedCsv, String> {
    crate::table::read_path(path, 0, sheet).map(|t| t.parsed)
}

#[allow(dead_code)]
pub fn parse_csv_file(path: &Path) -> Result<ParsedCsv, String> {
    parse_csv_file_sheet(path, None)
}

/// Keep just the most recent table while resolving one plot. This bounds
/// retained memory and avoids sharing cached values across requests.
#[derive(Default)]
pub(crate) struct CsvCache(Option<(PathBuf, Option<String>, ParsedCsv)>);

impl CsvCache {
    pub fn load_sheet(&mut self, path: &Path, sheet: Option<&Value>) -> Result<&ParsedCsv, String> {
        let key = sheet.and_then(|v| {
            if v.is_null() {
                None
            } else if let Some(s) = v.as_str() {
                Some(format!("s:{s}"))
            } else {
                v.as_u64().map(|n| format!("i:{n}"))
            }
        });
        if !self.0.as_ref().is_some_and(|(p, k, _)| p == path && *k == key) {
            self.0 = None;
            self.0 = Some((path.to_owned(), key, parse_csv_file_sheet(path, sheet)?));
        }
        Ok(&self.0.as_ref().expect("table loaded").2)
    }

    #[allow(dead_code)]
    pub fn load(&mut self, path: &Path) -> Result<&ParsedCsv, String> {
        self.load_sheet(path, None)
    }
}

pub fn find_csv_col(csv: &ParsedCsv, selector: Option<&Value>, fallback_idx: usize) -> Result<usize, String> {
    let Some(sel) = selector else {
        return (fallback_idx < csv.columns.len())
            .then_some(fallback_idx)
            .ok_or_else(|| {
                format!(
                    "CSV 默认列索引 {} 越界（共 {} 列）",
                    fallback_idx,
                    csv.columns.len()
                )
            });
    };
    if let Some(idx) = sel.as_u64() {
        let i = idx as usize;
        if i >= csv.columns.len() {
            return Err(format!("CSV 列索引 {} 越界（共 {} 列）", i, csv.columns.len()));
        }
        return Ok(i);
    }
    if let Some(name) = sel.as_str() {
        let mut hits = csv
            .headers
            .iter()
            .enumerate()
            .filter(|(_, h)| h.trim().eq_ignore_ascii_case(name.trim()));
        if let Some((pos, _)) = hits.next() {
            if hits.next().is_some() {
                return Err(format!("CSV 列名 '{name}' 不唯一，请用列索引指定"));
            }
            return Ok(pos);
        }
        return Err(format!(
            "CSV 中未找到列名 '{}'（可用列：{}）",
            name,
            csv.headers
                .iter()
                .take(16)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Err("CSV 列选择参数必须是列名字符串或 0 起始整数索引".to_string())
}

fn downsample_indices(len: usize, y_col: &[f64], max_pts: usize) -> Vec<usize> {
    if max_pts == 0 || len <= max_pts {
        return (0..len).collect();
    }
    // Reserve endpoint slots before assigning pairs of local extrema.
    if max_pts == 1 {
        return vec![0];
    }
    if max_pts == 2 {
        return vec![0, len - 1];
    }
    if max_pts == 3 {
        let deviation = |i: usize| {
            let baseline = y_col[0] + (y_col[len - 1] - y_col[0]) * i as f64 / (len - 1) as f64;
            (y_col[i] - baseline).abs()
        };
        let peak = (1..len - 1)
            .max_by(|&a, &b| deviation(a).total_cmp(&deviation(b)))
            .unwrap_or(1);
        return vec![0, peak, len - 1];
    }
    let buckets = (max_pts - 2) / 2;
    let mut out = Vec::with_capacity(buckets * 2 + 2);
    out.push(0);
    let span = (len - 2) as f64 / buckets as f64;
    for b in 0..buckets {
        let start = 1 + (b as f64 * span).floor() as usize;
        let end = (1 + ((b + 1) as f64 * span).floor() as usize).min(len - 1);
        if start >= end {
            continue;
        }
        let mut min_i = start;
        let mut max_i = start;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for idx in start..end {
            let v = y_col[idx];
            if v.is_finite() {
                if v < min_v {
                    min_v = v;
                    min_i = idx;
                }
                if v > max_v {
                    max_v = v;
                    max_i = idx;
                }
            }
        }
        if min_i <= max_i {
            out.push(min_i);
            if max_i != min_i {
                out.push(max_i);
            }
        } else {
            out.push(max_i);
            out.push(min_i);
        }
    }
    out.push(len - 1);
    out
}

fn col_to_json_array(col: &[f64], indices: &[usize]) -> Value {
    let arr: Vec<Value> = indices
        .iter()
        .filter_map(|&idx| col.get(idx).copied())
        .filter(|v| v.is_finite())
        .map(|v| Value::from(v))
        .collect();
    Value::Array(arr)
}

pub fn normalize_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    let mut normal_depth = 0usize;
    let mut has_root = false;
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => {
                has_root = true;
                out.push(comp.as_os_str());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if normal_depth > 0 {
                    out.pop();
                    normal_depth -= 1;
                } else if !has_root {
                    out.push(comp.as_os_str());
                }
            }
            Component::Normal(s) => {
                out.push(s);
                normal_depth += 1;
            }
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

pub fn resolve_rel_path(base_dir: &Path, p: &str) -> PathBuf {
    let raw = PathBuf::from(p);
    let joined = if raw.is_absolute() {
        raw
    } else {
        base_dir.join(raw)
    };
    normalize_path(&joined)
}

fn fit_needs_analysis(fit_str: Option<&str>) -> bool {
    matches!(
        fit_str.unwrap_or("line"),
        "linear" | "poly" | "exp" | "log" | "power" | "spline"
    )
}

fn col_to_json_array_raw(vals: &[f64]) -> Value {
    Value::Array(
        vals.iter()
            .copied()
            .filter(|v| v.is_finite())
            .map(Value::from)
            .collect(),
    )
}

/// 在 Rust 侧将 veriplot/v1 JSON 中的 "csv" 文件引用展开为纯数值数组（AI 零 Token 搬运万行实验数据）
/// 同时将“科研拟合/统计数据源”与“渲染降采样数据”彻底解耦：默认 analysisSource='raw'。
pub fn csv_inputs(doc: &Value, base: &Path) -> Vec<PathBuf> {
    let mut inputs = Vec::new();
    let mut add = |item: &Value| {
        if let Some(s) = item.get("csv").and_then(Value::as_str) {
            inputs.push(resolve_rel_path(base, s));
        }
    };
    for key in ["/plot2d", "/stats", "/field3d/scatter"] {
        if let Some(item) = doc.pointer(key) {
            add(item);
        }
    }
    if let Some(series) = doc.pointer("/plot2d/series").and_then(Value::as_array) {
        for item in series {
            add(item);
        }
    }
    inputs
}

pub fn resolve_spec_csv_references(spec_text: &str, base_dir: &Path) -> Result<String, String> {
    expand_csv(spec_text, base_dir, &mut Vec::new())
}

fn expand_csv(spec_text: &str, base_dir: &Path, dependencies: &mut Vec<PathBuf>) -> Result<String, String> {
    let mut root: Value = serde_json::from_str(spec_text).map_err(|e| format!("JSON 语法错误: {}", e))?;

    let mut cache = CsvCache::default();
    dependencies.extend(csv_inputs(&root, base_dir));
    // 1. plot2d.csv 快捷方式 & plot2d.series[i].csv
    if let Some(plot2d) = root.get_mut("plot2d").and_then(|v| v.as_object_mut()) {
        let has_series = plot2d
            .get("series")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);

        if let Some(csv_str) = plot2d.remove("csv").and_then(|v| v.as_str().map(String::from)) {
            let sheet_val = plot2d.remove("sheet");
            if !has_series {
                let csv_path = resolve_rel_path(base_dir, &csv_str);
                let parsed = cache.load_sheet(&csv_path, sheet_val.as_ref())?;
                if parsed.columns.len() < 2 {
                    return Err("plot2d.csv 至少需要 2 列（X 与至少 1 列 Y）".to_string());
                }
                let max_pts = plot2d.remove("downsample").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let mut auto_series = Vec::new();
                for s_idx in 1..parsed.columns.len() {
                    let x_col = &parsed.columns[0];
                    let y_col = &parsed.columns[s_idx];
                    let x_st = &parsed.cell_states[0];
                    let y_st = &parsed.cell_states[s_idx];
                    let mut valid_x = Vec::with_capacity(parsed.source_rows);
                    let mut valid_y = Vec::with_capacity(parsed.source_rows);
                    let mut missing_rows = 0usize;
                    let mut invalid_rows = 0usize;
                    for k in 0..parsed.source_rows {
                        match (x_st[k], y_st[k]) {
                            (CellValue::Finite, CellValue::Finite) => {
                                valid_x.push(x_col[k]);
                                valid_y.push(y_col[k]);
                            }
                            (CellValue::Invalid, _) | (_, CellValue::Invalid) => invalid_rows += 1,
                            _ => missing_rows += 1,
                        }
                    }
                    if valid_x.is_empty() {
                        continue;
                    }
                    let raw_points = valid_x.len();
                    let render_idxs = downsample_indices(raw_points, &valid_y, max_pts);
                    let mut ser = Map::new();
                    ser.insert("name".into(), Value::String(parsed.headers[s_idx].clone()));
                    ser.insert("x".into(), col_to_json_array(&valid_x, &render_idxs));
                    ser.insert("y".into(), col_to_json_array(&valid_y, &render_idxs));
                    ser.insert("fit".into(), Value::String("line".into()));
                    ser.insert("_rawPoints".into(), json!(raw_points));
                    ser.insert("_sourceRows".into(), json!(parsed.source_rows));
                    ser.insert("_validRows".into(), json!(raw_points));
                    ser.insert("_missingRows".into(), json!(missing_rows));
                    ser.insert("_invalidRows".into(), json!(invalid_rows));
                    ser.insert("_analysisSource".into(), Value::String("raw".into()));
                    if render_idxs.len() > 40 {
                        ser.insert("markerSize".into(), json!(0));
                    }
                    auto_series.push(Value::Object(ser));
                }
                if auto_series.is_empty() {
                    return Err("plot2d.csv 中没有有效的 X/Y 数据对".into());
                }
                plot2d.insert("series".into(), Value::Array(auto_series));
                if !plot2d.contains_key("xLabel") {
                    plot2d.insert("xLabel".into(), Value::String(parsed.headers[0].clone()));
                }
            }
        }

        if let Some(series_arr) = plot2d.get_mut("series").and_then(|v| v.as_array_mut()) {
            for ser_val in series_arr.iter_mut() {
                let Some(ser) = ser_val.as_object_mut() else {
                    continue;
                };
                let Some(csv_str) = ser.remove("csv").and_then(|v| v.as_str().map(String::from)) else {
                    continue;
                };
                let sheet_val = ser.remove("sheet");
                let csv_path = resolve_rel_path(base_dir, &csv_str);
                let parsed = cache.load_sheet(&csv_path, sheet_val.as_ref())?;
                let x_idx = find_csv_col(parsed, ser.get("xCol"), 0)?;
                let y_idx = find_csv_col(parsed, ser.get("yCol"), 1)?;
                let err_sel = ser.get("errCol").cloned();
                let max_pts = ser.remove("downsample").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let analysis_source = ser
                    .get("analysisSource")
                    .and_then(|v| v.as_str())
                    .unwrap_or("raw")
                    .to_string();
                let fit_name = ser.get("fit").and_then(|v| v.as_str()).map(String::from);

                let e_idx_opt = if err_sel.is_some() {
                    Some(find_csv_col(parsed, err_sel.as_ref(), 2)?)
                } else {
                    None
                };

                let inline_errors = ser.get("errY").and_then(Value::as_array);
                let has_errors = e_idx_opt.is_some() || inline_errors.is_some();
                let col_len = parsed.source_rows;
                let x_st = &parsed.cell_states[x_idx];
                let y_st = &parsed.cell_states[y_idx];
                let mut valid_x = Vec::with_capacity(col_len);
                let mut valid_y = Vec::with_capacity(col_len);
                let mut valid_e = Vec::with_capacity(if has_errors { col_len } else { 0 });
                let mut missing_rows = 0usize;
                let mut invalid_rows = 0usize;
                for k in 0..col_len {
                    match (x_st[k], y_st[k]) {
                        (CellValue::Finite, CellValue::Finite) => {
                            valid_x.push(parsed.columns[x_idx][k]);
                            valid_y.push(parsed.columns[y_idx][k]);
                            if has_errors {
                                let ev = match e_idx_opt {
                                    Some(ei) => parsed.columns[ei][k],
                                    None => inline_errors
                                        .and_then(|a| a.get(k))
                                        .and_then(Value::as_f64)
                                        .ok_or_else(|| format!("第 {} 条数据缺少有效的 errY", k + 1))?,
                                };
                                if !ev.is_finite() || ev < 0.0 {
                                    return Err(format!("CSV 第 {} 条数据误差无效，须为非负有限数", k + 1));
                                }
                                valid_e.push(ev);
                            }
                        }
                        (CellValue::Invalid, _) | (_, CellValue::Invalid) => invalid_rows += 1,
                        _ => missing_rows += 1,
                    }
                }

                if valid_x.is_empty() {
                    return Err(format!("{} 中没有有效的 X/Y 数据对", csv_path.display()));
                }
                let raw_points = valid_x.len();
                let render_idxs = downsample_indices(raw_points, &valid_y, max_pts);
                let was_downsampled = render_idxs.len() < raw_points;

                ser.insert("x".into(), col_to_json_array(&valid_x, &render_idxs));
                ser.insert("y".into(), col_to_json_array(&valid_y, &render_idxs));
                if has_errors {
                    ser.insert("errY".into(), col_to_json_array(&valid_e, &render_idxs));
                }

                // P0 修复：当发生降采样且未显式要求 downsampled 拟合时，将完整原始数据另存为 _analysisX/_analysisY 供前端计算引擎使用
                ser.insert("_rawPoints".into(), json!(raw_points));
                ser.insert("_sourceRows".into(), json!(parsed.source_rows));
                ser.insert("_validRows".into(), json!(raw_points));
                ser.insert("_missingRows".into(), json!(missing_rows));
                ser.insert("_invalidRows".into(), json!(invalid_rows));
                ser.insert(
                    "_analysisSource".into(),
                    Value::String(if analysis_source == "downsampled" && was_downsampled {
                        "downsampled".into()
                    } else {
                        "raw".into()
                    }),
                );
                if was_downsampled
                    && analysis_source != "downsampled"
                    && fit_needs_analysis(fit_name.as_deref())
                {
                    ser.insert("_analysisX".into(), col_to_json_array_raw(&valid_x));
                    ser.insert("_analysisY".into(), col_to_json_array_raw(&valid_y));
                    if has_errors {
                        ser.insert("_analysisErrY".into(), col_to_json_array_raw(&valid_e));
                    }
                }

                if !ser.contains_key("name") {
                    ser.insert("name".into(), Value::String(parsed.headers[y_idx].clone()));
                }
                if render_idxs.len() > 40
                    && !ser.contains_key("markerSize")
                    && fit_name.as_deref() != Some("scatter")
                {
                    ser.insert("markerSize".into(), json!(0));
                }
                ser.remove("xCol");
                ser.remove("yCol");
                ser.remove("errCol");
            }
        }
    }

    // 2. stats.csv（用于直方图 / 饼图）
    if let Some(stats) = root.get_mut("stats").and_then(|v| v.as_object_mut()) {
        if let Some(csv_str) = stats.remove("csv").and_then(|v| v.as_str().map(String::from)) {
            let sheet_val = stats.remove("sheet");
            let csv_path = resolve_rel_path(base_dir, &csv_str);
            let parsed = cache.load_sheet(&csv_path, sheet_val.as_ref())?;
            let col_idx = find_csv_col(parsed, stats.get("col"), 0)?;
            let mut vals = Vec::with_capacity(parsed.source_rows);
            let mut missing_rows = 0usize;
            let mut invalid_rows = 0usize;
            for k in 0..parsed.source_rows {
                match parsed.cell_states[col_idx][k] {
                    CellValue::Finite => vals.push(Value::from(parsed.columns[col_idx][k])),
                    CellValue::Missing => missing_rows += 1,
                    CellValue::Invalid => invalid_rows += 1,
                }
            }
            stats.insert("_sourceRows".into(), json!(parsed.source_rows));
            stats.insert("_validRows".into(), json!(vals.len()));
            stats.insert("_missingRows".into(), json!(missing_rows));
            stats.insert("_invalidRows".into(), json!(invalid_rows));
            stats.insert("values".into(), Value::Array(vals));
            stats.remove("col");
        }
    }

    // 3. field3d.scatter.csv
    if let Some(scatter) = root
        .get_mut("field3d")
        .and_then(|v| v.get_mut("scatter"))
        .and_then(|v| v.as_object_mut())
    {
        if let Some(csv_str) = scatter.remove("csv").and_then(|v| v.as_str().map(String::from)) {
            let sheet_val = scatter.remove("sheet");
            let csv_path = resolve_rel_path(base_dir, &csv_str);
            let parsed = cache.load_sheet(&csv_path, sheet_val.as_ref())?;
            let xi = find_csv_col(parsed, scatter.get("xCol"), 0)?;
            let yi = find_csv_col(parsed, scatter.get("yCol"), 1)?;
            let zi = find_csv_col(parsed, scatter.get("zCol"), 2)?;
            let mut idxs = Vec::with_capacity(parsed.source_rows);
            let mut missing_rows = 0usize;
            let mut invalid_rows = 0usize;
            for k in 0..parsed.source_rows {
                let sx = parsed.cell_states[xi][k];
                let sy = parsed.cell_states[yi][k];
                let sz = parsed.cell_states[zi][k];
                if sx == CellValue::Finite && sy == CellValue::Finite && sz == CellValue::Finite {
                    idxs.push(k);
                } else if sx == CellValue::Invalid || sy == CellValue::Invalid || sz == CellValue::Invalid {
                    invalid_rows += 1;
                } else {
                    missing_rows += 1;
                }
            }
            scatter.insert("_sourceRows".into(), json!(parsed.source_rows));
            scatter.insert("_validRows".into(), json!(idxs.len()));
            scatter.insert("_missingRows".into(), json!(missing_rows));
            scatter.insert("_invalidRows".into(), json!(invalid_rows));
            scatter.insert("x".into(), col_to_json_array(&parsed.columns[xi], &idxs));
            scatter.insert("y".into(), col_to_json_array(&parsed.columns[yi], &idxs));
            scatter.insert("z".into(), col_to_json_array(&parsed.columns[zi], &idxs));
            scatter.remove("xCol");
            scatter.remove("yCol");
            scatter.remove("zCol");
        }
    }

    serde_json::to_string(&root).map_err(|e| format!("序列化展开后 JSON 失败: {}", e))
}

pub fn load_startup_task_from_file(
    path: &PathBuf,
    mode: &str,
    render_job: Option<RenderJobInfo>,
    strict: bool,
    outputs: &[&Path],
) -> Result<StartupTask, String> {
    let raw = read_text_strip_bom(path)?;
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    if mode == "render" {
        let report = validate_spec_text(&raw, Some(base_dir), strict);
        if !report.ok {
            return Err(serde_json::to_string_pretty(&report).unwrap_or_else(|_| "参数校验失败".into()));
        }
    }
    let mut inputs = Vec::new();
    let content = expand_csv(&raw, base_dir, &mut inputs)?;
    check_output_paths(inputs.iter().map(PathBuf::as_path), outputs.iter().copied())?;
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "project.json".to_string());
    Ok(StartupTask {
        mode: mode.to_string(),
        filename,
        content,
        render_job,
        batch_items: None,
    })
}

pub fn load_render_task_from_stdin(
    render_job: RenderJobInfo,
    strict: bool,
    outputs: &[&Path],
) -> Result<StartupTask, String> {
    let mut raw = String::new();
    io::stdin()
        .read_to_string(&mut raw)
        .map_err(|e| format!("从 stdin 读取 JSON 失败: {}", e))?;
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let report = validate_spec_text(trimmed, Some(&cwd), strict);
    if !report.ok {
        return Err(serde_json::to_string_pretty(&report).unwrap_or_else(|_| "参数校验失败".into()));
    }
    let mut inputs = Vec::new();
    let content = expand_csv(trimmed, &cwd, &mut inputs)?;
    check_output_paths(inputs.iter().map(PathBuf::as_path), outputs.iter().copied())?;
    Ok(StartupTask {
        mode: "render".to_string(),
        filename: "stdin.json".to_string(),
        content,
        render_job: Some(render_job),
        batch_items: None,
    })
}

pub fn load_batch_from_manifest(
    manifest_path: &PathBuf,
    strict: bool,
) -> Result<(StartupTask, Vec<PathBuf>, Vec<Option<PathBuf>>), String> {
    let raw_manifest = read_text_strip_bom(manifest_path)?;
    let parsed: Value =
        serde_json::from_str(&raw_manifest).map_err(|e| format!("批量清单 JSON 解析失败: {}", e))?;
    batch_from_value(&parsed,manifest_path,strict)
}

pub fn batch_from_value(parsed:&Value,manifest_path:&Path,strict:bool)->Result<(StartupTask,Vec<PathBuf>,Vec<Option<PathBuf>>),String>{
    let arr = parsed.as_array().ok_or_else(|| {
        "批量清单必须是 JSON 数组 ([{ spec, out, report?, width?, height?, scale? }, ...])".to_string()
    })?;
    if arr.is_empty() {
        return Err("批量清单不能为空数组".to_string());
    }

    let base_dir = manifest_path.parent().unwrap_or_else(|| Path::new("."));
    let mut dependencies = Vec::new();
    let mut items = Vec::with_capacity(arr.len());
    let mut out_paths = Vec::with_capacity(arr.len());
    let mut report_paths = Vec::with_capacity(arr.len());

    let mut expanded_bytes = 0usize;
    for (idx, entry) in arr.iter().enumerate() {
        let obj = entry
            .as_object()
            .ok_or_else(|| format!("批量清单第 {} 项必须是对象", idx + 1))?;

        const KEYS: &[&str] = &[
            "spec",
            "out",
            "report",
            "width",
            "height",
            "dpi",
            "widthMm",
            "scale",
            "grayscale",
            "strict",
        ];
        for k in obj.keys() {
            if !KEYS.contains(&k.as_str()) {
                let hint = crate::validate::suggest_closest(k, KEYS).unwrap_or_default();
                return Err(format!(
                    "批量第 {} 项未知字段 {k}，请检查 {hint}，可用字段 {KEYS:?}",
                    idx + 1
                ));
            }
        }
        if obj.get("report").is_some_and(|v| !v.is_string()) {
            return Err(format!("第 {} 项 report 必须为路径", idx + 1));
        }
        let out_str = obj
            .get("out")
            .and_then(|v| v.as_str())
            .ok_or_else(|| format!("批量清单第 {} 项缺少字符串字段 out", idx + 1))?;
        let out_path = resolve_rel_path(base_dir, out_str);
        let format = validate_output_format(&out_path)?;

        let report_path = obj
            .get("report")
            .and_then(|v| v.as_str())
            .map(|s| resolve_rel_path(base_dir, s));
        let want_report = report_path.is_some();

        let item_strict_flag = match obj.get("strict") {
            None => false,
            Some(Value::Bool(v)) => *v,
            _ => return Err(format!("批量清单第 {} 项 strict 必须是布尔值", idx + 1)),
        };
        let item_strict = strict || item_strict_flag;

        let spec_val = obj
            .get("spec")
            .ok_or_else(|| format!("批量清单第 {} 项缺少字段 spec", idx + 1))?;
        let (content, label) = if let Some(spec_path_str) = spec_val.as_str() {
            let spec_path = resolve_rel_path(base_dir, spec_path_str);
            let spec_dir = spec_path.parent().unwrap_or(base_dir);
            let raw_text = read_text_strip_bom(&spec_path)?;
            let report = validate_spec_text(&raw_text, Some(spec_dir), item_strict);
            if !report.ok {
                return Err(format!(
                    "批量清单第 {} 项校验失败:\n{}",
                    idx + 1,
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                ));
            }
            let resolved = expand_csv(&raw_text, spec_dir, &mut dependencies)?;
            let lbl = spec_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| format!("item_{}", idx + 1));
            (resolved, lbl)
        } else if spec_val.is_object() {
            let raw_text = serde_json::to_string(spec_val)
                .map_err(|e| format!("序列化第 {} 项内联 spec 失败: {}", idx + 1, e))?;
            let report = validate_spec_text(&raw_text, Some(base_dir), item_strict);
            if !report.ok {
                return Err(format!(
                    "批量清单第 {} 项校验失败:\n{}",
                    idx + 1,
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                ));
            }
            let resolved = expand_csv(&raw_text, base_dir, &mut dependencies)?;
            let lbl = out_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| format!("item_{}", idx + 1));
            (resolved, lbl)
        } else {
            return Err(format!(
                "批量清单第 {} 项的 spec 必须是文件路径字符串或 JSON 对象",
                idx + 1
            ));
        };

        // Keep omitted dimensions unset until the frontend resolves the actual project preset.
        let dimension = |name: &str, min: u64, max: u64| -> Result<Option<u32>, String> {
            obj.get(name)
                .map(|v| {
                    v.as_u64()
                        .filter(|x| (min..=max).contains(x))
                        .map(|x| x as u32)
                        .ok_or_else(|| format!("批量清单第 {} 项 {name} 必须是 {min}~{max} 的整数", idx + 1))
                })
                .transpose()
        };
        let width = dimension("width", 320, 4800)?;
        let height = dimension("height", 240, 3600)?;
        let dpi = dimension("dpi", 36, 2400)?;
        let width_mm = obj
            .get("widthMm")
            .map(|v| {
                v.as_f64()
                    .filter(|n| n.is_finite() && *n > 0.0)
                    .ok_or_else(|| format!("批量清单第 {} 项 widthMm 必须是正数", idx + 1))
            })
            .transpose()?;
        let scale = obj
            .get("scale")
            .map(|v| {
                v.as_f64()
                    .filter(|n| (0.5..=4.0).contains(n))
                    .ok_or_else(|| format!("批量清单第 {} 项 scale 必须在 0.5~4.0 之间", idx + 1))
            })
            .transpose()?;
        if width_mm.is_some() && scale.is_some() {
            return Err(format!("批量清单第 {} 项 widthMm 与 scale 不能同时指定", idx + 1));
        }

        let grayscale = match obj.get("grayscale") {
            None => false,
            Some(Value::Bool(v)) if !*v || !matches!(format.as_str(), "svg" | "pdf") => *v,
            _ => {
                return Err(format!(
                    "批量清单第 {} 项 grayscale 应为布尔值，且灰度只适用于 PNG 和 TIFF",
                    idx + 1
                ))
            }
        };
        expanded_bytes = expanded_bytes.saturating_add(content.len());
        if expanded_bytes > 128 * 1024 * 1024 || idx >= 4096 {
            return Err("批量展开超过 128 MiB 或 4096 项，请拆分清单".into());
        }
        items.push(BatchRenderItem {
            index: idx,
            label,
            content,
            format,
            width,
            height,
            scale,
            width_mm,
            dpi,
            grayscale,
            want_report,
            strict: item_strict,
        });
        out_paths.push(out_path);
        report_paths.push(report_path);
    }

    let spec_inputs: Vec<_> = arr
        .iter()
        .filter_map(|job| job.get("spec")?.as_str())
        .map(|name| resolve_rel_path(base_dir, name))
        .collect();
    check_output_paths(
        std::iter::once(manifest_path)
            .chain(spec_inputs.iter().chain(&dependencies).map(PathBuf::as_path)),
        out_paths
            .iter()
            .chain(report_paths.iter().flatten())
            .map(PathBuf::as_path),
    )?;
    let filename = manifest_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "manifest.json".to_string());

    Ok((
        StartupTask {
            mode: "batch".to_string(),
            filename,
            content: String::new(),
            render_job: None,
            batch_items: Some(items),
        },
        out_paths,
        report_paths,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sampling_budget_includes_endpoints() {
        let data = [0., 2., -3., 19., 1., 0., -5., 8., 9., 2.];
        for limit in 1..=data.len() {
            let ids = downsample_indices(data.len(), &data, limit);
            assert!(ids.len() <= limit);
            assert_eq!(ids[0], 0);
            assert!(ids.windows(2).all(|w| w[0] < w[1]));
            if limit >= 2 {
                assert_eq!(ids.last(), Some(&9));
            }
            if limit >= 3 {
                assert!(ids.contains(&3));
            }
        }
    }

    #[test]
    fn prevent_report_overwriting_spec_or_image() {
        let src = Path::new("spec.json");
        assert!(check_output_paths([src], [Path::new("./spec.json")]).is_err());
        let dst = Path::new("plot.png");
        assert!(check_output_paths([src], [dst, dst]).is_err());
        assert!(check_output_paths([src], [dst, Path::new("report.json")]).is_ok());
    }

    #[test]
    fn ambiguous_headers_require_explicit_index() {
        let csv = ParsedCsv {
            headers: vec!["V".into(), "v".into()],
            columns: vec![vec![], vec![]],
            cell_states: vec![],
            source_rows: 0,
        };
        assert!(find_csv_col(&csv, Some(&json!("V")), 0).is_err());
        assert_eq!(find_csv_col(&csv, Some(&json!(1)), 0), Ok(1));
        assert!(find_csv_col(&csv, None, 2).is_err());
    }

    #[test]
    fn batch_manifest_accepts_per_item_strict() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("batch.json");
        let spec_ok = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": { "series": [{ "x": [0, 1, 2], "y": [1, 3, 5], "fit": "linear" }] }
        });
        fs::write(&manifest, json!([{ "spec": spec_ok, "out": "a.png", "strict": true }]).to_string()).unwrap();
        let (task, _, _) = load_batch_from_manifest(&manifest, false).unwrap();
        assert!(task.batch_items.unwrap()[0].strict);

        let bad_type = dir.path().join("bad.json");
        fs::write(&bad_type, json!([{ "spec": spec_ok, "out": "a.png", "strict": "yes" }]).to_string()).unwrap();
        assert!(load_batch_from_manifest(&bad_type, false).is_err());

        let spec_warn = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": { "series": [{ "x": [0, 1], "y": [1, 3], "fit": "linear" }] },
            "extraIgnored": true
        });
        let manifest_strict = dir.path().join("strict_fail.json");
        fs::write(&manifest_strict, json!([{ "spec": spec_warn, "out": "b.png", "strict": true }]).to_string()).unwrap();
        assert!(load_batch_from_manifest(&manifest_strict, false).is_err());
    }

    #[test]
    fn resolve_rel_path_normalizes_parent_segments() {
        assert_eq!(
            resolve_rel_path(Path::new("out/projects/_t"), "../../data/S17_IV.csv"),
            PathBuf::from("out").join("data").join("S17_IV.csv")
        );
        assert_eq!(
            resolve_rel_path(Path::new("a"), "../../x.csv"),
            PathBuf::from("..").join("x.csv")
        );
    }

    #[test]
    fn doctor_accepts_strict_flag() {
        let args = vec!["--doctor".to_string(), "--strict".to_string()];
        assert!(matches!(parse_cli_args_from(&args).action, CliAction::Doctor));
        let conflict = vec!["--doctor".to_string(), "--mcp".to_string()];
        assert!(matches!(parse_cli_args_from(&conflict).action, CliAction::Error(_)));

        let extra_pos = vec!["--render".into(), "a.json".into(), "--out".into(), "b.png".into(), "extra.json".into()];
        assert!(matches!(parse_cli_args_from(&extra_pos).action, CliAction::Error(_)));
        let pdf_gray = vec!["--render".into(), "a.json".into(), "--out".into(), "b.pdf".into(), "--grayscale".into()];
        assert!(matches!(parse_cli_args_from(&pdf_gray).action, CliAction::Error(_)));

        let fonts = vec!["--fonts".into(), "--font-dir".into(), "/tmp/myfonts".into()];
        let parsed = parse_cli_args_from(&fonts);
        assert!(matches!(parsed.action, CliAction::ListFonts));
        assert_eq!(parsed.font_dir, Some(PathBuf::from("/tmp/myfonts")));
    }
}
