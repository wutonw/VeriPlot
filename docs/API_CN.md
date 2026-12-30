# VeriPlot 2.1（画个图吧）· 开放 API 与 CLI 自动化文档 (`veriplot/v1`)

[English](API.md) | [简体中文](API_CN.md)

VeriPlot（画个图吧 2.0）是**离线优先、零后台端口**的轻量化确定性科研绘图与定量分析引擎（约 8.8 MB，无头路径零 WebView2 依赖）。
对外发布可执行文件名为 Windows **`veriplot.exe`**（亦可按需重命名为 `画个图吧.exe`）与 Linux **`veriplot`**（全静态 `x86_64-unknown-linux-musl` 无头构建，分 Lite 精简版与 CJK 内置字体版）。
协议版本为 `veriplot/v1`。

### 跨平台字体选择与加载（Windows / Linux）

VeriPlot 按以下顺序确定性加载字体（支持 `.ttf` / `.otf` / `.ttc`）：
1. CLI 参数 `--font-dir <dir|file>`（支持目录或单个字体文件）
2. 环境变量 `VERIPLOT_FONT_DIR`
3. 可执行文件同级的 `<exe_dir>/fonts/` 目录（Linux CJK 版内置 SIL OFL 1.1 `NotoSansSC-Regular.otf`）
4. 系统常见字体目录（Windows `%SystemRoot%\Fonts`；Linux `/usr/share/fonts`、`/usr/local/share/fonts`、`~/.local/share/fonts`、`~/.fonts`）
5. 内置 KaTeX 数学与拉丁字体（零系统依赖兜底）

- 运行 `veriplot --fonts`（可配合 `--font-dir <path>`）输出 JSON，列出 `defaultSans`、`defaultSerif`、`customPrimary`、`sources` 和全部已加载的字体族 `fonts`。
- 在 `veriplot/v1` 根节点传入可选字段 `"fontFamily": "Noto Sans SC"`（如 `"Arial"`、`"Times New Roman"`、`"SimSun"`、`"Microsoft YaHei"`）即可指定主字体族；校验器会严格拦截 `< > " ' & ; \ { }` 与控制字符以防 SVG 属性注入。
为了方便 AI Agent、Python 脚本与实验流水线直接调用，内置了三层同构接口：

1. **声明式 JSON 协议 `veriplot/v1`**（定义见 `src/api/schema.ts`）
2. **命令行 CLI**：`--schema` / `--open` / `--render` / `--batch` / `--inspect` / `--validate`（无须常驻 HTTP 服务）
3. **前端程序化桥接**：`window.VeriPlotAPI`

---

## 一、命令行用法（CLI）

### 先检查宿主能否运行渲染器

第一次在 Agent 的命令环境里使用时运行 `veriplot.exe --doctor`，或调用 MCP 的 `check_renderer`（无参数）。它会在进程内用纯 Rust CPU 引擎完成一次线性拟合、PNG 导出与斜率核验，结果为 JSON（`engine: "rust-cpu"`、`webviewRequired: false`），不保留探针文件。2D、统计图与 3D/场图（曲面、3D 散点、2D 热力等高线）的无头导出均完全脱离 WebView2；仅交互式桌面 GUI 按需使用 WebView2。

`--render` 和 `--batch` 若在极端情况下走 WebView2 路径（当前无头导出已全部纯 Rust 化），默认 10 秒未收到响应时退出码为 78，标准错误输出包含 `WEBVIEW_STARTUP_TIMEOUT`。慢机器可将本次进程的 `VERIPLOT_STARTUP_TIMEOUT_MS`设置为 20000（有效范围 1 至 120000 毫秒）。

如果 `--doctor` 失败，请停止反复渲染，保留工程、批量清单和报错。用户可在普通 Windows 终端运行同一命令做对照。请勿自动关闭浏览器沙箱或更改系统环境变量。

### TIFF、单通道灰度和失败保护

~~~powershell
.\veriplot.exe --render spec.json --out out\Fig1.tif --width-mm 89 --dpi 600 --strict --report out\Fig1.json
.\veriplot.exe --render spec.json --out out\Fig2.tiff --width-mm 89 --dpi 600 --grayscale --strict
~~~

