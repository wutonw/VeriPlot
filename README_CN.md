# VeriPlot（画个图吧）

[![CI](https://github.com/wutonw/VeriPlot/actions/workflows/ci.yml/badge.svg)](https://github.com/wutonw/VeriPlot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wutonw/VeriPlot)](https://github.com/wutonw/VeriPlot/releases)

[English](README.md) | [简体中文](README_CN.md)

**面向 AI Agent 与科研工作流的轻量级、零依赖、确定性科研绘图与定量分析引擎。**

VeriPlot 基于 **Rust + Tauri 2** 构建（Windows 桌面版约 8.8 MB；另有 **Linux 静态 `musl` 无头版**，提供 Lite 精简与 CJK 内置思源黑体双版本），同时提供极简桌面工作台、命令行 CLI 与零端口 stdio MCP Server。**所有无头出图路径（2D 实验图 / 统计图 / 3D 曲面与热力场）均已 100% 纯 Rust CPU 渲染**，无需 Python、无需 Node、无需联网、无常驻端口，也不依赖 WebView2 / GTK。

---

## 效果预览

> 以下四联图均由 `veriplot.exe` 纯 Rust CPU 无头管线直接渲染（零 WebView2）。

![VeriPlot 科研出图展示](docs/assets/showcase_gallery.png)

![VeriPlot 桌面工作台](docs/assets/workbench_gui.png)

---

## 核心优势

1. **零依赖单文件**：支持 **Windows** 与 **Linux**（`x86_64-unknown-linux-musl` 全静态单文件，Ubuntu/Debian/Alpine 容器与云端 Bot 通吃），告别 Conda 环境、matplotlib 依赖冲突与后台服务端口。
2. **字节级确定性**：同一份声明式 JSON 输入，每次输出完全一致的 PNG / LZW TIFF / SVG / 矢量 PDF，天然支持像素级自动回归。
3. **科学元数据契约**：每次渲染同步输出机读 JSON 报告：
   - `rawPoints`、`renderedPoints`、`analysisPoints` 与 `analysisSource`（**降采样仅加速渲染，绝不静默篡改拟合结果**）
   - 双精度完整拟合参数（`stdError`、`ci95`、`dof`、`R²`、`RMSE`、`method`，WLS 额外输出 `chi2` / `reducedChi2`）
   - 数据卫生统计（`sourceRows`、`validRows`、`missingRows`、`invalidRows`）
   - 病态横坐标风险提示（`precisionRisk`、`relativeXSpan`）与窄轴自动局部原点转换（`axisTransform`）
   - 诚实标注输出类型 `outputKind`（`"vector"` / `"raster"` / `"hybrid"`）
   - 自动版面质检（`legendOverlap`、`labelClipped`、`boxesOverlap`、`outside`、`invalidLogPoints`）

---

## 主要能力

- **二维科研绘图**：直角 / 半对数 / 双对数 / 极坐标（`signed` / `clip`）、双 Y 轴、反转轴（FTIR / XRD）、数字 IC 阶跃波形、独立误差棒线宽（`errorBarWidth`）、残差子图、LaTeX 公式标注与参考线/特征峰标注。
- **高稳定数值拟合**：中心化与尺度归一化 Householder QR 分解（免疫 Unix 时间戳与极窄横坐标），支持**加权最小二乘 WLS（`weighted: true`, `w = 1/σ²`, `absolute_sigma = true`）**。
- **统计与三维场图**：分组柱状图、直方图（正态拟合）、饼图/环图、平滑 3D 曲面（含底面等高线）、3D 散点轨迹与 2D 热力等高线图——全部纯 Rust CPU 直出。
- **原生表格直读**：支持 `.csv` / `.tsv` / `.txt` / `.xlsx` / `.xls` / `.xlsb` / `.ods`（魔数嗅探 + `--sheet` / `"sheet"` 指定工作表）。
- **期刊投稿导出**：
  - **矢量 PDF**（`.pdf`），按 `--width-mm 89` 精确写入物理 `/MediaBox` 尺寸
  - **无损 LZW TIFF**（`.tif` / `.tiff`）与 **PNG**（`.png`），支持 `--dpi 600` 与真正单通道 `--grayscale`
  - **SVG**（`.svg`）矢量输出
  - 期刊风格预设：`nature`、`ieee`、`acs`、`paper`、`report`
  - 色盲友好配色板：`okabe-ito`、`tol-bright`、`nature`、`ieee`、`grayscale`（黑白打印自动循环实线 / 虚线 / 点线）
- **跨平台自定义字体**：Windows 与 Linux 统一支持 JSON 字段 `"fontFamily"`、CLI `--font-dir <dir|file>`、环境变量 `VERIPLOT_FONT_DIR` 以及 `<exe_dir>/fonts/` 自动加载；可用 `--fonts` 查看当前可用字体族。内置 KaTeX 数学/拉丁字体，最裸的 Linux 容器画英文与公式也不会缺字。
- **AI Agent 原生友好**：10 个零端口 stdio MCP 工具、`--validate --strict` 模糊拼写纠错、分段 `--schema`、最小可用示例 `--example`，以及桌面端 `--open live.json` 热重载（AI 出初稿，人手微调）。

---

## 60 秒上手（CLI）

```powershell
# 1. 纯 Rust 无头渲染器自检（零 WebView2）
.\veriplot.exe --doctor

# 2. 极速检查 CSV 或多工作表 Excel（含列名、类型、缺失数、极值行号与坐标 minAtX/maxAtX）
.\veriplot.exe --inspect experiment.xlsx --sheet Sheet2 --sample-rows 5

# 3. 严格校验声明式 veriplot/v1 指令
.\veriplot.exe --validate fig1.json --strict

# 4. 导出 89mm 期刊矢量 PDF 或 600 DPI 灰度 LZW TIFF
.\veriplot.exe --render fig1.json --out fig1.pdf --width-mm 89 --strict --report fig1.report.json
.\veriplot.exe --render fig1.json --out fig1.tif --width-mm 89 --dpi 600 --grayscale --strict

# 5. 单进程批量高速渲染
.\veriplot.exe --batch manifest.json --strict

# 6. 打开桌面界面并监听磁盘文件自动热重载（0.7s，Windows 桌面版）
.\veriplot.exe --open fig1.json
```

### Linux 无头版（云端 Bot / 容器 / CI）

每个 Release 提供两种全静态 `musl` Linux 包（由 GitHub Actions 自动构建与验收）：
- **Lite 精简版**（`VeriPlot-vX.Y.Z-linux-x86_64-lite.tar.gz`）：体积最小，英文与数学公式自带 KaTeX 字体；中文自动读取系统字体（如 `fonts-noto-cjk` / 文泉驿）或 `--font-dir` / `VERIPLOT_FONT_DIR`。
- **CJK 完整版**（`VeriPlot-vX.Y.Z-linux-x86_64-cjk.tar.gz`）：附带 SIL OFL 1.1 开源字体 `fonts/NotoSansSC-Regular.otf`，裸容器解压即出中文图。

```bash
curl -fsSL -L "https://github.com/wutonw/VeriPlot/releases/latest/download/VeriPlot-v2.1.0-linux-x86_64-cjk.tar.gz" | tar -xz
./veriplot --doctor --strict
./veriplot --fonts
./veriplot --render fig1.json --out fig1.pdf --width-mm 89 --strict
# 也可加载你自己本地的 .ttf/.otf/.ttc 字体：
./veriplot --font-dir /path/to/fonts --render fig1.json --out fig1.png --strict
```

### MCP 配置示例（零端口 `stdio`）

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

完整协议与字段文档见 [`docs/API_CN.md`](docs/API_CN.md)（英文版：[`docs/API.md`](docs/API.md)）。

---

## 源码构建与回归测试

环境要求：**Rust (stable, >= 1.89)**、**Node.js 20+**、**Python 3.10+**（`publication.py` 需要 `Pillow`）。

```powershell
# 构建前端
npm install
npm run build

# 单元测试与 Release 编译
cd src-tauri
cargo test --lib
cargo build --release
```

零 WebView2 回归测试：

```powershell
$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = "C:\__no_such_webview2__"
python tests/review/boundary.py src-tauri/target/release/veriplot.exe
python tests/review/agent.py src-tauri/target/release/veriplot.exe
python tests/review/publication.py release_portable
```

> 关于 `WebView2Loader.dll`：Windows 下双击启动交互式桌面 GUI 时，请将 `WebView2Loader.dll` 与 EXE 放在同一目录。无头渲染路径（`--render`、`--batch`、`--inspect`、`--validate`、`--doctor`、MCP）完全不依赖 WebView2。

---

## 开源协议

MIT License — 详见 [LICENSE](LICENSE)。
