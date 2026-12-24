//! One reader for CSV/TSV and Excel/ODS inspection, validation and plotting.
use crate::api::{read_text_strip_bom, CellValue, ParsedCsv};
use calamine::{open_workbook_auto, Data, Reader};
use csv::{ReaderBuilder, StringRecord, Trim};
use serde_json::Value;
use std::fs::File;
use std::io::Read as _;
use std::path::Path;

pub struct Table {
    pub parsed: ParsedCsv,
    pub has_header: bool,
    pub delimiter: &'static str,
    pub skipped: usize,
    pub samples: Vec<StringRecord>,
    pub sheet_name: Option<String>,
    pub sheet_names: Vec<String>,
}

fn missing(s: &str) -> bool {
    s.is_empty() || s.eq_ignore_ascii_case("null") || s.eq_ignore_ascii_case("nan")
}

// Ignore comments only at record boundaries. A quoted note can span lines
// and may contain literal tabs, semicolons, commas and comment markers.
fn prepare(text: &str) -> Result<(String, Option<u8>, usize), String> {
    let mut buffer = String::with_capacity(text.len());
    let (mut quoted, mut skipped) = (false, 0);
    const DELIMS: [u8; 3] = [b'\t', b',', b';'];
    let mut row_counts: Vec<[usize; 3]> = Vec::new();
    let mut cur_counts = [0usize; 3];
    for line in text.trim_start_matches('\u{feff}').lines() {
        if !quoted {
            let trimmed = line.trim_start();
            if trimmed.starts_with(['#', '%']) {
                skipped += 1;
                continue;
            }
            if trimmed.is_empty() && !line.contains('\t') {
                continue;
            }
        }
        for ch in line.bytes() {
            if ch == b'"' {
                quoted = !quoted;
            } else if !quoted && row_counts.len() < 20 {
                if let Some(i) = DELIMS.iter().position(|&d| d == ch) {
                    cur_counts[i] += 1;
                }
            }
        }
        if !quoted && row_counts.len() < 20 {
            row_counts.push(cur_counts);
            cur_counts = [0usize; 3];
        }
        buffer.push_str(line);
        buffer.push('\n');
    }
    if quoted { return Err("CSV 存在未闭合的双引号".into()); }
    if buffer.is_empty() { return Err("CSV 没有有效记录".into()); }
    let delimiter = row_counts.first().and_then(|first| {
        let rest = &row_counts[1..];
        (0..DELIMS.len())
            .filter(|&i| first[i] > 0)
            .max_by_key(|&i| {
                let exact_matches = rest.iter().filter(|r| r[i] == first[i]).count();
                let consistent = rest.is_empty() || exact_matches == rest.len();
                let nonzero_rest = rest.iter().filter(|r| r[i] > 0).count();
                let total_count: usize = row_counts.iter().map(|r| r[i]).sum();
                (consistent, exact_matches, nonzero_rest, total_count, first[i], 3 - i)
            })
            .map(|i| DELIMS[i])
    });
    Ok((buffer, delimiter, skipped))
}

pub fn read(text: &str, sample_limit: usize) -> Result<Table, String> {
    let (buffer, sep, skipped) = prepare(text)?;
    let delimiter = match sep {
        Some(b'\t') => "tab", Some(b';') => ";", Some(b',') => ",", _ => "whitespace"
    };
    let mut reader = ReaderBuilder::new().has_headers(false).flexible(true)
        .trim(Trim::All).delimiter(sep.unwrap_or(b',')).from_reader(buffer.as_bytes());
    let mut record = StringRecord::new();
    let mut lines = buffer.lines();
    let whitespace = sep.is_none() && !buffer.contains('"');
    let mut next = |row: &mut StringRecord| -> Result<bool, String> {
        if whitespace {
            if let Some(line) = lines.next() {
                row.clear();
                for token in line.split_whitespace() { row.push_field(token); }
                return Ok(true);
            }
            return Ok(false);
        }
        reader.read_record(row).map_err(|e| format!("CSV 读取失败: {e}"))
    };
    if !next(&mut record)? || record.is_empty() { return Err("CSV 首行为空".into()); }
    let count = record.len();
    let has_header = record.iter().take(2).any(|s| !missing(s) && s.parse::<f64>().is_err());
    let headers = if has_header {
        record.iter().map(str::to_owned).collect()
    } else {
        (0..count).map(|i| format!("Col{i}")).collect()
    };
    let mut parsed = ParsedCsv {
        headers, columns: vec![Vec::new();count], cell_states: vec![Vec::new();count], source_rows: 0
    };
    let mut samples = Vec::new();
    let mut available = !has_header || next(&mut record)?;
    while available {
        if record.len() > count {
            return Err(format!("第 {} 条数据含 {} 列，首记录只有 {count} 列，请检查分隔符和引号",
                parsed.source_rows + 1, record.len()));
        }
        for i in 0..count {
            let raw = record.get(i).unwrap_or("");
            let (value, state) = if missing(raw) {
                (f64::NAN, CellValue::Missing)
            } else if let Some(v) = raw.parse::<f64>().ok().filter(|n| n.is_finite()) {
                (v, CellValue::Finite)
            } else {
                (f64::NAN, CellValue::Invalid)
            };
            parsed.columns[i].push(value);
            parsed.cell_states[i].push(state);
        }
        if samples.len() < sample_limit { samples.push(record.clone()); }
        parsed.source_rows += 1;
        available = next(&mut record)?;
    }
    if parsed.source_rows == 0 { return Err("CSV 缺少数据行".into()); }
    Ok(Table {
        parsed,
        has_header,
        delimiter,
        skipped,
        samples,
        sheet_name: None,
        sheet_names: Vec::new(),
    })
}

