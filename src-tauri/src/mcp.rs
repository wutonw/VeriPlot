//! 零依赖 stdio MCP Server 模式（`画个图吧.exe --mcp`）
//! 纯标准库 JSON-RPC 2.0 逐行读写，零网络端口占用，暴露 10 个面向大小模型的科研绘图工具。

use crate::output::{commit, Pending};
use crate::schema_doc::get_schema_json;
use crate::tools::{apply_json_merge_patch, get_example_spec, inspect_page_sheet};
use crate::validate::{validate_spec_text, validate_spec_value};
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_file(prefix: &str, ext: &str) -> PathBuf {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("{}_{}_{}.{}", prefix, std::process::id(), ts, ext))
}

fn send_json(out: &mut impl Write, val: &Value) {
    if let Ok(line) = serde_json::to_string(val) {
        let _ = writeln!(out, "{}", line);
        let _ = out.flush();
    }
}

fn text_result(text: String, is_error: bool) -> Value {
    let text = if is_error && !text.trim_start().starts_with('{') {
        json!({"ok":false,"code":"TOOL_ERROR","message":text}).to_string()
    } else {
        text
    };
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error
    })
}

fn compact_error(value: &mut Value) {
    match value {
        Value::Object(o) => {
            let mut truncated = false;
            for (key, v) in o.iter_mut() {
                if matches!(
                    key.as_str(),
                    "allowed" | "availableColumns" | "candidates" | "xCandidates" | "yCandidates" | "errors"
                ) {
                    if let Some(a) = v.as_array_mut() {
                        if a.len() > 16 {
                            a.truncate(16);
                            truncated = true;
                        }
                    }
                }
                compact_error(v);
            }
            if truncated {
                o.insert(
                    "more".into(),
                    json!("候选或错误仅显示前16项。可用 inspect_data 的 columnFilter 和 offset 查找列。"),
                );
            }
        }
        Value::Array(a) => {
            for item in a {
                compact_error(item);
            }
        }
        Value::String(t) if t.len() > 2048 => *t = t.chars().take(512).collect::<String>() + "…",
        _ => {}
    }
}

fn json_result(val: &Value, is_error: bool) -> Value {
    if !is_error {
        return text_result(val.to_string(), false);
    }
    let mut error = val.clone();
    compact_error(&mut error);
    text_result(error.to_string(), true)
}

// Inline jobs are marshalled via temporary files. Resolve paths before
// changing base directory, leaving file-backed specs relative to their own file.
fn absolutize(value: &mut Value, base: &Path) {
    if let Some(raw) = value.as_str() {
        if !raw.is_empty() && Path::new(raw).is_relative() {
            *value = Value::String(base.join(raw).to_string_lossy().into_owned());
        }
    }
}

fn resolve_inline_paths(spec: &mut Value, base: &Path) {
    for pointer in ["/plot2d/csv", "/stats/csv", "/field3d/scatter/csv"] {
        if let Some(csv) = spec.pointer_mut(pointer) {
            absolutize(csv, base);
        }
    }
    if let Some(rows) = spec.pointer_mut("/plot2d/series").and_then(Value::as_array_mut) {
        for row in rows {
            if let Some(csv) = row.get_mut("csv") {
                absolutize(csv, base);
            }
        }
    }
}

fn run_render_child(
    exe: &Path,
    spec_path: &Path,
    out_str: &str,
    args: &Value,
    strict: bool,
) -> Result<(bool, u64, Value), String> {
    let tmp_report = temp_file("veriplot_mcp_report", "json");

    let mut cmd = Command::new(exe);
    cmd.arg("--render")
        .arg(spec_path)
        .arg("--out")
        .arg(out_str)
        .arg("--report")
        .arg(&tmp_report);
    // Preserve omissions: defaults depend on the plot preset, not the MCP transport.
    for key in ["width", "height", "scale", "dpi", "widthMm"] {
        if let Some(value) = args.get(key) {
            if !value.is_number() {
                return Err(format!("{key} 必须是数字"));
            }
            let flag = if key == "widthMm" { "width-mm" } else { key };
            cmd.arg(format!("--{flag}")).arg(value.to_string());
        }
    }
    match args.get("grayscale") {
        Some(Value::Bool(true)) => {
            cmd.arg("--grayscale");
        }
        Some(Value::Bool(false)) | None => {}
        _ => return Err("grayscale 必须为布尔值".into()),
    }
    if strict {
        cmd.arg("--strict");
    }

    let output = cmd.output().map_err(|e| format!("启动渲染子进程失败: {}", e))?;
    let report_val: Value = fs::read_to_string(&tmp_report)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let _ = fs::remove_file(&tmp_report);
    let bytes = fs::metadata(out_str).map(|m| m.len()).unwrap_or(0);
    let render_ok = bytes > 0;

    if render_ok && !report_val.is_null() {
        Ok((output.status.success(), bytes, report_val))
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if let Some(v)=startup_child_error(&stderr) {return Err(v.to_string());}
        Err(if stderr.is_empty() {
            format!("渲染失败 (exit={:?})", output.status.code())
        } else {
            stderr
        })
    }
}

fn startup_child_error(text: &str) -> Option<Value> {
    #[cfg(feature = "gui")]
    {
        crate::startup::child_error(text)
    }
    #[cfg(not(feature = "gui"))]
    {
        text.lines()
            .rev()
            .filter_map(|s| serde_json::from_str::<Value>(s).ok())
            .find(|v| v["stage"] == "webview_startup")
    }
}

