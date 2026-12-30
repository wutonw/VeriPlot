//! 结构化 veriplot/v1 参数校验器（零静默失败 + Levenshtein 拼写纠错建议）

use crate::api::{find_csv_col, resolve_rel_path, CsvCache};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    pub severity: String,
    pub code: String,
    pub path: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationReport {
    pub ok: bool,
    pub errors: Vec<ValidationIssue>,
    pub warnings: Vec<ValidationIssue>,
}

fn levenshtein(a: &str, b: &str) -> usize {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let m = ac.len();
    let n = bc.len();
    if m == 0 {
        return n;
    }
    if n == 0 {
        return m;
    }
    let mut dp = vec![vec![0usize; n + 1]; m + 1];
    for i in 0..=m {
        dp[i][0] = i;
    }
    for j in 0..=n {
        dp[0][j] = j;
    }
    for i in 1..=m {
        for j in 1..=n {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            let mut val = (dp[i - 1][j] + 1)
                .min(dp[i][j - 1] + 1)
                .min(dp[i - 1][j - 1] + cost);
            // Damerau-Levenshtein: 相邻字符交换仅计 1 次编辑（如 linera -> linear）
            if i > 1 && j > 1 && ac[i - 1] == bc[j - 2] && ac[i - 2] == bc[j - 1] {
                val = val.min(dp[i - 2][j - 2] + 1);
            }
            dp[i][j] = val;
        }
    }
    dp[m][n]
}

pub fn suggest_closest(input: &str, allowed: &[&str]) -> Option<String> {
    let needle = input.trim().to_ascii_lowercase();
    if needle.is_empty() || needle.len() > 512 || allowed.is_empty() {
        return None;
    }
    let mut best: Option<(&str, usize)> = None;
    for &cand in allowed {
        if cand.len() > 512 || needle.chars().count().abs_diff(cand.chars().count()) > 4 {
            continue;
        }
        let dist = levenshtein(&needle, &cand.to_ascii_lowercase());
        if best.map(|(_, bd)| dist < bd).unwrap_or(true) {
            best = Some((cand, dist));
        }
    }
    let (word, dist) = best?;
    let max_dist = (word.len().max(needle.len()) / 2).max(2).min(4);
    if dist <= max_dist {
        Some(word.to_string())
    } else {
        None
    }
}

fn push_error(
    errors: &mut Vec<ValidationIssue>,
    code: &str,
    path: impl Into<String>,
    message: impl Into<String>,
    received: Option<Value>,
    allowed: Option<&[&str]>,
    suggestion: Option<String>,
) {
    errors.push(ValidationIssue {
        severity: "error".into(),
        code: code.into(),
        path: path.into(),
        message: message.into(),
        received,
        allowed: allowed.map(|s| s.iter().map(|x| x.to_string()).collect()),
        suggestion,
    });
}

fn push_warning(
    warnings: &mut Vec<ValidationIssue>,
    code: &str,
    path: impl Into<String>,
    message: impl Into<String>,
    received: Option<Value>,
    suggestion: Option<String>,
) {
    warnings.push(ValidationIssue {
        severity: "warning".into(),
        code: code.into(),
        path: path.into(),
        message: message.into(),
        received,
        allowed: None,
        suggestion,
    });
}

fn check_color(val: Option<&Value>, path: &str, errors: &mut Vec<ValidationIssue>) {
    let Some(v) = val else { return };
    if v.is_null() {
        return;
    }
    let Some(s) = v.as_str() else {
        push_error(
            errors,
            "INVALID_TYPE",
            path,
            "颜色值必须是字符串",
            Some(v.clone()),
            None,
            None,
        );
        return;
    };
    if !crate::native::latex::is_valid_css_color(s) {
        push_error(
            errors,
            "INVALID_COLOR",
            path,
            format!("无效的颜色值 '{s}'（仅允许 hex、rgb()/hsl() 或标准英文颜色名）"),
            Some(v.clone()),
            None,
            Some("#1f77b4".into()),
        );
    }
}

fn check_enum(val: Option<&Value>, path: &str, allowed: &[&str], errors: &mut Vec<ValidationIssue>) {
    let Some(v) = val else { return };
    let Some(s) = v.as_str() else {
        push_error(
            errors,
            "INVALID_TYPE",
            path,
            format!("{} 必须是字符串枚举值", path),
            Some(v.clone()),
            Some(allowed),
            None,
        );
        return;
    };
    if !allowed.contains(&s) {
        let sug = suggest_closest(s, allowed);
        let msg = match &sug {
            Some(c) => format!("无效取值 '{}'，你是否想写 '{}'？", s, c),
            None => format!("无效取值 '{}'", s),
        };
        push_error(
            errors,
            "INVALID_ENUM",
            path,
            msg,
            Some(Value::String(s.to_string())),
            Some(allowed),
            sug,
        );
    }
}

fn check_range(val: Option<&Value>, path: &str, min: f64, max: f64, errors: &mut Vec<ValidationIssue>) {
    let Some(v) = val else { return };
    let Some(num) = v.as_f64() else {
        push_error(
            errors,
            "INVALID_TYPE",
            path,
            format!("{} 必须是数字", path),
            Some(v.clone()),
            None,
            None,
        );
        return;
    };
    if !num.is_finite() || num < min || num > max {
        push_error(
            errors,
            "OUT_OF_RANGE",
            path,
            format!("{} 必须在 {} ~ {} 之间", path, min, max),
            Some(v.clone()),
            None,
            None,
        );
    }
}

fn check_unknown_keys(
    obj: &serde_json::Map<String, Value>,
    prefix: &str,
    allowed: &[&str],
    warnings: &mut Vec<ValidationIssue>,
) {
    for k in obj.keys() {
        if k.starts_with('_') {
            continue;
        }
        if !allowed.contains(&k.as_str()) {
            let sug = suggest_closest(k, allowed);
            let path = if prefix.is_empty() {
                k.clone()
            } else {
                format!("{}.{}", prefix, k)
            };
            let msg = match &sug {
                Some(c) => format!("未知字段 '{}'，你是否想写 '{}'？", k, c),
                None => format!("未知字段 '{}'（将被忽略）", k),
            };
            push_warning(
                warnings,
                "UNKNOWN_FIELD",
                path,
                msg,
                Some(Value::String(k.clone())),
                sug,
            );
        }
    }
}

