use super::tools::beautify_col_label;
use crate::api::{find_csv_col, parse_csv_file_sheet};
use crate::validate::suggest_closest;
use serde_json::{json, Map, Value};
use std::path::Path;

fn validate_options(task: &str, args: &Value) -> Result<(), Value> {
    let fields: &[&str] = match task {
        "linear_fit" => &["x", "y", "error", "downsample"],
        "waveform" => &["x", "yCols", "downsample"],
        "histogram" => &["col", "bins", "showNormal"],
        "bode" => &["freq", "gain", "phase", "cutoffHz", "downsample"],
        _ => return Ok(()),
    };
    let common = [
        "file",
        "sheet",
        "out",
        "task",
        "style",
        "palette",
        "title",
        "saveSpec",
        "exportPreset",
        "width",
        "height",
        "dpi",
        "scale",
        "widthMm",
        "grayscale",
        "includeReport",
    ];
    let allowed = [common.as_slice(), fields].concat();
    for (key, v) in args.as_object().into_iter().flatten() {
        let k = key.as_str();
        if !allowed.contains(&k) {
            let mut e = json!({"ok":false,"code":"UNKNOWN_PARAMETER","path":k,"allowed":allowed,"suggestion":suggest_closest(k,&allowed),"message":format!("{task} 不支持参数 {k}")});
            if task == "waveform" && k == "y" {
                e["suggestion"] = json!("请将 y 替换为 yCols 数组");
                e["suggestedPatch"] = json!({"y":null,"yCols":[v]});
            }
            return Err(e);
        }
        let valid = match k {
            "bins" => v.as_u64().is_some_and(|n| n <= 60),
            "downsample" => v.is_u64(),
            "width" => v.as_u64().is_some_and(|n| (320..=4800).contains(&n)),
            "height" => v.as_u64().is_some_and(|n| (240..=3600).contains(&n)),
            "dpi" => v.as_u64().is_some_and(|n| (36..=2400).contains(&n)),
            "scale" => v.as_f64().is_some_and(|n| n.is_finite() && (0.5..=4.0).contains(&n)),
            "showNormal" | "grayscale" | "includeReport" => v.is_boolean(),
            "widthMm" | "cutoffHz" => v.as_f64().is_some_and(|n| n.is_finite() && n > 0.0),
            "yCols" => v
                .as_array()
                .is_some_and(|a| !a.is_empty() && a.iter().all(|x| x.is_string() || x.is_u64())),
            "x" | "y" | "error" | "freq" | "gain" | "phase" | "col" | "sheet" => v.is_string() || v.is_u64(),
            "style" => v.as_str().is_some_and(|s| matches!(s, "paper" | "report" | "match" | "nature" | "ieee" | "acs")),
            "palette" => v.as_str().is_some_and(|s| matches!(s, "default" | "okabe-ito" | "tol-bright" | "nature" | "ieee" | "grayscale")),
            "exportPreset" => v.as_str().is_some_and(|s| matches!(s, "standard" | "ieee-single" | "ieee-double" | "square")),
            _ => v.is_string(),
        };
        if !valid {
            return Err(
                json!({"ok":false,"code":"INVALID_ARGUMENT","path":k,"message":if k=="bins"{"bins 必须是 0 至 60 的整数"}else{"请检查参数类型或范围"}}),
            );
        }
    }
    Ok(())
}

fn is_x_like_col(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "time" | "t" | "x" | "freq" | "frequency" | "wavenumber" | "index" | "idx"
    ) || low.starts_with("time_")
        || low.starts_with("t_")
        || low.starts_with("x_")
        || low.starts_with("freq_")
        || low.starts_with("wavenumber_")
}

fn find_matching_cols(headers: &[String], patterns: &[&str]) -> Vec<usize> {
    headers
        .iter()
        .enumerate()
        .filter(|(_, h)| {
            let low = h.to_ascii_lowercase();
            patterns.iter().any(|p| low.contains(p))
        })
        .map(|(i, _)| i)
        .collect()
}