- 后缀 `.tif` 和 `.tiff` 都输出 LZW 无损压缩 TIFF，每通道 8 位，默认 RGB。加 `--grayscale` 输出真正的单通道灰度 TIFF 或 PNG，SVG 和 PDF 不接受此选项。MCP 和批量清单每项传布尔值 `grayscale`。参数用于最终导出，不写入绘图工程。
- 灰度按 R、G、B 分量乘 0.2126、0.7152、0.0722 求和并舍入。TIFF 和灰度 PNG 的透明像素先与白底合成。常规 PNG 保留画布通道。导出报告 `export` 提供像素、色彩模式、位深和压缩方式。TIFF 未指定密度时一般使用 300 DPI，IEEE 预设按下方规则处理。期刊是否接受仍需核对实际字号、线宽与图种。
- 桌面应用的导出菜单可选 300、600、1200 DPI 和单通道灰度，画幅按所选预设计算。浏览器独立运行时不提供原生 TIFF 编码。
- CLI、MCP、`--open` 的表格数据由同一 Rust 模块读取。支持 UTF-8 BOM、带引号的分隔符、转义双引号、带换行的字段、TSV 空列、记录间的 `#` 或 `%` 注释、简单空白分隔数值，以及原生 `.xlsx` / `.xls` / `.xlsb` / `.ods`。数值表的空值、`NaN`、`null` 计 `missingCount`，其余非数值计 `invalidCount`。列过多、未闭合引号会报错。第一条记录的前两列用于推断表头，复杂多层表头或使用小数逗号的数值请先规范化。
- `update_plot` 带 `renderOut` 时先渲染候选工程；失败保留旧工程与旧图。`quick_plot` 的 `saveSpec` 随成图一起提交。批处理所有项目成功后再替换输出。每个文件采用同目录临时文件替换，常规写入错误会尝试回滚已替换的文件。跨文件提交并非断电级事务，批量操作需预留临时空间。CLI 严格渲染失败时请读取退出码和标准错误，不要把旧报告当成本轮结果。

### 科研导出与数值复用

~~~powershell
.\veriplot.exe --render spec.json --out fig.png --width-mm 89 --dpi 600 --strict --report fig.json
.\veriplot.exe --render spec.json --out fig.svg --width-mm 89 --dpi 600 --strict
.\veriplot.exe --render spec.json --out fig.pdf --width-mm 89 --strict
~~~

- MCP 的 `quick_plot`、`render_plot`、`update_plot` 和批处理清单使用同名参数 `widthMm`、`dpi`。CLI 使用 `--width-mm`、`--dpi`。它们属于渲染任务选项，请勿放入 `veriplot/v1` 工程根节点。
- `width` 与 `height` 是逻辑画布单位，缺省时按 `exportPreset` 逐项补齐。`standard` 为 1200×800，`square` 为 1000×1000，`ieee-single` 为 1050×750，`ieee-double` 为 2148×860。
- `widthMm` 指定物理宽度，高度按画布比例推算。此时 `dpi` 默认 300，自动求 `scale`，不能再传 `scale`。`dpi` 为 36 至 2400 的整数。缩放比例须在 0.5 至 4 之间，超限时请等比例改变画布宽高。PNG 写入 `pHYs`，物理尺寸受像素取整影响。SVG 保留 `viewBox` 并写入 mm 宽高。PDF 精确写入 `/MediaBox`（`1 in = 72 pt = 25.4 mm`）。
- 省略 `widthMm` 时，一般任务维持默认 `scale=2.5`，单独指定 `dpi` 会设置输出密度。IEEE 预设省略 `width`、`scale` 并指定 `dpi` 时，以 3.5 或 7.16 英寸计算缩放。完全省略 `dpi` 的 IEEE 预设按 `300×scale` 记录密度。非 IEEE 图在未指定 `dpi` 和 `widthMm` 时不自动写入密度。实际参数见报告 `export`。纯矢量路径无需 DPI，内嵌位图由 `outputKind` 和 `export.embeddedImages` 标识。
- 线性及多项式报告 `series[i].evaluation` 保留用于预测的稳定模型。令 `u=(x-xCenter)/xScale`，按 `coefficientsAscending` 从尾到头执行 `acc=acc*u+c`（从 0 开始），最后加 `yOffset`。`parameters` 与 `formulaPlain` 仍用于传统系数与显示，大时间戳下不要用展开式预测。
- MCP 内联工程、批量项的相对路径以 MCP 当前工作目录为基准；通过路径加载的工程以该文件所在目录解析 CSV/Excel。命令行 `--batch` 清单中的相对路径以清单所在目录为基准。
- 误差棒支持非负标量或逐点等长数组。CSV/Excel 引用用 `errCol`，或按源数据行对齐给出 `errY` 数组，两者互斥。可通过 `series[i].errorBarWidth`（0.4–6，默认 1.4）单独设置误差棒线宽。`downsample` 为实际渲染点数上限，0 表示不降采样。

