# 回归检查

Windows + Python 3.10 或更高版本。在 VeriPlot 根目录运行。脚本会在脚本所在目录建立独立结果目录。默认读取同级 `agent_test_kit`，也可以在每条命令后传入测试包路径。

~~~powershell
python tests/review/regression.py
python tests/review/acceptance.py
python tests/review/integration.py
python tests/review/publication.py
~~~

前三份脚本仅用标准库。publication.py 使用 Pillow 独立解码 TIFF 和 PNG，检查压缩、密度、尺寸和通道，实际运行故意失败的 MCP 请求与多项批处理。脚本不操作桌面窗口。不要用 python -O，部分检查使用 assert。

~~~powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release --locked
~~~

源码构建产物在 `src-tauri/target/release/veriplot.exe`，运行脚本之前将要测的程序与 `WebView2Loader.dll` 放在独立测试包目录，默认文件名 `veriplot.exe`（亦兼容 `画个图吧.exe`）。默认测试包还需附带 `data` 文件夹。
