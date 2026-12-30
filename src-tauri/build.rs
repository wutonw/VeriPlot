fn main() {
    println!("cargo::rustc-check-cfg=cfg(mobile)");
    #[cfg(feature = "gui")]
    tauri_build::build();
}