### 常用指令

```powershell
# 1. 打印或导出完整 JSON Schema（支持按 mode / feature 分段查询以节省上下文）
.\veriplot.exe --schema
.\veriplot.exe --schema --mode 2d
.\veriplot.exe --schema --feature fit
.\veriplot.exe --schema --out schema.json

# 2. 纯 Rust 快速检查 CSV / Excel / ODS 数据（支持宽表过滤、分页与工作表选择，不启动界面）
.\veriplot.exe --inspect data/iv_sensor.csv --sample-rows 5
.\veriplot.exe --inspect data/experiment.xlsx --sheet Sheet2 --sample-rows 5
.\veriplot.exe --inspect data/mux.csv --column-filter D051 --offset 0 --limit 16

# 3. 纯 Rust 结构化参数校验（拦截拼写错误/空数据/缺列并给出修复建议；--strict 把警告也视为错误）
.\veriplot.exe --validate spec.json --strict
Get-Content spec.json | .\veriplot.exe --validate -

# 4. 获取最小可用示例（iv_fit / bode / ftir / waveform / histogram / bar / surface3d）
.\veriplot.exe --example bode

# 5. 启动桌面界面并直接载入指定 JSON 工程 / API 文档（每 0.7s 监听 mtime 热重载）
.\veriplot.exe --open spec.json
.\veriplot.exe spec.json

# 6. 静默无头渲染出 PNG、TIFF、SVG 或矢量 PDF（支持 stdin '-'、--strict 与 --report 完整双精度报告）
.\veriplot.exe --render spec.json --out plot.png --report metrics.json --width 1200 --height 800 --scale 2.5
Get-Content spec.json | .\veriplot.exe --render - --out plot.png --report metrics.json
.\veriplot.exe --render spec.json --out plot.svg
.\veriplot.exe --render spec.json --out plot.pdf --width-mm 89 --strict

# 7. 单进程批量静默渲染多张图表（纯 Rust CPU 零 WebView2，支持全局 --strict 或单项 "strict": true，每项可选 report）
.\veriplot.exe --batch manifest.json --strict

# 8. 启动零端口 stdio MCP Server（暴露 10 个工具，直接接入 Claude / Cursor / Antigravity）
.\veriplot.exe --mcp
```

### AI 协同工作流：`--open` 热重载 + `csv` 零 Token 直连

- **`--open` 热重载**：启动 `veriplot.exe --open live.json` 后，窗口会监听该文件（每 0.7s 检查 mtime，零网络端口）；AI 改写 `live.json`，画布实时自动刷新，方便“AI 画初稿 → 人手微调视角/异常值”。
- **`csv` 零 Token 直连**（CLI / MCP / `--open` 由 Rust 侧直接读盘，自动剥离 UTF-8 BOM、跳过 `#`/`%` 注释行并支持局部极值降采样 `downsample`）：
  - 快捷多列：`plot2d: { "csv": "scope.csv", "downsample": 2000 }`（第 0 列为 X，其余列自动生成命名曲线）；
  - 指定单列：`series: [{ "csv": "data.csv", "xCol": "I", "yCol": "U", "errCol": "err", "fit": "linear" }]`；
  - 统计 / 3D 散点：`stats: { "kind": "histogram", "csv": "mc.csv", "col": 0 }`、`field3d.scatter: { "csv": "traj.csv", "xCol": 0, "yCol": 1, "zCol": 2 }`。

### 降采样与科研分析解耦（P0 保障）

- 当 `plot2d.series[i].csv` 开启 `downsample` 且 `fit` 为拟合模型（`linear`/`poly`/`exp`/`log`/`power`/`spline`）时，Rust 端默认**保留完整原始有效数据用于拟合、残差与统计计算**，仅对渲染点数降采样；
- 量化报告明确标注 `rawPoints`、`renderedPoints`、`analysisPoints` 与 `analysisSource`（默认 `"raw"`）；只有显式设置 `"analysisSource": "downsampled"` 才会按降采样点拟合；
- 导出类型诚实标注 `outputKind`: `"raster"`（PNG、TIFF）、`"vector"`（2D/统计 SVG、PDF）、`"hybrid"`（嵌入栅格图像的 3D 曲面或热图 SVG、PDF）。

