# VeriPlot 2.1 (画个图吧) — Open API & CLI Reference (`veriplot/v1`)

[English](API.md) | [简体中文](API_CN.md)

VeriPlot is an **offline-first, zero-port**, deterministic scientific plotting and quantitative analysis engine (~8.8 MB single binary). All headless rendering paths (`2D`, `stats`, `3D`/`heatmap`) run **100% pure Rust on CPU** with **no WebView2 dependency**.

The canonical executable name is **`veriplot.exe`** on Windows (may also be renamed freely, e.g., `画个图吧.exe`) and **`veriplot`** on Linux (static `x86_64-unknown-linux-musl` headless build, Lite & CJK tarballs).
The protocol version is `veriplot/v1`.

### Font Selection & Discovery (Windows & Linux)

VeriPlot resolves fonts deterministically in this order:
1. `--font-dir <dir|file>` CLI flag (accepts a directory or single `.ttf`/`.otf`/`.ttc` file)
2. `VERIPLOT_FONT_DIR` environment variable
3. `<exe_dir>/fonts/` directory adjacent to the executable (used by the Linux CJK bundle with SIL OFL 1.1 `NotoSansSC-Regular.otf`)
4. OS system fonts (Windows `%SystemRoot%\Fonts`; Linux `/usr/share/fonts`, `/usr/local/share/fonts`, `~/.local/share/fonts`, `~/.fonts`)
5. Embedded KaTeX math & Latin fonts (always available, zero OS font dependency)

- Run `veriplot --fonts` (optionally with `--font-dir <path>`) to print JSON listing `defaultSans`, `defaultSerif`, `customPrimary`, `sources`, and all loaded `fonts`.
- Set optional root field `"fontFamily": "Noto Sans SC"` (or `"Arial"`, `"Times New Roman"`, `"SimSun"`, `"Microsoft YaHei"`, etc.) inside a `veriplot/v1` spec to override the primary chart font family. Validated strictly against SVG attribute injection (1–80 chars, no `< > " ' & ; \ { }` or control chars).

Three isomorphic interfaces share one core engine:
1. **Declarative JSON spec `veriplot/v1`** (schema defined in `src/api/schema.ts`)
2. **Headless CLI**: `--doctor` / `--inspect` / `--validate` / `--example` / `--schema` / `--render` / `--batch` / `--open` / `--mcp`
3. **In-window JS bridge**: `window.VeriPlotAPI`

---

## 1. Command-Line Interface (CLI)

### Self-Check First (`--doctor`)

When running in a new host or agent sandbox, run `veriplot.exe --doctor` (or MCP tool `check_renderer`). It runs an in-process pure-Rust linear fit and PNG export, verifies the slope, leaves no files behind, and outputs JSON (`engine: "rust-cpu"`, `webviewRequired: false`). Only the interactive desktop GUI uses WebView2.

If a fallback WebView2 path ever stalls (not used by headless exports), it exits with code `78` and emits `WEBVIEW_STARTUP_TIMEOUT` on stderr. Configure the timeout via `VERIPLOT_STARTUP_TIMEOUT_MS` (valid range `1..=120000` ms).

### TIFF, Single-Channel Grayscale & Atomic Failure Safety

```powershell
.\veriplot.exe --render spec.json --out out\Fig1.tif --width-mm 89 --dpi 600 --strict --report out\Fig1.json
.\veriplot.exe --render spec.json --out out\Fig2.tiff --width-mm 89 --dpi 600 --grayscale --strict
```

- `.tif` and `.tiff` output lossless LZW-compressed 8-bit TIFF (RGB by default). Pass `--grayscale` (or JSON `"grayscale": true` in MCP/batch items) for true single-channel 8-bit grayscale PNG/TIFF. `--grayscale` is rejected for SVG and PDF.
- Grayscale uses BT.709 weights (`0.2126 R + 0.7152 G + 0.0722 B`) composited over white for transparent pixels.
- `update_plot` with `renderOut`, `quick_plot` with `saveSpec`, and `--batch` write via same-directory staging files and only replace targets once every item succeeds. On error, prior files are preserved.

### Publication Sizing & Numerical Prediction

