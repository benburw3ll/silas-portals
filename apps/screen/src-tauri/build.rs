fn main() {
    // The app's own commands. Listing them here turns each into a permission (allow-pair,
    // allow-find-hub), and only the pair window's capability grants them (capabilities/pair.json).
    // The hub window, a page from the hub, has no capability at all; nor has the app's own page
    // that takes its place while the hub can't be reached.
    let commands = &["pair", "pair_info", "find_hub", "open_outside"];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri-build failed");
}
