// Declaring the app's commands makes each one require an `allow-<command>` permission, so a window can call only the
// commands its capability in `capabilities/` grants. Debug-only commands are listed too; release builds do not register
// them, so their permissions grant nothing there.
const COMMANDS: &[&str] = &[
    "session_overlay_uses_layer_shell",
    "session_overlay_supports_opacity",
    "adjust_session_overlay",
    "delete_finished_session",
    "list_finished_sessions",
    "load_history_analytics",
    "load_price_history",
    "load_session_trend",
    "load_active_session",
    "load_consumable_presets",
    "save_consumable_presets",
    "load_item_lists",
    "save_item_lists",
    "load_loot_font",
    "save_loot_font",
    "quantity_learning",
    "load_overlay_layouts",
    "save_overlay_layouts",
    "load_overlay_opacity",
    "save_overlay_opacity",
    "load_theme",
    "save_theme",
    "load_spot_preferences",
    "save_spot_preferences",
    "load_trend_view",
    "save_trend_view",
    "load_debug_roi_samples_enabled",
    "save_debug_roi_samples_enabled",
    "load_market_prices",
    "reopen_session",
    "save_session",
    "fetch_garmoth_characters",
    "inspect_garmoth_consumables",
    "load_garmoth_settings",
    "save_garmoth_api_key",
    "select_garmoth_character",
    "resolve_garmoth_upload",
    "upload_garmoth_session",
    "fetch_market_prices",
    "read_loot_layout",
    "native_capture_capabilities",
    "acknowledge_native_display_batch",
    "load_loot_capture_settings",
    "save_loot_capture_settings",
    "set_native_display_capture_preview_enabled",
    "set_native_display_capture_region",
    "start_native_display_capture",
    "stop_native_display_capture",
    "start_debug_roi_sample_collection",
    "stop_debug_roi_sample_collection",
    "debug_roi_sample_collection_status",
    "log_debug_roi_ocr_issue",
];

#[cfg(target_os = "linux")]
fn build_relative_pointer() {
    use std::{env, path::PathBuf, process::Command};

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let protocols = pkg_config::get_variable("wayland-protocols", "pkgdatadir")
        .expect("install wayland-protocols to build the session overlay");
    let xml =
        PathBuf::from(protocols).join("unstable/relative-pointer/relative-pointer-unstable-v1.xml");
    println!("cargo:rerun-if-changed={}", xml.display());
    println!("cargo:rerun-if-changed=src/relative_pointer.c");
    for (mode, file) in [
        ("client-header", "relative-pointer.h"),
        ("private-code", "relative-pointer.c"),
    ] {
        let status = Command::new("wayland-scanner")
            .arg(mode)
            .arg(&xml)
            .arg(out.join(file))
            .status()
            .expect("run wayland-scanner");
        assert!(
            status.success(),
            "wayland-scanner failed to generate {file}"
        );
    }
    let gtk = pkg_config::Config::new()
        .cargo_metadata(false)
        .probe("gtk+-wayland-3.0")
        .unwrap();
    let wayland = pkg_config::probe_library("wayland-client").unwrap();
    cc::Build::new()
        .flag("-Wno-unused-parameter")
        .includes(gtk.include_paths)
        .includes(wayland.include_paths)
        .include(&out)
        .file(out.join("relative-pointer.c"))
        .file("src/relative_pointer.c")
        .compile("overlay_pointer");
}

fn main() {
    #[cfg(target_os = "linux")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        build_relative_pointer();
    }

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
