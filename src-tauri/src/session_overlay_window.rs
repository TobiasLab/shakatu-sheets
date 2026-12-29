// WebKitGTK 2.54 with NVIDIA drew only the hovered control of the transparent
// overlay, so on Linux the overlay is opaque and cannot fade.
const TRANSPARENT: bool = cfg!(not(target_os = "linux"));

#[derive(Default)]
pub(crate) struct OverlayWindowMode(pub bool);

pub(crate) fn create(app: &tauri::AppHandle) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "session-overlay")
        .ok_or(tauri::Error::WindowNotFound)?;
    tauri::WebviewWindowBuilder::from_config(app, config)?
        .transparent(TRANSPARENT)
        .build()?;
    Ok(())
}

#[tauri::command]
pub(crate) fn session_overlay_supports_opacity() -> bool {
    TRANSPARENT
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OverlayAdjustment {
    Move,
    Resize,
    NextMonitor,
    Fit,
    BeginMove,
    BeginResize,
    Finish,
    Cancel,
}

#[tauri::command]
pub(crate) fn session_overlay_uses_layer_shell(state: tauri::State<'_, OverlayWindowMode>) -> bool {
    state.0
}

// Synchronous Tauri commands run on the main thread, as required by GTK.
#[tauri::command]
pub(crate) fn adjust_session_overlay(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, OverlayWindowMode>,
    action: OverlayAdjustment,
    dx: i32,
    dy: i32,
) -> Result<(), String> {
    if window.label() != "session-overlay" {
        return Err("Only the session overlay can adjust its window.".into());
    }
    if matches!(action, OverlayAdjustment::Fit) {
        if !(320..=480).contains(&dx) || !(64..=480).contains(&dy) {
            return Err("Invalid session overlay size.".into());
        }
        if !state.0 {
            return fit_window(&window, dx, dy).map_err(|error| error.to_string());
        }
    }
    if !state.0 {
        return Err("Wayland overlay placement is only available for the session overlay".into());
    }
    #[cfg(target_os = "linux")]
    return crate::linux_window::adjust(&window, action, dx, dy);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (action, dx, dy);
        Err("Wayland overlay placement is unavailable on this platform".into())
    }
}

fn fit_window(window: &tauri::WebviewWindow, width: i32, height: i32) -> tauri::Result<()> {
    let size = tauri::LogicalSize::new(width, height);
    // Use the original monitor before growing across a display edge. Some compositors
    // manage window positions themselves and do not expose global coordinates.
    if let (Ok(Some(monitor)), Ok(position)) = (window.current_monitor(), window.outer_position()) {
        let area = monitor.work_area();
        let target = size.to_physical::<u32>(monitor.scale_factor());
        let next = tauri::PhysicalPosition::new(
            fit_axis(position.x, area.position.x, area.size.width, target.width),
            fit_axis(position.y, area.position.y, area.size.height, target.height),
        );
        if next != position {
            window.set_position(next)?;
        }
    }
    window.set_size(size)
}

fn fit_axis(position: i32, start: i32, available: u32, size: u32) -> i32 {
    let end = start.saturating_add_unsigned(available.saturating_sub(size));
    position.clamp(start, end)
}

#[cfg(test)]
mod tests {
    #[test]
    fn fitting_keeps_the_overlay_in_the_original_work_area() {
        use super::fit_axis;
        assert_eq!(fit_axis(100, 32, 1048, 315), 100);
        assert_eq!(fit_axis(1016, 32, 1048, 315), 765);
        assert_eq!(fit_axis(-360, -1920, 1920, 428), -428);
        assert_eq!(fit_axis(-1940, -1920, 1920, 428), -1920);
        assert_eq!(fit_axis(120, 32, 200, 315), 32);
    }

    #[test]
    fn every_platform_config_leaves_overlay_creation_to_startup() {
        for config in [
            include_str!("../tauri.conf.json"),
            include_str!("../tauri.windows.conf.json"),
        ] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            let overlay = config["app"]["windows"]
                .as_array()
                .unwrap()
                .iter()
                .find(|window| window["label"] == "session-overlay")
                .unwrap();
            assert_eq!(overlay["create"], false);
        }
    }
}