### MCP 配置示例（`mcpServers`，零端口 stdio）

```json
{
  "mcpServers": {
    "veriplot": {
      "command": "D:/path/to/veriplot.exe",
      "args": ["--mcp"]
    }
  }
}
```

暴露 **10 个工具**（推荐小模型工作流：`check_renderer` → `inspect_data` → `quick_plot` / `get_example` → `validate_spec` → `update_plot`）：
- `check_renderer`：无参数纯 Rust 渲染器自检（实测拟合与 PNG 导出，返回 `engine`/`webviewRequired`/`elapsedMs`）；
- `get_schema`：完整 Draft-07 Schema，支持可选 `mode` (`2d`/`stats`/`3d`) 与 `feature` (`fit`/`annotations`/`csv`/`camera`/`axes`/`export`/`style`) 按需分段查询；
- `inspect_data`：纯 Rust 极速读取 CSV/TSV/XLSX/XLS/XLSB/ODS 列名、类型、行数、缺失值、数值范围（含 `minRow`/`maxRow` 与对应第 0 列坐标 `minAtX`/`maxAtX`，找峰值无需手写循环）、工作表列表、单调性与样本行；
- `validate_spec`：纯 Rust 结构化参数校验（拦截拼写错误如 `linera → linear`、空数据、长度不匹配、缺列、缺误差 WLS，返回 `code`/`path`/`allowed`/`suggestion`）；
- `get_example`：按任务返回最小可用 `veriplot/v1` JSON（`iv_fit`/`bode`/`ftir`/`waveform`/`histogram`/`bar`/`surface3d`）；
- `quick_plot`：极简模板出图（`linear_fit`/`bode`/`histogram`/`waveform`），自动美化常见单位标签、支持 `sheet`/`saveSpec`，遇列名歧义拒绝猜测并返回候选列；
- `render_plot`：静默渲染 PNG/TIFF/SVG/PDF 并返回完整报告（默认 `analysisSource: "raw"` + 中心化/Householder QR + WLS 卡方 + 窄轴局部原点 `axisTransform` + 排版质检 `quality` + `outputKind`）；
- `update_plot`：RFC 7396 局部合并更新现有 JSON（`null` 删除键），校验通过后按需执行 `renderOut`，成功才写入磁盘并触发 `--open` 热重载；
- `batch_render_plots`：单进程批量渲染；
- `open_in_gui`：打开桌面窗口并启用文件热重载。

`manifest.json` 为 JSON 数组，`spec` 支持相对/绝对文件路径或内联 `veriplot/v1` 对象：

```json
[
  { "spec": "01_interference_3d.json", "out": "01_interference_3d.png", "report": "01_report.json", "width": 1200, "height": 800, "scale": 2 },
  { "spec": { "apiVersion": "veriplot/v1", "mode": "3d", "title": "演示", "field3d": { "kind": "surface", "expr": "sin(x)*cos(y)", "xRange": [-4, 4], "yRange": [-4, 4] } }, "out": "demo.pdf" }
]
```

> 安全说明：`--render` / `--batch` 模式下 Rust 端仅允许写入命令行/清单显式指定的 `out` / `report` 路径，避免任意文件写入风险。

---

## 二、`veriplot/v1` 最小示例

### 1. 二维实验拟合 + 残差子图

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "title": "金属膜电阻伏安特性曲线",
  "style": "paper",
  "plot2d": {
    "xLabel": "电流 $I$ (mA)",
    "yLabel": "电压 $U$ (V)",
    "showResiduals": true,
    "series": [
      {
        "name": "实测数据",
        "x": [0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
        "y": [1.12, 2.18, 3.31, 4.39, 5.46, 6.62],
        "errY": 0.12,
        "fit": "linear"
      }
    ]
  }
}
```

### 2. 三维平滑曲面（底面等高线投影）

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "3d",
  "title": "电偶极子二维电势分布",
  "style": "report",
  "field3d": {
    "kind": "surface",
    "xLabel": "$x$ (cm)",
    "yLabel": "$y$ (cm)",
    "zLabel": "电势 $\\varphi$ (V)",
    "expr": "1/sqrt((x-1.5)^2 + y^2 + 0.35) - 1/sqrt((x+1.5)^2 + y^2 + 0.35)",
    "xRange": [-4, 4],
    "yRange": [-4, 4],
    "gridN": 120,
    "colormap": "coolwarm",
    "showFloorContours": true,
    "camera": { "azimuth": -38, "elevation": 28, "zoom": 1.0 }
  }
}
```

