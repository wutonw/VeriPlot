#[cfg(feature = "gui")]
mod startup;
mod native;
mod quick;
mod api;
mod table;
mod output;
mod raster;
mod math;
mod mcp;
mod schema_doc;
mod tools;
mod validate;

use api::{
    load_batch_from_manifest, load_render_task_from_stdin,
    load_startup_task_from_file, parse_cli_args, read_text_strip_bom,
    CliAction, RenderJobInfo, CLI_HELP,
};
#[cfg(feature = "gui")]
use api::{
    file_mtime_ms, resolve_spec_csv_references, AppApiState, StartupTask,
    WatchedFileUpdate, API_SCHEMA_JSON,
};
use schema_doc::get_schema_json;
use tools::{get_example_spec, inspect_page_sheet};
use validate::validate_spec_text;
use std::io::Read;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use arboard::{Clipboard, ImageData};
#[cfg(feature = "gui")]
use base64::{engine::general_purpose, Engine as _};
#[cfg(feature = "gui")]
use math::{compute_fit, parse_series_with_constants, FitRequest, FitResult};
#[cfg(feature = "gui")]
use rfd::FileDialog;
#[cfg(feature = "gui")]
use serde::Serialize;
#[cfg(feature = "gui")]
use std::borrow::Cow;
#[cfg(feature = "gui")]
use std::io::Cursor;
#[cfg(feature = "gui")]
use tauri::{Manager, State};

#[cfg(feature = "gui")]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedProject {
    filename: String,
    content: String,
}

#[cfg(feature = "gui")]
fn state_file_path() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::config_dir)
        .ok_or_else(|| "无法定位本地应用数据目录".to_string())?;
    let dir = base.join("VeriPlot");
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {}", e))?;
    Ok(dir.join("state.json"))
}

fn write_parent_and_bytes(path: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {}", e))?;
        }
    }
    output::commit(vec![output::Pending::bytes(path, bytes)?])
        .map_err(|e| format!("写入 {label} 失败: {e}"))
}