fn is_non_empty_str(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

fn val_len_if_array(v: Option<&Value>) -> Option<usize> {
    v.and_then(|x| x.as_array()).map(|a| a.len())
}

fn check_count(value: Option<&Value>, path: &str, errors: &mut Vec<ValidationIssue>) {
    if let Some(v) = value.filter(|v| v.as_u64().is_none()) {
        push_error(
            errors,
            "INVALID_TYPE",
            path,
            "必须为非负整数",
            Some(v.clone()),
            None,
            None,
        );
    }
}

fn check_errors(value: Option<&Value>, points: Option<usize>, path: &str, errors: &mut Vec<ValidationIssue>) {
    let Some(value) = value else { return };
    let invalid = |v: &Value| !v.as_f64().is_some_and(|e| e.is_finite() && e >= 0.0);
    let bad = match value {
        Value::Array(a) => {
            if let Some(len) = points {
                if a.len() != len {
                    push_error(
                        errors,
                        "LENGTH_MISMATCH",
                        path,
                        format!("误差数组需与数据点一一对应：{} 个误差，{len} 个点", a.len()),
                        None,
                        None,
                        Some("统一误差可用标量 errY".into()),
                    );
                    return;
                }
            }
            a.iter().position(invalid).map(|i| format!("{path}[{i}]"))
        }
        Value::String(text) => {
            if text.trim().is_empty() {
                None
            } else {
                match crate::math::parse_series_with_constants(text) {
                    Err(e) => {
                        push_error(
                            errors,
                            "INVALID_ERROR_BAR",
                            path,
                            format!("误差解析失败: {e}"),
                            Some(value.clone()),
                            None,
                            None,
                        );
                        return;
                    }
                    Ok(vals) => {
                        if let Some(len) = points {
                            if !vals.is_empty() && vals.len() != 1 && vals.len() != len {
                                push_error(
                                    errors,
                                    "LENGTH_MISMATCH",
                                    path,
                                    format!("误差数组需与数据点一一对应：{} 个误差，{len} 个点", vals.len()),
                                    None,
                                    None,
                                    Some("统一误差可用标量 errY".into()),
                                );
                                return;
                            }
                        }
                        vals.iter()
                            .position(|&x| !x.is_finite() || x < 0.0)
                            .map(|_| path.to_owned())
                    }
                }
            }
        }
        v => invalid(v).then(|| path.to_owned()),
    };
    if let Some(key) = bad {
        push_error(
            errors,
            "INVALID_ERROR_BAR",
            key,
            "误差必须为非负有限数",
            None,
            None,
            None,
        );
    }
}

fn check_series_math_sanity(
    xs: &[f64],
    ys: &[f64],
    fit: Option<&str>,
    degree: Option<f64>,
    coord_mode: Option<&str>,
    path: &str,
    warnings: &mut Vec<ValidationIssue>,
) {
    let mut has_non_pos_x = false;
    let mut has_non_pos_y = false;
    let mut distinct_x: Vec<f64> = Vec::new();
    for (&x, &y) in xs.iter().zip(ys.iter()) {
        if x.is_finite() && y.is_finite() {
            // At most degree + 1 (9) distinct values are relevant. Relative
            // tolerances on absolute timestamps incorrectly merge adjacent samples.
            if distinct_x.len() < 9 && !distinct_x.contains(&x) {
                distinct_x.push(x);
            }
            if x <= 0.0 {
                has_non_pos_x = true;
            }
            if y <= 0.0 {
                has_non_pos_y = true;
            }
        }
    }
    let ux = distinct_x.len();
    match fit.unwrap_or("line") {
        "linear" | "exp" | "log" | "power" if ux < 2 => {
            push_warning(
                warnings,
                "INSUFFICIENT_FIT_POINTS",
                format!("{}.fit", path),
                format!("拟合至少需要 2 个不同的 X 值（当前仅 {} 个）", ux),
                fit.map(Value::from),
                Some("请提供至少 2 个不同 X 坐标的数据点".into()),
            );
        }
        "poly" => {
            let deg = degree.map(|d| d.round().clamp(1.0, 8.0) as usize).unwrap_or(2);
            if ux < deg + 1 {
                push_warning(
                    warnings,
                    "INSUFFICIENT_FIT_POINTS",
                    format!("{}.fit", path),
                    format!(
                        "{} 次多项式拟合至少需要 {} 个不同的 X 值（当前仅 {} 个）",
                        deg,
                        deg + 1,
                        ux
                    ),
                    Some(Value::String("poly".into())),
                    Some(format!(
                        "请增加数据点或降低 degree 至 <= {}",
                        ux.saturating_sub(1).max(1)
                    )),
                );
            }
        }
        "spline" if ux < 4 => {
            push_warning(
                warnings,
                "INSUFFICIENT_FIT_POINTS",
                format!("{}.fit", path),
                format!("样条插值至少需要 4 个不同的 X 值（当前仅 {} 个）", ux),
                Some(Value::String("spline".into())),
                None,
            );
        }
        "exp" if has_non_pos_y => {
            push_warning(
                warnings,
                "INVALID_FIT_DOMAIN",
                format!("{}.fit", path),
                "指数拟合要求所有 Y > 0",
                Some(Value::String("exp".into())),
                None,
            );
        }
        "log" if has_non_pos_x => {
            push_warning(
                warnings,
                "INVALID_FIT_DOMAIN",
                format!("{}.fit", path),
                "对数拟合要求所有 X > 0",
                Some(Value::String("log".into())),
                None,
            );
        }
        "power" if has_non_pos_x || has_non_pos_y => {
            push_warning(
                warnings,
                "INVALID_FIT_DOMAIN",
                format!("{}.fit", path),
                "幂函数拟合要求所有 X > 0 且 Y > 0",
                Some(Value::String("power".into())),
                None,
            );
        }
        _ => {}
    }
    let cm = coord_mode.unwrap_or("cartesian");
    if (cm == "log-x" || cm == "log-xy") && has_non_pos_x {
        push_warning(
            warnings,
            "INVALID_LOG_VALUES",
            path,
            "对数 X 轴包含 X <= 0 的数据点，绘图时将被跳过",
            None,
            Some("请过滤非正数 X 值或切换回 cartesian 坐标".into()),
        );
    }
    if (cm == "log-y" || cm == "log-xy") && has_non_pos_y {
        push_warning(
            warnings,
            "INVALID_LOG_VALUES",
            path,
            "对数 Y 轴包含 Y <= 0 的数据点，绘图时将被跳过",
            None,
            Some("请过滤非正数 Y 值或切换回 cartesian 坐标".into()),
        );
    }
}

fn validate_csv_ref<'a>(
    cache: &'a mut CsvCache,
    csv_str: &str,
    sheet: Option<&Value>,
    col_checks: &[(&str, Option<&Value>)],
    path_prefix: &str,
    base_dir: Option<&Path>,
    errors: &mut Vec<ValidationIssue>,
) -> Option<&'a crate::api::ParsedCsv> {
    let base = base_dir?;
    let csv_path = resolve_rel_path(base, csv_str);
    if !csv_path.exists() {
        push_error(
            errors,
            "CSV_FILE_NOT_FOUND",
            format!("{}.csv", path_prefix),
            format!("找不到 CSV 文件: {}", csv_path.display()),
            Some(Value::String(csv_str.to_string())),
            None,
            None,
        );
        return None;
    }
    let parsed = match cache.load_sheet(&csv_path, sheet) {
        Ok(p) => p,
        Err(e) => {
            push_error(
                errors,
                "CSV_PARSE_ERROR",
                format!("{}.csv", path_prefix),
                e,
                Some(Value::String(csv_str.to_string())),
                None,
                None,
            );
            return None;
        }
    };
    let header_refs: Vec<&str> = parsed.headers.iter().map(|s| s.as_str()).collect();
    for (field, sel_opt) in col_checks {
        let Some(sel) = *sel_opt else { continue };
        if let Err(err_msg) = find_csv_col(parsed, Some(sel), 0) {
            let sug = sel.as_str().and_then(|s| suggest_closest(s, &header_refs));
            push_error(
                errors,
                "CSV_COLUMN_NOT_FOUND",
                format!("{}.{}", path_prefix, field),
                err_msg,
                Some(sel.clone()),
                Some(&header_refs),
                sug,
            );
        }
    }
    Some(parsed)
}