fn is_binary_spreadsheet(path: &Path) -> Option<&'static str> {
    let mut magic = [0u8; 4];
    let n = File::open(path).ok()?.read(&mut magic).ok()?;
    if n < 4 {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if magic == [0x50, 0x4b, 0x03, 0x04] {
        return match ext.as_str() {
            "ods" => Some("ods"),
            "xlsb" => Some("xlsb"),
            _ => Some("xlsx"),
        };
    }
    if magic == [0xd0, 0xcf, 0x11, 0xe0] {
        return Some("xls");
    }
    None
}

fn data_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Float(v) => format!("{v}"),
        Data::Int(v) => format!("{v}"),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => format!("{dt}"),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("{e:?}"),
    }
}

fn read_spreadsheet(
    path: &Path,
    kind: &'static str,
    sample_limit: usize,
    sheet: Option<&Value>,
) -> Result<Table, String> {
    let mut wb = open_workbook_auto(path)
        .map_err(|e| format!("打开表格文件失败 ({}): {e}", path.display()))?;
    let names: Vec<String> = wb.sheet_names().to_vec();
    if names.is_empty() {
        return Err(format!("工作簿 {} 不含任何工作表", path.display()));
    }
    let target_name = match sheet {
        None | Some(Value::Null) => names[0].clone(),
        Some(v) if v.is_u64() => {
            let idx = v.as_u64().unwrap() as usize;
            names.get(idx).cloned().ok_or_else(|| {
                format!(
                    "工作表索引 {idx} 越界（可用工作表：{}）",
                    names.join(", ")
                )
            })?
        }
        Some(v) if v.is_string() => {
            let want = v.as_str().unwrap().trim();
            names
                .iter()
                .find(|s| s.trim().eq_ignore_ascii_case(want))
                .cloned()
                .ok_or_else(|| {
                    format!(
                        "未找到工作表 '{want}'（可用工作表：{}）",
                        names.join(", ")
                    )
                })?
        }
        Some(_) => return Err("sheet 参数必须是工作表名称字符串或 0 起始整数索引".into()),
    };

    let range = wb
        .worksheet_range(&target_name)
        .map_err(|e| format!("读取工作表 '{target_name}' 失败: {e}"))?;
    let rows: Vec<&[Data]> = range
        .rows()
        .filter(|r| r.iter().any(|c| !matches!(c, Data::Empty)))
        .collect();
    if rows.is_empty() {
        return Err(format!("工作表 '{target_name}' 为空"));
    }
    let col_count = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    if col_count == 0 {
        return Err(format!("工作表 '{target_name}' 没有有效列"));
    }

    let first = rows[0];
    let has_header = first.iter().take(2).any(|cell| match cell {
        Data::Empty | Data::Float(_) | Data::Int(_) => false,
        Data::String(s) => !missing(s.trim()) && s.trim().parse::<f64>().is_err(),
        _ => true,
    });
    let headers: Vec<String> = if has_header {
        (0..col_count)
            .map(|i| {
                let txt = first.get(i).map(data_to_string).unwrap_or_default();
                if txt.is_empty() {
                    format!("Col{i}")
                } else {
                    txt
                }
            })
            .collect()
    } else {
        (0..col_count).map(|i| format!("Col{i}")).collect()
    };

    let data_rows = if has_header { &rows[1..] } else { &rows[..] };
    if data_rows.is_empty() {
        return Err(format!("工作表 '{target_name}' 缺少数据行"));
    }

    let mut parsed = ParsedCsv {
        headers,
        columns: vec![Vec::with_capacity(data_rows.len()); col_count],
        cell_states: vec![Vec::with_capacity(data_rows.len()); col_count],
        source_rows: 0,
    };
    let mut samples = Vec::new();

    for row in data_rows {
        let mut srec = if samples.len() < sample_limit {
            Some(StringRecord::new())
        } else {
            None
        };
        for i in 0..col_count {
            let cell = row.get(i).unwrap_or(&Data::Empty);
            let (value, state) = match cell {
                Data::Empty => (f64::NAN, CellValue::Missing),
                Data::Float(v) if v.is_finite() => (*v, CellValue::Finite),
                Data::Int(v) => (*v as f64, CellValue::Finite),
                Data::Float(_) => (f64::NAN, CellValue::Missing),
                Data::String(s) => {
                    let t = s.trim();
                    if missing(t) {
                        (f64::NAN, CellValue::Missing)
                    } else if let Some(v) = t.parse::<f64>().ok().filter(|n| n.is_finite()) {
                        (v, CellValue::Finite)
                    } else {
                        (f64::NAN, CellValue::Invalid)
                    }
                }
                _ => (f64::NAN, CellValue::Invalid),
            };
            parsed.columns[i].push(value);
            parsed.cell_states[i].push(state);
            if let Some(ref mut r) = srec {
                r.push_field(&data_to_string(cell));
            }
        }
        if let Some(r) = srec {
            samples.push(r);
        }
        parsed.source_rows += 1;
    }

    Ok(Table {
        parsed,
        has_header,
        delimiter: kind,
        skipped: 0,
        samples,
        sheet_name: Some(target_name),
        sheet_names: names,
    })
}