### 3. 统计图表（分组柱状图 / 直方图 / 饼图）

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "stats",
  "title": "不同温度下实验误差分布",
  "stats": {
    "kind": "histogram",
    "xLabel": "测量值 $x$ (mm)",
    "yLabel": "频数",
    "values": [10.1, 10.2, 10.0, 9.9, 10.3, 10.1, 10.2, 10.0, 10.1, 9.8, 10.4, 10.2],
    "bins": 0,
    "showNormal": true
  }
}
```

### 4. 电子信息 / IC：Bode 双轴频响（IEEE 单栏 `1050×750`）

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "title": "二阶低通滤波器 Bode 频响",
  "style": "ieee",
  "exportPreset": "ieee-single",
  "plot2d": {
    "xLabel": "频率 $f$ (Hz)",
    "yLabel": "增益 $|H|$ (dB)",
    "y2Label": "相位 $\\varphi$ (°)",
    "coordMode": "log-x",
    "xRange": [100, 1000000],
    "yRange": [-45, 5],
    "y2Range": [-190, 10],
    "legendPos": "bottom-left",
    "annotations": [
      { "type": "vline", "x": 10000, "label": "$f_c$ = 10 kHz", "color": "#555555" },
      { "type": "hline", "y": -3, "label": "-3 dB", "color": "#d62728", "yAxis": "left" }
    ],
    "series": [
      { "name": "增益 $|H|$", "formula": "-10*log10((1-(x/10000)^2)^2+(1.414*x/10000)^2)", "domain": [100, 1000000], "yAxis": "left" },
      { "name": "相位 $\\varphi$", "formula": "-atan2(1.414*(x/10000),1-(x/10000)^2)*180/pi", "domain": [100, 1000000], "yAxis": "right", "lineStyle": "dashed" }
    ]
  }
}
```

### 5. 化学 / 材料：FTIR 反转波数光谱对比 + 特征峰标注

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "title": "聚合物改性前后 FTIR 光谱",
  "style": "nature",
  "plot2d": {
    "xLabel": "波数 $\\tilde{\\nu}$ (cm$^{-1}$)",
    "yLabel": "透过率 $T$ (a.u.)",
    "xRange": [400, 4000],
    "invertX": true,
    "legendPos": "bottom-left",
    "annotations": [
      { "type": "vline", "x": 3420, "label": "−OH (3420)", "color": "#7f7f7f" },
      { "type": "vline", "x": 1720, "label": "C=O (1720)", "color": "#d62728" }
    ],
    "series": [
      { "name": "改性后", "formula": "0.92 - 0.34*exp(-((x-3420)/180)^2) - 0.48*exp(-((x-1720)/55)^2)", "domain": [400, 4000], "yOffset": 0.6 },
      { "name": "原始样品", "formula": "0.92 - 0.14*exp(-((x-3420)/190)^2) - 0.10*exp(-((x-1720)/60)^2)", "domain": [400, 4000], "yOffset": 0 }
    ]
  }
}
```

---

## 三、Python / AI Agent 调用示例

```python
import json, subprocess, tempfile

spec = {
    "apiVersion": "veriplot/v1",
    "mode": "3d",
    "title": "二维圆孔衍射波包",
    "field3d": {
        "kind": "surface",
        "expr": "sinc(sqrt(x^2 + y^2))",
        "xRange": [-10, 10],
        "yRange": [-10, 10],
        "colormap": "parula",
        "showFloorContours": True,
    },
}

with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as f:
    json.dump(spec, f, ensure_ascii=False)
    spec_path = f.name