pub fn validate_spec_text(raw: &str, base_dir: Option<&Path>, strict: bool) -> ValidationReport {
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let root: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(e) => {
            let mut errors = Vec::new();
            push_error(
                &mut errors,
                "INVALID_JSON",
                "$",
                format!("JSON 语法错误: {}", e),
                None,
                None,
                None,
            );
            return ValidationReport {
                ok: false,
                errors,
                warnings: Vec::new(),
            };
        }
    };
    validate_spec_value(&root, base_dir, strict)
}

pub fn validate_spec_value(root: &Value, base_dir: Option<&Path>, strict: bool) -> ValidationReport {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    let Some(obj) = root.as_object() else {
        push_error(
            &mut errors,
            "INVALID_TYPE",
            "$",
            "根文档必须是 JSON 对象",
            Some(root.clone()),
            None,
            None,
        );
        return ValidationReport {
            ok: false,
            errors,
            warnings,
        };
    };

    // 兼容 2.0 工程文件与旧版 Python state.json
    if obj.get("version").and_then(|v| v.as_str()) == Some("2.0") && obj.contains_key("curves") {
        return ValidationReport {
            ok: true,
            errors,
            warnings,
        };
    }
    if obj.contains_key("data_x") || obj.contains_key("x_data") || obj.contains_key("plot_title") {
        return ValidationReport {
            ok: true,
            errors,
            warnings,
        };
    }

    // 检查 apiVersion（仅接受 veriplot/v1）
    match obj.get("apiVersion") {
        Some(v) if v.as_str() == Some("veriplot/v1") => {}
        Some(v) => {
            push_error(
                &mut errors,
                "INVALID_API_VERSION",
                "apiVersion",
                "apiVersion 必须为 'veriplot/v1'",
                Some(v.clone()),
                Some(&["veriplot/v1"]),
                Some("veriplot/v1".into()),
            );
        }
        None => {
            let sug = if obj.contains_key("schemaVersion") {
                Some("请将 schemaVersion 改为 apiVersion".into())
            } else {
                Some("veriplot/v1".into())
            };
            push_error(
                &mut errors,
                "MISSING_FIELD",
                "apiVersion",
                "缺少必填字段 apiVersion（取值 'veriplot/v1'）",
                None,
                Some(&["veriplot/v1"]),
                sug,
            );
        }
    }

    const TOP_KEYS: &[&str] = &[
        "apiVersion",
        "mode",
        "title",
        "style",
        "palette",
        "exportPreset",
        "fontScale",
        "fontFamily",
        "theme",
        "showGrid",
        "boxFrame",
        "showLegend",
        "plot2d",
        "stats",
        "field3d",
    ];
    check_unknown_keys(obj, "", TOP_KEYS, &mut warnings);

    check_enum(
        obj.get("style"),
        "style",
        &["paper", "report", "match", "nature", "ieee", "acs"],
        &mut errors,
    );
    check_enum(
        obj.get("palette"),
        "palette",
        &["default", "okabe-ito", "tol-bright", "nature", "ieee", "grayscale"],
        &mut errors,
    );
    check_enum(
        obj.get("exportPreset"),
        "exportPreset",
        &["standard", "ieee-single", "ieee-double", "square"],
        &mut errors,
    );
    check_enum(obj.get("theme"), "theme", &["light", "dark"], &mut errors);
    check_range(obj.get("fontScale"), "fontScale", 0.6, 1.6, &mut errors);
    if let Some(ff) = obj.get("fontFamily").filter(|v| !v.is_null()) {
        match ff.as_str() {
            Some(s) if crate::native::latex::is_valid_font_family(s) => {}
            Some(_) => push_error(
                &mut errors,
                "INVALID_FONT_FAMILY",
                "fontFamily",
                "fontFamily 须为 1~80 个字符的合法字体名，且不得包含 < > \" ' & ; \\ { } 或控制字符",
                Some(ff.clone()),
                None,
                Some("可用 --fonts 查看当前环境可用字体名".into()),
            ),
            None => push_error(
                &mut errors,
                "INVALID_TYPE",
                "fontFamily",
                "fontFamily 必须是字符串",
                Some(ff.clone()),
                None,
                None,
            ),
        }
    }

    let mode = match obj.get("mode") {
        Some(v) if matches!(v.as_str(), Some("2d") | Some("stats") | Some("3d")) => {
            v.as_str().unwrap_or("2d")
        }
        Some(v) => {
            check_enum(Some(v), "mode", &["2d", "stats", "3d"], &mut errors);
            ""
        }
        None => {
            push_error(
                &mut errors,
                "MISSING_FIELD",
                "mode",
                "缺少必填字段 mode（可选：2d, stats, 3d）",
                None,
                Some(&["2d", "stats", "3d"]),
                None,
            );
            ""
        }
    };

    match mode {
        "2d" => validate_plot2d(obj.get("plot2d"), base_dir, &mut errors, &mut warnings),
        "stats" => validate_stats(obj.get("stats"), base_dir, &mut errors, &mut warnings),
        "3d" => validate_field3d(obj.get("field3d"), base_dir, &mut errors, &mut warnings),
        _ => {}
    }

    if strict && !warnings.is_empty() {
        for w in warnings.drain(..) {
            let mut err = w;
            err.severity = "error".into();
            errors.push(err);
        }
    }

    ValidationReport {
        ok: errors.is_empty(),
        errors,
        warnings,
    }
}

