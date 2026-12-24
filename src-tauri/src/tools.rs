//! 面向小模型的纯 Rust 辅助工具：inspect_data / get_example / JSON Merge Patch

use crate::api::CellValue;
use crate::validate::suggest_closest;
use serde_json::{json, Map, Value};
use std::path::Path;

#[allow(dead_code)]
pub fn inspect_csv_data(path: &Path, sample_rows: usize) -> Value {
    inspect_page(path, sample_rows, 0, usize::MAX, "")
}

#[allow(dead_code)]
pub fn inspect_page(path: &Path, sample_rows: usize, offset: usize, limit: usize, query: &str) -> Value {
    inspect_page_sheet(path, sample_rows, offset, limit, query, None)
}

pub fn inspect_page_sheet(
    path: &Path,
    sample_rows: usize,
    offset: usize,
    limit: usize,
    query: &str,
    sheet: Option<&Value>,
) -> Value {
    let max_samples = sample_rows.clamp(1, 20);
    let table = match crate::table::read_path(path, max_samples, sheet) {
        Ok(table) => table,
        Err(message) => return json!({ "ok": false, "code": "CSV_PARSE_ERROR", "message": message }),
    };
    let parsed = &table.parsed;
    let headers = &parsed.headers;
    let col_count = headers.len();
    let row_count = parsed.source_rows;
    let has_header = table.has_header;
    let delimiter = table.delimiter;
    let skipped_comments = table.skipped;
    let query = query.to_lowercase();
    let matching: Vec<_> = (0..col_count)
        .filter(|i| query.is_empty() || headers[*i].to_lowercase().contains(&query))
        .collect();
    let indices: Vec<_> = matching.iter().copied().skip(offset).take(limit).collect();
    let end = offset.saturating_add(indices.len());
    let next = (end < matching.len()).then_some(end);
    let mut seen = std::collections::HashSet::new();
    let duplicate = headers
        .iter()
        .any(|h| !seen.insert(h.trim().to_ascii_lowercase()));
    let mut valid_counts = vec![0usize; col_count];
    let mut missing_counts = vec![0usize; col_count];
    let mut string_counts = vec![0usize; col_count];
    let mut mins = vec![f64::INFINITY; col_count];
    let mut maxs = vec![f64::NEG_INFINITY; col_count];
    let mut min_rows: Vec<Option<usize>> = vec![None; col_count];
    let mut max_rows: Vec<Option<usize>> = vec![None; col_count];
    let mut sums = vec![0.0f64; col_count];
    let mut prev_vals: Vec<Option<f64>> = vec![None; col_count];
    let mut has_inc = vec![false; col_count];
    let mut has_dec = vec![false; col_count];
    let mut sample_objs = Vec::with_capacity(max_samples.min(row_count));

    for r_idx in 0..row_count {
        let mut row_map = Map::new();
        for &c in &indices {
            if parsed.cell_states[c][r_idx] == CellValue::Missing {
                missing_counts[c] += 1;
                if r_idx < max_samples {
                    row_map.insert(headers[c].clone(), Value::Null);
                }
                continue;
            }
            let num = parsed.columns[c][r_idx];
            if num.is_finite() {
                valid_counts[c] += 1;
                if num < mins[c] {
                    mins[c] = num;
                    min_rows[c] = Some(r_idx);
                }
                if num > maxs[c] {
                    maxs[c] = num;
                    max_rows[c] = Some(r_idx);
                }
                sums[c] += num;
                if let Some(prev) = prev_vals[c] {
                    if num > prev {
                        has_inc[c] = true;
                    } else if num < prev {
                        has_dec[c] = true;
                    }
                }
                prev_vals[c] = Some(num);
                if r_idx < max_samples {
                    row_map.insert(headers[c].clone(), Value::from(num));
                }
                continue;
            }
            string_counts[c] += 1;
            if r_idx < max_samples {
                row_map.insert(
                    headers[c].clone(),
                    Value::String(table.samples[r_idx].get(c).unwrap_or("").to_string()),
                );
            }
        }
        if r_idx < max_samples {
            if duplicate {
                sample_objs.push(Value::Array(
                    indices
                        .iter()
                        .map(|i| Value::from(table.samples[r_idx].get(*i)))
                        .collect(),
                ));
            } else {
                sample_objs.push(Value::Object(row_map));
            }
        }
    }

    let columns: Vec<Value> = indices
        .iter()
        .copied()
        .map(|c| {
            let col_type = if valid_counts[c] > 0 && string_counts[c] == 0 {
                "number"
            } else if string_counts[c] > 0 && valid_counts[c] == 0 {
                "string"
            } else {
                "mixed"
            };
            let monotonic = if valid_counts[c] < 2 {
                "unknown"
            } else if has_inc[c] && !has_dec[c] {
                "increasing"
            } else if has_dec[c] && !has_inc[c] {
                "decreasing"
            } else {
                "non-monotonic"
            };
            let mean = if valid_counts[c] > 0 {
                json!(sums[c] / valid_counts[c] as f64)
            } else {
                Value::Null
            };
            let min_at_x = if col_count > 0 && c != 0 {
                min_rows[c]
                    .map(|r| parsed.columns[0][r])
                    .filter(|v| v.is_finite())
                    .map(Value::from)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            let max_at_x = if col_count > 0 && c != 0 {
                max_rows[c]
                    .map(|r| parsed.columns[0][r])
                    .filter(|v| v.is_finite())
                    .map(Value::from)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            json!({
                "index": c,
                "name": headers[c],
                "type": col_type,
                "validCount": valid_counts[c],
                "missingCount": missing_counts[c],
                "invalidCount": string_counts[c],
                "min": if mins[c].is_finite() { json!(mins[c]) } else { Value::Null },
                "minRow": min_rows[c],
                "minAtX": min_at_x,
                "max": if maxs[c].is_finite() { json!(maxs[c]) } else { Value::Null },
                "maxRow": max_rows[c],
                "maxAtX": max_at_x,
                "mean": mean,
                "monotonic": monotonic
            })
        })
        .collect();

    let mut out = json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "delimiter": delimiter,
        "hasHeader": has_header,
        "skippedCommentLines": skipped_comments,
        "rowCount": row_count,
        "columnCount": col_count,
        "matchingColumns":matching.len(),"nextOffset":next,"duplicateHeaders":duplicate,
        "sampleFormat": if duplicate {"array in columns order"} else {"object"},
        "columns": columns,
        "sampleRows": sample_objs
    });
    if let Some(ref sn) = table.sheet_name {
        out["sheet"] = json!(sn);
        out["sheets"] = json!(table.sheet_names);
    }
    out
}

