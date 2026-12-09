fn main() {
    // The app's own commands. Listing them here turns each into a permission (allow-pair,
    // allow-pair-info), and only the pair window's capability grants them (capabilities/pair.json).
    // The hub window, a page from the hub, has no capability at all.
    let commands = &["pair", "pair_info"];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri-build failed");
}