/// Keep an inferred time axis stable when the caller retries with just y.
fn linear_columns(
    headers: &[String],
    x: Option<usize>,
    y: Option<usize>,
    error: Option<usize>,
) -> Result<(usize, usize), Value> {
    let candidates: Vec<_> = (0..headers.len()).filter(|i| Some(*i) != error).collect();
    let unique = |ids: &[usize]| match ids {
        [i] => Some(*i),
        _ => None,
    };
    let remaining = |column| {
        candidates
            .iter()
            .copied()
            .filter(|i| Some(*i) != column)
            .collect::<Vec<_>>()
    };
    let possible = remaining(y);
    let inferred: Vec<_> = possible
        .iter()
        .copied()
        .filter(|i| is_x_like_col(&headers[*i]))
        .collect();
    let x = x
        .or_else(|| unique(&inferred))
        .or_else(|| unique(&possible))
        .or_else(|| match candidates.as_slice() {
            [i, _] if y.is_none() => Some(*i),
            _ => None,
        });
    let y = y.or_else(|| unique(&remaining(x)));
    if let (Some(x), Some(y)) = (x, y) {
        return Ok((x, y));
    }
    let missing = match (x, y) {
        (None, None) => "x 和 y",
        (None, _) => "x",
        _ => "y",
    };
    let names = |ids: Vec<usize>| ids.into_iter().map(|i| &headers[i]).collect::<Vec<_>>();
    Err(
        json!({"ok":false,"code":"AMBIGUOUS_COLUMN","availableColumns":headers,
        "x":x.map(|i|&headers[i]),"y":y.map(|i|&headers[i]),
        "xCandidates":names(possible),"yCandidates":names(remaining(x)),
        "suggestion":format!("请指定 {missing} 参数"),"message":"不能唯一确定数据列，请用列名或 0 起始索引指定"}),
    )
}