pub fn get_example_spec(task: &str) -> Result<Value, Value> {
    const ALLOWED: &[&str] = &[
        "iv_fit",
        "bode",
        "ftir",
        "waveform",
        "histogram",
        "bar",
        "surface3d",
    ];
    let key = task.trim().to_ascii_lowercase();
    let spec = match key.as_str() {
        "iv_fit" | "linear_fit" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "title": "Resistor $I$–$V$ Characteristic",
            "style": "paper",
            "plot2d": {
                "xLabel": "Current $I$ (mA)",
                "yLabel": "Voltage $U$ (V)",
                "showResiduals": true,
                "legendPos": "top-left",
                "series": [
                    {
                        "name": "Measured",
                        "csv": "data/iv_sensor.csv",
                        "xCol": "I_mA",
                        "yCol": "U_V",
                        "errCol": "err_V",
                        "fit": "linear"
                    }
                ]
            }
        }),
        "bode" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "title": "RC Low-Pass Filter Bode Plot",
            "style": "paper",
            "exportPreset": "ieee-single",
            "plot2d": {
                "xLabel": "Frequency $f$ (Hz)",
                "yLabel": "Gain (dB)",
                "y2Label": "Phase (deg)",
                "coordMode": "log-x",
                "legendPos": "bottom-left",
                "annotations": [
                    { "type": "vline", "x": 10000, "label": "$f_c = 10$ kHz", "color": "#d62728" }
                ],
                "series": [
                    { "name": "Gain (dB)", "csv": "data/rc_bode.csv", "xCol": "freq_Hz", "yCol": "gain_dB", "fit": "line", "yAxis": "left" },
                    { "name": "Phase (deg)", "csv": "data/rc_bode.csv", "xCol": "freq_Hz", "yCol": "phase_deg", "fit": "line", "yAxis": "right", "lineStyle": "dashed" }
                ]
            }
        }),
        "ftir" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "title": "FTIR Transmittance Spectrum",
            "style": "paper",
            "plot2d": {
                "xLabel": "Wavenumber $\\tilde{\\nu}$ ($\\mathrm{cm}^{-1}$)",
                "yLabel": "Transmittance $T$ (%)",
                "invertX": true,
                "annotations": [
                    { "type": "vline", "x": 3420, "label": "-OH", "color": "#7f7f7f" },
                    { "type": "vline", "x": 1720, "label": "C=O", "color": "#d62728" },
                    { "type": "vline", "x": 1610, "label": "C=C", "color": "#2ca02c" }
                ],
                "series": [
                    { "name": "Pristine", "csv": "data/chem_ftir.csv", "xCol": "wavenumber_cm1", "yCol": "pristine_T", "fit": "line", "markerSize": 0 },
                    { "name": "Modified", "csv": "data/chem_ftir.csv", "xCol": "wavenumber_cm1", "yCol": "modified_T", "fit": "line", "markerSize": 0 }
                ]
            }
        }),
        "waveform" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "2d",
            "title": "Damped RLC Oscilloscope Capture",
            "style": "paper",
            "plot2d": {
                "csv": "data/oscilloscope_5000.csv",
                "downsample": 600,
                "xLabel": "Time $t$ ($\\mu$s)",
                "yLabel": "Voltage (V)"
            }
        }),
        "histogram" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "title": "MOSFET $V_{th}$ Distribution",
            "style": "paper",
            "stats": {
                "kind": "histogram",
                "csv": "data/mc_yield.csv",
                "col": 0,
                "xLabel": "$V_{th}$ (mV)",
                "yLabel": "Count",
                "showNormal": true
            }
        }),
        "bar" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "stats",
            "title": "Grouped Bar Comparison",
            "style": "paper",
            "stats": {
                "kind": "bar",
                "xLabel": "Method",
                "yLabel": "Throughput (fps)",
                "categories": ["Baseline", "Opt-A", "Opt-B"],
                "series": [
                    { "name": "Batch 1", "values": [12.4, 18.2, 24.7], "err": [0.8, 0.9, 1.1] },
                    { "name": "Batch 8", "values": [38.5, 51.0, 68.3], "err": [1.5, 2.0, 2.4] }
                ],
                "showValues": true
            }
        }),
        "surface3d" => json!({
            "apiVersion": "veriplot/v1",
            "mode": "3d",
            "title": "Electric Dipole Potential",
            "style": "paper",
            "field3d": {
                "kind": "surface",
                "xLabel": "$x$ (cm)",
                "yLabel": "$y$ (cm)",
                "zLabel": "$\\varphi$ (V)",
                "expr": "1/sqrt((x-1.5)^2 + y^2 + 0.35) - 1/sqrt((x+1.5)^2 + y^2 + 0.35)",
                "xRange": [-4, 4],
                "yRange": [-4, 4],
                "gridN": 120,
                "colormap": "coolwarm",
                "showFloorContours": true,
                "camera": { "azimuth": -38, "elevation": 28, "zoom": 1.0 }
            }
        }),
        _ => {
            let sug = suggest_closest(&key, ALLOWED);
            return Err(json!({
                "ok": false,
                "code": "UNKNOWN_TASK",
                "received": task,
                "allowed": ALLOWED,
                "suggestion": sug,
                "message": format!("未知示例任务 '{}'", task)
            }));
        }
    };
    Ok(spec)
}

