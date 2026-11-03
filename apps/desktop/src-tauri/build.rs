fn main() {
    // The app's own commands (windows.rs). Listing them here turns each into a permission, such as
    // allow-widget-fit, so only windows whose capability grants it can call it: the widgets
    // (capabilities/).
    let commands = &["widget_fit", "widget_layout", "widget_lock", "widget_drag"];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri-build failed");
}