```powershell
.\veriplot.exe --render spec.json --out fig.png --width-mm 89 --dpi 600 --strict --report fig.json
.\veriplot.exe --render spec.json --out fig.svg --width-mm 89 --dpi 600 --strict
.\veriplot.exe --render spec.json --out fig.pdf --width-mm 89 --strict
```

- Render task options (`width`, `height`, `scale`, `widthMm`, `dpi`, `grayscale`) are passed via CLI flags, MCP arguments, or batch manifest entries — **not** inside the `veriplot/v1` plot document root.
- Default logical canvas sizes by `exportPreset`: `standard` (`1200×800`), `square` (`1000×1000`), `ieee-single` (`1050×750`), `ieee-double` (`2148×860`).
- `widthMm` sets exact physical width (height scales proportionally); `dpi` defaults to `300` (range `36..=2400`) and computes `scale` (`0.5..=4.0`, mutually exclusive with `scale`). PNG writes `pHYs`, SVG writes physical `mm` dimensions alongside `viewBox`, and PDF writes exact `/MediaBox` dimensions (`1 in = 72 pt = 25.4 mm`).
- Linear and polynomial reports include a numerically stable `series[i].evaluation` object: compute `u = (x - xCenter) / xScale`, evaluate `coefficientsAscending` via Horner's method, then add `yOffset`. Do not predict from rounded display strings in `formulaPlain` under large offsets/timestamps.
- Relative CSV/Excel paths resolve against the spec file's directory (`--render spec.json`), CWD (`--render -` or inline MCP spec), or the manifest directory (`--batch manifest.json`).
- Error bars accept a non-negative scalar or equal-length array (`errCol` for file columns, `errY` for inline arrays; mutually exclusive). Control stroke width via `series[i].errorBarWidth` (`0.4..=6`, default `1.4`).

### Common Commands

```powershell
# 1. Print or export Draft-07 JSON Schema (supports segmented queries to save tokens)
.\veriplot.exe --schema
.\veriplot.exe --schema --mode 2d
.\veriplot.exe --schema --feature fit
.\veriplot.exe --schema --out schema.json

# 2. Inspect CSV / TSV / TXT / Excel / ODS (column stats, missing counts, minAtX/maxAtX, sheets)
.\veriplot.exe --inspect data/iv_sensor.csv --sample-rows 5
.\veriplot.exe --inspect data/experiment.xlsx --sheet Sheet2 --sample-rows 5
.\veriplot.exe --inspect data/mux.csv --column-filter D051 --offset 0 --limit 16

# 3. Validate a spec strictly (returns structured code/path/allowed/suggestion)
.\veriplot.exe --validate spec.json --strict
Get-Content spec.json | .\veriplot.exe --validate -

# 4. Print minimal working examples (iv_fit / bode / ftir / waveform / histogram / bar / surface3d)
.\veriplot.exe --example bode

# 5. Open desktop GUI with 0.7s live mtime hot-reload (zero network ports)
.\veriplot.exe --open spec.json
.\veriplot.exe spec.json

# 6. Headless render to PNG, LZW TIFF, SVG, or vector PDF (supports stdin '-')
.\veriplot.exe --render spec.json --out plot.png --report metrics.json --width 1200 --height 800 --scale 2.5
Get-Content spec.json | .\veriplot.exe --render - --out plot.png --report metrics.json
.\veriplot.exe --render spec.json --out plot.svg
.\veriplot.exe --render spec.json --out plot.pdf --width-mm 89 --strict

# 7. Single-process atomic batch render (supports global --strict or per-item "strict": true)
.\veriplot.exe --batch manifest.json --strict

# 8. Start zero-port stdio MCP server (10 tools)
.\veriplot.exe --mcp
```

### Downsampling vs. Scientific Analysis Separation

- When `downsample` is enabled on a file-backed series with a fit model (`linear`, `poly`, `exp`, `log`, `power`, `spline`), VeriPlot **fits on the full valid raw dataset** and downsamples only the rendered polyline (preserving local extrema).
- Reports always disclose `rawPoints`, `renderedPoints`, `analysisPoints`, and `analysisSource` (default `"raw"`). Only explicit `"analysisSource": "downsampled"` fits on downsampled points.
- Reports honestly classify output via `outputKind`: `"raster"` (PNG/TIFF), `"vector"` (2D/stats SVG/PDF), or `"hybrid"` (3D surface/heatmap SVG/PDF containing raster layers, with `export.embeddedImages`).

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