// Render beside the final files so a failed child cannot overwrite either
// the original plot or project. Publishing happens only after analysis succeeds.
fn render_and_publish(
    exe: &Path,
    spec_path: &Path,
    out: &str,
    args: &Value,
    strict: bool,
    project: Option<Pending>,
    original: Option<(&Path, &str)>,
) -> Result<(bool, u64, Value), String> {
    let image = Pending::new(Path::new(out))?;
    let (ok, bytes, report) = run_render_child(
        exe,
        spec_path,
        image.path().to_str().ok_or("临时路径不是 UTF-8")?,
        args,
        strict,
    )?;
    if !ok || report.get("analysisOk") == Some(&Value::Bool(false)) {
        return Ok((false, 0, report));
    }
    if let Some((path, expected)) = original {
        let current = fs::read_to_string(path).map_err(|e| e.to_string())?;
        if current != expected {
            return Err("渲染期间工程已被其他进程更新，已保留磁盘版本，请重新读取".into());
        }
    }
    commit(std::iter::once(image).chain(project).collect())?;
    Ok((true, bytes, report))
}

fn format_render_response(
    out_str: &str,
    bytes: u64,
    report_val: Value,
    cli_ok: bool,
    include_report: bool,
    extra: Vec<(&str, Value)>,
) -> Value {
    let analysis_ok = report_val
        .get("analysisOk")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let ok = cli_ok && analysis_ok;
    let code = report_val.get("code").cloned().unwrap_or(Value::Null);
    let mut obj = serde_json::Map::new();
    obj.insert("ok".into(), Value::Bool(ok));
    obj.insert("renderOk".into(), Value::Bool(bytes > 0));
    obj.insert("analysisOk".into(), Value::Bool(analysis_ok));
    if !ok && !code.is_null() {
        obj.insert("code".into(), code);
    }
    obj.insert("out".into(), Value::String(out_str.to_string()));
    obj.insert("bytes".into(), json!(bytes));
    for (k, v) in extra {
        obj.insert(k.to_string(), v);
    }
    if include_report {
        obj.insert("report".into(), report_val);
    }
    json_result(&Value::Object(obj), !ok)
}