pub fn build_quick_plot_spec(args: &Value) -> Result<Value, Value> {
    let Some(task) = args.get("task").and_then(|v| v.as_str()) else {
        return Err(json!({
            "ok": false,
            "code": "MISSING_FIELD",
            "path": "task",
            "allowed": ["linear_fit", "bode", "histogram", "waveform"],
            "message": "缺少必填参数 task"
        }));
    };
    let Some(file_str) = args.get("file").and_then(|v| v.as_str()) else {
        return Err(json!({
            "ok": false,
            "code": "MISSING_FIELD",
            "path": "file",
            "message": "缺少必填参数 file（CSV 文件路径）"
        }));
    };
    validate_options(task, args)?;
    const ALLOWED_TASKS: &[&str] = &["linear_fit", "bode", "histogram", "waveform"];
    if !ALLOWED_TASKS.contains(&task) {
        let lower = task.trim().to_ascii_lowercase();
        let alias = match lower.as_str() {
            "linear" | "fit" | "iv" | "iv_fit" | "regression" | "ols" => Some("linear_fit"),
            "hist" | "distribution" | "dist" => Some("histogram"),
            "wave" | "scope" | "signal" | "line" => Some("waveform"),
            "freq" | "gain" | "phase" | "rc" | "bode_plot" => Some("bode"),
            _ => None,
        };
        let suggestion = suggest_closest(task, ALLOWED_TASKS)
            .or_else(|| alias.map(str::to_string))
            .unwrap_or_else(|| {
                "可选 task: linear_fit / bode / histogram / waveform；其余图种（如散点、饼图、柱状图、FTIR、3D）请改用 render_plot（可先调用 get_example）".into()
            });
        return Err(json!({
            "ok": false,
            "code": "UNKNOWN_TASK",
            "path": "task",
            "received": task,
            "allowed": ALLOWED_TASKS,
            "suggestion": suggestion,
            "message": format!("未知快捷任务 '{}'", task)
        }));
    }
    let raw_path = Path::new(file_str);
    let abs_path = if raw_path.is_absolute() {
        crate::api::normalize_path(raw_path)
    } else {
        crate::api::normalize_path(
            &std::env::current_dir()
                .unwrap_or_else(|_| Path::new(".").to_path_buf())
                .join(raw_path),
        )
    };
    let abs_str = abs_path.to_string_lossy().to_string();

    let sheet_arg = args.get("sheet");
    let parsed = parse_csv_file_sheet(&abs_path, sheet_arg).map_err(|e| {
        json!({
            "ok": false,
            "code": "CSV_ERROR",
            "path": "file",
            "message": e
        })
    })?;

    let style = args.get("style").and_then(|v| v.as_str()).unwrap_or("paper");
    let palette_opt = args.get("palette").and_then(|v| v.as_str());
    let export_preset = args
        .get("exportPreset")
        .and_then(|v| v.as_str())
        .unwrap_or("standard");
    let title_override = args.get("title").and_then(|v| v.as_str());

    let mut result: Value = (match task {
        "linear_fit" => {
            if parsed.columns.len() < 2 {
                return Err(json!({
                    "ok": false,
                    "code": "INSUFFICIENT_COLUMNS",
                    "availableColumns": parsed.headers,
                    "message": "linear_fit 至少需要 2 列数值"
                }));
            }
            let explicit_x = args.get("x").map(|sel| {
                find_csv_col(&parsed, Some(sel), 0).map_err(|e| {
                    json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "x", "availableColumns": parsed.headers, "message": e })
                })
            }).transpose()?;
            let explicit_y = args.get("y").map(|sel| {
                find_csv_col(&parsed, Some(sel), 1).map_err(|e| {
                    json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "y", "availableColumns": parsed.headers, "message": e })
                })
            }).transpose()?;
            let err_idx = if let Some(err_sel) = args.get("error") {
                Some(find_csv_col(&parsed, Some(err_sel), 2).map_err(|e| {
                    json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "error", "availableColumns": parsed.headers, "message": e })
                })?)
            } else {
                let cands: Vec<usize> = find_matching_cols(&parsed.headers, &["err", "sigma", "unc"])
                    .into_iter()
                    .filter(|&i| Some(i) != explicit_x && Some(i) != explicit_y)
                    .collect();
                if cands.len() == 1 {
                    Some(cands[0])
                } else {
                    None
                }
            };

            let (x_idx, y_idx) = linear_columns(&parsed.headers, explicit_x, explicit_y, err_idx)?;
            if x_idx == y_idx || err_idx.is_some_and(|e| e == x_idx || e == y_idx) {
                return Err(
                    json!({"ok":false,"code":"CONFLICTING_COLUMNS","path":"y","message":"请为 x、y、error 选择不同的列"}),
                );
            }
            let x_nice = beautify_col_label(&parsed.headers[x_idx]);
            let y_nice = beautify_col_label(&parsed.headers[y_idx]);
            let mut ser = Map::new();
            ser.insert("name".into(), Value::String(y_nice.clone()));
            ser.insert("csv".into(), Value::String(abs_str));
            if let Some(sh) = sheet_arg {
                ser.insert("sheet".into(), sh.clone());
            }
            ser.insert("xCol".into(), json!(x_idx));
            ser.insert("yCol".into(), json!(y_idx));
            if let Some(ei) = err_idx {
                ser.insert("errCol".into(), json!(ei));
            }
            ser.insert(
                "downsample".into(),
                args.get("downsample").cloned().unwrap_or(json!(0)),
            );
            ser.insert("fit".into(), Value::String("linear".into()));
            ser.insert("analysisSource".into(), Value::String("raw".into()));

            Ok(json!({
                "apiVersion": "veriplot/v1",
                "mode": "2d",
                "title": title_override.unwrap_or(""),
                "style": style,
                "exportPreset": export_preset,
                "plot2d": {
                    "xLabel": x_nice,
                    "yLabel": y_nice,
                    "showResiduals": true,
                    "legendPos": "top-left",
                    "series": [Value::Object(ser)]
                }
            }))
        }

        "bode" => {
            let pick_col = |arg_key: &str, patterns: &[&str], label: &str| -> Result<usize, Value> {
                if let Some(sel) = args.get(arg_key) {
                    return find_csv_col(&parsed, Some(sel), 0).map_err(|e| {
                        json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": arg_key, "availableColumns": parsed.headers, "message": e })
                    });
                }
                let matches = find_matching_cols(&parsed.headers, patterns);
                if matches.len() == 1 {
                    Ok(matches[0])
                } else {
                    Err(json!({
                        "ok": false,
                        "code": "AMBIGUOUS_COLUMN",
                        "path": arg_key,
                        "availableColumns": parsed.headers,
                        "candidates": matches.iter().map(|&i| parsed.headers[i].clone()).collect::<Vec<_>>(),
                        "message": format!("无法唯一自动识别 {} 列，请显式指定参数 '{}'", label, arg_key)
                    }))
                }
            };
            let fi = pick_col("freq", &["freq", "hz", "f_"], "频率")?;
            let gi = pick_col("gain", &["gain", "mag", "db"], "增益")?;
            let pi = pick_col("phase", &["phase", "deg", "angle"], "相位")?;
            if fi == gi || fi == pi || gi == pi {
                return Err(json!({
                    "ok": false,
                    "code": "CONFLICTING_COLUMNS",
                    "path": "bode",
                    "message": "bode 的 freq、gain、phase 必须指向三个不同的列"
                }));
            }

            let mut anns = Vec::new();
            if let Some(fc) = args.get("cutoffHz").and_then(|v| v.as_f64()) {
                anns.push(json!({
                    "type": "vline",
                    "x": fc,
                    "label": format!("$f_c$ = {} Hz", fc),
                    "color": "#d62728"
                }));
            }

            let f_nice = beautify_col_label(&parsed.headers[fi]);
            let g_nice = beautify_col_label(&parsed.headers[gi]);
            let p_nice = beautify_col_label(&parsed.headers[pi]);
            Ok(json!({
                "apiVersion": "veriplot/v1",
                "mode": "2d",
                "title": title_override.unwrap_or(""),
                "style": style,
                "exportPreset": export_preset,
                "plot2d": {
                    "xLabel": f_nice,
                    "yLabel": g_nice,
                    "y2Label": p_nice,
                    "coordMode": "log-x",
                    "legendPos": "bottom-left",
                    "annotations": anns,
                    "series": [
                        {
                            "name": g_nice,
                            "csv": abs_str,
                            "sheet": sheet_arg.cloned().unwrap_or(Value::Null),
                            "xCol": fi, "downsample":args.get("downsample").and_then(Value::as_u64).unwrap_or(0),
                            "yCol": gi,
                            "fit": "line",
                            "yAxis": "left"
                        },
                        {
                            "name": p_nice,
                            "csv": abs_str,
                            "sheet": sheet_arg.cloned().unwrap_or(Value::Null),
                            "xCol": fi, "downsample":args.get("downsample").and_then(Value::as_u64).unwrap_or(0),
                            "yCol": pi,
                            "fit": "line",
                            "yAxis": "right",
                            "lineStyle": "dashed"
                        }
                    ]
                }
            }))
        }

        "histogram" => {
            let col_idx = if let Some(sel) = args.get("col") {
                find_csv_col(&parsed, Some(sel), 0).map_err(|e| {
                    json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "col", "availableColumns": parsed.headers, "message": e })
                })?
            } else if parsed.columns.len() == 1 {
                0
            } else {
                return Err(json!({
                    "ok": false,
                    "code": "AMBIGUOUS_COLUMN",
                    "path": "col",
                    "availableColumns": parsed.headers,
                    "message": "CSV 含多列，请显式指定参数 'col'"
                }));
            };
            let bins = args.get("bins").and_then(|v| v.as_u64()).unwrap_or(0);
            let show_normal = args.get("showNormal").and_then(|v| v.as_bool()).unwrap_or(true);
            Ok(json!({
                "apiVersion": "veriplot/v1",
                "mode": "stats",
                "title": title_override.unwrap_or(""),
                "style": style,
                "exportPreset": export_preset,
                "stats": {
                    "kind": "histogram",
                    "csv": abs_str,
                    "sheet": sheet_arg.cloned().unwrap_or(Value::Null),
                    "col": col_idx,
                    "xLabel": beautify_col_label(&parsed.headers[col_idx]),
                    "yLabel": "Count",
                    "bins": bins,
                    "showNormal": show_normal
                }
            }))
        }

        "waveform" => {
            let row_count = parsed.columns.first().map(|c| c.len()).unwrap_or(0);
            let default_ds = if row_count > 1000 { 800 } else { 0 };
            let ds = args
                .get("downsample")
                .and_then(|v| v.as_u64())
                .unwrap_or(default_ds);
            let has_custom_cols = args.get("x").is_some() || args.get("yCols").is_some();
            if !has_custom_cols {
                Ok(json!({
                    "apiVersion": "veriplot/v1",
                    "mode": "2d",
                    "title": title_override.unwrap_or(""),
                    "style": style,
                    "exportPreset": export_preset,
                    "plot2d": {
                        "csv": abs_str,
                        "sheet": sheet_arg.cloned().unwrap_or(Value::Null),
                        "downsample": ds,
                        "xLabel": beautify_col_label(parsed.headers.first().map(|s| s.as_str()).unwrap_or("X")),
                        "yLabel": "Amplitude"
                    }
                }))
            } else {
                let x_idx = find_csv_col(&parsed, args.get("x"), 0).map_err(|e| {
                    json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "x", "availableColumns": parsed.headers, "message": e })
                })?;
                let y_indices: Vec<usize> = if let Some(y_arr) = args.get("yCols").and_then(|v| v.as_array())
                {
                    let mut out = Vec::new();
                    for y_sel in y_arr {
                        out.push(find_csv_col(&parsed, Some(y_sel), 1).map_err(|e| {
                            json!({ "ok": false, "code": "CSV_COLUMN_NOT_FOUND", "path": "yCols", "availableColumns": parsed.headers, "message": e })
                        })?);
                    }
                    out
                } else {
                    (0..parsed.columns.len())
                        .filter(|&i| {
                            i != x_idx
                                && parsed.columns[i]
                                    .iter()
                                    .zip(&parsed.columns[x_idx])
                                    .any(|(x, y)| x.is_finite() && y.is_finite())
                        })
                        .collect()
                };
                if y_indices.is_empty() || y_indices.contains(&x_idx) {
                    return Err(
                        json!({"ok":false,"code":"INVALID_COLUMNS","path":"yCols","message":"请选择与 X 不同且有数值的 Y 列"}),
                    );
                }
                let series: Vec<Value> = y_indices
                    .into_iter()
                    .map(|yi| {
                        json!({
                            "name": parsed.headers[yi],
                            "csv": abs_str,
                            "sheet": sheet_arg.cloned().unwrap_or(Value::Null),
                            "xCol": x_idx,
                            "yCol": yi,
                            "fit": "line",
                            "downsample": ds,
                            "markerSize": 0
                        })
                    })
                    .collect();
                Ok(json!({
                    "apiVersion": "veriplot/v1",
                    "mode": "2d",
                    "title": title_override.unwrap_or(""),
                    "style": style,
                    "exportPreset": export_preset,
                    "plot2d": {
                        "xLabel": parsed.headers[x_idx],
                        "yLabel": "Amplitude",
                        "series": series
                    }
                }))
            }
        }

        _ => unreachable!("task already validated against ALLOWED_TASKS"),
    } as Result<Value, Value>)?;
    if let Some(p) = palette_opt {
        result["palette"] = Value::String(p.to_string());
    }
    // Strip null `sheet` placeholders so strict validation never sees extraneous null
    if let Some(s) = result.pointer_mut("/plot2d").and_then(Value::as_object_mut) {
        if s.get("sheet").is_some_and(Value::is_null) {
            s.remove("sheet");
        }
        if let Some(arr) = s.get_mut("series").and_then(Value::as_array_mut) {
            for item in arr {
                if let Some(o) = item.as_object_mut() {
                    if o.get("sheet").is_some_and(Value::is_null) {
                        o.remove("sheet");
                    }
                }
            }
        }
    }
    if let Some(st) = result.pointer_mut("/stats").and_then(Value::as_object_mut) {
        if st.get("sheet").is_some_and(Value::is_null) {
            st.remove("sheet");
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retry_preserves_time_axis() {
        let headers = ["A", "time", "B"].map(String::from);
        assert!(linear_columns(&headers, None, None, None).is_err());
        assert_eq!(linear_columns(&headers, None, Some(2), None).unwrap(), (1, 2));
    }
    #[test]
    fn task_specific_fields() {
        assert!(validate_options("histogram", &json!({"bins":-1})).is_err());
        assert!(validate_options("waveform", &json!({"y":"B"})).is_err());
        assert!(validate_options("waveform", &json!({"yCols":["B"]})).is_ok());
        assert!(validate_options("linear_fit", &json!({"width_mm":89})).is_err());
        assert!(validate_options("linear_fit", &json!({"exportPreset":"bogus"})).is_err());
        assert!(validate_options("linear_fit", &json!({"exportPreset":"ieee-single"})).is_ok());
        assert!(validate_options("linear_fit", &json!({"width":100})).is_err());
        assert!(validate_options("linear_fit", &json!({"dpi":10})).is_err());
        assert!(validate_options("linear_fit", &json!({"scale":10.0})).is_err());
    }
    #[test]
    fn bode_rejects_duplicate_columns() {
        let dir = tempfile::tempdir().unwrap();
        let csv_p = dir.path().join("b.csv");
        std::fs::write(&csv_p, "freq,gain,phase\n100,0,0\n1000,-3,-45\n").unwrap();
        let err = build_quick_plot_spec(&json!({
            "task": "bode",
            "file": csv_p.to_string_lossy(),
            "freq": 0, "gain": 0, "phase": 0
        }))
        .unwrap_err();
        assert_eq!(err["code"], "CONFLICTING_COLUMNS");
    }
    #[test]
    fn unknown_task_always_returns_actionable_suggestion() {
        let e1 = build_quick_plot_spec(&json!({"task":"linear","file":"a.csv","out":"a.png"})).unwrap_err();
        assert_eq!(e1["code"], "UNKNOWN_TASK");
        assert_eq!(e1["suggestion"], "linear_fit");

        let e2 = build_quick_plot_spec(&json!({"task":"pie","file":"a.csv","out":"a.png"})).unwrap_err();
        assert_eq!(e2["code"], "UNKNOWN_TASK");
        assert!(e2["suggestion"].as_str().is_some_and(|s| s.contains("render_plot")));
    }
}
