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
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "icon_count"
    )]
    icons_per_row: Option<u8>,
    hidden_items: Vec<String>,
}

fn icon_count<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<u8>, D::Error> {
    serde::Deserialize::deserialize(value).map(Some)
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
        if view.icons_per_row.is_some_and(|n| !(5..=8).contains(&n)) {
            return Err("Choose between 5 and 8 overlay icons per row.".into());
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn icon_widths_are_optional_and_saved_independently_of_drop_view() {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::persistence::migrate(&mut connection).unwrap();
        let options = json!({
            "spot": true, "timer": true, "rate": true, "net": true, "trash": false,
            "reviews": true, "loot": "icons", "hiddenItems": ["Black Stone"]
        });
        let mut value = json!({"active":"pace", "pace":options, "strip":options, "drops":options});
        save_settings(&mut connection, &[(LAYOUTS_KEY, Some(&value.to_string()))]).unwrap();
        let old = load_layouts(&connection).unwrap().unwrap();
        assert!(old.pace.icons_per_row.is_none());
        assert_eq!(serde_json::to_value(old).unwrap(), value);

        value["pace"]["iconsPerRow"] = 7.into();
        value["strip"]["loot"] = "off".into();
        value["strip"]["iconsPerRow"] = 5.into();
        value["drops"]["loot"] = "rows".into();
        value["drops"]["iconsPerRow"] = 8.into();
        let mut layouts: OverlayLayouts = serde_json::from_value(value.clone()).unwrap();
        save_layouts(&mut connection, &layouts).unwrap();
        for invalid in [0, 4, 9, 255] {
            layouts.strip.icons_per_row = Some(invalid);
            assert!(save_layouts(&mut connection, &layouts).is_err());
        }
        assert_eq!(
            serde_json::to_value(load_layouts(&connection).unwrap()).unwrap(),
            value
        );
        for invalid in [
            json!(4),
            json!(9),
            json!(6.5),
            json!("7"),
            json!(-1),
            json!(null),
        ] {
            value["drops"]["iconsPerRow"] = invalid;
            save_settings(&mut connection, &[(LAYOUTS_KEY, Some(&value.to_string()))]).unwrap();
            assert!(load_layouts(&connection).is_err());
        }
    }
}
