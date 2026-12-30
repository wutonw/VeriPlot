# VeriPlot（画个图吧）

[![CI](https://github.com/wutonw/VeriPlot/actions/workflows/ci.yml/badge.svg)](https://github.com/wutonw/VeriPlot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wutonw/VeriPlot)](https://github.com/wutonw/VeriPlot/releases)

[English](README.md) | [简体中文](README_CN.md)

**Deterministic, zero-dependency scientific plotting & quantitative analysis engine for AI agents and researchers.**

VeriPlot is a lightweight local-first desktop app, CLI, and zero-port stdio MCP server written in **Rust + Tauri 2** (Windows GUI ~8.8 MB; **Linux static `musl` headless CLI/MCP** available in **Lite** and **CJK** variants). Its headless rendering pipeline (`2D`, `stats`, `3D`/`heatmap`) runs **100% pure Rust on CPU** with **no Python, no Node, no network ports, and no WebView2/GTK dependency**.

---

## Gallery

> Rendered directly by `veriplot.exe` (pure Rust CPU pipeline, zero WebView2).

![VeriPlot Showcase Gallery](docs/assets/showcase_gallery.png)

![VeriPlot Desktop Workbench](docs/assets/workbench_gui.png)

---

## Why VeriPlot?

1. **Zero-Dependency Single Binary**: Drop one executable on **Windows** or **Linux** (static `x86_64-unknown-linux-musl` binary for Ubuntu/Debian/Alpine containers & cloud bots) — no Conda environments, no matplotlib dependency hell, no background daemon ports.
2. **Byte-Level Determinism**: Identical specs produce reproducible PNG, LZW TIFF, SVG, and vector PDF outputs across runs — making visual regression testing trivial.
3. **Scientific Metadata Contract**: Every render emits a machine-readable JSON report detailing:
   - `rawPoints`, `renderedPoints`, `analysisPoints`, and `analysisSource` (**rendering downsampling never silently alters curve fits**)
   - Full double-precision fit parameters (`stdError`, `ci95`, `dof`, `R²`, `RMSE`, `method`, plus WLS `chi2` / `reducedChi2`)
   - Data hygiene (`sourceRows`, `validRows`, `missingRows`, `invalidRows`)
   - Numerical stability warnings (`precisionRisk`, `relativeXSpan`) and local-origin axis transforms (`axisTransform`)
   - Honest `outputKind`: `"vector"`, `"raster"`, or `"hybrid"` (e.g., 3D surfaces with embedded raster layers)
   - Automated layout checks (`legendOverlap`, `labelClipped`, `boxesOverlap`, `outside`, `invalidLogPoints`)

---

## Key Features

- **2D Scientific Plotting**: Linear/log/semilog/polar (`signed` or `clip`), dual Y-axes, inverted axes (FTIR/XRD), IC step waveforms, error bars (`errorBarWidth`), residual subplots, LaTeX math labels, and reference annotations (`vline` / `hline` / `point`).
- **Numerically Stable Fitting**: Centered/scaled Householder QR regression (immune to Unix timestamps & narrow X spans), plus **Weighted Least Squares (`weighted: true`, `w = 1/σ²`, `absolute_sigma = true`)**.
- **Statistics & 3D Fields**: Grouped bar charts, histograms with normal fits, pie/donut charts, smooth 3D surfaces with floor contours, 3D scatter trajectories, and 2D contour heatmaps — all rendered natively on CPU without WebView2.
- **Native Spreadsheet Input**: Direct reading of `.csv`, `.tsv`, `.txt`, `.xlsx`, `.xls`, `.xlsb`, and `.ods` (with magic-byte sniffing and `--sheet` / `"sheet"` selection).
- **Publication-Ready Export**:
  - **Vector PDF** (`.pdf`) with exact millimeter `/MediaBox` (`--width-mm 89`)
  - **Lossless LZW TIFF** (`.tif` / `.tiff`) and **PNG** (`.png`) with `--dpi 600` and true single-channel `--grayscale`
  - **SVG** (`.svg`) with physical dimensions
  - Journal presets: `nature`, `ieee`, `acs`, `paper`, `report`
  - Colorblind-safe palettes: `okabe-ito`, `tol-bright`, `nature`, `ieee`, `grayscale` (auto line-style cycling for monochrome print)
- **Cross-Platform Font Selection**: Choose any font via `"fontFamily"` in JSON, `--font-dir <dir|file>`, `VERIPLOT_FONT_DIR`, or `<exe_dir>/fonts/`, and inspect loaded fonts with `--fonts`. Embedded KaTeX fonts guarantee English/math plots work even on bare Linux containers.
- **Built for AI Agents**: Zero-port stdio MCP server (10 tools), strict `--validate` with Levenshtein typo suggestions, segmented `--schema`, minimal `--example`, and live file hot-reload in GUI (`--open live.json`).

---

## 60-Second Quick Start (CLI)

```powershell
# 1. Self-check pure-Rust CPU renderer (zero WebView2)
.\veriplot.exe --doctor

# 2. Inspect CSV or multi-sheet Excel (columns, types, missing counts, minAtX/maxAtX)
.\veriplot.exe --inspect experiment.xlsx --sheet Sheet2 --sample-rows 5

# 3. Validate a declarative veriplot/v1 spec
.\veriplot.exe --validate fig1.json --strict

# 4. Render publication-ready vector PDF / 600 DPI grayscale TIFF with full JSON report
.\veriplot.exe --render fig1.json --out fig1.pdf --width-mm 89 --strict --report fig1.report.json
.\veriplot.exe --render fig1.json --out fig1.tif --width-mm 89 --dpi 600 --grayscale --strict

# 5. High-throughput single-process batch rendering
.\veriplot.exe --batch manifest.json --strict

# 6. Open in desktop GUI with live mtime hot-reload (0.7s polling, Windows GUI build)
.\veriplot.exe --open fig1.json
```

### Linux Headless (Cloud Bots / Containers / CI)

Two static `musl` Linux builds are produced by GitHub Actions on every release tag:
- **Lite** (`VeriPlot-vX.Y.Z-linux-x86_64-lite.tar.gz`): smallest binary; uses embedded KaTeX fonts for English/math and auto-discovers system CJK fonts (`fonts-noto-cjk`, `wqy`), `VERIPLOT_FONT_DIR`, or `--font-dir`.
- **CJK** (`VeriPlot-vX.Y.Z-linux-x86_64-cjk.tar.gz`): includes SIL OFL 1.1 `fonts/NotoSansSC-Regular.otf` for out-of-the-box Chinese plots on bare containers.

```bash
curl -fsSL -L "https://github.com/wutonw/VeriPlot/releases/latest/download/VeriPlot-v2.1.0-linux-x86_64-cjk.tar.gz" | tar -xz
./veriplot --doctor --strict
./veriplot --fonts
./veriplot --render fig1.json --out fig1.pdf --width-mm 89 --strict
# Or bring your own .ttf/.otf/.ttc font:
./veriplot --font-dir /path/to/fonts --render fig1.json --out fig1.png --strict
```

### Example `veriplot/v1` Spec (Nature + Okabe-Ito + WLS)

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "style": "nature",
  "palette": "okabe-ito",
  "exportPreset": "ieee-single",
  "title": "",
  "plot2d": {
    "xLabel": "Current $I$ (mA)",
    "yLabel": "Voltage $U$ (V)",
    "showResiduals": true,
    "series": [
      {
        "name": "WLS Fit",
        "csv": "iv_sensor.csv",
        "xCol": "I_mA",
        "yCol": "U_V",
        "errCol": "err_V",
        "fit": "linear",
        "weighted": true
      }
    ]
  }
}
```

### MCP Configuration (Zero-Port `stdio`)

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

Full protocol reference: [`docs/API.md`](docs/API.md).

---

## Build from Source & Test

Prerequisites: **Rust (stable, >= 1.89)**, **Node.js 20+**, **Python 3.10+** (with `Pillow` for `publication.py`).

```powershell
# Frontend build
npm install
npm run build

# Rust unit tests & release binary
cd src-tauri
cargo test --lib
cargo build --release
```

Zero-WebView2 headless regression suite:

```powershell
$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = "C:\__no_such_webview2__"
python tests/review/boundary.py src-tauri/target/release/veriplot.exe
python tests/review/agent.py src-tauri/target/release/veriplot.exe
python tests/review/publication.py release_portable
```

> **Note on `WebView2Loader.dll`**: On Windows, keep `WebView2Loader.dll` beside the executable for the interactive desktop GUI. Headless rendering (`--render`, `--batch`, `--inspect`, `--validate`, `--doctor`, MCP) never launches WebView2.

---

## License

MIT License — see [LICENSE](LICENSE).
