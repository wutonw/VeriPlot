//! 完整 veriplot/v1 JSON Schema (Draft-07) 与按需分段查询接口

use serde_json::{json, Value};

pub const FULL_API_SCHEMA_JSON: &str = r##"{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://veriplot.local/schemas/veriplot-v1.json",
  "title": "VeriPlot API Document v1",
  "description": "VeriPlot（画个图吧 2.0）声明式科研绘图与定量分析指令协议：支持 CSV/Excel 直连、原始全量拟合与显示降采样解耦、WLS 加权拟合、矢量 PDF 导出、期刊预设与结构化校验。",
  "type": "object",
  "required": ["apiVersion", "mode"],
  "additionalProperties": false,
  "properties": {
    "apiVersion": { "type": "string", "enum": ["veriplot/v1"], "default": "veriplot/v1", "description": "协议版本（固定为 veriplot/v1）" },
    "mode": { "type": "string", "enum": ["2d", "stats", "3d"], "description": "绘图主模式" },
    "title": { "type": "string", "description": "图表标题（支持行内 $LaTeX$；留空可自动收紧顶部留白，适合期刊正文配图）" },
    "style": { "type": "string", "enum": ["paper", "report", "match", "nature", "ieee", "acs"], "description": "paper=出版白底, report=Seaborn 灰底, match=跟随界面, nature/ieee/acs=期刊投稿预设" },
    "palette": { "type": "string", "enum": ["default", "okabe-ito", "tol-bright", "nature", "ieee", "grayscale"], "description": "全局配色板（色盲友好 / 期刊 / 黑白打印自动切换虚线）" },
    "exportPreset": { "type": "string", "enum": ["standard", "ieee-single", "ieee-double", "square"], "description": "标准 3:2 / IEEE 单栏 3.5in / IEEE 双栏 7.16in / 1:1 方形" },
    "fontScale": { "type": "number", "minimum": 0.6, "maximum": 1.6, "description": "全局字号倍率" },
    "fontFamily": { "type": "string", "description": "可选：自定义图表主字体族名称（如 'Arial'、'Times New Roman'、'SimSun'、'Noto Sans SC'、'Microsoft YaHei'；可用 --fonts 查看当前可用字体，或用 --font-dir / VERIPLOT_FONT_DIR 加载自定义 .ttf/.otf）" },
    "theme": { "type": "string", "enum": ["light", "dark"] },
    "showGrid": { "type": "boolean" },
    "boxFrame": { "type": "boolean", "description": "true=四面封闭框（IEEE/Nature 风格），false=L 型开框" },
    "showLegend": { "type": "boolean" },
    "plot2d": {
      "type": "object",
      "additionalProperties": false,
      "description": "二维实验拟合、双 Y 轴、半/双对数、极坐标与函数仿真配置。支持 plot2d.csv 快捷多列或 series[i].csv 指定列直连。",
      "properties": {
        "csv": { "type": "string", "description": "快捷直连 CSV/TSV/TXT/XLSX/XLS/XLSB/ODS 文件路径（首列 X，其余列自动生成多条曲线）" },
        "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
        "downsample": { "type": "integer", "minimum": 0, "description": "可选：保留局部极值的渲染降采样点数上限（不影响拟合分析，默认 analysisSource='raw'）" },
        "xLabel": { "type": "string", "description": "X 轴标签，支持 $LaTeX$" },
        "yLabel": { "type": "string", "description": "左 Y 轴标签，支持 $LaTeX$" },
        "y2Label": { "type": "string", "description": "右 Y 轴标签（双 Y 轴时生效），支持 $LaTeX$" },
        "polarNegative": { "type":"string", "enum":["signed","clip"], "default":"signed", "description":"负半径默认沿反方向绘制，clip 兼容旧版归零行为" },
        "coordMode": { "type": "string", "enum": ["cartesian", "log-x", "log-y", "log-xy", "polar"], "description": "坐标系类型" },
        "logBase": { "type": ["string", "number"], "description": "对数底数，默认 10" },
        "xRange": { "oneOf": [{ "type": "null" }, { "type": "string" }, { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 }] },
        "yRange": { "oneOf": [{ "type": "null" }, { "type": "string" }, { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 }] },
        "y2Range": { "oneOf": [{ "type": "null" }, { "type": "string" }, { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 }] },
        "invertX": { "type": "boolean", "description": "反转 X 轴（如 FTIR 高波数在左、XRD）" },
        "invertY": { "type": "boolean", "description": "反转左 Y 轴" },
        "invertY2": { "type": "boolean", "description": "反转右 Y 轴" },
        "legendPos": { "type": "string", "enum": ["top-right", "top-left", "bottom-right", "bottom-left"] },
        "showResiduals": { "type": "boolean", "description": "是否绘制底部残差子图（含 ±rTick 刻度）" },
        "boldZeroAxis": { "type": "boolean", "description": "是否加粗 x=0 / y=0 零轴基准线" },
        "annotations": {
          "type": "array",
          "description": "参考线与特征峰标注",
          "items": {
            "type": "object",
            "required": ["type", "label"],
            "additionalProperties": false,
            "properties": {
              "id": { "type": "string" },
              "type": { "type": "string", "enum": ["vline", "hline", "point"] },
              "x": { "type": "number", "description": "vline / point 必填" },
              "y": { "type": "number", "description": "hline / point 必填" },
              "label": { "type": "string", "description": "标注文字，支持 $LaTeX$" },
              "color": { "type": "string" },
              "yAxis": { "type": "string", "enum": ["left", "right"] }
            }
          }
        },
        "series": {
          "type": "array",
          "description": "数据曲线或解析公式列表（至少 1 条有效曲线）",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "name": { "type": "string" },
              "color": { "type": "string" },
              "visible": { "type": "boolean" },
              "csv": { "type": "string", "description": "直连 CSV/TSV/TXT/XLSX/XLS/XLSB/ODS 文件路径" },
              "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
              "xCol": { "type": ["integer", "string"], "description": "X 列名或 0 起始列索引（默认 0）" },
              "yCol": { "type": ["integer", "string"], "description": "Y 列名或 0 起始列索引（默认 1）" },
              "errCol": { "type": ["integer", "string"], "description": "误差列名或 0 起始列索引" },
              "downsample": { "type": "integer", "minimum": 0, "description": "渲染降采样点数上限（保留极值）；分析默认仍使用完整原始数据" },
              "analysisSource": { "type": "string", "enum": ["raw", "downsampled"], "default": "raw", "description": "拟合分析数据源：raw=完整原始有效数据（默认科研推荐），downsampled=按降采样点拟合" },
              "x": { "oneOf": [{ "type": "array", "items": { "type": "number" } }, { "type": "string" }] },
              "y": { "oneOf": [{ "type": "array", "items": { "type": "number" } }, { "type": "string" }] },
              "errY": { "oneOf": [{ "type": "array", "items": { "type": "number" } }, { "type": "number" }, { "type": "string" }] },
              "fit": { "type": "string", "enum": ["line", "step", "scatter", "linear", "poly", "exp", "log", "power", "spline"], "description": "线型或拟合模型（step 适合数字 IC 时序波形）" },
              "weighted": { "type": "boolean", "description": "启用加权最小二乘 WLS (w = 1/σ²)，仅限 linear/poly 且需提供正误差 errCol/errY" },
              "degree": { "type": "integer", "minimum": 1, "maximum": 8, "description": "poly 多项式阶数" },
              "extendLeft": { "type": ["number", "string"] },
              "extendRight": { "type": ["number", "string"] },
              "formula": { "type": "string", "description": "显式函数表达式 y = f(x)" },
              "parametric": { "type": "object", "required": ["x", "y"], "additionalProperties": false, "properties": { "x": { "type": "string" }, "y": { "type": "string" } } },
              "domain": { "type": ["array", "null"], "items": { "type": ["number", "null"] }, "minItems": 2, "maxItems": 2 },
              "lineStyle": { "type": "string", "enum": ["solid", "dashed", "dotted"] },
              "lineWidth": { "type": "number", "minimum": 0.4, "maximum": 10 },
              "errorBarWidth": { "type": "number", "minimum": 0.4, "maximum": 6, "description": "误差棒线宽（默认 1.4）" },
              "markerSize": { "type": "number", "minimum": 0, "maximum": 16, "description": "0=隐藏数据点标记；>150 点未指定时自动隐藏" },
              "markerShape": { "type": "string", "enum": ["circle", "square", "triangle", "diamond", "cross"] },
              "yAxis": { "type": "string", "enum": ["left", "right"], "description": "绑定左 Y 轴或右 Y 轴" },
              "yOffset": { "type": "number", "description": "纵向错开偏移量（光谱/数字波形堆叠）" },
              "showFormula": { "type": "boolean" }
            }
          }
        }
      }
    },
    "stats": {
      "type": "object",
      "required": ["kind"],
      "additionalProperties": false,
      "description": "统计图表：分组柱状图 / 直方图（可选正态拟合）/ 饼图或环图",
      "properties": {
        "kind": { "type": "string", "enum": ["bar", "histogram", "pie"] },
        "csv": { "type": "string", "description": "直方图/饼图直连 CSV/XLSX/ODS 文件路径" },
        "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
        "col": { "type": ["integer", "string"], "description": "直方图/饼图读取的列名或索引" },
        "xLabel": { "type": "string" },
        "yLabel": { "type": "string" },
        "categories": { "type": "array", "items": { "type": "string" } },
        "series": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["values"],
            "additionalProperties": false,
            "properties": {
              "name": { "type": "string" },
              "color": { "type": "string" },
              "values": { "type": "array", "items": { "type": "number" } },
              "err": { "type": "array", "items": { "type": "number" } }
            }
          }
        },
        "values": { "type": "array", "items": { "type": "number" } },
        "bins": { "type": "integer", "minimum": 0, "maximum": 60 },
        "showNormal": { "type": "boolean" },
        "histColor": { "type": "string" },
        "pieColors": { "type": "array", "items": { "type": "string" } },
        "donut": { "type": "boolean" },
        "showPercent": { "type": "boolean" },
        "showValues": { "type": "boolean" },
        "horizontal": { "type": "boolean" }
      }
    },
    "field3d": {
      "type": "object",
      "required": ["kind"],
      "additionalProperties": false,
      "description": "三维 WebGL 平滑曲面、3D 散点轨迹与 2D 热力等高线场（注意：3D 曲面 SVG 为 hybrid 含内嵌栅格）",
      "properties": {
        "kind": { "type": "string", "enum": ["surface", "scatter3", "heatmap"] },
        "xLabel": { "type": "string" },
        "yLabel": { "type": "string" },
        "zLabel": { "type": "string" },
        "expr": { "type": "string", "description": "二元函数表达式 z = f(x, y)" },
        "xRange": { "oneOf": [{ "type": "null" }, { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 }] },
        "yRange": { "oneOf": [{ "type": "null" }, { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 }] },
        "viewSpan": { "type": "number", "minimum": 0.2, "maximum": 1000 },
        "gridN": { "type": "integer", "minimum": 48, "maximum": 180 },
        "colormap": { "type": "string", "enum": ["parula", "viridis", "plasma", "coolwarm", "gray", "custom"] },
        "customColormap": { "type": "array", "items": { "type": "string" }, "minItems": 3, "maxItems": 3 },
        "fullBleed": { "type": "boolean" },
        "showWireframe": { "type": "boolean" },
        "showContours": { "type": "boolean" },
        "showFloorContours": { "type": "boolean" },
        "showSurfaceContours": { "type": "boolean" },
        "contourLevels": { "type": "integer", "minimum": 4, "maximum": 24 },
        "shading": { "type": "string", "enum": ["smooth", "matte"] },
        "camera": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "azimuth": { "type": "number", "minimum": -180, "maximum": 180 },
            "elevation": { "type": "number", "minimum": -89, "maximum": 89 },
            "zoom": { "type": "number", "minimum": 0.35, "maximum": 4.5 },
            "panScreenX": { "type": "number" },
            "panScreenY": { "type": "number" }
          }
        },
        "scatter": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "csv": { "type": "string", "description": "3D 散点轨迹直连 CSV/XLSX/ODS 文件路径" },
            "sheet": { "type": ["string", "integer"], "description": "Excel/ODS 工作表名称或 0 起始索引" },
            "xCol": { "type": ["integer", "string"] },
            "yCol": { "type": ["integer", "string"] },
            "zCol": { "type": ["integer", "string"] },
            "x": { "type": "array", "items": { "type": "number" } },
            "y": { "type": "array", "items": { "type": "number" } },
            "z": { "type": "array", "items": { "type": "number" } },
            "connect": { "type": "boolean" },
            "dropLines": { "type": "boolean" }
          }
        }
      }
    }
  }
}"##;