pub fn beautify_col_label(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return trimmed.to_string();
    }
    let Some((name_part, unit_part)) = trimmed.rsplit_once('_') else {
        return match trimmed {
            "time" | "Time" => "Time".into(),
            "freq" | "frequency" => "Frequency".into(),
            "gain" => "Gain".into(),
            "phase" => "Phase".into(),
            "wavenumber" => "Wavenumber".into(),
            _ => trimmed.to_string(),
        };
    };
    let unit = match unit_part {
        "mA" => "mA",
        "uA" => "$\\mu$A",
        "A" => "A",
        "mV" => "mV",
        "V" => "V",
        "kV" => "kV",
        "Hz" => "Hz",
        "kHz" => "kHz",
        "MHz" => "MHz",
        "GHz" => "GHz",
        "dB" => "dB",
        "dBm" => "dBm",
        "deg" => "°",
        "rad" => "rad",
        "ns" => "ns",
        "us" => "$\\mu$s",
        "ms" => "ms",
        "s" => "s",
        "nm" => "nm",
        "um" => "$\\mu$m",
        "mm" => "mm",
        "cm" => "cm",
        "m" => "m",
        "cm1" => "cm⁻¹",
        "K" => "K",
        "C" => "°C",
        "Pa" => "Pa",
        "kPa" => "kPa",
        "MPa" => "MPa",
        "W" => "W",
        "mW" => "mW",
        "ohm" => "Ω",
        _ => return trimmed.to_string(),
    };
    let nice_name = match name_part {
        "I" | "U" | "V" | "R" | "P" | "T" | "f" | "x" | "y" | "z" => format!("${}$", name_part),
        "t" | "time" | "Time" => "Time".into(),
        "freq" | "frequency" | "Freq" => "Frequency".into(),
        "gain" | "Gain" => "Gain".into(),
        "phase" | "Phase" => "Phase".into(),
        "wavenumber" | "Wavenumber" => "Wavenumber".into(),
        "temp" | "Temp" | "temperature" => "Temperature".into(),
        "Vth" => "$V_{th}$".into(),
        "Ids" => "$I_{ds}$".into(),
        "Vgs" => "$V_{gs}$".into(),
        "Vds" => "$V_{ds}$".into(),
        _ => name_part.to_string(),
    };
    format!("{} ({})", nice_name, unit)
}

