use rusqlite::Connection;
use tauri::State;

use super::{load_setting, run_database, save_settings, DatabasePath};

const OPACITY_KEY: &str = "session_overlay_opacity";

#[tauri::command]
pub async fn load_overlay_opacity(state: State<'_, DatabasePath>) -> Result<u8, String> {
    run_database(state, |connection| load_overlay_opacity_setting(connection)).await
}

pub(super) fn load_overlay_opacity_setting(connection: &Connection) -> Result<u8, String> {
    Ok(load_setting(connection, OPACITY_KEY)?
        .and_then(|value| value.parse::<u8>().ok())
        .filter(|value| (25..=100).contains(value))
        .unwrap_or(100))
}

#[tauri::command]
pub async fn save_overlay_opacity(
    opacity: u8,
    state: State<'_, DatabasePath>,
) -> Result<(), String> {
    run_database(state, move |connection| {
        save_overlay_opacity_setting(connection, opacity)
    })
    .await
}

pub(super) fn save_overlay_opacity_setting(
    connection: &mut Connection,
    opacity: u8,
) -> Result<(), String> {
    if !(25..=100).contains(&opacity) {
        return Err("Overlay opacity must be between 25 and 100 percent.".into());
    }
    save_settings(connection, &[(OPACITY_KEY, Some(&opacity.to_string()))])
}

const LAYOUTS_KEY: &str = "session_overlay_layouts";

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Layout {
    Pace,
    Strip,
    Drops,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum DropView {
    Off,
    Icons,
    Rows,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LayoutOptions {
    spot: bool,
    timer: bool,
    rate: bool,
    net: bool,
    trash: bool,
    reviews: bool,
    loot: DropView,
    hidden_items: Vec<String>,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverlayLayouts {
    active: Layout,
    pace: LayoutOptions,
    strip: LayoutOptions,
    drops: LayoutOptions,
}

fn validate_layouts(layouts: &OverlayLayouts) -> Result<(), String> {
    for view in [&layouts.pace, &layouts.strip, &layouts.drops] {
        if !(view.timer || view.rate || view.net || view.trash)
            && matches!(view.loot, DropView::Off)
        {
            return Err("Keep at least one session metric or the drop list visible.".into());
        }
        let mut seen = std::collections::HashSet::new();
        if view
            .hidden_items
            .iter()
            .any(|name| name.trim().is_empty() || !seen.insert(name))
        {
            return Err("Invalid hidden overlay items.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn load_overlay_layouts(
    state: State<'_, DatabasePath>,
) -> Result<Option<OverlayLayouts>, String> {
    run_database(state, |connection| load_layouts(connection)).await
}

pub(super) fn load_layouts(connection: &Connection) -> Result<Option<OverlayLayouts>, String> {
    let Some(value) = load_setting(connection, LAYOUTS_KEY)? else {
        return Ok(None);
    };
    let layouts = serde_json::from_str(&value).map_err(|_| "Invalid saved overlay layouts.")?;
    validate_layouts(&layouts)?;
    Ok(Some(layouts))
}

#[tauri::command]
pub async fn save_overlay_layouts(
    layouts: OverlayLayouts,
    state: State<'_, DatabasePath>,
) -> Result<(), String> {
    run_database(state, move |connection| save_layouts(connection, &layouts)).await
}

pub(super) fn save_layouts(
    connection: &mut Connection,
    layouts: &OverlayLayouts,
) -> Result<(), String> {
    validate_layouts(layouts)?;
    let value = serde_json::to_string(layouts).map_err(|error| error.to_string())?;
    save_settings(connection, &[(LAYOUTS_KEY, Some(&value))])
}