#[cfg(feature = "gui")]
#[tauri::command]
fn fit_curve(req: FitRequest) -> FitResult {
    compute_fit(req)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn parse_series(text: String) -> Result<Vec<f64>, String> {
    parse_series_with_constants(&text)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn list_fonts() -> Vec<String> {
    native::fonts_info()["fonts"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .filter(|f| !f.to_ascii_lowercase().starts_with("katex"))
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(feature = "gui")]
#[tauri::command]
fn get_api_schema() -> String {
    API_SCHEMA_JSON.to_string()
}

#[cfg(feature = "gui")]
#[tauri::command]
fn get_startup_task(api_state: State<AppApiState>, gate: State<startup::StartupGate>) -> Option<StartupTask> {
    if !gate.ready() { return None; }
    api_state.startup_task.lock().ok().and_then(|g| g.clone())
}

#[cfg(feature = "gui")]
#[tauri::command]
fn poll_watched_file(api_state: State<AppApiState>) -> Option<WatchedFileUpdate> {
    let mut guard = api_state.watched_file.lock().ok()?;
    let (path, prev_mtime) = guard.as_ref()?.clone();
    let cur_mtime = file_mtime_ms(&path)?;
    if cur_mtime == prev_mtime {
        return None;
    }
    let raw = read_text_strip_bom(&path).ok()?;
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    let content = resolve_spec_csv_references(&raw, base_dir).ok()?;
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "project.json".to_string());
    *guard = Some((path, cur_mtime));
    Some(WatchedFileUpdate { filename, content })
}

#[cfg(feature = "gui")]
fn stage_render(
    out: &Path, report: Option<&Path>, binary: bool, payload: String,
    report_json: Option<String>, grayscale: bool,
) -> Result<Vec<output::Pending>, String> {
    let bytes = if binary {
        let png = general_purpose::STANDARD.decode(payload)
            .map_err(|e| format!("画布解码失败: {e}"))?;
        let tiff = out.extension().is_some_and(|ext|
            ext.eq_ignore_ascii_case("tif") || ext.eq_ignore_ascii_case("tiff"));
        raster::encode(png, tiff, grayscale)?
    } else {
        payload.into_bytes()
    };
    let mut pending = vec![output::Pending::bytes(out, &bytes)?];
    if let Some(path) = report {
        let data = report_json.ok_or("缺少渲染报告")?;
        pending.push(output::Pending::bytes(path, data.as_bytes())?);
    }
    Ok(pending)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn complete_render_task(
    app: tauri::AppHandle,
    api_state: State<AppApiState>,
    is_binary_base64: bool,
    grayscale: bool,
    payload: String,
    mut report_json: Option<String>,
    exit_code: Option<i32>,
) -> Result<(), String> {
    let mut done_guard = api_state
        .render_completed
        .lock()
        .map_err(|_| "渲染状态锁异常".to_string())?;
    if *done_guard {
        return Ok(());
    }

    let out_path = api_state
        .render_output_path
        .lock()
        .map_err(|_| "输出路径锁异常".to_string())?
        .clone()
        .ok_or_else(|| "当前并非 CLI --render 模式".to_string())?;

    if exit_code.unwrap_or(0) == 0 {
        let report = api_state.render_report_path.lock().map_err(|_| "报告路径锁异常")?.clone();
        output::commit(stage_render(&out_path, report.as_deref(), is_binary_base64,
            payload, report_json.take(), grayscale)?)?;
    }
    *done_guard = true;
    let code = exit_code.unwrap_or(0);
    if code != 0 {
        if let Some(ref rep_text) = report_json {
            eprintln!("{}", rep_text);
        } else {
            eprintln!("[VeriPlot Strict] 分析未通过严格模式检查");
        }
    }
    app.exit(code);
    Ok(())
}

#[cfg(feature = "gui")]
#[tauri::command]
fn fail_render_task(app: tauri::AppHandle, api_state: State<AppApiState>, message: String) {
    if let Ok(mut items) = api_state.pending_batch.lock() { items.clear(); }
    eprintln!("[VeriPlot CLI Error] {}", message);
    app.exit(1);
}

#[cfg(feature = "gui")]
#[tauri::command]
fn write_batch_item(
    api_state: State<AppApiState>,
    index: usize,
    is_binary_base64: bool,
    grayscale: bool,
    payload: String,
    report_json: Option<String>,
) -> Result<(), String> {
    let out_path = api_state
        .batch_output_paths
        .lock()
        .map_err(|_| "批量输出路径锁异常".to_string())?
        .get(index)
        .cloned()
        .ok_or_else(|| format!("无效的批量渲染索引: {}", index))?;

    let report = api_state.batch_report_paths.lock().map_err(|_| "批量报告路径锁异常")?
        .get(index).cloned().flatten();
    let files = stage_render(&out_path, report.as_deref(), is_binary_base64, payload, report_json, grayscale)?;
    api_state.pending_batch.lock().map_err(|_| "批量输出队列锁异常")?.extend(files);
    Ok(())
}

#[cfg(feature = "gui")]
#[tauri::command]
fn finish_batch_task(app: tauri::AppHandle, api_state: State<AppApiState>, exit_code: Option<i32>) -> Result<(), String> {
    let files = std::mem::take(&mut *api_state.pending_batch.lock().map_err(|_| "批量输出队列锁异常")?);
    let code = exit_code.unwrap_or(0);
    if code == 0 { output::commit(files)?; } else { drop(files); }
    app.exit(code);
    Ok(())
}

#[cfg(feature = "gui")]
fn sanitize_filename(name: &str, fallback: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '$' | '{' | '}' => '_',
            _ if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
fn save_png_dialog(
    default_name: String,
    content_base64: String,
    tiff: Option<bool>,
    grayscale: Option<bool>,
    locale: Option<String>,
) -> Result<Option<String>, String> {
    let is_en = locale.as_deref() == Some("en");
    let bytes = general_purpose::STANDARD
        .decode(content_base64)
        .map_err(|e| format!("PNG 数据解码失败: {}", e))?;
    let tif = tiff.unwrap_or(false);
    let (name, extensions): (&str, &[&str]) = if tif { ("TIFF", &["tif","tiff"]) } else { ("PNG", &["png"]) };
    let safe_name = sanitize_filename(&default_name, if tif { "plot.tif" } else { "plot.png" });
    let dialog_title = if is_en {
        format!("Export {name} Image")
    } else {
        format!("导出 {name} 图片")
    };
    let picked = FileDialog::new()
        .set_title(dialog_title)
        .add_filter(name, extensions)
        .set_file_name(&safe_name)
        .save_file();
    if let Some(mut path) = picked {
        if path.extension().is_none() { path.set_extension(extensions[0]); }
        if !extensions.iter().any(|ext| path.extension().is_some_and(|s| s.eq_ignore_ascii_case(ext))) {
            return Err(if is_en {
                format!("Please choose a {name} file")
            } else {
                format!("请选择 {name} 文件名")
            });
        }
        let encoded = raster::encode(bytes, tif, grayscale.unwrap_or(false))?;
        write_parent_and_bytes(&path, &encoded, name)?;
        return Ok(Some(path.to_string_lossy().to_string()));
    }
    Ok(None)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn save_text_dialog(
    default_name: String,
    filter_name: String,
    extension: String,
    content: String,
    locale: Option<String>,
) -> Result<Option<String>, String> {
    let is_en = locale.as_deref() == Some("en");
    let ext_slice = [extension.as_str()];
    let safe_name = sanitize_filename(&default_name, &format!("export.{}", extension));
    let dialog_title = if is_en {
        format!("Save {}", filter_name)
    } else {
        format!("保存 {}", filter_name)
    };
    let picked = FileDialog::new()
        .set_title(&dialog_title)
        .add_filter(&filter_name, &ext_slice)
        .set_file_name(&safe_name)
        .save_file();
    if let Some(mut path) = picked {
        if path.extension().is_none() {
            path.set_extension(&extension);
        }
        write_parent_and_bytes(&path, content.as_bytes(), "文件")?;
        return Ok(Some(path.to_string_lossy().to_string()));
    }
    Ok(None)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn open_project_dialog(locale: Option<String>) -> Result<Option<OpenedProject>, String> {
    let is_en = locale.as_deref() == Some("en");
    let picked = FileDialog::new()
        .set_title(if is_en {
            "Open Project or veriplot/v1 JSON"
        } else {
            "打开工程或 veriplot/v1 JSON 文件"
        })
        .add_filter(
            if is_en {
                "VeriPlot Project / API JSON"
            } else {
                "VeriPlot 工程或 API 文件"
            },
            &["json"],
        )
        .pick_file();
    if let Some(path) = picked {
        let content = fs::read_to_string(&path).map_err(|e| format!("读取工程失败: {}", e))?;
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "project.json".to_string());
        return Ok(Some(OpenedProject { filename, content }));
    }
    Ok(None)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn open_csv_dialog(locale: Option<String>) -> Result<Option<OpenedProject>, String> {
    let is_en = locale.as_deref() == Some("en");
    let picked = FileDialog::new()
        .set_title(if is_en {
            "Import Data (CSV / TSV / Excel / ODS)"
        } else {
            "导入科研数据 CSV / TSV / Excel / ODS"
        })
        .add_filter(
            if is_en {
                "Tabular Data Files"
            } else {
                "数据表格文件"
            },
            &["csv", "tsv", "txt", "dat", "xlsx", "xls", "xlsb", "ods"],
        )
        .pick_file();
    if let Some(path) = picked {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let content = if matches!(ext.as_str(), "xlsx" | "xls" | "xlsb" | "ods") {
            let tbl = crate::table::read_path(&path, usize::MAX, None)?;
            let esc = |s: &str| {
                if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
                    format!("\"{}\"", s.replace('"', "\"\""))
                } else {
                    s.to_string()
                }
            };
            let mut out = String::new();
            out.push_str(
                &tbl.parsed
                    .headers
                    .iter()
                    .map(|h| esc(h))
                    .collect::<Vec<_>>()
                    .join(","),
            );
            out.push('\n');
            for rec in &tbl.samples {
                let row: Vec<String> = (0..tbl.parsed.columns.len())
                    .map(|c| esc(rec.get(c).unwrap_or("")))
                    .collect();
                out.push_str(&row.join(","));
                out.push('\n');
            }
            out
        } else {
            let raw = fs::read_to_string(&path).map_err(|e| format!("读取数据文件失败: {}", e))?;
            raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_string()
        };
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "data.csv".to_string());
        return Ok(Some(OpenedProject { filename, content }));
    }
    Ok(None)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn copy_png_clipboard(content_base64: String) -> Result<(), String> {
    let bytes = general_purpose::STANDARD
        .decode(content_base64)
        .map_err(|e| format!("PNG 解码失败: {}", e))?;
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("读取 PNG 头失败: {}", e))?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("解析 PNG 像素失败: {}", e))?;
    let raw = &buf[..info.buffer_size()];

    let rgba: Vec<u8> = match info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for chunk in raw.chunks_exact(3) {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for chunk in raw.chunks_exact(2) {
                out.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for &g in raw {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        _ => return Err("不支持的 PNG 像素格式".to_string()),
    };

    let mut clipboard = Clipboard::new().map_err(|e| format!("打开系统剪贴板失败: {}", e))?;
    clipboard
        .set_image(ImageData {
            width: info.width as usize,
            height: info.height as usize,
            bytes: Cow::Owned(rgba),
        })
        .map_err(|e| format!("写入剪贴板图片失败: {}", e))?;
    Ok(())
}

#[cfg(feature = "gui")]
#[tauri::command]
fn load_desktop_state() -> Result<Option<String>, String> {
    let path = state_file_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("读取状态失败: {}", e))?;
    Ok(Some(content))
}

#[cfg(feature = "gui")]
#[tauri::command]
fn save_desktop_state(content: String) -> Result<(), String> {
    let path = state_file_path()?;
    write_parent_and_bytes(&path, content.as_bytes(), "工作台状态")?;
    Ok(())
}

const START_ERROR_CODE: i32 = 78;

#[cfg_attr(all(feature = "gui", mobile), tauri::mobile_entry_point)]
pub fn run() {
    let parsed = parse_cli_args();
    if let Some(font_dir) = parsed.font_dir {
        native::set_cli_font_dir(font_dir);
    }
    #[allow(unused_variables)]
    let (startup_task, render_out, render_rep, batch_outs, batch_reps, watched_file, is_headless) =
        match parsed.action {
            CliAction::ShowHelp => {
                println!("{}", CLI_HELP);
                return;
            }
            CliAction::Doctor => {
                let result = native::diagnostic();
                println!("{result}");
                if result["ok"] != true { std::process::exit(START_ERROR_CODE); }
                return;
            }
            CliAction::ListFonts => {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&native::fonts_info()).unwrap_or_default()
                );
                return;
            }
            CliAction::ShowVersion => {
                println!("VeriPlot 2.1.0 (画个图吧, veriplot/v1)");
                return;
            }
            CliAction::RunMcp => {
                mcp::run_stdio_mcp();
                return;
            }
            CliAction::DumpSchema {
                mode,
                feature,
                out_path,
            } => {
                let text = match get_schema_json(mode.as_deref(), feature.as_deref()) {
                    Ok(v) => serde_json::to_string_pretty(&v).unwrap_or_default(),
                    Err(e) => {
                        eprintln!("[VeriPlot CLI Error] {}", e);
                        std::process::exit(1);
                    }
                };
                if let Some(path) = out_path {
                    if let Err(e) = write_parent_and_bytes(&path, text.as_bytes(), "Schema") {
                        eprintln!("{}", e);
                        std::process::exit(1);
                    }
                } else {
                    println!("{}", text);
                }
                return;
            }
            CliAction::Validate { input_spec, strict } => {
                let report = if input_spec == "-" {
                    let mut raw = String::new();
                    if let Err(e) = std::io::stdin().read_to_string(&mut raw) {
                        eprintln!("[VeriPlot CLI Error] 读取 stdin 失败: {}", e);
                        std::process::exit(1);
                    }
                    let cwd = std::env::current_dir().ok();
                    validate_spec_text(&raw, cwd.as_deref(), strict)
                } else {
                    let p = PathBuf::from(&input_spec);
                    match read_text_strip_bom(&p) {
                        Ok(raw) => validate_spec_text(&raw, p.parent(), strict),
                        Err(e) => {
                            eprintln!("[VeriPlot CLI Error] {}", e);
                            std::process::exit(1);
                        }
                    }
                };
                println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
                std::process::exit(if report.ok { 0 } else { 1 });
            }
            CliAction::Inspect {
                csv_path,
                sample_rows,
                offset,
                limit,
                column_filter,
                sheet,
            } => {
                let info = inspect_page_sheet(
                    &csv_path,
                    sample_rows,
                    offset,
                    limit.unwrap_or(usize::MAX),
                    column_filter.as_deref().unwrap_or(""),
                    sheet.as_ref(),
                );
                let ok = info.get("ok").and_then(|v| v.as_bool()) == Some(true);
                println!("{}", serde_json::to_string_pretty(&info).unwrap_or_default());
                std::process::exit(if ok { 0 } else { 1 });
            }
            CliAction::Example { task } => match get_example_spec(&task) {
                Ok(spec) => {
                    println!("{}", serde_json::to_string_pretty(&spec).unwrap_or_default());
                    return;
                }
                Err(err_val) => {
                    eprintln!("{}", serde_json::to_string_pretty(&err_val).unwrap_or_default());
                    std::process::exit(1);
                }
            },
            CliAction::Error(msg) => {
                eprintln!("[VeriPlot CLI Error] {}", msg);
                std::process::exit(1);
            }
            CliAction::GuiOpen { path } => {
                #[cfg(feature = "gui")]
                {
                    let mut watched = None;
                    let task = path.and_then(|p| match load_startup_task_from_file(&p, "open", None, false, &[]) {
                        Ok(t) => {
                            if let Some(mt) = file_mtime_ms(&p) {
                                watched = Some((p, mt));
                            }
                            Some(t)
                        }
                        Err(e) => {
                            eprintln!("[VeriPlot CLI Warning] {}", e);
                            None
                        }
                    });
                    (task, None, None, Vec::new(), Vec::new(), watched, false)
                }
                #[cfg(not(feature = "gui"))]
                {
                    let _ = path;
                    eprintln!("[VeriPlot CLI] This headless build does not include the desktop GUI. Run 'veriplot --help' for CLI/MCP usage.");
                    std::process::exit(1);
                }
            }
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
            } => {
                let job = RenderJobInfo {
                    format,
                    width,
                    height,
                    scale,
                    width_mm,
                    dpi,
                    grayscale,
                    want_report: report_path.is_some(),
                    strict,
                };
                let destinations: Vec<_> = std::iter::once(output_path.as_path())
                    .chain(report_path.as_deref()).collect();
                let task_res = if input_spec == "-" {
                    load_render_task_from_stdin(job, strict, &destinations)
                } else {
                    let p = PathBuf::from(&input_spec);
                    load_startup_task_from_file(&p, "render", Some(job), strict, &destinations)
                };
                match task_res {
                    Ok(t) => {
                        if let (Some(job), Ok(doc)) = (t.render_job.as_ref(), serde_json::from_str::<serde_json::Value>(&t.content)) {
                            if native::handles(&doc) {
                                let res: Result<(), String> = (|| {
                                    let art = native::render(&doc, job)
                                        .map_err(|e| format!("[VeriPlot CLI Error] {e}"))?;
                                    if art.strict_failed {
                                        return Err(serde_json::to_string_pretty(&art.report).unwrap_or_default());
                                    }
                                    let mut pending = vec![output::Pending::bytes(&output_path, &art.bytes)
                                        .map_err(|e| format!("[VeriPlot CLI Error] {e}"))?];
                                    if let Some(rp) = report_path.as_deref() {
                                        let rbytes = serde_json::to_vec_pretty(&art.report).unwrap_or_default();
                                        pending.push(output::Pending::bytes(rp, &rbytes)
                                            .map_err(|e| format!("[VeriPlot CLI Error] {e}"))?);
                                    }
                                    output::commit(pending).map_err(|e| format!("[VeriPlot CLI Error] {e}"))
                                })();
                                match res {
                                    Ok(()) => std::process::exit(0),
                                    Err(msg) => {
                                        eprintln!("{msg}");
                                        std::process::exit(1);
                                    }
                                }
                            }
                        }
                        (Some(t), Some(output_path), report_path, Vec::new(), Vec::new(), None::<(PathBuf, u64)>, true)
                    }
                    Err(e) => {
                        eprintln!("{}", e);
                        std::process::exit(1);
                    }
                }
            }
            CliAction::HeadlessBatch {
                manifest_path,
                strict,
            } => {
                match load_batch_from_manifest(&manifest_path, strict) {
                    Ok((task, out_paths, rep_paths)) => {
                        if let Some(items) = task.batch_items.as_ref() {
                            let parsed_docs: Vec<Option<serde_json::Value>> = items
                                .iter()
                                .map(|it| serde_json::from_str::<serde_json::Value>(&it.content).ok())
                                .collect();
                            let all_native = !items.is_empty()
                                && parsed_docs.iter().all(|d| d.as_ref().is_some_and(native::handles));
                            if all_native {
                                let res: Result<(), String> = (|| {
                                    let mut pending = Vec::with_capacity(items.len() * 2);
                                    for (it, doc_opt) in items.iter().zip(parsed_docs.iter()) {
                                        let doc = doc_opt.as_ref().unwrap();
                                        let job = RenderJobInfo {
                                            format: it.format.clone(),
                                            width: it.width,
                                            height: it.height,
                                            scale: it.scale,
                                            width_mm: it.width_mm,
                                            dpi: it.dpi,
                                            grayscale: it.grayscale,
                                            want_report: it.want_report,
                                            strict: it.strict,
                                        };
                                        let art = native::render(doc, &job)
                                            .map_err(|e| format!("[VeriPlot CLI Error] 第 {} 项渲染失败: {e}", it.index))?;
                                        if art.strict_failed {
                                            return Err(serde_json::to_string_pretty(&art.report).unwrap_or_default());
                                        }
                                        let out_p = out_paths.get(it.index)
                                            .ok_or_else(|| format!("[VeriPlot CLI Error] 无效的批量输出索引: {}", it.index))?;
                                        pending.push(output::Pending::bytes(out_p, &art.bytes)
                                            .map_err(|e| format!("[VeriPlot CLI Error] {e}"))?);
                                        if let Some(rp) = rep_paths.get(it.index).and_then(|o| o.as_deref()) {
                                            let rbytes = serde_json::to_vec_pretty(&art.report).unwrap_or_default();
                                            pending.push(output::Pending::bytes(rp, &rbytes)
                                                .map_err(|e| format!("[VeriPlot CLI Error] {e}"))?);
                                        }
                                    }
                                    output::commit(pending).map_err(|e| format!("[VeriPlot CLI Error] {e}"))
                                })();
                                match res {
                                    Ok(()) => std::process::exit(0),
                                    Err(msg) => {
                                        eprintln!("{msg}");
                                        std::process::exit(1);
                                    }
                                }
                            }
                        }
                        (Some(task), None, None, out_paths, rep_paths, None::<(PathBuf, u64)>, true)
                    }
                    Err(e) => {
                        eprintln!("{}", e);
                        std::process::exit(1);
                    }
                }
            }
        };

    #[cfg(feature = "gui")]
    {
        let gate = startup::StartupGate::start(is_headless);
        let result = tauri::Builder::default()
            .manage(gate)
            .manage(AppApiState::new(
                startup_task,
                render_out,
                render_rep,
                batch_outs,
                batch_reps,
                watched_file,
            ))
            .setup(move |app| {
                if !is_headless {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                fit_curve,
                parse_series,
                get_api_schema,
                list_fonts,
                get_startup_task,
                poll_watched_file,
                complete_render_task,
                fail_render_task,
                write_batch_item,
                finish_batch_task,
                save_png_dialog,
                save_text_dialog,
                open_project_dialog,
                open_csv_dialog,
                copy_png_clipboard,
                load_desktop_state,
                save_desktop_state
            ])
            .run(tauri::generate_context!());
        if let Err(error) = result {
            if is_headless { startup::fail("WEBVIEW_START_FAILED", &error.to_string()); }
            panic!("启动 VeriPlot 失败: {error}");
        }
    }
    #[cfg(not(feature = "gui"))]
    {
        eprintln!("[VeriPlot CLI Error] 该无头构建不包含 WebView2 回退引擎，仅支持 veriplot/v1 的 2d/stats/3d 渲染。");
        std::process::exit(1);
    }
}