fn handle_tool_call(name: &str, args: &Value) -> Value {
    let exe = match env::current_exe() {
        Ok(p) => p,
        Err(e) => return text_result(format!("无法定位当前可执行文件: {}", e), true),
    };

    match name {
        "check_renderer" => {
            let result = crate::native::diagnostic();
            json_result(&result, result["ok"] != true)
        }
        "get_schema" => {
            let mode = args.get("mode").and_then(|v| v.as_str());
            let feature = args.get("feature").and_then(|v| v.as_str());
            match get_schema_json(mode, feature) {
                Ok(val) => json_result(&val, false),
                Err(e) => json_result(
                    &json!({ "ok": false, "code": "INVALID_ARGUMENT", "message": e }),
                    true,
                ),
            }
        }

        "inspect_data" => {
            let Some(path_str) = args.get("path").and_then(|v| v.as_str()) else {
                return json_result(
                    &json!({ "ok": false, "code": "MISSING_FIELD", "message": "缺少参数 path（CSV/TSV/XLSX/XLS/XLSB/ODS 文件路径）" }),
                    true,
                );
            };
            let sample_rows = args.get("sampleRows").and_then(|v| v.as_u64()).unwrap_or(5) as usize;
            let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(16)
                .clamp(1, 64) as usize;
            let query = args.get("columnFilter").and_then(Value::as_str).unwrap_or("");
            let sheet = args.get("sheet");
            let info = inspect_page_sheet(Path::new(path_str), sample_rows, offset, limit, query, sheet);
            let is_err = info.get("ok").and_then(|v| v.as_bool()) != Some(true);
            json_result(&info, is_err)
        }

        "validate_spec" => {
            let Some(spec) = args.get("spec") else {
                return json_result(
                    &json!({ "ok": false, "code": "MISSING_FIELD", "message": "缺少参数 spec" }),
                    true,
                );
            };
            let strict = args.get("strict").and_then(|v| v.as_bool()).unwrap_or(false);
            let explicit_base = args.get("baseDir").and_then(|v| v.as_str()).map(PathBuf::from);
            let report = if let Some(p_str) = spec.as_str() {
                let p = Path::new(p_str);
                match fs::read_to_string(p) {
                    Ok(raw) => {
                        let base = explicit_base.or_else(|| p.parent().map(PathBuf::from));
                        validate_spec_text(&raw, base.as_deref(), strict)
                    }
                    Err(e) => {
                        return json_result(
                            &json!({ "ok": false, "code": "FILE_NOT_FOUND", "message": format!("读取 spec 文件失败: {}", e) }),
                            true,
                        );
                    }
                }
            } else {
                let base = explicit_base.or_else(|| env::current_dir().ok());
                validate_spec_value(spec, base.as_deref(), strict)
            };
            let is_err = !report.ok;
            json_result(&serde_json::to_value(report).unwrap_or(Value::Null), is_err)
        }

        "get_example" => {
            let Some(task) = args.get("task").and_then(|v| v.as_str()) else {
                return json_result(
                    &json!({
                        "ok": false,
                        "code": "MISSING_FIELD",
                        "allowed": ["iv_fit", "bode", "ftir", "waveform", "histogram", "bar", "surface3d"],
                        "message": "缺少参数 task"
                    }),
                    true,
                );
            };
            match get_example_spec(task) {
                Ok(spec) => json_result(&spec, false),
                Err(err_val) => json_result(&err_val, true),
            }
        }

        "quick_plot" => {
            let Some(out_str) = args.get("out").and_then(|v| v.as_str()) else {
                return json_result(
                    &json!({ "ok": false, "code": "MISSING_FIELD", "message": "缺少参数 out（输出 .png、.tif、.tiff、.svg 或 .pdf 路径）" }),
                    true,
                );
            };
            let spec = match crate::quick::build_quick_plot_spec(args) {
                Ok(s) => s,
                Err(err_val) => return json_result(&err_val, true),
            };
            let include_report = args
                .get("includeReport")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let save_spec = args.get("saveSpec").and_then(|v| v.as_str()).map(PathBuf::from);
            if let Err(e) = crate::api::check_output_paths(
                args.get("file").and_then(Value::as_str).map(Path::new),
                std::iter::once(Path::new(out_str)).chain(save_spec.as_deref()),
            ) {
                return text_result(e, true);
            }
            let spec_text = serde_json::to_string_pretty(&spec).unwrap_or_default();

            let project = match save_spec
                .as_deref()
                .map(|sp| Pending::bytes(sp, spec_text.as_bytes()))
                .transpose()
            {
                Ok(value) => value,
                Err(e) => return text_result(e, true),
            };
            if crate::native::handles(&spec) {
                let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                let resolved_text = match crate::api::resolve_spec_csv_references(&spec_text, &cwd) {
                    Ok(t) => t,
                    Err(e) => return text_result(e, true),
                };
                let resolved_doc: Value = match serde_json::from_str(&resolved_text) {
                    Ok(v) => v,
                    Err(e) => return text_result(e.to_string(), true),
                };
                let job = match crate::native::options_from_args(args, Path::new(out_str), false) {
                    Ok(j) => j,
                    Err(e) => return text_result(e, true),
                };
                let art = match crate::native::render(&resolved_doc, &job) {
                    Ok(a) => a,
                    Err(e) => return text_result(e, true),
                };
                let ok = art.analysis_ok && !art.strict_failed;
                let bytes = if ok {
                    let image = match Pending::bytes(Path::new(out_str), &art.bytes) {
                        Ok(p) => p,
                        Err(e) => return text_result(e, true),
                    };
                    if let Err(e) = commit(std::iter::once(image).chain(project).collect()) {
                        return text_result(e, true);
                    }
                    art.bytes.len() as u64
                } else {
                    0
                };
                let mut extra = vec![("generatedSpec", spec)];
                if let Some(sp) = save_spec.filter(|_| ok) {
                    extra.push(("specPath", Value::String(sp.to_string_lossy().to_string())));
                }
                return format_render_response(out_str, bytes, art.report, ok, include_report, extra);
            }
            let tmp_spec =
                match Pending::bytes(&temp_file("veriplot_mcp_quick", "json"), spec_text.as_bytes()) {
                    Ok(f) => f,
                    Err(e) => return text_result(e, true),
                };
            let res = render_and_publish(&exe, tmp_spec.path(), out_str, args, false, project, None);
            match res {
                Ok((cli_ok, bytes, report_val)) => {
                    let mut extra = vec![("generatedSpec", spec)];
                    if let Some(sp) = save_spec.filter(|_| cli_ok) {
                        extra.push(("specPath", Value::String(sp.to_string_lossy().to_string())));
                    }
                    format_render_response(out_str, bytes, report_val, cli_ok, include_report, extra)
                }
                Err(err_text) => text_result(err_text, true),
            }
        }

        "render_plot" => {
            let Some(spec) = args.get("spec") else {
                return text_result("缺少参数 spec（veriplot/v1 JSON 对象或文件路径）".into(), true);
            };
            let Some(out_str) = args.get("out").and_then(|v| v.as_str()) else {
                return text_result("缺少参数 out（输出 .png、.tif、.tiff、.svg 或 .pdf 路径）".into(), true);
            };
            let include_report = args
                .get("includeReport")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let strict = args.get("strict").and_then(|v| v.as_bool()).unwrap_or(false);

            // 前置结构化校验 + 纯 Rust 2D/统计图直出（零 WebView2、零子进程）
            let native_candidate: Option<(String, PathBuf)> = if let Some(p) = spec.as_str() {
                let pb = PathBuf::from(p);
                match fs::read_to_string(&pb) {
                    Ok(raw) => {
                        let vrep = validate_spec_text(&raw, pb.parent(), strict);
                        if !vrep.ok {
                            return json_result(&serde_json::to_value(vrep).unwrap_or(Value::Null), true);
                        }
                        let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_string();
                        let base = pb.parent().map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
                        Some((trimmed, base))
                    }
                    Err(_) => None,
                }
            } else {
                let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                let vrep = validate_spec_value(spec, Some(&cwd), strict);
                if !vrep.ok {
                    return json_result(&serde_json::to_value(vrep).unwrap_or(Value::Null), true);
                }
                match serde_json::to_string(spec) {
                    Ok(s) => Some((s, cwd)),
                    Err(e) => return text_result(format!("序列化 spec 失败: {}", e), true),
                }
            };
            if let Some((raw_text, base_dir)) = native_candidate {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw_text) {
                    if crate::native::handles(&parsed) {
                        let sources = crate::api::csv_inputs(&parsed, &base_dir);
                        if let Err(e) = crate::api::check_output_paths(
                            sources.iter().map(PathBuf::as_path),
                            std::iter::once(Path::new(out_str)),
                        ) {
                            return text_result(e, true);
                        }
                        let resolved_text = match crate::api::resolve_spec_csv_references(&raw_text, &base_dir) {
                            Ok(t) => t,
                            Err(e) => return text_result(e, true),
                        };
                        let resolved_doc: Value = match serde_json::from_str(&resolved_text) {
                            Ok(v) => v,
                            Err(e) => return text_result(e.to_string(), true),
                        };
                        let job = match crate::native::options_from_args(args, Path::new(out_str), strict) {
                            Ok(j) => j,
                            Err(e) => return text_result(e, true),
                        };
                        let art = match crate::native::render(&resolved_doc, &job) {
                            Ok(a) => a,
                            Err(e) => return text_result(e, true),
                        };
                        let ok = !art.strict_failed && art.analysis_ok;
                        let bytes = if !art.strict_failed {
                            let image = match Pending::bytes(Path::new(out_str), &art.bytes) {
                                Ok(p) => p,
                                Err(e) => return text_result(e, true),
                            };
                            if let Err(e) = commit(vec![image]) {
                                return text_result(e, true);
                            }
                            art.bytes.len() as u64
                        } else {
                            0
                        };
                        return format_render_response(out_str, bytes, art.report, ok, include_report, Vec::new());
                    }
                }
            }

            let (spec_path, cleanup_spec) = if let Some(p) = spec.as_str() {
                (PathBuf::from(p), false)
            } else {
                let cwd = env::current_dir().ok();
                let tmp = temp_file("veriplot_mcp_spec", "json");
                let mut inline = spec.clone();
                if let Some(base) = &cwd {
                    resolve_inline_paths(&mut inline, base);
                }
                let text = match serde_json::to_string_pretty(&inline) {
                    Ok(t) => t,
                    Err(e) => return text_result(format!("序列化 spec 失败: {}", e), true),
                };
                if let Err(e) = fs::write(&tmp, text.as_bytes()) {
                    return text_result(format!("写入临时 spec 失败: {}", e), true);
                }
                (tmp, true)
            };

            let res = run_render_child(&exe, &spec_path, out_str, args, strict);
            if cleanup_spec {
                let _ = fs::remove_file(&spec_path);
            }

            match res {
                Ok((cli_ok, bytes, report_val)) => {
                    format_render_response(out_str, bytes, report_val, cli_ok, include_report, Vec::new())
                }
                Err(err_text) => text_result(err_text, true),
            }
        }

        "update_plot" => {
            let Some(file_str) = args.get("filePath").and_then(|v| v.as_str()) else {
                return json_result(
                    &json!({ "ok": false, "code": "MISSING_FIELD", "message": "缺少参数 filePath（现有 JSON 工程路径）" }),
                    true,
                );
            };
            let Some(patch) = args.get("patch") else {
                return json_result(
                    &json!({ "ok": false, "code": "MISSING_FIELD", "message": "缺少参数 patch（JSON Merge Patch 对象）" }),
                    true,
                );
            };
            let strict = args.get("strict").and_then(|v| v.as_bool()).unwrap_or(false);
            let target_path = PathBuf::from(file_str);
            let raw = match fs::read_to_string(&target_path) {
                Ok(t) => t,
                Err(e) => {
                    return json_result(
                        &json!({ "ok": false, "code": "FILE_NOT_FOUND", "message": format!("读取 filePath 失败: {}", e) }),
                        true,
                    )
                }
            };
            let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
            let mut doc: Value = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(e) => {
                    return json_result(
                        &json!({ "ok": false, "code": "INVALID_JSON", "message": format!("解析原 JSON 失败: {}", e) }),
                        true,
                    )
                }
            };
            apply_json_merge_patch(&mut doc, patch);
            let vrep = validate_spec_value(&doc, target_path.parent(), strict);
            if !vrep.ok {
                return json_result(&serde_json::to_value(vrep).unwrap_or(Value::Null), true);
            }
            let render_out = match args.get("renderOut") {
                None => None,
                Some(Value::String(path)) if !path.is_empty() => Some(path.as_str()),
                _ => return text_result("renderOut 应是非空路径".into(), true),
            };
            let sources = crate::api::csv_inputs(&doc, target_path.parent().unwrap_or(Path::new(".")));
            if let Err(e) = crate::api::check_output_paths(
                sources.iter().map(PathBuf::as_path),
                std::iter::once(target_path.as_path()).chain(render_out.map(Path::new)),
            ) {
                return text_result(e, true);
            }
            let updated_text = match serde_json::to_vec_pretty(&doc) {
                Ok(data) => data,
                Err(e) => return text_result(e.to_string(), true),
            };
            let project = match Pending::bytes(&target_path, &updated_text) {
                Ok(f) => f,
                Err(e) => return text_result(e, true),
            };
            if let Some(render_out) = render_out {
                let include_report = args
                    .get("includeReport")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                if crate::native::handles(&doc) {
                    let base = target_path.parent().unwrap_or(Path::new("."));
                    let doc_str = match String::from_utf8(updated_text) {
                        Ok(s) => s,
                        Err(e) => return text_result(e.to_string(), true),
                    };
                    let resolved_text = match crate::api::resolve_spec_csv_references(&doc_str, base) {
                        Ok(t) => t,
                        Err(e) => return text_result(e, true),
                    };
                    let resolved_doc: Value = match serde_json::from_str(&resolved_text) {
                        Ok(v) => v,
                        Err(e) => return text_result(e.to_string(), true),
                    };
                    let job = match crate::native::options_from_args(args, Path::new(render_out), strict) {
                        Ok(j) => j,
                        Err(e) => return text_result(e, true),
                    };
                    let art = match crate::native::render(&resolved_doc, &job) {
                        Ok(a) => a,
                        Err(e) => return text_result(e, true),
                    };
                    let ok = !art.strict_failed && art.analysis_ok;
                    let bytes = if ok {
                        let current = match fs::read_to_string(&target_path) {
                            Ok(c) => c,
                            Err(e) => return text_result(e.to_string(), true),
                        };
                        if current != raw {
                            return text_result("渲染期间工程已被其他进程更新，已保留磁盘版本，请重新读取".into(), true);
                        }
                        let image = match Pending::bytes(Path::new(render_out), &art.bytes) {
                            Ok(p) => p,
                            Err(e) => return text_result(e, true),
                        };
                        if let Err(e) = commit(vec![image, project]) {
                            return text_result(e, true);
                        }
                        art.bytes.len() as u64
                    } else {
                        0
                    };
                    return format_render_response(
                        render_out,
                        bytes,
                        art.report,
                        ok,
                        include_report,
                        vec![
                            ("filePath", Value::String(file_str.to_string())),
                            ("saved", Value::Bool(ok)),
                        ],
                    );
                }
                let staged_path = project.path().to_owned();
                match render_and_publish(
                    &exe,
                    &staged_path,
                    render_out,
                    args,
                    strict,
                    Some(project),
                    Some((&target_path, &raw)),
                ) {
                    Ok((cli_ok, bytes, report_val)) => format_render_response(
                        render_out,
                        bytes,
                        report_val,
                        cli_ok,
                        include_report,
                        vec![
                            ("filePath", Value::String(file_str.to_string())),
                            ("saved", Value::Bool(cli_ok)),
                        ],
                    ),
                    Err(e) => {
                        let mut body=startup_child_error(&e).unwrap_or_else(||json!({"ok":false,"code":"UPDATE_FAILED","message":e}));
                        body["saved"]=json!(false);
                        json_result(&body,true)
                    },
                }
            } else {
                if let Err(e) = commit(vec![project]) {
                    return text_result(e, true);
                }
                json_result(
                    &json!({
                        "ok": true,
                        "filePath": file_str,
                        "hint": "已合并更新并写入磁盘；若已通过 open_in_gui 打开该文件，窗口将自动热重载。"
                    }),
                    false,
                )
            }
        }

        "batch_render_plots" => {
            let Some(items) = args.get("items").and_then(|v| v.as_array()) else {
                return text_result("缺少数组参数 items".into(), true);
            };
            let strict = args.get("strict").and_then(|v| v.as_bool()).unwrap_or(false);
            let base = match env::current_dir() {
                Ok(dir) => dir,
                Err(e) => return text_result(format!("无法读取工作目录: {e}"), true),
            };
            // Fast pure-Rust atomic batch when every item is 2D/Stats/3D
            let mut native_jobs: Vec<(Value, PathBuf, Option<PathBuf>, crate::api::RenderJobInfo)> = Vec::new();
            let mut native_inputs: Vec<PathBuf> = Vec::new();
            let mut all_native = !items.is_empty();
            for item in items {
                let Some(out_s) = item.get("out").and_then(Value::as_str) else {
                    all_native = false;
                    break;
                };
                let out_p = {
                    let p = Path::new(out_s);
                    if p.is_relative() { base.join(p) } else { p.to_path_buf() }
                };
                let rep_p = item.get("report").and_then(Value::as_str).map(|s| {
                    let p = Path::new(s);
                    if p.is_relative() { base.join(p) } else { p.to_path_buf() }
                });
                let (raw_text, spec_base) = match item.get("spec") {
                    Some(Value::String(sp)) => {
                        let pb = {
                            let p = Path::new(sp);
                            if p.is_relative() { base.join(p) } else { p.to_path_buf() }
                        };
                        match fs::read_to_string(&pb) {
                            Ok(raw) => (
                                raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_string(),
                                pb.parent().map(PathBuf::from).unwrap_or_else(|| base.clone()),
                            ),
                            Err(_) => {
                                all_native = false;
                                break;
                            }
                        }
                    }
                    Some(obj @ Value::Object(_)) => match serde_json::to_string(obj) {
                        Ok(s) => (s, base.clone()),
                        Err(_) => {
                            all_native = false;
                            break;
                        }
                    },
                    _ => {
                        all_native = false;
                        break;
                    }
                };
                let Ok(parsed) = serde_json::from_str::<Value>(&raw_text) else {
                    all_native = false;
                    break;
                };
                if !crate::native::handles(&parsed) {
                    all_native = false;
                    break;
                }
                let item_strict = strict || item.get("strict").and_then(Value::as_bool).unwrap_or(false);
                let job = match crate::native::options_from_args(item, &out_p, item_strict) {
                    Ok(j) => j,
                    Err(e) => return text_result(e, true),
                };
                let vrep = validate_spec_text(&raw_text, Some(&spec_base), item_strict);
                if !vrep.ok {
                    return json_result(&serde_json::to_value(vrep).unwrap_or(Value::Null), true);
                }
                // Collect CSV/Excel inputs BEFORE expansion removes `csv` fields, using each item's spec_base.
                native_inputs.extend(crate::api::csv_inputs(&parsed, &spec_base));
                let resolved_text = match crate::api::resolve_spec_csv_references(&raw_text, &spec_base) {
                    Ok(t) => t,
                    Err(e) => return text_result(e, true),
                };
                let resolved_doc: Value = match serde_json::from_str(&resolved_text) {
                    Ok(v) => v,
                    Err(e) => return text_result(e.to_string(), true),
                };
                native_jobs.push((resolved_doc, out_p, rep_p, job));
            }
            if all_native {
                let mut all_outputs: Vec<PathBuf> = Vec::new();
                for (_, out_p, rep_p, _) in &native_jobs {
                    all_outputs.push(out_p.clone());
                    if let Some(rp) = rep_p {
                        all_outputs.push(rp.clone());
                    }
                }
                if let Err(e) = crate::api::check_output_paths(
                    native_inputs.iter().map(PathBuf::as_path),
                    all_outputs.iter().map(PathBuf::as_path),
                ) {
                    return text_result(e, true);
                }
                let mut pending = Vec::with_capacity(all_outputs.len());
                let mut results = Vec::with_capacity(native_jobs.len());
                for (idx, (doc, out_p, rep_p, job)) in native_jobs.iter().enumerate() {
                    let art = match crate::native::render(doc, job) {
                        Ok(a) => a,
                        Err(e) => return text_result(format!("批量渲染第 {idx} 项失败: {e}"), true),
                    };
                    if art.strict_failed {
                        return json_result(&art.report, true);
                    }
                    let bytes = art.bytes.len() as u64;
                    match Pending::bytes(out_p, &art.bytes) {
                        Ok(p) => pending.push(p),
                        Err(e) => return text_result(e, true),
                    }
                    if let Some(rp) = rep_p {
                        let rbytes = serde_json::to_vec_pretty(&art.report).unwrap_or_default();
                        match Pending::bytes(rp, &rbytes) {
                            Ok(p) => pending.push(p),
                            Err(e) => return text_result(e, true),
                        }
                    }
                    results.push(json!({ "out": out_p.to_string_lossy(), "bytes": bytes }));
                }
                if let Err(e) = commit(pending) {
                    return text_result(e, true);
                }
                return json_result(&json!({ "ok": true, "engine": "rust-cpu", "outputs": results }), false);
            }

            let tmp_manifest = temp_file("veriplot_mcp_batch", "json");
            let mut manifest = items.clone();
            for job in &mut manifest {
                for key in ["out", "report", "spec"] {
                    if let Some(path) = job.get_mut(key) {
                        absolutize(path, &base);
                    }
                }
                if let Some(spec) = job.get_mut("spec") {
                    resolve_inline_paths(spec, &base);
                }
            }
            let text = match serde_json::to_string_pretty(&manifest) {
                Ok(t) => t,
                Err(e) => return text_result(format!("序列化 batch manifest 失败: {}", e), true),
            };
            if let Err(e) = fs::write(&tmp_manifest, text.as_bytes()) {
                return text_result(format!("写入临时 manifest 失败: {}", e), true);
            }
            let mut cmd = Command::new(&exe);
            cmd.arg("--batch").arg(&tmp_manifest);
            if strict {
                cmd.arg("--strict");
            }
            let output = cmd.output();
            let _ = fs::remove_file(&tmp_manifest);
            match output {
                Ok(res) if res.status.success() => {
                    let results: Vec<Value> = items
                        .iter()
                        .filter_map(|it| it.get("out").and_then(|v| v.as_str()))
                        .map(|p| {
                            let bytes = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                            json!({ "out": p, "bytes": bytes })
                        })
                        .collect();
                    json_result(&json!({ "ok": true, "outputs": results }), false)
                }
                Ok(res) => {
                    let stderr = String::from_utf8_lossy(&res.stderr);
                    if let Some(v)=startup_child_error(&stderr){return json_result(&v,true);}
                    text_result(
                        format!("批量渲染失败 (exit={:?}): {}", res.status.code(), stderr.trim()),
                        true,
                    )
                }
                Err(e) => text_result(format!("启动批量渲染子进程失败: {}", e), true),
            }
        }

        "open_in_gui" => {
            let Some(spec) = args.get("spec") else {
                return text_result("缺少参数 spec".into(), true);
            };
            let target_path = args
                .get("filePath")
                .and_then(|v| v.as_str())
                .map(PathBuf::from)
                .unwrap_or_else(|| temp_file("veriplot_live", "json"));
            if let Some(parent) = target_path.parent() {
                if !parent.as_os_str().is_empty() {
                    let _ = fs::create_dir_all(parent);
                }
            }
            let mut spec = spec.clone();
            if args.get("filePath").is_none() {
                if let Ok(base) = env::current_dir() {
                    resolve_inline_paths(&mut spec, &base);
                }
            }
            let text = match spec.as_str() {
                Some(s) => s.to_string(),
                None => match serde_json::to_string_pretty(&spec) {
                    Ok(t) => t,
                    Err(e) => return text_result(format!("序列化 spec 失败: {}", e), true),
                },
            };
            if let Err(e) = fs::write(&target_path, text.as_bytes()) {
                return text_result(format!("写入文件失败: {}", e), true);
            }
            match Command::new(&exe).arg("--open").arg(&target_path).spawn() {
                Ok(_) => json_result(
                    &json!({
                        "ok": true,
                        "filePath": target_path.to_string_lossy(),
                        "hint": "窗口已启动并监听该文件，后续可用 update_plot 或直接覆写 filePath 热重载画布。"
                    }),
                    false,
                ),
                Err(e) => text_result(format!("启动桌面窗口失败: {}", e), true),
            }
        }

        _ => text_result(format!("未知工具: {}", name), true),
    }
}

