fn main() {
    // The app's own command (windows.rs). Listing it here turns it into a permission,
    // allow-widget-fit, so only windows whose capability grants it can call it: the widgets
    // (capabilities/). The others are written by hand in permissions/.
    let commands = &["widget_fit"];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri-build failed");
}
