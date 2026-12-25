use serde::{Deserialize, Serialize};
use std::f64::consts::{E, PI};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FitRequest {
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    #[serde(default)]
    pub sigma: Option<Vec<f64>>,
    pub excluded_indices: Vec<usize>,
    pub fit_type: String,
    pub degree: usize,
    pub extend_left: f64,
    pub extend_right: f64,
    pub log_x: bool,
    pub polar: bool,
    pub samples: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FitResult {
    pub fit_x: Vec<f64>,
    pub fit_y: Vec<f64>,
    pub residuals: Vec<f64>,
    pub formula_plain: String,
    pub formula_latex: String,
    pub r2: Option<f64>,
    pub rmse: Option<f64>,
    pub params_summary: String,
    pub warning: Option<String>,
    pub metadata: serde_json::Value,
}

/// 解析包含 p (π) 与 e 的数值列表（支持分数 p/2、3p/4 及中文逗号/分号）
pub fn parse_series_with_constants(text: &str) -> Result<Vec<f64>, String> {
    let mut out = Vec::new();
    for raw in text.split(|c: char| c == ',' || c == ';' || c == '，' || c == '；' || c.is_whitespace()) {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        let lower = item.to_lowercase().replace('π', "p").replace("pi", "p");
        if let Ok(v) = lower.parse::<f64>() {
            if v.is_finite() {
                out.push(v);
                continue;
            }
        }
        if let Some((lhs, rhs)) = lower.split_once('/') {
            let sym = if let Some(prefix) = lhs.strip_suffix('p') {
                Some((prefix, PI))
            } else {
                lhs.strip_suffix('e').map(|prefix| (prefix, E))
            };
            if let Some((coef_str, base)) = sym {
                let denom = rhs
                    .parse::<f64>()
                    .map_err(|_| format!("无法解析数值: {}", item))?;
                if !denom.is_finite() || denom.abs() < 1e-15 {
                    return Err(format!("分母不能为零: {}", item));
                }
                let factor = match coef_str {
                    "" | "+" => 1.0,
                    "-" => -1.0,
                    s => {
                        let f = s.parse::<f64>().map_err(|_| format!("无法解析数值: {}", item))?;
                        if !f.is_finite() {
                            return Err(format!("无法解析数值: {}", item));
                        }
                        f
                    }
                };
                out.push((factor * base) / denom);
                continue;
            }
            return Err(format!("无法解析数值: {}", item));
        }
        if lower.contains('p') {
            let part = lower.replace('p', "");
            let factor = match part.as_str() {
                "" | "+" => 1.0,
                "-" => -1.0,
                s => {
                    let f = s.parse::<f64>().map_err(|_| format!("无法解析数值: {}", item))?;
                    if !f.is_finite() {
                        return Err(format!("无法解析数值: {}", item));
                    }
                    f
                }
            };
            out.push(factor * PI);
        } else if lower.contains('e') {
            let part = lower.replace('e', "");
            let factor = match part.as_str() {
                "" | "+" => 1.0,
                "-" => -1.0,
                s => {
                    let f = s.parse::<f64>().map_err(|_| format!("无法解析数值: {}", item))?;
                    if !f.is_finite() {
                        return Err(format!("无法解析数值: {}", item));
                    }
                    f
                }
            };
            out.push(factor * E);
        } else {
            return Err(format!("无法解析数值: {}", item));
        }
    }
    Ok(out)
}

fn binomial(n: usize, k: usize) -> f64 {
    if k > n {
        return 0.0;
    }
    let mut r = 1.0;
    for i in 1..=k {
        r = r * ((n - k + i) as f64) / (i as f64);
    }
    r
}

/// Expanded coefficients are for display. Evaluate in the fitted basis to
/// preserve precision when the independent variable has a large offset.
struct Polynomial {
    coeffs: Vec<f64>,
    se: Vec<f64>,
    center: f64,
    scale: f64,
    offset: f64,
    normalized: Vec<f64>,
}

impl Polynomial {
    fn metadata(&self, kind:&str,n:usize,absolute_sigma:bool)->serde_json::Value {
        use serde_json::{json,Value};
        let dof=n.saturating_sub(self.coeffs.len());
        let mut params=json!({});
        for (i,(&c,&se)) in self.coeffs.iter().zip(&self.se).enumerate(){
            let key=match kind{
                "linear"=>["intercept","slope"][i].into(),
                "log"=>["b","a"][i].into(),
                "exp"|"power"=>["a","b"][i].into(),
                _=>format!("c{i}"),
            };
            let (value,err)=if i==0 && matches!(kind,"exp"|"power"){(c.exp(),se*c.exp())}else{(c,se)};
            let has_se = absolute_sigma || dof > 0;
            let mut item=json!({"value":value,"stdError":if has_se {Some(err)}else{None}});
            if absolute_sigma {
                // With known measurement sigmas (absolute_sigma = true), use normal z = 1.96.
                let margin = err * 1.959963984540054;
                item["ci95"] = json!([value - margin, value + margin]);
            } else if dof>0 {
                const T:[f64;30]=[12.706,4.303,3.182,2.776,2.571,2.447,2.365,2.306,2.262,2.228,2.201,2.179,2.160,2.145,2.131,2.120,2.110,2.101,2.093,2.086,2.080,2.074,2.069,2.064,2.060,2.056,2.052,2.048,2.045,2.042];
                let margin=err*T.get(dof-1).copied().unwrap_or(1.96+2.4/dof as f64);
                item["ci95"]=json!([value-margin,value+margin]);
            }
            params[key]=item;
        }
        let evaluation=if matches!(kind,"linear"|"poly") {json!({"basis":"centered-power","xCenter":self.center,"xScale":self.scale,"yOffset":self.offset,"coefficientsAscending":self.normalized})}else{Value::Null};
        json!({"dof":dof,"method":if evaluation.is_null(){"transformed_least_squares"}else{"ordinary_least_squares"},"evaluation":evaluation,"parameters":params})
    }

    fn predict(&self, x: f64) -> f64 {
        self.offset + eval_poly(&self.normalized, (x - self.center) / self.scale)
    }
}

fn poly_fit(xs: &[f64], ys: &[f64], deg: usize) -> Option<Polynomial> {
    let n = xs.len();
    let m = deg + 1;
    if n <= deg || deg == 0 {
        return None;
    }
    let mu_x = xs.iter().sum::<f64>() / n as f64;
    let mu_y = ys.iter().sum::<f64>() / n as f64;
    let var_x = xs.iter().map(|&x| (x - mu_x).powi(2)).sum::<f64>() / n as f64;
    let sx = var_x.sqrt();
    if !sx.is_finite() || sx <= 1e-15 * mu_x.abs() || sx <= f64::MIN_POSITIVE {
        return None;
    }

    if deg == 1 {
        let mut suu = 0.0;
        let mut suv = 0.0;
        for (&x, &y) in xs.iter().zip(ys.iter()) {
            let u = (x - mu_x) / sx;
            let v = y - mu_y;
            suu += u * u;
            suv += u * v;
        }
        if !suu.is_finite() || suu < 1e-14 {
            return None;
        }
        let k = (suv / suu) / sx;
        let b = mu_y - k * mu_x;
        if !k.is_finite() || !b.is_finite() {
            return None;
        }
        let rss: f64 = xs
            .iter()
            .zip(ys.iter())
            .map(|(&x, &y)| (y - (mu_y + k * (x - mu_x))).powi(2))
            .sum();
        let dof = (n as f64 - 2.0).max(1.0);
        let sigma2 = rss / dof;
        let denom = sx * sx * suu;
        let se_k = (sigma2 / denom).max(0.0).sqrt();
        let se_b = (sigma2 * (1.0 / n as f64 + (mu_x * mu_x) / denom))
            .max(0.0)
            .sqrt();
        return Some(Polynomial {
            coeffs: vec![b, k],
            se: vec![se_b, se_k],
            center: mu_x,
            scale: 1.0,
            offset: mu_y,
            normalized: vec![0.0, k],
        });
    }

    let mut a: Vec<Vec<f64>> = xs
        .iter()
        .map(|&x| {
            let u = (x - mu_x) / sx;
            let mut row = vec![1.0; m];
            for p in 1..m {
                row[p] = row[p - 1] * u;
            }
            row
        })
        .collect();
    let mut rhs: Vec<f64> = ys.iter().map(|&y| y - mu_y).collect();

    for col in 0..m {
        let mut norm_sq = 0.0;
        for r in col..n {
            norm_sq += a[r][col] * a[r][col];
        }
        let norm = norm_sq.sqrt();
        if !norm.is_finite() || norm < 1e-14 {
            return None;
        }
        let sign = if a[col][col] >= 0.0 { 1.0 } else { -1.0 };
        let mut v = vec![0.0; n - col];
        v[0] = a[col][col] + sign * norm;
        let mut v_norm_sq = v[0] * v[0];
        for r in (col + 1)..n {
            v[r - col] = a[r][col];
            v_norm_sq += v[r - col] * v[r - col];
        }
        if v_norm_sq < 1e-30 {
            continue;
        }
        let beta = 2.0 / v_norm_sq;
        for j in col..m {
            let mut dot = 0.0;
            for r in col..n {
                dot += v[r - col] * a[r][j];
            }
            let sc = beta * dot;
            for r in col..n {
                a[r][j] -= sc * v[r - col];
            }
        }
        let mut dot_rhs = 0.0;
        for r in col..n {
            dot_rhs += v[r - col] * rhs[r];
        }
        let sc_rhs = beta * dot_rhs;
        for r in col..n {
            rhs[r] -= sc_rhs * v[r - col];
        }
    }

    let mut r_max = 0.0f64;
    let mut r_min = f64::INFINITY;
    for i in 0..m {
        let ad = a[i][i].abs();
        r_max = r_max.max(ad);
        r_min = r_min.min(ad);
    }
    if !r_max.is_finite() || r_max < 1e-14 || r_min / r_max < 1e-12 {
        return None;
    }

    let mut gamma = vec![0.0; m];
    for i in (0..m).rev() {
        let mut s = rhs[i];
        for j in (i + 1)..m {
            s -= a[i][j] * gamma[j];
        }
        gamma[i] = s / a[i][i];
        if !gamma[i].is_finite() {
            return None;
        }
    }

    let rss: f64 = xs
        .iter()
        .zip(ys.iter())
        .map(|(&x, &y)| {
            let u = (x - mu_x) / sx;
            let mut acc = 0.0;
            for &g in gamma.iter().rev() {
                acc = acc * u + g;
            }
            (y - (mu_y + acc)).powi(2)
        })
        .sum();
    let dof = (n as f64 - m as f64).max(1.0);
    let sigma2 = rss / dof;

    let mut r_inv = vec![vec![0.0; m]; m];
    for i in (0..m).rev() {
        r_inv[i][i] = 1.0 / a[i][i];
        for j in (i + 1)..m {
            let mut s = 0.0;
            for k in (i + 1)..=j {
                s -= a[i][k] * r_inv[k][j];
            }
            r_inv[i][j] = s / a[i][i];
        }
    }
    let mut cov_u = vec![vec![0.0; m]; m];
    for i in 0..m {
        for j in 0..m {
            let mut s = 0.0;
            for k in i.max(j)..m {
                s += r_inv[i][k] * r_inv[j][k];
            }
            cov_u[i][j] = sigma2 * s;
        }
    }

    let mut t = vec![vec![0.0; m]; m];
    for p in 0..m {
        let inv_sp = sx.powi(-(p as i32));
        for j in 0..=p {
            t[j][p] = binomial(p, j) * (-mu_x).powi((p - j) as i32) * inv_sp;
        }
    }
    let mut coeffs = vec![0.0; m];
    for j in 0..m {
        let mut s = 0.0;
        for p in j..m {
            s += t[j][p] * gamma[p];
        }
        coeffs[j] = s;
    }
    coeffs[0] += mu_y;
    if coeffs.iter().any(|c| !c.is_finite()) {
        return None;
    }
    let mut std_err = vec![0.0; m];
    for j in 0..m {
        let mut v = 0.0;
        for p in j..m {
            let mut row_dot = 0.0;
            for q in j..m {
                row_dot += cov_u[p][q] * t[j][q];
            }
            v += t[j][p] * row_dot;
        }
        std_err[j] = v.max(0.0).sqrt();
    }
    Some(Polynomial {
        coeffs,
        se: std_err,
        center: mu_x,
        scale: sx,
        offset: mu_y,
        normalized: gamma,
    })
}

/// Weighted Least Squares (inverse-variance weights w_i = 1 / sigma_i^2)
/// solved in centered/scaled coordinates via Householder QR.
/// Covariance uses exact known sigma (`absolute_sigma = true`), so chi2/dof is reported directly.
fn poly_fit_weighted(xs: &[f64], ys: &[f64], sigmas: &[f64], deg: usize) -> Option<(Polynomial, f64, Option<f64>)> {
    let n = xs.len();
    let m = deg + 1;
    if n < m || n != ys.len() || n != sigmas.len() || deg == 0 {
        return None;
    }
    if sigmas.iter().any(|&s| !s.is_finite() || s <= 0.0) {
        return None;
    }
    let s_max = sigmas.iter().copied().fold(0.0_f64, f64::max);
    // Normalize sigmas by s_max so extreme units (e.g. 1e-12 A) do not overflow w_i = 1/sigma^2.
    let s_norm: Vec<f64> = sigmas.iter().map(|&s| s / s_max).collect();
    let ws: Vec<f64> = s_norm.iter().map(|&s| 1.0 / (s * s)).collect();
    let w_sum: f64 = ws.iter().sum();
    if !w_sum.is_finite() || w_sum <= 0.0 {
        return None;
    }
    let mu_x = xs.iter().zip(&ws).map(|(&x, &w)| w * x).sum::<f64>() / w_sum;
    let mu_y = ys.iter().zip(&ws).map(|(&y, &w)| w * y).sum::<f64>() / w_sum;
    let var_x = xs.iter().zip(&ws).map(|(&x, &w)| w * (x - mu_x).powi(2)).sum::<f64>() / w_sum;
    let sx = var_x.sqrt();
    if !sx.is_finite() || sx <= 1e-15 * mu_x.abs() || sx <= f64::MIN_POSITIVE {
        return None;
    }

    let mut a: Vec<Vec<f64>> = xs
        .iter()
        .zip(&s_norm)
        .map(|(&x, &sn)| {
            let inv_s = 1.0 / sn;
            let u = (x - mu_x) / sx;
            let mut row = vec![inv_s; m];
            for p in 1..m {
                row[p] = row[p - 1] * u;
            }
            row
        })
        .collect();
    let mut rhs: Vec<f64> = ys
        .iter()
        .zip(&s_norm)
        .map(|(&y, &sn)| (y - mu_y) / sn)
        .collect();

    for col in 0..m {
        let mut norm_sq = 0.0;
        for r in col..n {
            norm_sq += a[r][col] * a[r][col];
        }
        let norm = norm_sq.sqrt();
        if !norm.is_finite() || norm < 1e-14 {
            return None;
        }
        let sign = if a[col][col] >= 0.0 { 1.0 } else { -1.0 };
        let mut v = vec![0.0; n - col];
        v[0] = a[col][col] + sign * norm;
        let mut v_norm_sq = v[0] * v[0];
        for r in (col + 1)..n {
            v[r - col] = a[r][col];
            v_norm_sq += v[r - col] * v[r - col];
        }
        if v_norm_sq < 1e-30 {
            continue;
        }
        let beta = 2.0 / v_norm_sq;
        for j in col..m {
            let mut dot = 0.0;
            for r in col..n {
                dot += v[r - col] * a[r][j];
            }
            let sc = beta * dot;
            for r in col..n {
                a[r][j] -= sc * v[r - col];
            }
        }
        let mut dot_rhs = 0.0;
        for r in col..n {
            dot_rhs += v[r - col] * rhs[r];
        }
        let sc_rhs = beta * dot_rhs;
        for r in col..n {
            rhs[r] -= sc_rhs * v[r - col];
        }
    }

    let mut r_max = 0.0_f64;
    let mut r_min = f64::INFINITY;
    for i in 0..m {
        let ad = a[i][i].abs();
        r_max = r_max.max(ad);
        r_min = r_min.min(ad);
    }
    if !r_max.is_finite() || r_max < 1e-14 || r_min / r_max < 1e-12 {
        return None;
    }

    let mut gamma = vec![0.0; m];
    for i in (0..m).rev() {
        let mut s = rhs[i];
        for j in (i + 1)..m {
            s -= a[i][j] * gamma[j];
        }
        gamma[i] = s / a[i][i];
        if !gamma[i].is_finite() {
            return None;
        }
    }

    let chi2: f64 = xs
        .iter()
        .zip(ys.iter())
        .zip(sigmas.iter())
        .map(|((&x, &y), &sig)| {
            let u = (x - mu_x) / sx;
            let mut acc = 0.0;
            for &g in gamma.iter().rev() {
                acc = acc * u + g;
            }
            ((y - (mu_y + acc)) / sig).powi(2)
        })
        .sum();
    let dof = n.saturating_sub(m);
    let red_chi2 = if dof > 0 { Some(chi2 / dof as f64) } else { None };

    // Because rows were divided by sigma_i / s_max, exact covariance is s_max^2 * R^{-1} R^{-T}.
    let mut r_inv = vec![vec![0.0; m]; m];
    for i in (0..m).rev() {
        r_inv[i][i] = 1.0 / a[i][i];
        for j in (i + 1)..m {
            let mut s = 0.0;
            for k in (i + 1)..=j {
                s -= a[i][k] * r_inv[k][j];
            }
            r_inv[i][j] = s / a[i][i];
        }
    }
    let s_max2 = s_max * s_max;
    let mut cov_u = vec![vec![0.0; m]; m];
    for i in 0..m {
        for j in 0..m {
            let mut s = 0.0;
            for k in i.max(j)..m {
                s += r_inv[i][k] * r_inv[j][k];
            }
            cov_u[i][j] = s_max2 * s;
        }
    }

    let mut t = vec![vec![0.0; m]; m];
    for p in 0..m {
        let inv_sp = sx.powi(-(p as i32));
        for j in 0..=p {
            t[j][p] = binomial(p, j) * (-mu_x).powi((p - j) as i32) * inv_sp;
        }
    }
    let mut coeffs = vec![0.0; m];
    for j in 0..m {
        let mut s = 0.0;
        for p in j..m {
            s += t[j][p] * gamma[p];
        }
        coeffs[j] = s;
    }
    coeffs[0] += mu_y;
    if coeffs.iter().any(|c| !c.is_finite()) {
        return None;
    }
    let mut std_err = vec![0.0; m];
    for j in 0..m {
        let mut v = 0.0;
        for p in j..m {
            let mut row_dot = 0.0;
            for q in j..m {
                row_dot += cov_u[p][q] * t[j][q];
            }
            v += t[j][p] * row_dot;
        }
        std_err[j] = v.max(0.0).sqrt();
    }
    Some((
        Polynomial {
            coeffs,
            se: std_err,
            center: mu_x,
            scale: sx,
            offset: mu_y,
            normalized: gamma,
        },
        chi2,
        red_chi2,
    ))
}

fn eval_poly(coeffs: &[f64], x: f64) -> f64 {
    let mut acc = 0.0;
    for &c in coeffs.iter().rev() {
        acc = acc * x + c;
    }
    acc
}

/// 自然三次样条插值
fn eval_natural_cubic_spline(xs: &[f64], ys: &[f64], query: &[f64]) -> Vec<f64> {
    let n = xs.len();
    let mut h = vec![0.0; n - 1];
    for i in 0..(n - 1) {
        h[i] = xs[i + 1] - xs[i];
    }
    let mut alpha = vec![0.0; n];
    for i in 1..(n - 1) {
        alpha[i] = (3.0 / h[i]) * (ys[i + 1] - ys[i]) - (3.0 / h[i - 1]) * (ys[i] - ys[i - 1]);
    }
    let mut l = vec![1.0; n];
    let mut mu = vec![0.0; n];
    let mut z = vec![0.0; n];
    for i in 1..(n - 1) {
        l[i] = 2.0 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1];
        mu[i] = h[i] / l[i];
        z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
    }
    let mut c = vec![0.0; n];
    let mut b = vec![0.0; n - 1];
    let mut d = vec![0.0; n - 1];
    for j in (0..(n - 1)).rev() {
        c[j] = z[j] - mu[j] * c[j + 1];
        b[j] = (ys[j + 1] - ys[j]) / h[j] - h[j] * (c[j + 1] + 2.0 * c[j]) / 3.0;
        d[j] = (c[j + 1] - c[j]) / (3.0 * h[j]);
    }
    query
        .iter()
        .map(|&qx| {
            let mut idx = 0usize;
            if qx >= xs[n - 1] {
                idx = n - 2;
            } else if qx > xs[0] {
                for i in 0..(n - 1) {
                    if qx >= xs[i] && qx <= xs[i + 1] {
                        idx = i;
                        break;
                    }
                }
            }
            let dx = qx - xs[idx];
            ys[idx] + b[idx] * dx + c[idx] * dx * dx + d[idx] * dx * dx * dx
        })
        .collect()
}