**10 Tools** (recommended flow: `check_renderer` → `inspect_data` → `quick_plot` / `get_example` → `validate_spec` → `update_plot`):
- `check_renderer`: In-process pure-Rust health check (`engine`, `webviewRequired`, `elapsedMs`).
- `get_schema`: Full Draft-07 schema or segmented slices by `mode` (`2d`/`stats`/`3d`) or `feature` (`fit`/`annotations`/`csv`/`camera`/`axes`/`export`/`style`).
- `inspect_data`: Fast table inspection for CSV/TSV/TXT/XLSX/XLS/XLSB/ODS with pagination (`offset`, `limit`, `columnFilter`), `sheet`/`sheets`, missing counts, and extremum coordinates (`minRow`/`maxRow`/`minAtX`/`maxAtX`).
- `validate_spec`: Structured validator with Damerau-Levenshtein typo suggestions (`code`, `path`, `allowed`, `suggestion`).
- `get_example`: Minimal ready-to-run `veriplot/v1` specs (`iv_fit`, `bode`, `ftir`, `waveform`, `histogram`, `bar`, `surface3d`).
- `quick_plot`: One-shot task templates (`linear_fit`, `bode`, `histogram`, `waveform`) with `sheet`, `saveSpec`, unit label beautification, and strict ambiguity refusal.
- `render_plot`: Renders PNG/TIFF/SVG/PDF with full double-precision report (`parameters`, `stdError`, `ci95`, `dof`, `method`, WLS `chi2`/`reducedChi2`, `axisTransform`, `quality`, `outputKind`).
- `update_plot`: RFC 7396 JSON Merge Patch on existing project files (`null` deletes keys) with atomic optional `renderOut`.
- `batch_render_plots`: Single-process atomic batch rendering.
- `open_in_gui`: Launches the desktop workbench watching the file for live hot-reload.

Batch manifest (`manifest.json`):

```json
[
  { "spec": "01_surface.json", "out": "01_surface.png", "report": "01_report.json", "width": 1200, "height": 800, "scale": 2 },
  { "spec": { "apiVersion": "veriplot/v1", "mode": "3d", "field3d": { "kind": "surface", "expr": "sin(x)*cos(y)", "xRange": [-4, 4], "yRange": [-4, 4] } }, "out": "demo.pdf" }
]
```

> Security: In `--render` / `--batch` mode, VeriPlot writes only to explicitly requested `out` / `report` paths.

---

## 2. Minimal `veriplot/v1` Examples

### 2D Weighted Linear Fit (Nature + Okabe-Ito)

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "style": "nature",
  "palette": "okabe-ito",
  "title": "Resistor I-V Calibration",
  "plot2d": {
    "xLabel": "Current $I$ (mA)",
    "yLabel": "Voltage $U$ (V)",
    "showResiduals": true,
    "series": [
      {
        "name": "WLS Fit",
        "x": [0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
        "y": [1.12, 2.18, 3.31, 4.39, 5.46, 6.62],
        "errY": [0.10, 0.10, 0.12, 0.15, 0.18, 0.25],
        "fit": "linear",
        "weighted": true
      }
    ]
  }
}
```

### 3D Smooth Surface with Floor Contours

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "3d",
  "title": "Electric Dipole Potential",
  "style": "report",
  "field3d": {
    "kind": "surface",
    "xLabel": "$x$ (cm)",
    "yLabel": "$y$ (cm)",
    "zLabel": "Potential $\\varphi$ (V)",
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

### Histogram with Normal Overlay

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "stats",
  "title": "Measurement Error Distribution",
  "stats": {
    "kind": "histogram",
    "xLabel": "Value $x$ (mm)",
    "yLabel": "Count",
    "values": [10.1, 10.2, 10.0, 9.9, 10.3, 10.1, 10.2, 10.0, 10.1, 9.8, 10.4, 10.2],
    "bins": 0,
    "showNormal": true
  }
}
```

### Dual-Axis Bode Plot (IEEE Single Column)