/// RFC 7396 JSON Merge Patch（null 删除键，对象递归合并）
pub fn apply_json_merge_patch(target: &mut Value, patch: &Value) {
    if let Value::Object(patch_map) = patch {
        if !target.is_object() {
            *target = Value::Object(Map::new());
        }
        let target_map = target.as_object_mut().unwrap();
        for (k, v) in patch_map {
            if v.is_null() {
                target_map.remove(k);
            } else {
                let entry = target_map.entry(k.clone()).or_insert(Value::Null);
                apply_json_merge_patch(entry, v);
            }
        }
    } else {
        *target = patch.clone();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn inspect_reports_extremum_rows_and_x_coords() {
        let mut tmp = tempfile::NamedTempFile::new().unwrap();
        writeln!(tmp, "time_us,CH1_V,CH2_V").unwrap();
        writeln!(tmp, "100,0.0,0.1").unwrap();
        writeln!(tmp, "615320,0.2,4.9").unwrap();
        writeln!(tmp, "615350,-1.5,0.0").unwrap();
        let info = inspect_page(tmp.path(), 5, 0, usize::MAX, "");
        assert_eq!(info["ok"], true);
        let ch2 = &info["columns"][2];
        assert_eq!(ch2["maxRow"], 1);
        assert_eq!(ch2["maxAtX"], 615320.0);
        assert_eq!(ch2["minRow"], 2);
        assert_eq!(ch2["minAtX"], 615350.0);
        let ch1 = &info["columns"][1];
        assert_eq!(ch1["minRow"], 2);
        assert_eq!(ch1["minAtX"], 615350.0);
    }
}