fn calc_stats(ys: &[f64], preds: &[f64]) -> (f64, f64) {
    let n = ys.len() as f64;
    if n == 0.0 {
        return (0.0, 0.0);
    }
    let scale = ys.iter().zip(preds).fold(0.0_f64, |scale, (&y, &p)| {
        scale.max((y - ys[0]).abs()).max((y - p).abs())
    });
    if scale == 0.0 {
        return (1.0, 0.0);
    }
    let mean = ys.iter().map(|y| (y - ys[0]) / scale).sum::<f64>() / n;
    let ss_tot: f64 = ys.iter().map(|y| ((y - ys[0]) / scale - mean).powi(2)).sum();
    let ss_res: f64 = ys.iter().zip(preds).map(|(y, p)| ((y - p) / scale).powi(2)).sum();
    let r2 = if ss_tot == 0.0 { 0.0 } else { 1.0 - ss_res / ss_tot };
    let rmse = (ss_res / n).sqrt() * scale;
    (r2, rmse)
}

fn calc_weighted_stats(ys: &[f64], preds: &[f64], sigmas: &[f64]) -> (f64, f64) {
    let n = ys.len();
    if n == 0 || preds.len() != n || sigmas.len() != n {
        return (0.0, 0.0);
    }
    let s_max = sigmas.iter().copied().fold(0.0_f64, f64::max);
    if !s_max.is_finite() || s_max <= 0.0 {
        return calc_stats(ys, preds);
    }
    let ws: Vec<f64> = sigmas.iter().map(|&s| {
        let sn = s / s_max;
        1.0 / (sn * sn)
    }).collect();
    let w_sum: f64 = ws.iter().sum();
    if !w_sum.is_finite() || w_sum <= 0.0 {
        return calc_stats(ys, preds);
    }
    let w_mean = ys.iter().zip(&ws).map(|(&y, &w)| w * y).sum::<f64>() / w_sum;
    let ss_tot: f64 = ys.iter().zip(&ws).map(|(&y, &w)| w * (y - w_mean).powi(2)).sum();
    let ss_res: f64 = ys.iter().zip(preds).zip(&ws).map(|((&y, &p), &w)| w * (y - p).powi(2)).sum();
    let r2 = if ss_tot == 0.0 { 1.0 } else { 1.0 - ss_res / ss_tot };
    let rmse = (ss_res / w_sum).sqrt();
    (r2, rmse)
}