fn quick_plot_schema() -> Value {
    json!({
        "name": "quick_plot",
        "description": "小模型极简模板出图：只需传 task、file、out，自动生成 veriplot/v1 并渲染出图与量化报告（遇列名歧义会报错返回候选）。",
        "inputSchema": {
            "type": "object",
            "required": ["task", "file", "out"],"additionalProperties":false,
            "properties": {
                "task": { "type": "string", "enum": ["linear_fit", "bode", "histogram", "waveform"] },
                "file": { "type": "string", "description": "CSV/TSV/XLSX/XLS/XLSB/ODS 数据文件路径" },
                "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
                "out": { "type": "string", "description": "输出 .png、.tif、.tiff、.svg 或 .pdf 路径" },
                "x": { "type": ["string", "integer"] },
                "y": { "type": ["string", "integer"] },
                "yCols": { "description":"waveform 使用 yCols 数组，linear_fit 使用 y", "minItems":1, "type": "array", "items": { "type": ["string", "integer"] } },
                "error": { "type": ["string", "integer"] },
                "freq": { "type": ["string", "integer"] },
                "gain": { "type": ["string", "integer"] },
                "phase": { "type": ["string", "integer"] },
                "cutoffHz": { "type": "number" },
                "col": { "type": ["string", "integer"] },
                "bins": { "type": "integer","minimum":0,"maximum":60 },
                "showNormal": { "type": "boolean" },
                "downsample": { "type": "integer" },
                "title": { "type": "string" },
                "saveSpec": { "type": "string", "description": "可选：将生成的 veriplot/v1 工程 JSON 保存到此路径，方便后续 update_plot 迭代修改" },
                "style": { "type": "string", "enum": ["paper", "report", "match", "nature", "ieee", "acs"] },
                "palette": { "type": "string", "enum": ["default", "okabe-ito", "tol-bright", "nature", "ieee", "grayscale"] },
                "exportPreset": { "type": "string", "enum": ["standard", "ieee-single", "ieee-double", "square"] },
                "width": { "type": "integer", "minimum": 320, "maximum": 4800 },
                "height": { "type": "integer", "minimum": 240, "maximum": 3600 },
                "widthMm": { "type": "number", "exclusiveMinimum": 0, "description": "印刷宽度 mm，按 dpi 自动缩放，与 scale 互斥" },
                "grayscale": { "type": "boolean", "description": "PNG 或 TIFF 单通道灰度输出" },
                "dpi": { "type": "integer", "minimum": 36, "maximum": 2400 },
                "scale": { "type": "number", "minimum": 0.5, "maximum": 4 },
                "includeReport": { "type": "boolean", "default": true }
            }
        }
    })
}