/// Auto-detect real binary spreadsheets (`.xlsx`/`.xls`/`.xlsb`/`.ods`) via magic bytes,
/// falling back to delimited text (CSV/TSV) so CSVs renamed `.xlsx` still parse properly.
pub fn read_path(path: &Path, sample_limit: usize, sheet: Option<&Value>) -> Result<Table, String> {
    if let Some(kind) = is_binary_spreadsheet(path) {
        return read_spreadsheet(path, kind, sample_limit, sheet);
    }
    let text = read_text_strip_bom(path)?;
    read(&text, sample_limit).map_err(|msg| format!("{}: {msg}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_comments_and_multiline_fields() {
        let table = read("\u{feff}% log\nx,\"U, V\",note\n\"1\",\"2.4\",\"a \"\"quoted\"\"\n# not a comment\"\n# end\n2,3,x\n", 1).unwrap();
        assert_eq!(table.skipped, 2);
        assert_eq!(table.parsed.headers[1], "U, V");
        assert_eq!(table.parsed.columns[1], [2.4, 3.0]);
        assert_eq!(&table.samples[0][2], "a \"quoted\"\n# not a comment");
    }

    #[test]
    fn empty_tsv_edges_keep_their_positions() {
        let t = read("t\tx\ty\n\t5\t\n1\tbad;cell\t3", 0).unwrap().parsed;
        assert_eq!(t.cell_states[0][0], CellValue::Missing);
        assert_eq!(t.columns[1][0],5.);
        assert_eq!(t.cell_states[2][0], CellValue::Missing);
        assert_eq!(t.columns[2][1],3.);
    }

    #[test]
    fn rejects_unclosed_or_extra_cells_and_supports_space_delimited() {
        assert!(read("x,y\n1,\"2",0).is_err());
        assert!(read("x,y\n1,2,3",0).is_err());
        assert_eq!(read("1   2\n3   4",0).unwrap().parsed.columns[1], [2.,4.]);
    }

    #[test]
    fn selects_consistent_delimiter_when_header_contains_semicolon() {
        let t = read("x,y,note;units\n1,2,a\n3,4,b", 2).unwrap();
        assert_eq!(t.delimiter, ",");
        assert_eq!(t.parsed.headers, vec!["x", "y", "note;units"]);
        assert_eq!(t.parsed.columns[0], vec![1.0, 3.0]);
        assert_eq!(t.parsed.columns[1], vec![2.0, 4.0]);

        let s = read("a;b;c\n1;2;3\n4;5;6", 2).unwrap();
        assert_eq!(s.delimiter, ";");
        assert_eq!(s.parsed.headers, vec!["a", "b", "c"]);
        assert_eq!(s.parsed.columns[2], vec![3.0, 6.0]);
    }
}