fn validate_plot2d(
    plot2d_opt: Option<&Value>,
    base_dir: Option<&Path>,
    errors: &mut Vec<ValidationIssue>,
    warnings: &mut Vec<ValidationIssue>,
) {
    let mut cache = CsvCache::default();
    let Some(p_val) = plot2d_opt else {
        push_error(
            errors,
            "EMPTY_DATA",
            "plot2d",
            "mode='2d' 时缺少 plot2d 配置对象",
            None,
            None,
            None,
        );
        return;
    };
    let Some(p) = p_val.as_object() else {
        push_error(
            errors,
            "INVALID_TYPE",
            "plot2d",
            "plot2d 必须是对象",
            Some(p_val.clone()),
            None,
            None,
        );
        return;
    };

    const P2D_KEYS: &[&str] = &[
        "csv",
        "sheet",
        "downsample",
        "xLabel",
        "yLabel",
        "y2Label",
        "polarNegative",
        "coordMode",
        "logBase",
        "xRange",
        "yRange",
        "y2Range",
        "invertX",
        "invertY",
        "invertY2",
        "legendPos",
        "annotations",
        "showResiduals",
        "boldZeroAxis",
        "series",
    ];
    check_unknown_keys(p, "plot2d", P2D_KEYS, warnings);
    check_count(p.get("downsample"), "plot2d.downsample", errors);

    check_enum(p.get("polarNegative"), "plot2d.polarNegative", &["signed", "clip"], errors);
    check_enum(
        p.get("coordMode"),
        "plot2d.coordMode",
        &["cartesian", "log-x", "log-y", "log-xy", "polar"],
        errors,
    );
    check_enum(
        p.get("legendPos"),
        "plot2d.legendPos",
        &["top-right", "top-left", "bottom-right", "bottom-left"],
        errors,
    );

    if let Some(anns) = p.get("annotations").and_then(|v| v.as_array()) {
        for (i, a_val) in anns.iter().enumerate() {
            let ap = format!("plot2d.annotations[{}]", i);
            let Some(a) = a_val.as_object() else {
                push_error(
                    errors,
                    "INVALID_TYPE",
                    &ap,
                    "annotation 必须是对象",
                    Some(a_val.clone()),
                    None,
                    None,
                );
                continue;
            };
            check_enum(
                a.get("type"),
                &format!("{}.type", ap),
                &["vline", "hline", "point"],
                errors,
            );
            check_enum(
                a.get("yAxis"),
                &format!("{}.yAxis", ap),
                &["left", "right"],
                errors,
            );
            check_color(a.get("color"), &format!("{}.color", ap), errors);
            match a.get("type").and_then(|v| v.as_str()) {
                Some("vline") if a.get("x").and_then(|v| v.as_f64()).is_none() => {
                    push_error(
                        errors,
                        "MISSING_FIELD",
                        format!("{}.x", ap),
                        "vline 标注必须提供数字 x",
                        None,
                        None,
                        None,
                    );
                }
                Some("hline") if a.get("y").and_then(|v| v.as_f64()).is_none() => {
                    push_error(
                        errors,
                        "MISSING_FIELD",
                        format!("{}.y", ap),
                        "hline 标注必须提供数字 y",
                        None,
                        None,
                        None,
                    );
                }
                Some("point")
                    if a.get("x").and_then(|v| v.as_f64()).is_none()
                        || a.get("y").and_then(|v| v.as_f64()).is_none() =>
                {
                    push_error(
                        errors,
                        "MISSING_FIELD",
                        &ap,
                        "point 标注必须同时提供数字 x 与 y",
                        None,
                        None,
                        None,
                    );
                }
                _ => {}
            }
        }
    }

    let has_top_csv = is_non_empty_str(p.get("csv"));
    let series_arr = p.get("series").and_then(|v| v.as_array());
    let has_series = series_arr.map(|a| !a.is_empty()).unwrap_or(false);

    if has_top_csv {
        if let Some(csv_s) = p.get("csv").and_then(|v| v.as_str()) {
            if let Some(data) = validate_csv_ref(&mut cache, csv_s, p.get("sheet"), &[], "plot2d", base_dir, errors) {
                let mut any = false;
                for col in &data.columns[1..] {
                    if data.columns[0]
                        .iter()
                        .zip(col)
                        .any(|(x, y)| x.is_finite() && y.is_finite())
                    {
                        any = true;
                        check_series_math_sanity(
                            &data.columns[0],
                            col,
                            None,
                            None,
                            p.get("coordMode").and_then(Value::as_str),
                            "plot2d.csv",
                            warnings,
                        );
                    }
                }
                if !any {
                    push_error(
                        errors,
                        "EMPTY_DATA",
                        "plot2d.csv",
                        "CSV 中没有有效 X/Y 数据对",
                        None,
                        None,
                        None,
                    );
                }
            }
        }
    }

    if !has_top_csv && !has_series {
        push_error(
            errors,
            "EMPTY_DATA",
            "plot2d",
            "plot2d 为空：请提供 plot2d.csv 或非空的 plot2d.series 数组",
            None,
            None,
            None,
        );
        return;
    }

    if let Some(arr) = series_arr {
        const SER_KEYS: &[&str] = &[
            "name",
            "color",
            "visible",
            "csv",
            "sheet",
            "xCol",
            "yCol",
            "errCol",
            "downsample",
            "analysisSource",
            "x",
            "y",
            "errY",
            "fit",
            "weighted",
            "degree",
            "extendLeft",
            "extendRight",
            "formula",
            "parametric",
            "domain",
            "lineStyle",
            "lineWidth",
            "errorBarWidth",
            "markerSize",
            "markerShape",
            "yAxis",
            "yOffset",
            "showFormula",
        ];
        for (i, s_val) in arr.iter().enumerate() {
            let sp = format!("plot2d.series[{}]", i);
            let Some(s) = s_val.as_object() else {
                push_error(
                    errors,
                    "INVALID_TYPE",
                    &sp,
                    "曲线项必须是对象",
                    Some(s_val.clone()),
                    None,
                    None,
                );
                continue;
            };
            check_unknown_keys(s, &sp, SER_KEYS, warnings);
            check_color(s.get("color"), &format!("{}.color", sp), errors);
            check_enum(
                s.get("fit"),
                &format!("{}.fit", sp),
                &[
                    "line", "step", "scatter", "linear", "poly", "exp", "log", "power", "spline",
                ],
                errors,
            );
            check_enum(
                s.get("lineStyle"),
                &format!("{}.lineStyle", sp),
                &["solid", "dashed", "dotted"],
                errors,
            );
            check_enum(
                s.get("markerShape"),
                &format!("{}.markerShape", sp),
                &["circle", "square", "triangle", "diamond", "cross"],
                errors,
            );
            check_enum(
                s.get("yAxis"),
                &format!("{}.yAxis", sp),
                &["left", "right"],
                errors,
            );
            check_enum(
                s.get("analysisSource"),
                &format!("{}.analysisSource", sp),
                &["raw", "downsampled"],
                errors,
            );
            check_count(s.get("downsample"), &format!("{sp}.downsample"), errors);
            check_count(s.get("degree"), &format!("{sp}.degree"), errors);
            if let Some(wv) = s.get("weighted") {
                match wv.as_bool() {
                    None => push_error(
                        errors,
                        "INVALID_TYPE",
                        format!("{sp}.weighted"),
                        "weighted 必须是布尔值",
                        Some(wv.clone()),
                        None,
                        None,
                    ),
                    Some(true) => {
                        let fit_kind = s.get("fit").and_then(Value::as_str).unwrap_or("line");
                        if !matches!(fit_kind, "linear" | "poly") {
                            push_error(
                                errors,
                                "INVALID_WEIGHTS",
                                format!("{sp}.weighted"),
                                format!("加权拟合 weighted=true 仅支持 linear 或 poly（当前 fit='{fit_kind}'）"),
                                Some(Value::String(fit_kind.into())),
                                Some(&["linear", "poly"]),
                                None,
                            );
                        }
                        if !s.contains_key("errCol") && !s.contains_key("errY") {
                            push_error(
                                errors,
                                "INVALID_WEIGHTS",
                                format!("{sp}.weighted"),
                                "加权拟合 weighted=true 需要提供正误差 errCol 或 errY",
                                None,
                                None,
                                None,
                            );
                        }
                    }
                    Some(false) => {}
                }
            }
            check_range(s.get("degree"), &format!("{}.degree", sp), 1.0, 8.0, errors);
            check_range(s.get("errorBarWidth"), &format!("{}.errorBarWidth", sp), 0.4, 6.0, errors);

            let has_csv = is_non_empty_str(s.get("csv"));
            let has_formula = is_non_empty_str(s.get("formula"));
            let has_param = s.get("parametric").and_then(|v| v.as_object()).is_some();
            let has_xy = s.contains_key("x") || s.contains_key("y");

            if !has_csv || !s.get("errY").is_some_and(Value::is_array) {
                check_errors(
                    s.get("errY"),
                    val_len_if_array(s.get("y")),
                    &format!("{sp}.errY"),
                    errors,
                );
            }
            if has_csv && s.contains_key("errCol") && s.contains_key("errY") {
                push_error(
                    errors,
                    "CONFLICTING_FIELDS",
                    format!("{sp}.errY"),
                    "errCol 和 errY 只能指定一个",
                    None,
                    None,
                    None,
                );
            }
            let coord_mode_str = p.get("coordMode").and_then(|v| v.as_str());
            if has_csv {
                if let Some(csv_s) = s.get("csv").and_then(|v| v.as_str()) {
                    let csv_data = validate_csv_ref(
                        &mut cache,
                        csv_s,
                        s.get("sheet"),
                        &[
                            ("xCol", s.get("xCol")),
                            ("yCol", s.get("yCol")),
                            ("errCol", s.get("errCol")),
                        ],
                        &sp,
                        base_dir,
                        errors,
                    );
                    if let Some(parsed) = csv_data {
                        let xi = find_csv_col(parsed, s.get("xCol"), 0);
                        let yi = find_csv_col(parsed, s.get("yCol"), 1);
                        if !s.contains_key("yCol") && yi.is_err() {
                            push_error(
                                errors,
                                "CSV_COLUMN_NOT_FOUND",
                                format!("{sp}.yCol"),
                                "默认 Y 列不存在，请指定有效的列",
                                None,
                                None,
                                None,
                            );
                        }
                        if let (Ok(xi), Ok(yi)) = (xi, yi) {
                            let xs = &parsed.columns[xi];
                            let ys = &parsed.columns[yi];
                            if s.get("errY").is_some_and(Value::is_array) {
                                check_errors(s.get("errY"), Some(xs.len()), &format!("{sp}.errY"), errors);
                            }
                            let valid = |i: usize| xs[i].is_finite() && ys[i].is_finite();
                            if !(0..xs.len()).any(valid) {
                                push_error(
                                    errors,
                                    "EMPTY_DATA",
                                    &sp,
                                    "CSV 中没有有效 X/Y 数据对",
                                    None,
                                    None,
                                    None,
                                );
                            }
                            if let Some(sel) = s.get("errCol") {
                                if let Ok(ei) = find_csv_col(parsed, Some(sel), 2) {
                                    let es = &parsed.columns[ei];
                                    if let Some(i) = (0..es.len())
                                        .find(|&i| valid(i) && (!es[i].is_finite() || es[i] < 0.0))
                                    {
                                        push_error(
                                            errors,
                                            "INVALID_ERROR_BAR",
                                            format!("{sp}.errCol"),
                                            format!("CSV 第 {} 条数据的误差必须为非负有限数", i + 1),
                                            Some(sel.clone()),
                                            None,
                                            None,
                                        );
                                    }
                                }
                            }
                            check_series_math_sanity(
                                xs,
                                ys,
                                s.get("fit").and_then(Value::as_str),
                                s.get("degree").and_then(Value::as_f64),
                                coord_mode_str,
                                &sp,
                                warnings,
                            );
                        }
                    }
                }
            } else if has_formula {
                if let Some(expr_s) = s.get("formula").and_then(Value::as_str) {
                    if let Err(msg) = crate::native::expr::CompiledExpr::compile(expr_s) {
                        push_error(
                            errors,
                            "INVALID_EXPRESSION",
                            format!("{sp}.formula"),
                            msg,
                            Some(Value::String(expr_s.to_string())),
                            None,
                            None,
                        );
                    }
                }
            } else if has_param {
                if let Some(param) = s.get("parametric").and_then(Value::as_object) {
                    for axis in ["x", "y"] {
                        match param.get(axis).and_then(Value::as_str) {
                            Some(expr_s) if !expr_s.trim().is_empty() => {
                                if let Err(msg) = crate::native::expr::CompiledExpr::compile(expr_s) {
                                    push_error(
                                        errors,
                                        "INVALID_EXPRESSION",
                                        format!("{sp}.parametric.{axis}"),
                                        msg,
                                        Some(Value::String(expr_s.to_string())),
                                        None,
                                        None,
                                    );
                                }
                            }
                            _ => push_error(
                                errors,
                                "MISSING_FIELD",
                                format!("{sp}.parametric.{axis}"),
                                format!("参数方程缺少非空表达式 {axis}(t)"),
                                None,
                                None,
                                None,
                            ),
                        }
                    }
                }
            } else {
                if !has_xy {
                    push_error(
                        errors,
                        "EMPTY_SERIES",
                        &sp,
                        "曲线缺少数据源：请提供 csv、x/y、formula 或 parametric",
                        None,
                        None,
                        None,
                    );
                } else {
                    match (val_len_if_array(s.get("x")), val_len_if_array(s.get("y"))) {
                        (Some(lx), Some(ly)) if lx != ly => {
                            push_error(
                                errors,
                                "LENGTH_MISMATCH",
                                &sp,
                                format!("X 与 Y 数组长度不一致：x 有 {} 个点，y 有 {} 个点", lx, ly),
                                None,
                                None,
                                None,
                            );
                        }
                        (Some(0), _) | (_, Some(0)) => {
                            push_error(
                                errors,
                                "EMPTY_SERIES",
                                &sp,
                                "曲线 x/y 数组不能为空",
                                None,
                                None,
                                None,
                            );
                        }
                        (Some(_), Some(_)) => {
                            let numbers = |key: &str| {
                                s.get(key)?
                                    .as_array()?
                                    .iter()
                                    .map(Value::as_f64)
                                    .collect::<Option<Vec<_>>>()
                            };
                            let (Some(x_nums), Some(y_nums)) = (numbers("x"), numbers("y")) else {
                                push_error(
                                    errors,
                                    "INVALID_NUMBER",
                                    &sp,
                                    "X/Y 数组仅接受有限数值，不能跳过单侧无效项",
                                    None,
                                    None,
                                    None,
                                );
                                continue;
                            };
                            if !x_nums.is_empty() {
                                check_series_math_sanity(
                                    &x_nums,
                                    &y_nums,
                                    s.get("fit").and_then(|v| v.as_str()),
                                    s.get("degree").and_then(|v| v.as_f64()),
                                    coord_mode_str,
                                    &sp,
                                    warnings,
                                );
                            }
                        }
                        (None, _) | (_, None) => {
                            let parse_vec = |key: &str| -> Result<Vec<f64>, String> {
                                match s.get(key) {
                                    None => Err("缺少必填数据".into()),
                                    Some(Value::String(t)) => {
                                        if t.trim().is_empty() {
                                            Ok(Vec::new())
                                        } else {
                                            crate::math::parse_series_with_constants(t)
                                        }
                                    }
                                    Some(Value::Array(a)) => a
                                        .iter()
                                        .map(|v| {
                                            v.as_f64()
                                                .filter(|n| n.is_finite())
                                                .ok_or_else(|| "数组仅接受有限数值".to_string())
                                        })
                                        .collect(),
                                    Some(Value::Number(n)) => n
                                        .as_f64()
                                        .filter(|v| v.is_finite())
                                        .map(|v| vec![v])
                                        .ok_or_else(|| "数值必须是有限数".to_string()),
                                    _ => Err("数据类型无效，需为数值数组或数值文本".into()),
                                }
                            };
                            let px = parse_vec("x");
                            let py = parse_vec("y");
                            match (px, py) {
                                (Err(e), _) => {
                                    push_error(
                                        errors,
                                        if !s.contains_key("x") { "EMPTY_SERIES" } else { "INVALID_NUMBER" },
                                        format!("{sp}.x"),
                                        e,
                                        s.get("x").cloned(),
                                        None,
                                        None,
                                    );
                                }
                                (_, Err(e)) => {
                                    push_error(
                                        errors,
                                        if !s.contains_key("y") { "EMPTY_SERIES" } else { "INVALID_NUMBER" },
                                        format!("{sp}.y"),
                                        e,
                                        s.get("y").cloned(),
                                        None,
                                        None,
                                    );
                                }
                                (Ok(xs), Ok(ys)) if xs.is_empty() || ys.is_empty() => {
                                    push_error(
                                        errors,
                                        "EMPTY_SERIES",
                                        &sp,
                                        "曲线必须同时提供非空的 x 与 y 数据",
                                        None,
                                        None,
                                        None,
                                    );
                                }
                                (Ok(xs), Ok(ys)) if xs.len() != ys.len() => {
                                    push_error(
                                        errors,
                                        "LENGTH_MISMATCH",
                                        &sp,
                                        format!("X 与 Y 长度不一致：x 有 {} 个点，y 有 {} 个点", xs.len(), ys.len()),
                                        None,
                                        None,
                                        None,
                                    );
                                }
                                (Ok(xs), Ok(ys)) => {
                                    check_errors(s.get("errY"), Some(ys.len()), &format!("{sp}.errY"), errors);
                                    check_series_math_sanity(
                                        &xs,
                                        &ys,
                                        s.get("fit").and_then(|v| v.as_str()),
                                        s.get("degree").and_then(|v| v.as_f64()),
                                        coord_mode_str,
                                        &sp,
                                        warnings,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

fn numeric_values(v: Option<&Value>, path: &str, pie: bool, errors: &mut Vec<ValidationIssue>) {
    let Some(a) = v.and_then(Value::as_array).filter(|a| !a.is_empty()) else {
        push_error(errors, "EMPTY_DATA", path, "请提供非空数值数组", None, None, None);
        return;
    };
    if let Some(i) = a
        .iter()
        .position(|x| !x.as_f64().is_some_and(|n| n.is_finite() && (!pie || n >= 0.0)))
    {
        push_error(
            errors,
            "INVALID_NUMBER",
            format!("{path}[{i}]"),
            "请提供有限数值，饼图不允许负数",
            None,
            None,
            None,
        );
    } else if pie && !a.iter().any(|v| v.as_f64().unwrap_or_default() > 0.0) {
        push_error(errors, "EMPTY_DATA", path, "饼图总量必须大于零", None, None, None);
    }
}

fn validate_stats(
    stats_opt: Option<&Value>,
    base_dir: Option<&Path>,
    errors: &mut Vec<ValidationIssue>,
    warnings: &mut Vec<ValidationIssue>,
) {
    let mut cache = CsvCache::default();
    let Some(st_val) = stats_opt else {
        push_error(
            errors,
            "EMPTY_DATA",
            "stats",
            "mode='stats' 时缺少 stats 配置对象",
            None,
            None,
            None,
        );
        return;
    };
    let Some(st) = st_val.as_object() else {
        push_error(
            errors,
            "INVALID_TYPE",
            "stats",
            "stats 必须是对象",
            Some(st_val.clone()),
            None,
            None,
        );
        return;
    };

    const ST_KEYS: &[&str] = &[
        "kind",
        "csv",
        "sheet",
        "col",
        "xLabel",
        "yLabel",
        "categories",
        "series",
        "values",
        "bins",
        "showNormal",
        "histColor",
        "pieColors",
        "donut",
        "showPercent",
        "showValues",
        "horizontal",
    ];
    check_unknown_keys(st, "stats", ST_KEYS, warnings);
    check_color(st.get("histColor"), "stats.histColor", errors);
    if let Some(pie_cols) = st.get("pieColors").and_then(Value::as_array) {
        for (i, c) in pie_cols.iter().enumerate() {
            check_color(Some(c), &format!("stats.pieColors[{i}]"), errors);
        }
    }
    check_enum(st.get("kind"), "stats.kind", &["bar", "histogram", "pie"], errors);
    check_range(st.get("bins"), "stats.bins", 0.0, 60.0, errors);

    if st.get("bins").is_some_and(|v| !v.is_u64()) {
        push_error(
            errors,
            "INVALID_TYPE",
            "stats.bins",
            "请提供 0 至 60 的整数",
            None,
            None,
            None,
        );
    }
    let has_csv = is_non_empty_str(st.get("csv"));
    if has_csv {
        if let Some(csv_s) = st.get("csv").and_then(|v| v.as_str()) {
            if let Some(data) = validate_csv_ref(
                &mut cache,
                csv_s,
                st.get("sheet"),
                &[("col", st.get("col"))],
                "stats",
                base_dir,
                errors,
            ) {
                if let Ok(i) = find_csv_col(data, st.get("col"), 0) {
                    let col = &data.columns[i];
                    let pie = st.get("kind").and_then(Value::as_str) == Some("pie");
                    if !col.iter().any(|n| n.is_finite())
                        || (pie
                            && (col.iter().any(|n| !n.is_finite() || *n < 0.0)
                                || !col.iter().any(|n| *n > 0.0)))
                    {
                        push_error(
                            errors,
                            "INVALID_NUMBER",
                            "stats.csv",
                            "请检查数据，饼图不得含缺失、无效或负值且总量须大于零",
                            None,
                            None,
                            None,
                        );
                    }
                    if pie && val_len_if_array(st.get("categories")).is_some_and(|n| n != col.len()) {
                        push_error(
                            errors,
                            "LENGTH_MISMATCH",
                            "stats.categories",
                            "类别与数值行数不一致",
                            None,
                            None,
                            None,
                        );
                    }
                }
            }
        }
    }

    match st.get("kind").and_then(|v| v.as_str()) {
        Some("bar") => {
            let valid_bar = st
                .get("series")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false);
            if let Some(rows) = st.get("series").and_then(Value::as_array) {
                for (i, row) in rows.iter().enumerate() {
                    check_color(row.get("color"), &format!("stats.series[{i}].color"), errors);
                    numeric_values(
                        row.get("values"),
                        &format!("stats.series[{i}].values"),
                        false,
                        errors,
                    );
                    check_errors(
                        row.get("err"),
                        val_len_if_array(row.get("values")),
                        &format!("stats.series[{i}].err"),
                        errors,
                    );
                }
            }
            if !valid_bar {
                push_error(
                    errors,
                    "EMPTY_DATA",
                    "stats.series",
                    "柱状图必须提供非空的 series 数组",
                    None,
                    None,
                    None,
                );
            }
        }
        Some("histogram") | Some("pie") => {
            if !has_csv {
                let pie = st.get("kind").and_then(Value::as_str) == Some("pie");
                numeric_values(st.get("values"), "stats.values", pie, errors);
                if pie
                    && val_len_if_array(st.get("categories"))
                        .is_some_and(|n| Some(n) != val_len_if_array(st.get("values")))
                {
                    push_error(
                        errors,
                        "LENGTH_MISMATCH",
                        "stats.categories",
                        "类别与数值行数不一致",
                        None,
                        None,
                        None,
                    );
                }
            }
            let has_vals = val_len_if_array(st.get("values")).map(|n| n > 0).unwrap_or(false);
            if !has_csv && !has_vals {
                push_error(
                    errors,
                    "EMPTY_DATA",
                    "stats",
                    "直方图/饼图必须提供 csv 或非空的 values 数组",
                    None,
                    None,
                    None,
                );
            }
        }
        None => {
            push_error(
                errors,
                "MISSING_FIELD",
                "stats.kind",
                "缺少必填字段 stats.kind（可选：bar, histogram, pie）",
                None,
                Some(&["bar", "histogram", "pie"]),
                None,
            );
        }
        _ => {}
    }
}

fn validate_field3d(
    f3d_opt: Option<&Value>,
    base_dir: Option<&Path>,
    errors: &mut Vec<ValidationIssue>,
    warnings: &mut Vec<ValidationIssue>,
) {
    let mut cache = CsvCache::default();
    let Some(f_val) = f3d_opt else {
        push_error(
            errors,
            "EMPTY_DATA",
            "field3d",
            "mode='3d' 时缺少 field3d 配置对象",
            None,
            None,
            None,
        );
        return;
    };
    let Some(f) = f_val.as_object() else {
        push_error(
            errors,
            "INVALID_TYPE",
            "field3d",
            "field3d 必须是对象",
            Some(f_val.clone()),
            None,
            None,
        );
        return;
    };

    const F3D_KEYS: &[&str] = &[
        "kind",
        "xLabel",
        "yLabel",
        "zLabel",
        "expr",
        "xRange",
        "yRange",
        "viewSpan",
        "gridN",
        "colormap",
        "customColormap",
        "fullBleed",
        "showWireframe",
        "showContours",
        "showFloorContours",
        "showSurfaceContours",
        "contourLevels",
        "shading",
        "camera",
        "scatter",
    ];
    check_unknown_keys(f, "field3d", F3D_KEYS, warnings);
    check_enum(
        f.get("kind"),
        "field3d.kind",
        &["surface", "scatter3", "heatmap"],
        errors,
    );
    check_enum(
        f.get("colormap"),
        "field3d.colormap",
        &["parula", "viridis", "plasma", "coolwarm", "gray", "custom"],
        errors,
    );
    check_enum(f.get("shading"), "field3d.shading", &["smooth", "matte"], errors);
    if let Some(custom_cols) = f.get("customColormap").and_then(Value::as_array) {
        for (i, c) in custom_cols.iter().enumerate() {
            check_color(Some(c), &format!("field3d.customColormap[{i}]"), errors);
        }
    }
    check_range(f.get("viewSpan"), "field3d.viewSpan", 0.2, 1000.0, errors);
    check_range(f.get("gridN"), "field3d.gridN", 48.0, 180.0, errors);
    check_range(f.get("contourLevels"), "field3d.contourLevels", 4.0, 24.0, errors);
    if let Some(cam) = f.get("camera").and_then(|v| v.as_object()) {
        check_range(
            cam.get("azimuth"),
            "field3d.camera.azimuth",
            -180.0,
            180.0,
            errors,
        );
        check_range(
            cam.get("elevation"),
            "field3d.camera.elevation",
            -89.0,
            89.0,
            errors,
        );
        check_range(cam.get("zoom"), "field3d.camera.zoom", 0.35, 4.5, errors);
    }

    match f.get("kind").and_then(|v| v.as_str()) {
        Some("surface") | Some("heatmap") => {
            if !is_non_empty_str(f.get("expr")) {
                push_error(
                    errors,
                    "EMPTY_DATA",
                    "field3d.expr",
                    "曲面/热力图必须提供非空函数表达式 expr",
                    None,
                    None,
                    None,
                );
            } else if let Some(expr_s) = f.get("expr").and_then(Value::as_str) {
                if let Err(msg) = crate::native::expr::CompiledExpr2D::compile(expr_s) {
                    push_error(
                        errors,
                        "INVALID_EXPRESSION",
                        "field3d.expr",
                        msg,
                        Some(Value::String(expr_s.to_string())),
                        None,
                        None,
                    );
                }
            }
        }
        Some("scatter3") => {
            let Some(sc) = f.get("scatter").and_then(|v| v.as_object()) else {
                push_error(
                    errors,
                    "EMPTY_DATA",
                    "field3d.scatter",
                    "scatter3 必须提供 scatter 对象",
                    None,
                    None,
                    None,
                );
                return;
            };
            const SC_KEYS: &[&str] = &["csv", "sheet", "xCol", "yCol", "zCol", "x", "y", "z", "connect", "dropLines"];
            check_unknown_keys(sc, "field3d.scatter", SC_KEYS, warnings);
            if is_non_empty_str(sc.get("csv")) {
                if let Some(csv_s) = sc.get("csv").and_then(|v| v.as_str()) {
                    if let Some(data) = validate_csv_ref(
                        &mut cache,
                        csv_s,
                        sc.get("sheet"),
                        &[
                            ("xCol", sc.get("xCol")),
                            ("yCol", sc.get("yCol")),
                            ("zCol", sc.get("zCol")),
                        ],
                        "field3d.scatter",
                        base_dir,
                        errors,
                    ) {
                        let ids = ["xCol", "yCol", "zCol"]
                            .iter()
                            .enumerate()
                            .map(|(i, k)| find_csv_col(data, sc.get(*k), i))
                            .collect::<Result<Vec<_>, _>>();
                        match ids {
                            Err(e) => push_error(
                                errors,
                                "CSV_COLUMN_NOT_FOUND",
                                "field3d.scatter",
                                e,
                                None,
                                None,
                                None,
                            ),
                            Ok(ids)
                                if !(0..data.source_rows)
                                    .any(|k| ids.iter().all(|i| data.columns[*i][k].is_finite())) =>
                            {
                                push_error(
                                    errors,
                                    "EMPTY_DATA",
                                    "field3d.scatter",
                                    "没有有效坐标",
                                    None,
                                    None,
                                    None,
                                )
                            }
                            _ => {}
                        }
                    }
                }
            } else {
                for k in ["x", "y", "z"] {
                    numeric_values(sc.get(k), &format!("field3d.scatter.{k}"), false, errors);
                }
                let lx = val_len_if_array(sc.get("x")).unwrap_or(0);
                let ly = val_len_if_array(sc.get("y")).unwrap_or(0);
                let lz = val_len_if_array(sc.get("z")).unwrap_or(0);
                if lx == 0 || ly == 0 || lz == 0 {
                    push_error(
                        errors,
                        "EMPTY_DATA",
                        "field3d.scatter",
                        "scatter3 必须提供 csv 或非空的 x/y/z 数组",
                        None,
                        None,
                        None,
                    );
                } else if !(lx == ly && ly == lz) {
                    push_error(
                        errors,
                        "LENGTH_MISMATCH",
                        "field3d.scatter",
                        format!("3D 散点长度不一致：x={}, y={}, z={}", lx, ly, lz),
                        None,
                        None,
                        None,
                    );
                }
            }
        }
        None => {
            push_error(
                errors,
                "MISSING_FIELD",
                "field3d.kind",
                "缺少必填字段 field3d.kind（可选：surface, scatter3, heatmap）",
                None,
                Some(&["surface", "scatter3", "heatmap"]),
                None,
            );
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bad_error_bars_and_unpaired_numbers_fail() {
        for err in [json!([1, 2]), json!([-1, 0, 1]), json!([1, null, 2])] {
            let doc = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
                {"x":[1,2,3],"y":[4,5,6],"errY":err}
            ]}});
            assert!(!validate_spec_value(&doc, None, true).ok);
        }
        let doc = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
            {"x":[1,null,3],"y":[null,5,6]}
        ]}});
        assert!(!validate_spec_value(&doc, None, true).ok);

        let xss = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
            {"x":[1,2],"y":[3,4],"color":"#1f77b4\" onclick=\"alert(1)"}
        ]}});
        let rep = validate_spec_value(&xss, None, true);
        assert!(!rep.ok && rep.errors.iter().any(|e| e.code == "INVALID_COLOR"));
    }

    #[test]
    fn no_quadratic_distinct_scan_and_late_domain_error_detected() {
        let xs: Vec<_> = (1..=100_000).map(f64::from).collect();
        let mut ys = xs.clone();
        ys[99_999] = -1.0;
        let mut warnings = Vec::new();
        check_series_math_sanity(
            &xs,
            &ys,
            Some("poly"),
            Some(8.),
            Some("log-y"),
            "test",
            &mut warnings,
        );
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].code, "INVALID_LOG_VALUES");
    }

    #[test]
    fn validates_expressions_and_string_series_consistently() {
        let ok_frac = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
            {"x":"0, p/2, p, 3p/2, 2p","y":"0, 1, 0, -1, 0"}
        ]}});
        assert!(validate_spec_value(&ok_frac, None, true).ok);

        let bad_frac = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
            {"x":"0, badtok, 2","y":"0, 1, 2"}
        ]}});
        let rep = validate_spec_value(&bad_frac, None, true);
        assert!(!rep.ok && rep.errors.iter().any(|e| e.code == "INVALID_NUMBER"));

        let bad_expr_2d = json!({"apiVersion":"veriplot/v1","mode":"2d","plot2d":{"series":[
            {"formula":"bogus(x)"}
        ]}});
        let rep2 = validate_spec_value(&bad_expr_2d, None, true);
        assert!(!rep2.ok && rep2.errors.iter().any(|e| e.code == "INVALID_EXPRESSION"));

        let bad_expr_3d = json!({"apiVersion":"veriplot/v1","mode":"3d","field3d":{
            "kind":"surface","expr":"log(x, y, 2)"
        }});
        let rep3 = validate_spec_value(&bad_expr_3d, None, true);
        assert!(!rep3.ok && rep3.errors.iter().any(|e| e.code == "INVALID_EXPRESSION"));

        let ok_expr_3d = json!({"apiVersion":"veriplot/v1","mode":"3d","field3d":{
            "kind":"surface","expr":"log(x^2+1, 10) + lg(y^2+1) + 2x"
        }});
        assert!(validate_spec_value(&ok_expr_3d, None, true).ok);
    }

    #[test]
    fn font_family_validation_accepts_clean_and_rejects_injection() {
        for ok_name in ["SimSun", "Noto Sans SC", "Times New Roman", "Microsoft YaHei"] {
            let doc = json!({
                "apiVersion": "veriplot/v1",
                "mode": "2d",
                "fontFamily": ok_name,
                "plot2d": { "series": [{ "x": [0, 1], "y": [0, 1] }] }
            });
            let rep = validate_spec_value(&doc, None, true);
            assert!(rep.ok, "expected ok for {ok_name}, got {:?}", rep.errors);
        }
        for bad_name in ["Arial\" onclick=\"x", "Foo'bar", "A<b>C", "", "   ", "A;B"] {
            let doc = json!({
                "apiVersion": "veriplot/v1",
                "mode": "2d",
                "fontFamily": bad_name,
                "plot2d": { "series": [{ "x": [0, 1], "y": [0, 1] }] }
            });
            let rep = validate_spec_value(&doc, None, true);
            assert!(
                !rep.ok && rep.errors.iter().any(|e| e.code == "INVALID_FONT_FAMILY"),
                "expected INVALID_FONT_FAMILY for {bad_name:?}, got {rep:?}"
            );
        }
    }
}
