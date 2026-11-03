fn main() {
    // widget_fit is an app command. Listing it here turns it into a permission (allow-widget-fit),
    // so only windows whose capability grants it can call it: the widgets (capabilities/).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["widget_fit"])),
    )
    .expect("tauri-build failed");
}
