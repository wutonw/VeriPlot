use serde_json::{json, Value};
use std::{
    env, fs,
    process::{self, Command},
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

const STARTING: u8 = 0;
const READY: u8 = 1;
const EXPIRED: u8 = 2;
pub const START_ERROR: i32 = 78;
const DEFAULT_MS: u64 = 10_000;

fn timeout_ms() -> u64 {
    env::var("VERIPLOT_STARTUP_TIMEOUT_MS")
        .or_else(|_| env::var("DRAWLOGIC_STARTUP_TIMEOUT_MS"))
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|ms| (1..=120_000).contains(ms))
        .unwrap_or(DEFAULT_MS)
}

fn problem(code: &str, message: &str) -> Value {
    json!({"ok":false,"renderOk":false,"code":code,"stage":"webview_startup",
        "message":message,"retryable":false,
        "suggestion":"请在本机普通终端运行同一 EXE 的 --doctor。若仅在 Agent 内失败，请保存工程和批量清单，交由用户在正常桌面环境运行。若两端均失败，请检查 WebView2 Runtime 及用户目录写权限。"})
}

pub fn fail(code: &str, message: &str) -> ! {
    let mut body = problem(code, message);
    body["timeoutMs"] = json!(timeout_ms());
    eprintln!("{body}");
    process::exit(START_ERROR);
}

// A separate OS thread also covers hangs inside WebView creation, before setup().
// Only startup is timed. The webview must acknowledge before starting any export.
pub struct StartupGate(Arc<AtomicU8>);
impl StartupGate {
    pub fn start(headless: bool) -> Self {
        let gate = Self(Arc::new(AtomicU8::new(STARTING)));
        if headless {
            let state = gate.0.clone();
            let delay = Duration::from_millis(timeout_ms());
            std::thread::spawn(move || {
                std::thread::sleep(delay);
                if state
                    .compare_exchange(STARTING, EXPIRED, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok()
                {
                    fail(
                        "WEBVIEW_STARTUP_TIMEOUT",
                        "未收到绘图前端的启动响应。可能与宿主隔离、运行时或系统负载有关。",
                    );
                }
            });
        }
        gate
    }

    pub fn ready(&self) -> bool {
        self.0
            .compare_exchange(STARTING, READY, Ordering::AcqRel, Ordering::Acquire)
            != Err(EXPIRED)
    }
}

#[allow(dead_code)]
pub fn diagnostic() -> Value {
    probe().unwrap_or_else(|e| json!({"ok":false,"code":"PROBE_ERROR","message":e,"stage":"probe"}))
}

#[allow(dead_code)]
fn probe() -> Result<Value, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let spec = dir.path().join("probe.json");
    let png = dir.path().join("probe.png");
    let report = dir.path().join("report.json");
    let input = json!({"apiVersion":"drawlogic/v1","mode":"2d","plot2d":{"series":[{"x":[0,1,2],"y":[1,3,5],"fit":"linear"}]}});
    fs::write(&spec, input.to_string()).map_err(|e| e.to_string())?;
    let start = Instant::now();
    let result = Command::new(env::current_exe().map_err(|e| e.to_string())?)
        .arg("--render")
        .arg(spec)
        .arg("--out")
        .arg(&png)
        .arg("--report")
        .arg(&report)
        .args([
            "--width", "480", "--height", "320", "--scale", "1", "--strict",
        ])
        .output()
        .map_err(|e| e.to_string())?;
    let elapsed = start.elapsed().as_millis();
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        let mut v = child_error(&stderr).unwrap_or_else(|| problem("RENDER_PROBE_FAILED", &stderr));
        v["elapsedMs"] = json!(elapsed);
        return Ok(v);
    }
    let doc: Value = serde_json::from_slice(&fs::read(report).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let bytes = fs::read(png).map_err(|e| e.to_string())?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || doc["analysisOk"] != true
        || !doc["series"][0]["parameters"]["slope"]["value"]
            .as_f64()
            .is_some_and(|k| (k - 2.0).abs() < 1e-8)
    {
        return Err("探针未得到预期的 PNG 或斜率".into());
    }
    Ok(
        json!({"ok":true,"renderOk":true,"analysisOk":true,"engine":"WebView2",
              "elapsedMs":elapsed,"pngBytes":bytes.len(),"timeoutMs":timeout_ms()}),
    )
}

pub fn child_error(text: &str) -> Option<Value> {
    text.lines()
        .rev()
        .filter_map(|s| serde_json::from_str::<Value>(s).ok())
        .find(|v| v["stage"] == "webview_startup")
}