```json
{
  "apiVersion": "veriplot/v1",
  "mode": "2d",
  "style": "ieee",
  "exportPreset": "ieee-single",
  "plot2d": {
    "xLabel": "Frequency $f$ (Hz)",
    "yLabel": "Gain $|H|$ (dB)",
    "y2Label": "Phase $\\varphi$ (°)",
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
      { "name": "Gain $|H|$", "formula": "-10*log10((1-(x/10000)^2)^2+(1.414*x/10000)^2)", "domain": [100, 1000000], "yAxis": "left" },
      { "name": "Phase $\\varphi$", "formula": "-atan2(1.414*(x/10000),1-(x/10000)^2)*180/pi", "domain": [100, 1000000], "yAxis": "right", "lineStyle": "dashed" }
    ]
  }
}
```

---

## 3. Python Example

```python
import json, subprocess, tempfile

spec = {
    "apiVersion": "veriplot/v1",
    "mode": "3d",
    "title": "Circular Aperture Diffraction",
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

## 4. Agent & Batch Conventions

- Pass one CLI action per invocation. Batch sizing/format options belong on each manifest item, never after `--batch`. Limits: up to `4096` items and `128 MiB` expanded JSON.
- `inspect_data` defaults to `16` columns per page (`limit: 1..=64`). Follow `nextOffset` until `null`. Use `columns[].index` (0-based) for duplicate headers.
- `quick_plot` arguments: `linear_fit` (`x`, `y`, `error`), `waveform` (`x`, `yCols`), `bode` (`freq`, `gain`, `phase`, `cutoffHz`), `histogram` (`col`, `bins: 0..=60`, `showNormal`). All accept optional `sheet`.
- When `UNKNOWN_PARAMETER` includes `suggestedPatch`, apply it with RFC 7396 merge semantics (`null` removes keys).
- Pie values must be finite, non-negative, and sum to `> 0`. When residual `dof == 0`, parameter `stdError` is `null`.
- Run regression suites locally with `python tests/review/boundary.py`, `python tests/review/agent.py`, and `python tests/review/publication.py` (the last two require `Pillow`).

---

## 5. Polar Coordinates, Precision & Layout Checks

- `plot2d.polarNegative`: `"signed"` (default; negative radii plotted opposite angle) or `"clip"` (legacy clamp to zero). Both preserve raw data.
- For very narrow linear X/Y ranges, VeriPlot automatically applies a local-origin tick transform (e.g. `[tick ×10⁻¹² + 1]`) and reports it in `axisTransform`. Fits on near-degenerate X spans emit `precisionRisk: true` and a warning.
- 2D `quality` reports `outside`, `legendOverlap`, `formulaOverlap`, `boxesOverlap`, `boxClipped`, `labelClipped`, `pointsOutsideViewport`, and `invalidLogPoints`.

---

## 6. Publication-Ready Additions

- **Weighted Least Squares (WLS)**: Set `"weighted": true` on `plot2d.series[i]` (`fit: "linear"` or `"poly"`, requires positive `errCol` or `errY`). Uses normalized centered Householder QR with $w_i = 1/\sigma_i^2$ and `absolute_sigma = true` covariance. Emits `method: "weighted_least_squares"`, `weighted: true`, `chi2`, and `reducedChi2`.
- **Pure-Rust Vector PDF (`.pdf`)**: Export directly via `--render` / `--batch` / MCP without external tools. Exact `/MediaBox` millimeter sizing via `--width-mm`. 2D/stats are pure `"vector"`; 3D surfaces/heatmaps are honestly marked `"hybrid"` with `embeddedImages`.
- **Native Excel & ODS**: All tabular inputs read `.xlsx`, `.xls`, `.xlsb`, and `.ods` directly using ZIP/OLE2 magic-byte sniffing (even CSV files renamed `.xlsx` parse cleanly). Select worksheets via `--sheet <name|index>` or JSON `"sheet"`.
- **Journal Styles & Colorblind-Safe Palettes**:
  - `style`: `"paper"`, `"report"`, `"match"`, `"nature"` (no grid, open L-frame, Okabe-Ito), `"ieee"` (closed box, IEEE palette), `"acs"` (bold frame `1.8`, no grid, Okabe-Ito).
  - `palette`: `"default"`, `"okabe-ito"`, `"tol-bright"`, `"nature"`, `"ieee"`, `"grayscale"` (auto cycles `solid` / `dashed` / `dotted` line styles for monochrome print).