pub fn get_schema_json(mode: Option<&str>, feature: Option<&str>) -> Result<Value, String> {
    let full: Value = serde_json::from_str(FULL_API_SCHEMA_JSON)
        .map_err(|e| format!("内置 Schema JSON 解析失败: {}", e))?;

    if let Some(feat) = feature {
        let f = feat.trim().to_ascii_lowercase();
        let props = &full["properties"];
        let res = match f.as_str() {
            "fit" => json!({
                "feature": "fit",
                "path": "plot2d.series[i]",
                "fields": {
                    "fit": props["plot2d"]["properties"]["series"]["items"]["properties"]["fit"],
                    "weighted": props["plot2d"]["properties"]["series"]["items"]["properties"]["weighted"],
                    "degree": props["plot2d"]["properties"]["series"]["items"]["properties"]["degree"],
                    "extendLeft": props["plot2d"]["properties"]["series"]["items"]["properties"]["extendLeft"],
                    "extendRight": props["plot2d"]["properties"]["series"]["items"]["properties"]["extendRight"],
                    "analysisSource": props["plot2d"]["properties"]["series"]["items"]["properties"]["analysisSource"],
                    "showFormula": props["plot2d"]["properties"]["series"]["items"]["properties"]["showFormula"],
                    "showResiduals": props["plot2d"]["properties"]["showResiduals"]
                },
                "note": "默认 analysisSource='raw'：即使开启 downsample，拟合仍基于完整原始有效数据。"
            }),
            "annotations" => json!({
                "feature": "annotations",
                "path": "plot2d.annotations",
                "schema": props["plot2d"]["properties"]["annotations"],
                "note": "vline 需要 x 与 label；hline 需要 y 与 label（双 Y 轴可设 yAxis:'right'）；point 需要 x、y 与 label。"
            }),
            "csv" => json!({
                "feature": "csv",
                "modes": {
                    "plot2d_shorthand": { "path": "plot2d.csv", "fields": ["csv", "sheet", "downsample"] },
                    "plot2d_series": { "path": "plot2d.series[i].csv", "fields": ["csv", "sheet", "xCol", "yCol", "errCol", "downsample", "analysisSource"] },
                    "stats": { "path": "stats.csv", "fields": ["csv", "sheet", "col"] },
                    "field3d_scatter": { "path": "field3d.scatter.csv", "fields": ["csv", "sheet", "xCol", "yCol", "zCol"] }
                },
                "note": "Rust 直接读盘，支持 CSV/TSV/TXT 与 Excel/ODS (.xlsx/.xls/.xlsb/.ods，可指定 sheet)。自动剥离 BOM、跳过 #/% 注释。--render spec.json 相对 spec 所在目录解析，--render - 相对 CWD 解析，MCP 内联 spec 建议填绝对路径。"
            }),
            "camera" => json!({
                "feature": "camera",
                "path": "field3d.camera",
                "schema": props["field3d"]["properties"]["camera"]
            }),
            "axes" => json!({
                "feature": "axes",
                "path": "plot2d",
                "fields": {
                    "xLabel": props["plot2d"]["properties"]["xLabel"],
                    "yLabel": props["plot2d"]["properties"]["yLabel"],
                    "y2Label": props["plot2d"]["properties"]["y2Label"],
                    "polarNegative": props["plot2d"]["properties"]["polarNegative"],
                    "coordMode": props["plot2d"]["properties"]["coordMode"],
                    "logBase": props["plot2d"]["properties"]["logBase"],
                    "xRange": props["plot2d"]["properties"]["xRange"],
                    "yRange": props["plot2d"]["properties"]["yRange"],
                    "y2Range": props["plot2d"]["properties"]["y2Range"],
                    "invertX": props["plot2d"]["properties"]["invertX"],
                    "invertY": props["plot2d"]["properties"]["invertY"],
                    "invertY2": props["plot2d"]["properties"]["invertY2"],
                    "boldZeroAxis": props["plot2d"]["properties"]["boldZeroAxis"]
                }
            }),
            "export" | "style" => json!({
                "feature": f,
                "fields": {
                    "style": props["style"],
                    "palette": props["palette"],
                    "exportPreset": props["exportPreset"],
                    "fontScale": props["fontScale"],
                    "fontFamily": props["fontFamily"],
                    "theme": props["theme"],
                    "showGrid": props["showGrid"],
                    "boxFrame": props["boxFrame"],
                    "showLegend": props["showLegend"]
                },
                "note": "输出报告含 outputKind: raster (PNG/TIFF) / vector (2D/统计 SVG/PDF) / hybrid (3D 曲面/热图 SVG/PDF 内含栅格)。"
            }),
            _ => {
                return Err(format!(
                    "未知 feature '{}'，可选值：fit, annotations, csv, camera, axes, export, style",
                    feat
                ));
            }
        };
        return Ok(res);
    }

    if let Some(m) = mode {
        let mode_key = m.trim().to_ascii_lowercase();
        let props = &full["properties"];
        let (target_key, target_schema) = match mode_key.as_str() {
            "2d" => ("plot2d", props["plot2d"].clone()),
            "stats" => ("stats", props["stats"].clone()),
            "3d" => ("field3d", props["field3d"].clone()),
            _ => {
                return Err(format!(
                    "未知 mode '{}'，可选值：2d, stats, 3d",
                    m
                ));
            }
        };
        let mut subset_props = serde_json::Map::new();
        for k in [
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
        ] {
            subset_props.insert(k.to_string(), props[k].clone());
        }
        subset_props.insert(target_key.to_string(), target_schema);
        return Ok(json!({
            "$schema": full["$schema"],
            "title": format!("VeriPlot API Document v1 (mode={})", mode_key),
            "type": "object",
            "required": ["apiVersion", "mode", target_key],
            "properties": subset_props
        }));
    }

    Ok(full)
}