pub fn run_stdio_mcp() {
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        let trimmed = line.trim().strip_prefix('\u{feff}').unwrap_or(line.trim());
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                send_json(
                    &mut stdout,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": {
                            "code": -32700,
                            "message": format!("Parse error: {e}")
                        }
                    }),
                );
                continue;
            }
        };
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");

        // JSON-RPC notifications (无 id) 不回复
        let Some(id_val) = id else {
            continue;
        };

        let result_val = match method {
            "initialize" => json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "veriplot",
                    "version": "2.1.0"
                }
            }),
            "ping" => json!({}),
            "tools/list" => json!({
                "tools": [
                    {
                        "name":"check_renderer",
                        "description":"测试当前宿主中能否真实出图。若失败请停止重复渲染，按 suggestion 处理。",
                        "inputSchema":{"type":"object","properties":{},"additionalProperties":false}
                    },
                    {
                        "name": "get_schema",
                        "description": "获取完整 veriplot/v1 JSON Schema；可传 mode 或 feature 按需分段查询以节省上下文。",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "mode": { "type": "string", "enum": ["2d", "stats", "3d"] },
                                "feature": { "type": "string", "enum": ["fit", "annotations", "csv", "camera", "axes", "export", "style"] }
                            }
                        }
                    },
                    {
                        "name": "inspect_data",
                        "description": "纯 Rust 极速检查 CSV/TSV/XLSX/XLS/XLSB/ODS 数据文件：列名、类型、行数、缺失值、数值范围（含极值行号及坐标）、单调性、工作表列表及样本行。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["path"],
                            "properties": {
                                "path": { "type": "string", "description": "CSV/TSV/XLSX/XLS/XLSB/ODS 文件路径" },
                                "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
                                "offset":{"type":"integer","minimum":0,"description":"传回 nextOffset 获取下一页"},
                                "limit":{"type":"integer","minimum":1,"maximum":64,"default":16},
                                "columnFilter":{"type":"string","description":"按列名子串筛选"},
                                "sampleRows": { "type": "integer", "minimum": 1, "maximum": 20, "default": 5 }
                            }
                        }
                    },
                    {
                        "name": "validate_spec",
                        "description": "纯 Rust 结构化校验 veriplot/v1 指令（拦截拼写错误、空数据、长度不匹配与 CSV 缺列并给出修复建议）。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["spec"],
                            "properties": {
                                "spec": { "type": ["object", "string"] },
                                "strict": { "type": "boolean", "default": false, "description": "将 unknown field 等警告提升为错误" },
                                "baseDir": { "type": "string", "description": "可选：相对 CSV 路径解析目录" }
                            }
                        }
                    },
                    {
                        "name": "get_example",
                        "description": "按科研任务获取最小可用 veriplot/v1 示例 JSON（减少小模型字段幻觉）。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["task"],
                            "properties": {
                                "task": { "type": "string", "enum": ["iv_fit", "bode", "ftir", "waveform", "histogram", "bar", "surface3d"] }
                            }
                        }
                    },
                    quick_plot_schema(),
                    {
                        "name": "render_plot",
                        "description": "静默渲染单张高清科研图（PNG/TIFF/SVG/PDF），返回含双精度拟合参数、WLS 卡方、rawPoints/analysisPoints/renderedPoints 与 outputKind 的量化报告。默认 raw 数据拟合不受降采样影响。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["spec", "out"],
                            "properties": {
                                "spec": { "type": ["object", "string"], "description": "veriplot/v1 JSON 对象或文件路径" },
                                "out": { "type": "string", "description": "输出 .png、.tif、.tiff、.svg 或 .pdf 路径" },
                                "width": { "type": "integer", "minimum": 320, "maximum": 4800 },
                                "height": { "type": "integer", "minimum": 240, "maximum": 3600 },
                                "widthMm": { "type": "number", "exclusiveMinimum": 0, "description": "印刷宽度 mm，按 dpi 自动缩放，与 scale 互斥" },
                                "grayscale": { "type": "boolean", "description": "PNG 或 TIFF 单通道灰度输出" },
                                "dpi": { "type": "integer", "minimum": 36, "maximum": 2400 },
                                "scale": { "type": "number", "minimum": 0.5, "maximum": 4 },
                                "strict": { "type": "boolean", "default": false },
                                "includeReport": { "type": "boolean", "default": true }
                            }
                        }
                    },
                    {
                        "name": "update_plot",
                        "description": "对已有 JSON 工程执行 RFC 7396 局部合并更新并校验（null 删除键）；可选同步重渲染到 renderOut，或配合 open_in_gui 热重载。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["filePath", "patch"],
                            "properties": {
                                "filePath": { "type": "string", "description": "现有 JSON 工程路径" },
                                "patch": { "type": "object", "description": "局部更新对象（设 null 可删除字段）" },
                                "renderOut": { "type": "string", "description": "可选：更新后立即渲染到此 .png/.tif/.tiff/.svg/.pdf" },
                                "strict": { "type": "boolean", "default": false },
                                "width": { "type": "integer", "minimum": 320, "maximum": 4800 },
                                "height": { "type": "integer", "minimum": 240, "maximum": 3600 },
                                "widthMm": { "type": "number", "exclusiveMinimum": 0, "description": "印刷宽度 mm，按 dpi 自动缩放，与 scale 互斥" },
                                "grayscale": { "type": "boolean", "description": "PNG 或 TIFF 单通道灰度输出" },
                                "dpi": { "type": "integer", "minimum": 36, "maximum": 2400 },
                                "scale": { "type": "number", "minimum": 0.5, "maximum": 4 },
                                "includeReport": { "type": "boolean", "default": true }
                            }
                        }
                    },
                    {
                        "name": "batch_render_plots",
                        "description": "单进程批量高速渲染多张科研图表（仅初始化一次引擎，每张约 50ms）。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["items"],
                            "properties": {
                                "strict": { "type": "boolean", "default": false },
                                "items": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "required": ["spec", "out"],
                                        "properties": {
                                            "spec": { "type": ["object", "string"] },
                                            "out": { "type": "string" },
                                            "report": { "type": "string" },
                                            "width": { "type": "integer" },
                                            "height": { "type": "integer" },
                                            "widthMm": { "type": "number", "exclusiveMinimum": 0, "description": "印刷宽度 mm，按 dpi 自动缩放，与 scale 互斥" },
                                            "grayscale": { "type": "boolean", "description": "PNG 或 TIFF 单通道灰度输出" },
                                            "dpi": { "type": "integer", "minimum": 36, "maximum": 2400 },
                                            "scale": { "type": "number" }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    {
                        "name": "open_in_gui",
                        "description": "在桌面窗口打开 veriplot/v1 图表，便于用户手动微调 3D 视角/剔除异常值，并支持后续 update_plot 或覆写 filePath 热重载。",
                        "inputSchema": {
                            "type": "object",
                            "required": ["spec"],
                            "properties": {
                                "spec": { "type": ["object", "string"] },
                                "filePath": { "type": "string", "description": "可选：持久化 JSON 路径，便于后续热重载" }
                            }
                        }
                    }
                ]
            }),
            "tools/call" => {
                let params = req.get("params").unwrap_or(&Value::Null);
                let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let tool_args = params.get("arguments").unwrap_or(&Value::Null);
                handle_tool_call(tool_name, tool_args)
            }
            _ => {
                send_json(
                    &mut stdout,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id_val,
                        "error": { "code": -32601, "message": format!("Method not found: {}", method) }
                    }),
                );
                continue;
            }
        };

        send_json(
            &mut stdout,
            &json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": result_val
            }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_csv_paths_follow_callers_directory() {
        let mut spec = json!({"plot2d":{"series":[{"csv":"data/signal.csv"}]}});
        let dir = env::current_dir().unwrap();
        resolve_inline_paths(&mut spec, &dir);
        assert_eq!(
            Path::new(spec["plot2d"]["series"][0]["csv"].as_str().unwrap()),
            dir.join("data/signal.csv")
        );
    }

    #[test]
    fn batch_render_rejects_overwriting_input_csv() {
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("data.csv");
        fs::write(&csv_path, "x,y\n0,1\n1,2\n").unwrap();
        let spec_path = dir.path().join("spec.json");
        let spec = json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "plot2d": {
                "series": [{ "csv": "data.csv", "xCol": "x", "yCol": "y" }]
            }
        });
        fs::write(&spec_path, spec.to_string()).unwrap();
        let res = handle_tool_call(
            "batch_render_plots",
            &json!({
                "items": [{
                    "spec": spec_path.to_string_lossy(),
                    "out": csv_path.to_string_lossy()
                }]
            }),
        );
        assert_eq!(res["isError"], true, "expected overwrite rejection, got {res}");
    }
}