subprocess.run(["veriplot.exe", "--render", spec_path, "--out", "sinc.pdf", "--width-mm", "89"], check=True)
```

---

## 四、便携版批处理与 Agent 参数约定

- 每次只使用一个 CLI 操作。批处理的 `widthMm`、`dpi`、`grayscale`、`scale` 等参数放在清单的每一项，不能写在 `--batch` 后充当全局参数。未知字段将被拒绝。清单最多 4096 项，展开后的工程 JSON 总计最多 128 MiB。
- `inspect_data` 默认每页 16 列，`limit` 可选 1 至 64。把 `nextOffset` 传给下一次的 `offset`，返回 `null` 说明已到末页。`columnFilter` 按列名子串筛选。重名表头请使用 `columns` 中的 `index` 选列（从 0 开始）。
- `quick_plot` 的 `linear_fit` 用 `x`、`y`、`error`；`waveform` 用 `x`、`yCols` 数组；`bode` 用 `freq`、`gain`、`phase`、`cutoffHz`；`histogram` 用 `col`、`bins`（0–60）和 `showNormal`。均支持可选 `sheet` 指定工作表。
- 若遇到 `UNKNOWN_PARAMETER`，检查 `path` 和 `suggestion`。若返回 `suggestedPatch`，请按 JSON Merge Patch 语义应用（`null` 表示移除）。
- 饼图数值须有限、非负且总量大于零，类别与行数须一致。柱图和三维散点的内联数组不可包含 `null` 或非数值项。残差自由度为零时参数 `stdError` 为 `null`。
- 可在项目根目录运行 `python tests/review/boundary.py`、`python tests/review/agent.py` 和 `python tests/review/publication.py` 回归便携版。

---

## 五、极坐标、精度和版面检查

- `polarNegative` 位于 `plot2d`，取 `signed`（默认）或 `clip`。`signed` 使用带符号半径，负值沿相反方向绘制；`clip` 兼容旧版归零行为。
- 线性轴范围很窄时，轴名后的方括号说明刻度转换，例如 `[tick ×10⁻¹² + 1]`，并在报告中记录 `axisTransform`。拟合 X 跨度极小时，`series[].warning` 提示舍入敏感（`precisionRisk: true`）。
- 二维报告的 `quality.outside` 表示图例/公式是否外置，同时检查 `legendOverlap`、`formulaOverlap`、`boxesOverlap`、`boxClipped`、`labelClipped`。

---

## 六、期刊投稿增强（WLS / 矢量 PDF / Excel 与 ODS / 期刊预设与配色板）

- **加权最小二乘（WLS）**：在 `plot2d.series[i]` 中设置 `"weighted": true`（仅支持 `fit: "linear"` 或 `"poly"`，且必须提供正误差 `errCol` 或 `errY`）。按权重 $w_i = 1/\sigma_i^2$ 进行归一化中心化 Householder QR 求解，协方差矩阵严格遵循绝对误差标定（`absolute_sigma = true`）。报告输出 `method: "weighted_least_squares"`、`weighted: true`、`chi2` 与 `reducedChi2`。
- **纯 Rust 矢量 PDF（`.pdf`）**：`--render` / `--batch` / MCP 的 `out` / `renderOut` 直接支持 `.pdf` 后缀，无需外部转换工具。按 `widthMm`（如 `89` mm）精准写入 `/MediaBox` 物理尺寸（`1 in = 72 pt = 25.4 mm`）。2D/统计图为纯矢量（`outputKind: "vector"`），3D 曲面/热图诚实标记为 `hybrid` 并记录 `embeddedImages`。注意 PDF 不支持 `--grayscale`。
- **原生 Excel / ODS 读取**：所有支持 CSV 的入口均可直接读取 `.xlsx` / `.xls` / `.xlsb` / `.ods`。内部通过 ZIP / OLE2 魔数嗅探文件类型（即使伪装成 `.xlsx` 的 CSV 也能正常读取），可通过 `--sheet <名称|索引>` 或 JSON 字段 `"sheet"` 指定工作表。`inspect_data` 返回 `sheet` 与 `sheets` 列表。
- **期刊样式预设与色盲友好配色板**：
  - `style` 新增：`"nature"`（默认无网格、L 型开框、Okabe-Ito 配色）、`"ieee"`（四面封闭框、IEEE 配色）、`"acs"`（加粗边框 `1.8`、无网格、Okabe-Ito 配色）。
  - 根字段新增 `palette`：`"default"`、`"okabe-ito"`、`"tol-bright"`、`"nature"`、`"ieee"`、`"grayscale"`。选择 `"grayscale"` 时，多条 2D 曲线自动按 `solid` / `dashed` / `dotted` 循环区分，便于黑白打印。