fn fmt_num(v: f64) -> String {
    if v.abs() >= 1e4 || (v.abs() > 0.0 && v.abs() < 1e-3) {
        format!("{:.3e}", v)
    } else {
        format!("{:.4}", v)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

pub fn compute_fit(req: FitRequest) -> FitResult {
    let mut xs = Vec::new();
    let mut ys = Vec::new();
    let mut sigs: Option<Vec<f64>> = req.sigma.as_ref().map(|_| Vec::new());
    for (i, (&x, &y)) in req.x.iter().zip(req.y.iter()).enumerate() {
        if !req.excluded_indices.contains(&i) && x.is_finite() && y.is_finite() {
            xs.push(x);
            ys.push(y);
            if let (Some(src), Some(dst)) = (req.sigma.as_ref(), sigs.as_mut()) {
                if let Some(&sv) = src.get(i) {
                    dst.push(sv);
                }
            }
        }
    }
    let empty = FitResult {
        fit_x: vec![],
        fit_y: vec![],
        residuals: vec![],
        formula_plain: String::new(),
        formula_latex: String::new(),
        r2: None,
        rmse: None,
        params_summary: String::new(),
        warning: None,
        metadata:serde_json::Value::Null,
    };
    if req.x.len() != req.y.len() {
        return FitResult {
            warning: Some("X 与 Y 数据长度不一致".into()),
            ..empty
        };
    }
    if let Some(ref raw_sig) = req.sigma {
        if raw_sig.len() != req.x.len() {
            return FitResult {
                warning: Some("误差数组长度与数据长度不一致".into()),
                ..empty
            };
        }
    }
    if xs.len() < 2 {
        return empty;
    }

    let samples = req.samples.unwrap_or(240).clamp(40, 600);
    let min_x = xs.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_x = xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let mut x0 = min_x - req.extend_left.max(0.0);
    let x1 = max_x + req.extend_right.max(0.0);
    let mut warning = None;

    if (req.log_x && !req.polar) || req.fit_type == "log" || req.fit_type == "power" {
        if x0 <= 0.0 {
            x0 = (min_x.max(1e-6)) * 0.2;
            warning = Some("前延伸触及 X ≤ 0，已在正半轴自动截断".to_string());
        }
    }

    let grid_x: Vec<f64> = if req.log_x && !req.polar && x0 > 0.0 && x1 > x0 {
        let l0 = x0.log10();
        let l1 = x1.log10();
        (0..samples)
            .map(|i| 10f64.powf(l0 + (l1 - l0) * (i as f64) / ((samples - 1) as f64)))
            .collect()
    } else {
        (0..samples)
            .map(|i| x0 + (x1 - x0) * (i as f64) / ((samples - 1) as f64))
            .collect()
    };

    match req.fit_type.as_str() {
        "linear" | "poly" => {
            let deg = if req.fit_type == "linear" {
                1
            } else {
                req.degree.clamp(1, 8)
            };
            let fitted = if let Some(ref sigma_vec) = sigs {
                poly_fit_weighted(&xs, &ys, sigma_vec, deg)
                    .map(|(m, chi2, rchi2)| (m, Some((chi2, rchi2))))
            } else {
                poly_fit(&xs, &ys, deg).map(|m| (m, None))
            };
            if let Some((model, w_stats)) = fitted {
                let (coeffs, se) = (&model.coeffs, &model.se);
                let fit_y: Vec<f64> = grid_x.iter().map(|&x| model.predict(x)).collect();
                let preds: Vec<f64> = xs.iter().map(|&x| model.predict(x)).collect();
                let residuals: Vec<f64> = req
                    .x
                    .iter()
                    .zip(req.y.iter())
                    .map(|(&x, &y)| y - model.predict(x))
                    .collect();
                let (r2_unweighted, rmse_unweighted) = calc_stats(&ys, &preds);
                let (r2, rmse) = if let Some(ref sigma_vec) = sigs {
                    if w_stats.is_some() {
                        calc_weighted_stats(&ys, &preds, sigma_vec)
                    } else {
                        (r2_unweighted, rmse_unweighted)
                    }
                } else {
                    (r2_unweighted, rmse_unweighted)
                };
                let is_wls = w_stats.is_some();

                let (formula_plain, formula_latex, mut params_summary) = if deg == 1 {
                    let b = coeffs[0];
                    let k = coeffs[1];
                    let sign = if b >= 0.0 { "+" } else { "-" };
                    let plain = format!("y = {}x {} {}", fmt_num(k), sign, fmt_num(b.abs()));
                    let latex = format!("y = {}x {} {}", fmt_num(k), sign, fmt_num(b.abs()));
                    let summary = if !is_wls && xs.len() <= 2 {
                        "残差自由度为 0，无法估计标准误".into()
                    } else {
                        format!(
                            "k = {} ± {}, b = {} ± {}",
                            fmt_num(k),
                            fmt_num(se[1]),
                            fmt_num(b),
                            fmt_num(se[0])
                        )
                    };
                    (plain, latex, summary)
                } else {
                    let mut parts_p = Vec::new();
                    let mut parts_l = Vec::new();
                    for p in (0..=deg).rev() {
                        let c = coeffs[p];
                        if c == 0.0 && deg > 0 {
                            continue;
                        }
                        let prefix = if parts_p.is_empty() {
                            if c < 0.0 {
                                "-"
                            } else {
                                ""
                            }
                        } else if c < 0.0 {
                            " - "
                        } else {
                            " + "
                        };
                        let mag = fmt_num(c.abs());
                        let (tp, tl) = match p {
                            0 => (format!("{}{}", prefix, mag), format!("{}{}", prefix, mag)),
                            1 => (format!("{}{}x", prefix, mag), format!("{}{}x", prefix, mag)),
                            _ => (
                                format!("{}{}x^{}", prefix, mag, p),
                                format!("{}{}x^{{{}}}", prefix, mag, p),
                            ),
                        };
                        parts_p.push(tp);
                        parts_l.push(tl);
                    }
                    let plain = format!("y = {}", parts_p.join(""));
                    let latex = format!("y = {}", parts_l.join(""));
                    (plain, latex, format!("{} 次多项式最小二乘", deg))
                };

                let mut metadata = model.metadata(&req.fit_type, xs.len(), is_wls);
                if let Some((chi2, rchi2)) = w_stats {
                    metadata["method"] = serde_json::json!("weighted_least_squares");
                    metadata["weighted"] = serde_json::json!(true);
                    metadata["chi2"] = serde_json::json!(chi2);
                    metadata["r2Weighted"] = serde_json::json!(r2);
                    metadata["r2Unweighted"] = serde_json::json!(r2_unweighted);
                    metadata["reducedChi2"] = match rchi2 {
                        Some(rc) => serde_json::json!(rc),
                        None => serde_json::Value::Null,
                    };
                    if let Some(rc) = rchi2 {
                        params_summary = format!("{params_summary}, χ²_red = {}", fmt_num(rc));
                    }
                }

                FitResult {
                    fit_x: grid_x,
                    fit_y,
                    residuals,
                    formula_plain,
                    formula_latex,
                    r2: Some(r2),
                    rmse: Some(rmse),
                    params_summary,
                    metadata,
                    warning,
                }
            } else {
                FitResult {
                    warning: Some("有效数据点不足以完成拟合".to_string()),
                    ..empty
                }
            }
        }
        "exp" => {
            if sigs.is_some() && warning.is_none() {
                warning = Some("加权最小二乘仅支持 linear 与 poly 拟合，当前已忽略误差权重".to_string());
            }
            if ys.iter().any(|&y| y <= 0.0) {
                return FitResult {
                    warning: Some("指数拟合要求所有有效点 Y > 0".to_string()),
                    ..empty
                };
            }
            let lny: Vec<f64> = ys.iter().map(|y| y.ln()).collect();
            if let Some(model) = poly_fit(&xs, &lny, 1) {
                let (coeffs, se) = (&model.coeffs, &model.se);
                let a = coeffs[0].exp();
                let b = coeffs[1];
                let fit_y: Vec<f64> = grid_x.iter().map(|&x| model.predict(x).exp()).collect();
                let preds: Vec<f64> = xs.iter().map(|&x| model.predict(x).exp()).collect();
                let residuals: Vec<f64> = req
                    .x
                    .iter()
                    .zip(req.y.iter())
                    .map(|(&x, &y)| y - model.predict(x).exp())
                    .collect();
                let (r2, rmse) = calc_stats(&ys, &preds);
                FitResult {
                    fit_x: grid_x,
                    fit_y,
                    residuals,
                    formula_plain: format!("y = {} · e^({}x)", fmt_num(a), fmt_num(b)),
                    formula_latex: format!("y = {} e^{{{}x}}", fmt_num(a), fmt_num(b)),
                    r2: Some(r2),
                    rmse: Some(rmse),
                    params_summary: if xs.len() <= 2 {
                        "残差自由度为 0，无法估计标准误".into()
                    } else {
                        format!("a = {}, b = {} ± {}", fmt_num(a), fmt_num(b), fmt_num(se[1]))
                    },
                    metadata:model.metadata(&req.fit_type,xs.len(),false),
                    warning,
                }
            } else {
                empty
            }
        }
        "log" => {
            if sigs.is_some() && warning.is_none() {
                warning = Some("加权最小二乘仅支持 linear 与 poly 拟合，当前已忽略误差权重".to_string());
            }
            if xs.iter().any(|&x| x <= 0.0) {
                return FitResult {
                    warning: Some("对数拟合要求所有有效点 X > 0".to_string()),
                    ..empty
                };
            }
            let lnx: Vec<f64> = xs.iter().map(|x| x.ln()).collect();
            if let Some(model) = poly_fit(&lnx, &ys, 1) {
                let (coeffs, se) = (&model.coeffs, &model.se);
                let b = coeffs[0];
                let a = coeffs[1];
                let fit_y: Vec<f64> = grid_x.iter().map(|&x| model.predict(x.ln())).collect();
                let preds: Vec<f64> = xs.iter().map(|&x| model.predict(x.ln())).collect();
                let residuals: Vec<f64> = req
                    .x
                    .iter()
                    .zip(req.y.iter())
                    .map(|(&x, &y)| if x > 0.0 { y - (model.predict(x.ln())) } else { 0.0 })
                    .collect();
                let (r2, rmse) = calc_stats(&ys, &preds);
                let sign = if b >= 0.0 { "+" } else { "-" };
                FitResult {
                    fit_x: grid_x,
                    fit_y,
                    residuals,
                    formula_plain: format!("y = {} ln(x) {} {}", fmt_num(a), sign, fmt_num(b.abs())),
                    formula_latex: format!("y = {} \\ln(x) {} {}", fmt_num(a), sign, fmt_num(b.abs())),
                    r2: Some(r2),
                    rmse: Some(rmse),
                    params_summary: if xs.len() <= 2 {
                        "残差自由度为 0，无法估计标准误".into()
                    } else {
                        format!(
                            "a = {} ± {}, b = {} ± {}",
                            fmt_num(a),
                            fmt_num(se[1]),
                            fmt_num(b),
                            fmt_num(se[0])
                        )
                    },
                    metadata:model.metadata(&req.fit_type,xs.len(),false),
                    warning,
                }
            } else {
                empty
            }
        }
        "power" => {
            if sigs.is_some() && warning.is_none() {
                warning = Some("加权最小二乘仅支持 linear 与 poly 拟合，当前已忽略误差权重".to_string());
            }
            if xs.iter().any(|&x| x <= 0.0) || ys.iter().any(|&y| y <= 0.0) {
                return FitResult {
                    warning: Some("幂函数拟合要求有效点 X > 0 且 Y > 0".to_string()),
                    ..empty
                };
            }
            let lnx: Vec<f64> = xs.iter().map(|x| x.ln()).collect();
            let lny: Vec<f64> = ys.iter().map(|y| y.ln()).collect();
            if let Some(model) = poly_fit(&lnx, &lny, 1) {
                let (coeffs, se) = (&model.coeffs, &model.se);
                let a = coeffs[0].exp();
                let b = coeffs[1];
                let fit_y: Vec<f64> = grid_x.iter().map(|&x| model.predict(x.ln()).exp()).collect();
                let preds: Vec<f64> = xs.iter().map(|&x| model.predict(x.ln()).exp()).collect();
                let residuals: Vec<f64> = req
                    .x
                    .iter()
                    .zip(req.y.iter())
                    .map(|(&x, &y)| {
                        if x > 0.0 {
                            y - model.predict(x.ln()).exp()
                        } else {
                            0.0
                        }
                    })
                    .collect();
                let (r2, rmse) = calc_stats(&ys, &preds);
                FitResult {
                    fit_x: grid_x,
                    fit_y,
                    residuals,
                    formula_plain: format!("y = {} · x^({})", fmt_num(a), fmt_num(b)),
                    formula_latex: format!("y = {} x^{{{}}}", fmt_num(a), fmt_num(b)),
                    r2: Some(r2),
                    rmse: Some(rmse),
                    params_summary: if xs.len() <= 2 {
                        "残差自由度为 0，无法估计标准误".into()
                    } else {
                        format!("a = {}, b = {} ± {}", fmt_num(a), fmt_num(b), fmt_num(se[1]))
                    },
                    metadata:model.metadata(&req.fit_type,xs.len(),false),
                    warning,
                }
            } else {
                empty
            }
        }
        "spline" => {
            let mut pairs: Vec<(f64, f64)> = xs.into_iter().zip(ys).collect();
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            let x_span = pairs
                .first()
                .zip(pairs.last())
                .map(|(a, b)| (b.0 - a.0).abs())
                .unwrap_or(0.0);
            let tol = (x_span * 1e-12).max(f64::MIN_POSITIVE);
            let mut ux = Vec::new();
            let mut uy = Vec::new();
            for (x, y) in pairs {
                if ux.last().map_or(true, |&prev: &f64| (x - prev).abs() > tol) {
                    ux.push(x);
                    uy.push(y);
                }
            }
            if ux.len() < 4 {
                return FitResult {
                    warning: Some("平滑样条需至少 4 个不同 X 值，已降级为折线".to_string()),
                    ..empty
                };
            }
            let fit_y = eval_natural_cubic_spline(&ux, &uy, &grid_x);
            FitResult {
                fit_x: grid_x,
                fit_y,
                residuals: vec![0.0; req.x.len()],
                formula_plain: "自然三次样条平滑插值 (C² 连续)".to_string(),
                formula_latex: "S_3(x)\\text{ (Natural Cubic Spline)}".to_string(),
                r2: None,
                rmse: None,
                params_summary: format!("{} 个插值节点", ux.len()),
                metadata:serde_json::Value::Null,
                warning,
            }
        }
        _ => empty,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_cubic_uses_fitted_basis() {
        let xs: Vec<_> = (0..20).map(|i| 1.7e9 + i as f64).collect();
        let ys: Vec<_> = xs
            .iter()
            .map(|x| {
                let t = x - 1.7e9;
                3.0 + t * (0.4 + t * (-0.05 + 0.002 * t))
            })
            .collect();
        let model = poly_fit(&xs, &ys, 3).unwrap();
        for (&x, &y) in xs.iter().zip(&ys) {
            assert!((model.predict(x) - y).abs() < 1e-10);
        }
    }

    #[test]
    fn weighted_least_squares_ignores_noisy_outlier() {
        let xs = vec![0.0, 1.0, 2.0, 3.0, 4.0];
        let ys = vec![1.0, 3.0, 5.0, 7.0, 19.0]; // last point is noisy outlier
        let sigs = vec![0.01, 0.01, 0.01, 0.01, 10.0];
        let res = compute_fit(FitRequest {
            x: xs.clone(),
            y: ys.clone(),
            sigma: Some(sigs.clone()),
            excluded_indices: vec![],
            fit_type: "linear".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert_eq!(res.metadata["method"], "weighted_least_squares");
        assert_eq!(res.metadata["weighted"], true);
        let k = res.metadata["parameters"]["slope"]["value"].as_f64().unwrap();
        let b = res.metadata["parameters"]["intercept"]["value"].as_f64().unwrap();
        assert!((k - 2.0).abs() < 1e-3, "WLS slope should ignore noisy outlier, got {k}");
        assert!((b - 1.0).abs() < 1e-3, "WLS intercept got {b}");
        assert!(res.metadata["chi2"].as_f64().unwrap() > 0.9 && res.metadata["chi2"].as_f64().unwrap() < 1.2);
        assert!(res.metadata["reducedChi2"].as_f64().is_some());

        // Shift invariance under Unix timestamp offset
        let xs_shift: Vec<f64> = xs.iter().map(|x| x + 1.7e9).collect();
        let (m2, chi2_2, _) = poly_fit_weighted(&xs_shift, &ys, &sigs, 1).unwrap();
        assert!((m2.coeffs[1] - k).abs() < 1e-7);
        assert!((chi2_2 - res.metadata["chi2"].as_f64().unwrap()).abs() < 1e-6);
    }

    #[test]
    fn parses_constant_fractions_and_chinese_delimiters() {
        let vals = parse_series_with_constants("0, p/2, p, 3p/2, 2p").unwrap();
        let expected = [0.0, PI / 2.0, PI, 1.5 * PI, 2.0 * PI];
        assert_eq!(vals.len(), expected.len());
        for (a, b) in vals.iter().zip(expected) {
            assert!((a - b).abs() < 1e-12, "{a} vs {b}");
        }

        let cn = parse_series_with_constants("0，π/2；-3pi/4  2.5e/2").unwrap();
        assert!((cn[0] - 0.0).abs() < 1e-12);
        assert!((cn[1] - PI / 2.0).abs() < 1e-12);
        assert!((cn[2] - (-0.75 * PI)).abs() < 1e-12);
        assert!((cn[3] - 1.25 * E).abs() < 1e-12);

        let sci = parse_series_with_constants("1e-3, -2.5").unwrap();
        assert_eq!(sci, vec![1e-3, -2.5]);

        assert!(parse_series_with_constants("p/0").is_err());
        assert!(parse_series_with_constants("abc").is_err());
        assert!(parse_series_with_constants("1/2").is_err());
    }

    #[test]
    fn tiny_scale_linear_and_spline_and_wls_absolute_sigma() {
        let lin = compute_fit(FitRequest {
            x: vec![1e-16, 2e-16, 3e-16, 4e-16],
            y: vec![2e-16, 4e-16, 6e-16, 8e-16],
            sigma: None,
            excluded_indices: vec![],
            fit_type: "linear".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert!((lin.metadata["parameters"]["slope"]["value"].as_f64().unwrap() - 2.0).abs() < 1e-8);

        let spl = compute_fit(FitRequest {
            x: vec![1e-13, 2e-13, 3e-13, 4e-13, 5e-13],
            y: vec![0.0, 1.0, 0.0, -1.0, 0.0],
            sigma: None,
            excluded_indices: vec![],
            fit_type: "spline".into(),
            degree: 3,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert!(spl.warning.is_none(), "unexpected spline warning: {:?}", spl.warning);
        assert!(!spl.fit_y.is_empty());

        // 2-point WLS (dof = 0) with known sigma still reports stdError & normal z=1.96 ci95
        let w2 = compute_fit(FitRequest {
            x: vec![0.0, 1.0],
            y: vec![1.0, 3.0],
            sigma: Some(vec![0.1, 0.1]),
            excluded_indices: vec![],
            fit_type: "linear".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        let se_k = w2.metadata["parameters"]["slope"]["stdError"].as_f64().unwrap();
        let ci = w2.metadata["parameters"]["slope"]["ci95"].as_array().unwrap();
        assert!((se_k - (0.02_f64).sqrt()).abs() < 1e-9);
        assert!(((ci[1].as_f64().unwrap() - ci[0].as_f64().unwrap()) / 2.0 - 1.959963984540054 * se_k).abs() < 1e-9);
        assert!(!w2.params_summary.contains("无法估计"));

        // Short sigma warns explicitly instead of "有效数据点不足"
        let short = compute_fit(FitRequest {
            x: vec![0.0, 1.0, 2.0],
            y: vec![1.0, 3.0, 5.0],
            sigma: Some(vec![0.1, 0.1]),
            excluded_indices: vec![],
            fit_type: "linear".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert!(short.warning.as_deref().unwrap_or("").contains("长度"));

        // exp with sigma emits explicit warning
        let exp_w = compute_fit(FitRequest {
            x: vec![0.0, 1.0, 2.0],
            y: vec![1.0, 2.718, 7.389],
            sigma: Some(vec![0.1, 0.1, 0.1]),
            excluded_indices: vec![],
            fit_type: "exp".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert!(exp_w.warning.as_deref().unwrap_or("").contains("忽略"));

        // Weighted R^2 on outlier dataset stays high (~0.9999), while r2Unweighted is preserved
        let out_w = compute_fit(FitRequest {
            x: vec![0.0, 1.0, 2.0, 3.0, 4.0, 5.0],
            y: vec![1.02, 2.98, 5.01, 6.99, 9.02, 2.0],
            sigma: Some(vec![0.12, 0.12, 0.12, 0.12, 0.12, 6.0]),
            excluded_indices: vec![],
            fit_type: "linear".into(),
            degree: 1,
            extend_left: 0.0,
            extend_right: 0.0,
            log_x: false,
            polar: false,
            samples: None,
        });
        assert!(out_w.r2.unwrap() > 0.999, "expected high weighted R^2, got {:?}", out_w.r2);
        assert!(out_w.metadata["r2Unweighted"].as_f64().unwrap() < 0.0);
    }
}

#[test]
fn r2_is_unit_invariant() {
    for k in [1.0, 1e-12, 1e-180, 1e180] {
        let (r2, rmse) = calc_stats(&[k, 3.0 * k, 3.0 * k, k], &[2.0 * k; 4]);
        assert!(r2.abs() < 1e-12 && (rmse / k - 1.0).abs() < 1e-12);
    }
}
