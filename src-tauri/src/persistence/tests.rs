use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use rusqlite::Connection;

use crate::garmoth::GarmothOperations;

use super::{
    analytics::{
        load_history_analytics_records, AnalyticsItem, AnalyticsQuery, RareEvent, RareLoot,
        SessionPacing,
    },
    configure_connection,
    garmoth_uploads::{
        claim_garmoth_upload, finish_garmoth_upload, load_garmoth_upload_status,
        release_garmoth_upload, resolve_unknown_garmoth_upload, GarmothUploadStatus,
    },
    market_prices::{
        load_market_price_records, load_price_history_records, MarketPriceSnapshot, Region,
    },
    migrate, open_database,
    sessions::{
        apply_finished_session_consumables_record, delete_finished_session_at_path,
        delete_finished_session_record, list_finished_session_records, load_active_session_record,
        load_session_by_id, load_session_trend_records, reopen_session_record, save_session_record,
        EntrySource, HistoryQuery, LootEvent, NetSample, SessionEntry, SessionRecord,
        SessionStatus, Valuation,
    },
    settings::{load_setting, save_settings, save_settings_if_unchanged},
};

#[test]
fn database_path_reports_why_startup_could_not_open_it() {
    let opened = super::DatabasePath::new(Ok(PathBuf::from("/data/shakatu-sheets.sqlite3")));
    assert_eq!(
        opened.path().unwrap(),
        &PathBuf::from("/data/shakatu-sheets.sqlite3")
    );
    let failed = super::DatabasePath::new(Err(
        "database version 99 is newer than supported version 6".into(),
    ));
    assert_eq!(
        failed.path().unwrap_err(),
        "Could not open the database: database version 99 is newer than supported version 6"
    );
}

#[test]
fn retry_reads_the_original_session_and_never_creates_a_missing_database() {
    let (path, mut connection) = temporary_database();
    let original = session(SessionStatus::Paused);
    save_session_record(&mut connection, &original).unwrap();
    drop(connection);

    let loaded = super::sessions::retry_session_load(&path).unwrap().unwrap();
    assert_eq!(loaded.id, original.id);
    assert_eq!(loaded.entries[0].quantity, original.entries[0].quantity);
    remove_temporary_database(&path);
    assert!(open_database(&path).is_err());
    assert!(super::sessions::retry_session_load(&path).is_err());
    assert!(!path.exists());
}

fn temporary_database() -> (PathBuf, Connection) {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!(
        "shakatu-sheets-test-{}-{nonce}.sqlite3",
        std::process::id()
    ));
    let mut connection = super::open_or_create_database(&path).expect("open temporary database");
    migrate(&mut connection).expect("migrate temporary database");
    (path, connection)
}

fn remove_temporary_database(path: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{suffix}", path.display()));
    }
}

fn session(status: SessionStatus) -> SessionRecord {
    SessionRecord {
        id: "session-1".into(),
        region: Region::Eu,
        grind_spot_id: "sycraia-lower-revamp".into(),
        status,
        started_at: (status == SessionStatus::Running).then_some(1_000),
        elapsed_ms: 5_000,
        entries: vec![SessionEntry {
            id: "entry-1".into(),
            name: "Ancient Undersea Weapon Power Stone".into(),
            quantity: 10.0,
            unit_price: 107_900,
            valuation: Valuation::Vendor,
            sale_multiplier: 1.0,
            source: EntrySource::Manual,
            created_at: 2_000,
            garmoth_consumable_id: None,
        }],
    }
}

fn database() -> Connection {
    let mut connection = Connection::open_in_memory().expect("open in-memory database");
    configure_connection(&connection).expect("configure database");
    migrate(&mut connection).expect("migrate database");
    connection
}

#[test]
fn migrates_and_round_trips_an_active_session() {
    let mut connection = database();
    let mut expected = session(SessionStatus::Running);
    expected.entries[0].source = EntrySource::Recognition;

    save_session_record(&mut connection, &expected).expect("save session");

    assert_eq!(
        load_active_session_record(&connection).unwrap(),
        Some(expected)
    );
}

#[test]
fn finished_sessions_are_immutable() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).expect("finish session");

    assert_eq!(load_active_session_record(&connection).unwrap(), None);
    assert_eq!(
        load_session_by_id(&connection, &finished.id).unwrap(),
        Some(finished.clone())
    );

    let mut changed = finished;
    changed.elapsed_ms += 1;
    assert_eq!(
        save_session_record(&mut connection, &changed).unwrap_err(),
        "finished sessions are immutable"
    );
}

#[test]
fn reopens_a_finished_session_and_replaces_an_empty_placeholder() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    let mut placeholder = session(SessionStatus::Idle);
    placeholder.id = "placeholder".into();
    placeholder.elapsed_ms = 0;
    placeholder.entries.clear();
    save_session_record(&mut connection, &placeholder).unwrap();

    let reopened = reopen_session_record(&mut connection, &finished.id).unwrap();

    assert_eq!(reopened.status, SessionStatus::Paused);
    assert_eq!(
        load_active_session_record(&connection).unwrap(),
        Some(reopened)
    );
    assert_eq!(
        load_session_by_id(&connection, &placeholder.id).unwrap(),
        None
    );
    assert!(list_finished_session_records(&connection, &history_query())
        .unwrap()
        .records
        .is_empty());
}

#[test]
fn refuses_to_replace_an_active_session_with_progress() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    let mut active = session(SessionStatus::Paused);
    active.id = "active".into();
    active.entries[0].id = "active-entry".into();
    save_session_record(&mut connection, &active).unwrap();

    assert_eq!(
        reopen_session_record(&mut connection, &finished.id).unwrap_err(),
        "finish the current active session before reopening another one"
    );
    assert_eq!(
        load_active_session_record(&connection).unwrap(),
        Some(active)
    );
    assert_eq!(
        list_finished_session_records(&connection, &history_query())
            .unwrap()
            .records[0]
            .session,
        finished
    );
}

#[test]
fn rejects_invalid_timer_state() {
    let mut connection = database();
    let mut invalid = session(SessionStatus::Paused);
    invalid.started_at = Some(1_000);

    assert_eq!(
        save_session_record(&mut connection, &invalid).unwrap_err(),
        "only running sessions may have a start timestamp"
    );
}

#[test]
fn loads_the_latest_market_prices_for_each_region() {
    let connection = database();
    connection
        .execute(
            "INSERT INTO price_snapshots (region, item_id, sub_id, base_price, fetched_at)
             VALUES ('eu', 16001, 0, 100000, 1000),
                    ('eu', 16001, 0, 129000, 2000),
                    ('na', 16001, 0, 218000, 3000)",
            [],
        )
        .unwrap();

    assert_eq!(
        load_market_price_records(&connection, Region::Eu).unwrap(),
        vec![MarketPriceSnapshot {
            item_id: 16_001,
            sub_id: 0,
            base_price: 129_000,
            fetched_at: 2_000,
        }]
    );
    assert_eq!(
        load_market_price_records(&connection, Region::Na).unwrap()[0].base_price,
        218_000
    );
}

#[test]
fn lists_finished_sessions_with_their_timestamps() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();

    let records = list_finished_session_records(&connection, &history_query())
        .unwrap()
        .records;

    assert_eq!(records.len(), 1);
    assert_eq!(records[0].session, finished);
    assert!(records[0].finished_at > 0);
}

#[test]
fn deletes_a_finished_session_without_touching_the_active_session() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "INSERT INTO garmoth_uploads (session_id, status, updated_at)
             VALUES (?1, 'success', 1000)",
            [&finished.id],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO price_snapshots (session_id, region, item_id, sub_id, base_price, fetched_at)
             VALUES (?1, 'eu', 1, 0, 100, 1000),
                    (NULL, 'eu', 2, 0, 200, 1000)",
            [&finished.id],
        )
        .unwrap();
    let mut active = session(SessionStatus::Paused);
    active.id = "active".into();
    active.entries[0].id = "active-entry".into();
    save_session_record(&mut connection, &active).unwrap();

    delete_finished_session_record(&connection, &finished.id).unwrap();

    assert_eq!(load_session_by_id(&connection, &finished.id).unwrap(), None);
    assert_eq!(
        load_active_session_record(&connection).unwrap(),
        Some(active)
    );
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        None
    );
    assert_eq!(
        connection
            .query_row(
                "SELECT COUNT(*) FROM session_entries WHERE session_id = ?1",
                [&finished.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
        0
    );
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM price_snapshots", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
        1
    );
}

#[test]
fn refuses_to_delete_unfinished_sessions() {
    let mut connection = database();
    for (index, status) in [
        SessionStatus::Idle,
        SessionStatus::Running,
        SessionStatus::Paused,
    ]
    .into_iter()
    .enumerate()
    {
        let mut active = session(status);
        active.id = format!("active-{index}");
        active.entries[0].id = format!("active-entry-{index}");
        save_session_record(&mut connection, &active).unwrap();

        assert_eq!(
            delete_finished_session_record(&connection, &active.id).unwrap_err(),
            format!("finished session {} was not found", active.id)
        );
        assert_eq!(
            load_session_by_id(&connection, &active.id).unwrap(),
            Some(active)
        );
    }
}

#[test]
fn serializes_session_deletion_with_garmoth_operations() {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            let (path, mut connection) = temporary_database();
            let finished = session(SessionStatus::Finished);
            save_session_record(&mut connection, &finished).unwrap();
            drop(connection);
            let operations = GarmothOperations::default();
            let guard = operations.lock().await;
            let deletion = delete_finished_session_at_path(&path, &finished.id, &operations);
            tokio::pin!(deletion);

            assert!(
                tokio::time::timeout(Duration::from_millis(10), &mut deletion)
                    .await
                    .is_err()
            );
            drop(guard);
            deletion.await.unwrap();

            let connection = open_database(&path).unwrap();
            assert_eq!(load_session_by_id(&connection, &finished.id).unwrap(), None);
            drop(connection);
            remove_temporary_database(&path);
        });
}

#[test]
fn refuses_to_reopen_a_session_reserved_for_garmoth() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "INSERT INTO garmoth_uploads (session_id, status, updated_at)
             VALUES (?1, 'unknown', 1000)",
            [&finished.id],
        )
        .unwrap();

    assert_eq!(
        reopen_session_record(&mut connection, &finished.id).unwrap_err(),
        "Sessions sent to Garmoth cannot be reopened."
    );
    assert_eq!(
        list_finished_session_records(&connection, &history_query())
            .unwrap()
            .records[0]
            .garmoth_upload_status,
        Some(GarmothUploadStatus::Unknown)
    );
}

#[test]
fn transitions_garmoth_upload_reservations_without_duplicates() {
    let (path, mut connection) = temporary_database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();

    claim_garmoth_upload(&mut connection, &finished.id, false).unwrap();
    assert_eq!(
        claim_garmoth_upload(&mut connection, &finished.id, false).unwrap_err(),
        "This session may already exist on Garmoth; check Garmoth before taking further action."
    );
    release_garmoth_upload(&connection, &finished.id).unwrap();
    claim_garmoth_upload(&mut connection, &finished.id, false).unwrap();
    finish_garmoth_upload(&connection, &finished.id).unwrap();

    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        Some(GarmothUploadStatus::Success)
    );
    assert_eq!(
        claim_garmoth_upload(&mut connection, &finished.id, false).unwrap_err(),
        "This session was already uploaded to Garmoth."
    );
    drop(connection);
    remove_temporary_database(&path);
}

#[test]
fn upgrades_a_populated_version_one_database() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('existing', 'value', 1000)",
            [],
        )
        .unwrap();
    connection
        .execute("DROP TABLE garmoth_uploads", [])
        .unwrap();
    connection
        .execute("DROP INDEX sessions_finished_region_time_idx", [])
        .unwrap();
    connection
        .execute(
            "ALTER TABLE session_entries DROP COLUMN garmoth_consumable_id",
            [],
        )
        .unwrap();
    connection
        .execute("DROP TABLE session_net_samples", [])
        .unwrap();
    connection
        .execute("DROP TABLE session_loot_events", [])
        .unwrap();
    connection
        .execute("DELETE FROM schema_migrations WHERE version >= 2", [])
        .unwrap();

    migrate(&mut connection).unwrap();

    assert_eq!(
        connection
            .query_row(
                "SELECT value FROM settings WHERE key = 'existing'",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
        "value"
    );
    assert_eq!(
        load_session_by_id(&connection, &finished.id).unwrap(),
        Some(finished)
    );
    assert_eq!(
        connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
        7
    );
}

#[test]
fn conditionally_saves_settings_only_for_the_expected_key() {
    let (path, mut connection) = temporary_database();
    save_settings(&mut connection, &[("api-key", Some("old"))]).unwrap();

    assert!(save_settings_if_unchanged(
        &mut connection,
        "api-key",
        "old",
        &[("characters", Some("old-account"))],
    )
    .unwrap());
    save_settings(&mut connection, &[("api-key", Some("new"))]).unwrap();
    assert!(!save_settings_if_unchanged(
        &mut connection,
        "api-key",
        "old",
        &[("characters", Some("stale"))],
    )
    .unwrap());
    assert_eq!(
        load_setting(&connection, "characters").unwrap().as_deref(),
        Some("old-account")
    );
    drop(connection);
    remove_temporary_database(&path);
}

#[cfg(unix)]
#[test]
fn restricts_local_database_permissions() {
    use std::os::unix::fs::PermissionsExt;

    let (path, connection) = temporary_database();
    drop(connection);

    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    remove_temporary_database(&path);
}

#[test]
fn overlay_layouts_keep_independent_options_and_reject_invalid_changes() {
    use super::overlay::{load_layouts, save_layouts, OverlayLayouts};
    let mut connection = database();
    assert!(load_layouts(&connection).unwrap().is_none());
    let options = serde_json::json!({
        "spot": true, "timer": false, "rate": true, "net": false, "trash": false,
        "reviews": true, "loot": "icons", "hiddenItems": ["Black Stone"]
    });
    let mut settings =
        serde_json::json!({"active":"strip", "pace":options, "strip":options, "drops":options});
    settings["strip"]["loot"] = "off".into();
    settings["drops"]["loot"] = "rows".into();
    let decode = |value| serde_json::from_value::<OverlayLayouts>(value);
    save_layouts(&mut connection, &decode(settings.clone()).unwrap()).unwrap();
    for (field, invalid) in [
        ("rate", serde_json::json!(false)),
        ("hiddenItems", serde_json::json!([""])),
        ("hiddenItems", serde_json::json!(["X", "X"])),
    ] {
        let mut changed = settings.clone();
        changed["strip"][field] = invalid;
        assert!(save_layouts(&mut connection, &decode(changed).unwrap()).is_err());
    }
    assert_eq!(
        serde_json::to_value(load_layouts(&connection).unwrap()).unwrap(),
        settings
    );
    settings["active"] = "unknown".into();
    assert!(decode(settings).is_err());
}

#[test]
fn overlay_opacity_persists_and_rejects_invalid_values() {
    use super::overlay::{load_overlay_opacity_setting, save_overlay_opacity_setting};

    let mut connection = database();
    assert_eq!(load_overlay_opacity_setting(&connection).unwrap(), 100);
    save_overlay_opacity_setting(&mut connection, 55).unwrap();
    for invalid in [0, 24, 101, 255] {
        assert!(save_overlay_opacity_setting(&mut connection, invalid).is_err());
        assert_eq!(load_overlay_opacity_setting(&connection).unwrap(), 55);
    }
    for value in [25, 100] {
        save_overlay_opacity_setting(&mut connection, value).unwrap();
        assert_eq!(load_overlay_opacity_setting(&connection).unwrap(), value);
    }
    save_settings(
        &mut connection,
        &[("session_overlay_opacity", Some("invalid"))],
    )
    .unwrap();
    assert_eq!(load_overlay_opacity_setting(&connection).unwrap(), 100);
}

#[test]
fn loot_font_defaults_persists_and_rejects_unknown_values() {
    use super::loot_font::{load_loot_font_setting, save_loot_font_setting, LootFont};
    let mut connection = database();
    assert_eq!(
        load_loot_font_setting(&connection).unwrap(),
        LootFont::Korean
    );
    for font in [LootFont::StrongSword, LootFont::Korean] {
        save_loot_font_setting(&mut connection, font).unwrap();
        assert_eq!(load_loot_font_setting(&connection).unwrap(), font);
        assert_eq!(
            serde_json::from_str::<LootFont>(&serde_json::to_string(&font).unwrap()).unwrap(),
            font
        );
    }
    assert!(serde_json::from_str::<LootFont>("\"unknown\"").is_err());
    save_settings(&mut connection, &[("loot_font", Some("unknown"))]).unwrap();
    assert!(load_loot_font_setting(&connection).is_err());
}

#[cfg(debug_assertions)]
#[test]
fn debug_roi_samples_setting_defaults_off_persists_and_rejects_unknown_values() {
    use super::preferences::{load_debug_roi_samples_setting, save_debug_roi_samples_setting};
    let mut connection = database();
    assert!(!load_debug_roi_samples_setting(&connection).unwrap());
    for enabled in [true, false] {
        save_debug_roi_samples_setting(&mut connection, enabled).unwrap();
        assert_eq!(
            load_debug_roi_samples_setting(&connection).unwrap(),
            enabled
        );
    }
    save_settings(
        &mut connection,
        &[("debug_roi_samples_enabled", Some("yes"))],
    )
    .unwrap();
    assert!(load_debug_roi_samples_setting(&connection).is_err());
}

#[test]
fn trend_view_defaults_to_net_persists_and_rejects_unknown_values() {
    use super::preferences::{load_trend_view_setting, save_trend_view_setting, TrendView};
    let mut connection = database();
    assert_eq!(
        load_trend_view_setting(&connection).unwrap(),
        TrendView::Net
    );
    for view in [TrendView::Pace, TrendView::Net] {
        save_trend_view_setting(&mut connection, view).unwrap();
        assert_eq!(load_trend_view_setting(&connection).unwrap(), view);
    }
    assert!(serde_json::from_str::<TrendView>(r#""rate""#).is_err());
    save_settings(&mut connection, &[("trend_view", Some("rate"))]).unwrap();
    assert!(load_trend_view_setting(&connection).is_err());
}

#[test]
fn theme_and_spot_preferences_persist_and_reject_invalid_values() {
    use super::preferences::{
        load_spot_preferences_setting, load_theme_setting, save_spot_preferences_setting,
        save_theme_setting, SpotPreferences, Theme,
    };
    let mut connection = database();
    assert_eq!(load_theme_setting(&connection).unwrap(), None);
    for theme in [Theme::Light, Theme::Dark] {
        save_theme_setting(&mut connection, theme).unwrap();
        assert_eq!(load_theme_setting(&connection).unwrap(), Some(theme));
    }
    assert!(serde_json::from_str::<Theme>("\"moss\"").is_err());
    save_settings(&mut connection, &[("theme", Some("moss"))]).unwrap();
    assert!(load_theme_setting(&connection).is_err());

    assert_eq!(load_spot_preferences_setting(&connection).unwrap(), None);
    let preferences: SpotPreferences = serde_json::from_value(serde_json::json!({
        "favorites": ["garmoth-162", "sycraia-lower-revamp"],
        "recent": ["stars-end-revamp"]
    }))
    .unwrap();
    save_spot_preferences_setting(&mut connection, &preferences).unwrap();
    assert_eq!(
        load_spot_preferences_setting(&connection).unwrap(),
        Some(preferences.clone())
    );
    for invalid in [
        serde_json::json!({"favorites": [""], "recent": []}),
        serde_json::json!({"favorites": ["Sycraia"], "recent": []}),
        serde_json::json!({"favorites": [], "recent": ["a", "b", "c", "d", "e", "f", "g", "h", "i"]}),
        serde_json::json!({"favorites": vec!["spot"; 201], "recent": []}),
    ] {
        let invalid: SpotPreferences = serde_json::from_value(invalid).unwrap();
        assert!(save_spot_preferences_setting(&mut connection, &invalid).is_err());
    }
    assert!(serde_json::from_value::<SpotPreferences>(
        serde_json::json!({"favorites": [], "recent": [], "extra": 1})
    )
    .is_err());
    assert_eq!(
        load_spot_preferences_setting(&connection).unwrap(),
        Some(preferences)
    );
    save_settings(
        &mut connection,
        &[("grind_spot_preferences", Some("not json"))],
    )
    .unwrap();
    assert!(load_spot_preferences_setting(&connection).is_err());
}

fn history_query() -> HistoryQuery {
    HistoryQuery {
        region: Some(Region::Eu),
        grind_spot_id: None,
        finished_from_ms: None,
        finished_before_ms: None,
        offset: 0,
        limit: 20,
    }
}

fn history_fixture(connection: &mut Connection, id: &str, spot: &str, time: i64, elapsed: i64) {
    let mut record = session(SessionStatus::Finished);
    record.id = id.into();
    record.grind_spot_id = spot.into();
    record.elapsed_ms = elapsed;
    record.entries[0].id = format!("{id}-entry");
    save_session_record(connection, &record).unwrap();
    connection
        .execute(
            "UPDATE sessions SET finished_at = ?1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![time, id],
        )
        .unwrap();
}

#[test]
fn history_pages_all_sessions_and_filters_before_paging() {
    let mut connection = database();
    for index in 0..45 {
        history_fixture(
            &mut connection,
            &format!("s-{index:02}"),
            if index < 4 { "older" } else { "newer" },
            1000 + index / 2,
            1000,
        );
    }
    history_fixture(&mut connection, "na", "other", 5000, 1000);
    connection
        .execute("UPDATE sessions SET region = 'na' WHERE id = 'na'", [])
        .unwrap();
    let mut query = history_query();
    let first = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(first.total_count, 45);
    assert_eq!(first.records.len(), 20);
    assert_eq!(
        first
            .spot_summaries
            .iter()
            .map(|s| s.session_count)
            .sum::<i64>(),
        45
    );
    let expected_summaries = serde_json::to_value(&first.spot_summaries).unwrap();
    let mut ids = Vec::new();
    for offset in [0, 20, 40] {
        query.offset = offset;
        let page = list_finished_session_records(&connection, &query).unwrap();
        assert_eq!(
            serde_json::to_value(&page.spot_summaries).unwrap(),
            expected_summaries
        );
        ids.extend(page.records.into_iter().map(|record| record.session.id));
    }
    assert_eq!(ids.len(), 45);
    assert_eq!(ids[0], "s-44");
    assert_eq!(ids[1], "s-42");
    assert_eq!(ids[2], "s-43");
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 45);
    query.grind_spot_id = Some("older".into());
    let older = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(older.offset, 0);
    assert_eq!(older.total_count, 4);
    assert_eq!(older.records.len(), 4);
    assert_eq!(older.spot_summaries.len(), 2);
    let latest = |spot: &str| {
        older
            .spot_summaries
            .iter()
            .find(|summary| summary.grind_spot_id == spot)
            .unwrap()
            .last_finished_at
    };
    assert_eq!(latest("older"), 1001);
    assert_eq!(latest("newer"), 1022);
    query.finished_from_ms = Some(1001);
    query.finished_before_ms = Some(1002);
    let dated = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(
        dated
            .records
            .iter()
            .map(|r| r.session.id.as_str())
            .collect::<Vec<_>>(),
        ["s-02", "s-03"]
    );
    connection
        .execute(
            "UPDATE sessions SET finished_at = NULL WHERE id = 's-02'",
            [],
        )
        .unwrap();
    assert_eq!(
        list_finished_session_records(&connection, &query)
            .unwrap()
            .total_count,
        2
    );
    query = history_query();
    query.region = Some(Region::Na);
    assert_eq!(
        list_finished_session_records(&connection, &query)
            .unwrap()
            .total_count,
        1
    );
    query.region = None;
    let all_regions = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(all_regions.total_count, 46);
    assert_eq!(all_regions.records[0].session.id, "na");
    assert_eq!(all_regions.spot_summaries.len(), 3);
    query.region = Some(Region::Na);
    query.grind_spot_id = Some("missing".into());
    let empty = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(empty.total_count, 0);
    assert!(empty.records.is_empty());
}

#[test]
fn history_aggregates_stored_values_without_multiplying_duration() {
    let mut connection = database();
    let mut record = session(SessionStatus::Finished);
    record.elapsed_ms = 1_800_000;
    record.entries[0].quantity = 2.0;
    record.entries[0].unit_price = 101;
    record.entries[0].valuation = Valuation::Market;
    record.entries[0].sale_multiplier = 0.845;
    let mut vendor = record.entries[0].clone();
    vendor.id = "vendor".into();
    vendor.quantity = 3.0;
    vendor.unit_price = 10;
    vendor.valuation = Valuation::Vendor;
    vendor.sale_multiplier = 1.0;
    let mut expense = vendor.clone();
    expense.id = "expense".into();
    expense.quantity = 1.0;
    expense.unit_price = 250;
    expense.valuation = Valuation::Expense;
    expense.sale_multiplier = 0.0;
    record.entries.extend([vendor, expense]);
    save_session_record(&mut connection, &record).unwrap();
    history_fixture(&mut connection, "zero", &record.grind_spot_id, 1000, 0);
    history_fixture(
        &mut connection,
        "empty",
        &record.grind_spot_id,
        1000,
        5_400_000,
    );
    connection
        .execute("DELETE FROM session_entries WHERE session_id = 'empty'", [])
        .unwrap();
    let query = history_query();
    let before = list_finished_session_records(&connection, &query).unwrap();
    let spot = &before.spot_summaries[0];
    assert_eq!(spot.session_count, 3);
    assert_eq!(spot.zero_duration_count, 1);
    assert_eq!(spot.elapsed_ms, 7_200_000);
    assert!((spot.timed_net - -49.31).abs() < 1e-8);
    assert!((spot.net - (1_079_000.0 - 49.31)).abs() < 1e-8);
    connection.execute("INSERT INTO price_snapshots (region, item_id, sub_id, base_price, fetched_at) VALUES ('eu', 16001, 0, 999999, 9000)", []).unwrap();
    let after = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap()
    );
    let mut active = session(SessionStatus::Paused);
    active.id = "active".into();
    active.entries.clear();
    save_session_record(&mut connection, &active).unwrap();
    assert_eq!(
        list_finished_session_records(&connection, &query)
            .unwrap()
            .total_count,
        3
    );
}

#[test]
fn history_refreshes_after_reopen_refinish_and_last_page_deletion() {
    let mut connection = database();
    for index in 0..21 {
        history_fixture(
            &mut connection,
            &format!("s-{index:02}"),
            "spot",
            1000 + index,
            1000,
        );
    }
    let mut query = history_query();
    query.offset = 20;
    delete_finished_session_record(&connection, "s-00").unwrap();
    let page = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(page.total_count, 20);
    assert_eq!(page.offset, 0);
    assert_eq!(page.records.len(), 20);
    let mut reopened = reopen_session_record(&mut connection, "s-01").unwrap();
    assert_eq!(
        list_finished_session_records(&connection, &query)
            .unwrap()
            .total_count,
        19
    );
    reopened.status = SessionStatus::Finished;
    save_session_record(&mut connection, &reopened).unwrap();
    let page = list_finished_session_records(&connection, &query).unwrap();
    assert_eq!(page.total_count, 20);
    assert_eq!(page.records[0].session.id, "s-01");
    assert!(page.records[0].finished_at > 1020);
    assert_eq!(page.spot_summaries[0].session_count, 20);
}

#[test]
fn history_rejects_invalid_queries() {
    let connection = database();
    for limit in [0, 101, -1] {
        let mut query = history_query();
        query.limit = limit;
        assert!(list_finished_session_records(&connection, &query).is_err());
    }
    let mut query = history_query();
    query.offset = -1;
    assert!(list_finished_session_records(&connection, &query).is_err());
    query = history_query();
    query.finished_from_ms = Some(2000);
    query.finished_before_ms = Some(2000);
    assert!(list_finished_session_records(&connection, &query).is_err());
    query = history_query();
    query.finished_from_ms = Some(-1);
    assert!(list_finished_session_records(&connection, &query).is_err());
    query = history_query();
    query.grind_spot_id = Some(" ".into());
    assert!(list_finished_session_records(&connection, &query).is_err());
}

#[test]
fn history_index_migration_preserves_populated_version_two_database() {
    let mut connection = database();
    history_fixture(&mut connection, "existing", "spot", 1000, 1000);
    connection.execute_batch("ALTER TABLE garmoth_uploads DROP COLUMN was_uploaded; DROP TABLE session_net_samples; DROP TABLE session_loot_events; DROP INDEX sessions_finished_region_time_idx; ALTER TABLE session_entries DROP COLUMN garmoth_consumable_id; DELETE FROM schema_migrations WHERE version >= 3;").unwrap();
    migrate(&mut connection).unwrap();
    migrate(&mut connection).unwrap();
    assert_eq!(
        list_finished_session_records(&connection, &history_query())
            .unwrap()
            .records[0]
            .session
            .id,
        "existing"
    );
    let plan: String = connection.query_row("EXPLAIN QUERY PLAN SELECT id FROM sessions WHERE status='finished' AND region='eu' ORDER BY COALESCE(finished_at, updated_at) DESC, id ASC LIMIT 20", [], |row| row.get(3)).unwrap();
    assert!(plan.contains("sessions_finished_region_time_idx"), "{plan}");
    assert_eq!(
        connection
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version=3",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn explicit_reupload_keeps_unknown_blocked_and_restores_prior_success() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    assert!(!claim_garmoth_upload(&mut connection, &finished.id, false).unwrap());
    finish_garmoth_upload(&connection, &finished.id).unwrap();
    assert!(claim_garmoth_upload(&mut connection, &finished.id, false).is_err());
    assert!(claim_garmoth_upload(&mut connection, &finished.id, true).unwrap());
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        Some(GarmothUploadStatus::Unknown)
    );
    assert!(claim_garmoth_upload(&mut connection, &finished.id, true).is_err());
    // A connect failure on a repeat restores success instead of removing the old marker.
    finish_garmoth_upload(&connection, &finished.id).unwrap();
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        Some(GarmothUploadStatus::Success)
    );
    assert!(reopen_session_record(&mut connection, &finished.id).is_err());
}

#[test]
fn consumable_migration_preserves_old_rows_and_finished_price_snapshots() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection.execute_batch("ALTER TABLE garmoth_uploads DROP COLUMN was_uploaded; DROP TABLE session_net_samples; DROP TABLE session_loot_events; ALTER TABLE session_entries DROP COLUMN garmoth_consumable_id; DELETE FROM schema_migrations WHERE version >= 4;").unwrap();
    migrate(&mut connection).unwrap();
    migrate(&mut connection).unwrap();
    assert_eq!(
        load_session_by_id(&connection, &finished.id).unwrap(),
        Some(finished)
    );

    let mut record = session(SessionStatus::Idle);
    record.id = "consumable-session".into();
    record.entries[0].id = "consumable-entry".into();
    record.entries[0].valuation = Valuation::Expense;
    record.entries[0].garmoth_consumable_id = Some(1411);
    record.entries[0].quantity = 3.0;
    record.entries[0].unit_price = 50;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        load_session_by_id(&connection, &record.id).unwrap(),
        Some(record.clone())
    );
    record.status = SessionStatus::Finished;
    save_session_record(&mut connection, &record).unwrap();
    record.entries[0].unit_price = 100;
    assert!(save_session_record(&mut connection, &record).is_err());
    let stored = load_session_by_id(&connection, &record.id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.entries[0].unit_price, 50);
    assert_eq!(stored.entries[0].garmoth_consumable_id, Some(1411));
}

#[test]
fn rejects_invalid_consumable_session_metadata() {
    let mut connection = database();
    let mut record = session(SessionStatus::Idle);
    record.entries[0].garmoth_consumable_id = Some(1411);
    assert!(save_session_record(&mut connection, &record).is_err());
    record.entries[0].valuation = Valuation::Expense;
    for id in [0, -1, 9_007_199_254_740_992] {
        record.entries[0].garmoth_consumable_id = Some(id);
        assert!(save_session_record(&mut connection, &record).is_err());
    }
    record.entries[0].garmoth_consumable_id = Some(1411);
    record.entries[0].unit_price = super::MAX_SAFE_INTEGER;
    assert!(save_session_record(&mut connection, &record).is_err());
}

#[test]
fn consumable_presets_persist_and_invalid_saves_do_not_replace_them() {
    use super::consumable_presets::{load_presets, save_presets, ConsumablePreset};
    let mut connection = database();
    assert!(load_presets(&connection).unwrap().is_empty());
    let value = serde_json::json!({"id":"preset", "name":"Cheapo123", "region":"eu", "items":[
        {"itemId":1411,"name":"Perfume of Envy","quantity":3,"unitPrice":50},
        {"itemId":100001510,"name":"Wind buff","quantity":1,"unitPrice":0}
    ]});
    let preset = serde_json::from_value::<ConsumablePreset>(value.clone()).unwrap();
    save_presets(&mut connection, std::slice::from_ref(&preset)).unwrap();
    assert_eq!(load_presets(&connection).unwrap(), vec![preset.clone()]);
    for (field, invalid) in [
        ("quantity", 0),
        ("unitPrice", -1),
        ("itemId", 0),
        ("unitPrice", i64::MAX),
    ] {
        let mut changed = value.clone();
        changed["items"][0][field] = serde_json::json!(invalid);
        let invalid = serde_json::from_value::<ConsumablePreset>(changed).unwrap();
        assert!(save_presets(&mut connection, &[invalid]).is_err());
        assert_eq!(load_presets(&connection).unwrap(), vec![preset.clone()]);
    }
    assert!(save_presets(&mut connection, &[preset.clone(), preset.clone()]).is_err());
    save_presets(&mut connection, &[]).unwrap();
    assert!(load_presets(&connection).unwrap().is_empty());
}

#[test]
fn item_lists_persist_and_invalid_saves_do_not_replace_them() {
    use super::item_lists::{load_item_lists_setting, save_item_lists_setting, ItemLists};
    let mut connection = database();
    assert_eq!(
        load_item_lists_setting(&connection).unwrap(),
        ItemLists::default()
    );
    let value = serde_json::json!({
        "ignoredItems": ["Shakatu Merchants Trade Token"],
        "generalItems": [{"name": "Event Box", "unitPrice": 1_000_000}, {"name": "Free Gift", "unitPrice": 0}]
    });
    let lists = serde_json::from_value::<ItemLists>(value.clone()).unwrap();
    save_item_lists_setting(&mut connection, &lists).unwrap();
    assert_eq!(load_item_lists_setting(&connection).unwrap(), lists);
    for invalid in [
        serde_json::json!({"ignoredItems": [""], "generalItems": []}),
        serde_json::json!({"ignoredItems": [" Token"], "generalItems": []}),
        serde_json::json!({"ignoredItems": ["---"], "generalItems": []}),
        serde_json::json!({"ignoredItems": ["x".repeat(101)], "generalItems": []}),
        serde_json::json!({"ignoredItems": ["Token", "token!"], "generalItems": []}),
        serde_json::json!({"ignoredItems": ["Event Box"], "generalItems": [{"name": "Event Box", "unitPrice": 1}]}),
        serde_json::json!({"ignoredItems": [], "generalItems": [{"name": "Box", "unitPrice": -1}]}),
        serde_json::json!({"ignoredItems": [], "generalItems": [{"name": "Box", "unitPrice": i64::MAX}]}),
        serde_json::json!({"ignoredItems": vec!["Token"; 201], "generalItems": []}),
    ] {
        let invalid = serde_json::from_value::<ItemLists>(invalid).unwrap();
        assert!(save_item_lists_setting(&mut connection, &invalid).is_err());
        assert_eq!(load_item_lists_setting(&connection).unwrap(), lists);
    }
    assert!(serde_json::from_value::<ItemLists>(
        serde_json::json!({"ignoredItems": [], "generalItems": [], "extra": 1})
    )
    .is_err());
    save_settings(&mut connection, &[("item_lists", Some("not json"))]).unwrap();
    assert_eq!(
        load_item_lists_setting(&connection).unwrap(),
        ItemLists::default()
    );
    // A stored row that no longer validates keeps its valid entries instead of locking the lists.
    let stored = serde_json::json!({
        "ignoredItems": ["Token", "token!", "", " Padded", "Kept"],
        "generalItems": [
            {"name": "Box", "unitPrice": 5},
            {"name": "Token", "unitPrice": 1},
            {"name": "Bad", "unitPrice": -1},
            {"name": "Gift", "unitPrice": 0, "extra": true}
        ],
        "future": 1
    })
    .to_string();
    save_settings(&mut connection, &[("item_lists", Some(&stored))]).unwrap();
    assert_eq!(
        load_item_lists_setting(&connection).unwrap(),
        serde_json::from_value::<ItemLists>(serde_json::json!({
            "ignoredItems": ["Token", "Kept"],
            "generalItems": [{"name": "Box", "unitPrice": 5}, {"name": "Gift", "unitPrice": 0}]
        }))
        .unwrap()
    );
    // Lowercasing first matches the frontend: the Kelvin sign lowercases to "k".
    let kelvin = serde_json::json!({"ignoredItems": ["Kelp", "\u{212A}elp"], "generalItems": []});
    assert!(
        save_item_lists_setting(&mut connection, &serde_json::from_value(kelvin).unwrap()).is_err()
    );
}

#[test]
fn rejects_out_of_range_session_times() {
    let mut connection = database();
    let valid = session(SessionStatus::Running);
    save_session_record(&mut connection, &valid).unwrap();
    const MAX: i64 = super::MAX_SAFE_INTEGER;

    let mut edge = valid.clone();
    edge.elapsed_ms = MAX;
    edge.started_at = Some(MAX);
    edge.entries[0].created_at = MAX;
    save_session_record(&mut connection, &edge).unwrap();

    let mut cases = Vec::new();
    for elapsed_ms in [-1, MAX + 1] {
        let mut invalid = valid.clone();
        invalid.elapsed_ms = elapsed_ms;
        cases.push(invalid);
    }
    for started_at in [-1, MAX + 1, i64::MIN] {
        let mut invalid = valid.clone();
        invalid.started_at = Some(started_at);
        cases.push(invalid);
    }
    for created_at in [-1, MAX + 1] {
        let mut invalid = valid.clone();
        invalid.entries[0].created_at = created_at;
        cases.push(invalid);
    }
    for unit_price in [-1, MAX + 1] {
        let mut invalid = valid.clone();
        invalid.entries[0].unit_price = unit_price;
        cases.push(invalid);
    }
    let mut invalid = valid.clone();
    invalid.entries[0].quantity = (MAX + 1) as f64;
    cases.push(invalid);
    let mut running_at_limit = edge.clone();
    running_at_limit.id = "session-at-limit".into();
    running_at_limit.entries[0].id = "entry-at-limit".into();
    running_at_limit.started_at = Some(super::timestamp_ms() - 1_000);
    save_session_record(&mut connection, &running_at_limit).unwrap();
    let samples = load_session_trend_records(&connection, &running_at_limit.id)
        .unwrap()
        .samples;
    assert!(!samples.is_empty());
    assert!(samples.iter().all(|sample| sample.elapsed_ms <= MAX));

    for invalid in cases {
        assert!(save_session_record(&mut connection, &invalid).is_err());
        assert_eq!(
            load_session_by_id(&connection, &valid.id).unwrap(),
            Some(edge.clone())
        );
    }
}

/// Runs `operation` while a second connection holds a write transaction that commits a change after 200 ms.
fn with_concurrent_writer<T>(path: &Path, operation: impl FnOnce() -> T) -> T {
    let (started, wait) = std::sync::mpsc::channel();
    let writer_path = path.to_path_buf();
    let writer = std::thread::spawn(move || {
        let mut connection = open_database(&writer_path).unwrap();
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        transaction
            .execute(
                "INSERT INTO settings (key, value, updated_at) VALUES ('concurrent', 'write', 0)
                 ON CONFLICT(key) DO UPDATE SET updated_at = updated_at + 1",
                [],
            )
            .unwrap();
        started.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        transaction.commit().unwrap();
    });
    wait.recv().unwrap();
    let result = operation();
    writer.join().unwrap();
    result
}

#[test]
fn read_then_write_operations_wait_for_a_concurrent_writer() {
    let (path, mut connection) = temporary_database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    let mut idle = session(SessionStatus::Idle);
    idle.id = "session-2".into();
    idle.elapsed_ms = 0;
    idle.entries.clear();
    save_session_record(&mut connection, &idle).unwrap();
    save_settings(&mut connection, &[("guarded", Some("expected"))]).unwrap();

    with_concurrent_writer(&path, || {
        assert!(save_settings_if_unchanged(
            &mut connection,
            "guarded",
            "expected",
            &[("guarded", Some("next"))]
        )
        .unwrap())
    });
    with_concurrent_writer(&path, || {
        claim_garmoth_upload(&mut connection, &finished.id, false).unwrap();
    });
    release_garmoth_upload(&connection, &finished.id).unwrap();
    with_concurrent_writer(&path, || {
        apply_finished_session_consumables_record(
            &mut connection,
            &finished,
            &[consumable_expense("concurrent-expense")],
        )
        .unwrap();
    });
    idle.region = Region::Na;
    with_concurrent_writer(&path, || {
        save_session_record(&mut connection, &idle).unwrap()
    });
    let reopened = with_concurrent_writer(&path, || {
        reopen_session_record(&mut connection, &finished.id).unwrap()
    });
    assert_eq!(reopened.status, SessionStatus::Paused);

    drop(connection);
    remove_temporary_database(&path);
}

fn consumable_expense(id: &str) -> SessionEntry {
    SessionEntry {
        id: id.into(),
        name: "Perfume of Envy".into(),
        quantity: 3.0,
        unit_price: 50,
        valuation: Valuation::Expense,
        sale_multiplier: 1.0,
        source: EntrySource::Manual,
        created_at: 5_000,
        garmoth_consumable_id: Some(1411),
    }
}

#[test]
fn history_consumable_correction_preserves_session_and_unrelated_entries() {
    let mut connection = database();
    let mut finished = session(SessionStatus::Finished);
    let mut manual = consumable_expense("manual-expense");
    manual.garmoth_consumable_id = None;
    finished.entries.push(manual);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "UPDATE sessions SET updated_at=12345, finished_at=NULL WHERE id=?1",
            [&finished.id],
        )
        .unwrap();
    let mut active = session(SessionStatus::Running);
    active.id = "active".into();
    active.entries[0].id = "active-loot".into();
    save_session_record(&mut connection, &active).unwrap();
    let before = list_finished_session_records(&connection, &history_query()).unwrap();
    let updated = apply_finished_session_consumables_record(
        &mut connection,
        &finished,
        &[consumable_expense("new")],
    )
    .unwrap();
    assert_eq!(updated.status, SessionStatus::Finished);
    assert_eq!(updated.elapsed_ms, finished.elapsed_ms);
    assert_eq!(updated.region, finished.region);
    assert_eq!(&updated.entries[..2], &finished.entries[..]);
    assert_eq!(
        load_active_session_record(&connection).unwrap(),
        Some(active)
    );
    let after = list_finished_session_records(&connection, &history_query()).unwrap();
    assert_eq!(after.records[0].finished_at, 12345);
    assert_eq!(
        after.spot_summaries[0].elapsed_ms,
        before.spot_summaries[0].elapsed_ms
    );
    assert_eq!(
        after.spot_summaries[0].net,
        before.spot_summaries[0].net - 150.0
    );
    assert_eq!(
        after.spot_summaries[0].timed_net,
        before.spot_summaries[0].timed_net - 150.0
    );
    let reapplied = apply_finished_session_consumables_record(
        &mut connection,
        &updated,
        &[consumable_expense("replacement")],
    )
    .unwrap();
    assert_eq!(reapplied.entries.len(), 3);
    assert!(save_session_record(&mut connection, &finished).is_err());
    save_session_record(&mut connection, &reapplied).unwrap();
    assert!(apply_finished_session_consumables_record(
        &mut connection,
        &updated,
        &[consumable_expense("stale")]
    )
    .unwrap_err()
    .contains("changed"));
}

#[test]
fn history_consumable_correction_rejects_unknown_unfinished_and_invalid_rows() {
    let mut connection = database();
    let active = session(SessionStatus::Idle);
    save_session_record(&mut connection, &active).unwrap();
    assert!(apply_finished_session_consumables_record(
        &mut connection,
        &active,
        &[consumable_expense("new")]
    )
    .is_err());
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "INSERT INTO garmoth_uploads (session_id,status,updated_at) VALUES (?1,'unknown',0)",
            [&finished.id],
        )
        .unwrap();
    assert!(apply_finished_session_consumables_record(
        &mut connection,
        &finished,
        &[consumable_expense("new")]
    )
    .is_err());
    connection
        .execute("DELETE FROM garmoth_uploads", [])
        .unwrap();
    for rows in [
        vec![],
        vec![finished.entries[0].clone()],
        vec![consumable_expense("a"), consumable_expense("b")],
    ] {
        assert!(
            apply_finished_session_consumables_record(&mut connection, &finished, &rows).is_err()
        );
    }
    let mut negative = consumable_expense("negative");
    negative.unit_price = -1;
    assert!(
        apply_finished_session_consumables_record(&mut connection, &finished, &[negative]).is_err()
    );
    assert_eq!(
        load_session_by_id(&connection, &finished.id).unwrap(),
        Some(finished)
    );
}

#[test]
fn resolves_only_unconfirmed_garmoth_uploads() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    let unknown = |connection: &Connection| {
        connection
            .execute(
                "INSERT OR REPLACE INTO garmoth_uploads (session_id,status,updated_at) VALUES (?1,'unknown',0)",
                [&finished.id],
            )
            .unwrap();
    };

    unknown(&connection);
    assert_eq!(
        resolve_unknown_garmoth_upload(&mut connection, &finished.id, true).unwrap(),
        Some(GarmothUploadStatus::Success)
    );
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        Some(GarmothUploadStatus::Success)
    );
    assert!(resolve_unknown_garmoth_upload(&mut connection, &finished.id, false).is_err());
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        Some(GarmothUploadStatus::Success)
    );

    unknown(&connection);
    assert_eq!(
        resolve_unknown_garmoth_upload(&mut connection, &finished.id, false).unwrap(),
        None
    );
    assert_eq!(
        load_garmoth_upload_status(&connection, &finished.id).unwrap(),
        None
    );
    assert!(resolve_unknown_garmoth_upload(&mut connection, &finished.id, true).is_err());
    assert!(!claim_garmoth_upload(&mut connection, &finished.id, false).unwrap());
}

#[test]
fn unconfirmed_repeat_upload_keeps_the_earlier_upload_recorded() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    assert!(!claim_garmoth_upload(&mut connection, &finished.id, false).unwrap());
    finish_garmoth_upload(&connection, &finished.id).unwrap();

    for uploaded in [false, true] {
        assert!(claim_garmoth_upload(&mut connection, &finished.id, true).unwrap());
        assert_eq!(
            load_garmoth_upload_status(&connection, &finished.id).unwrap(),
            Some(GarmothUploadStatus::Unknown)
        );
        assert_eq!(
            resolve_unknown_garmoth_upload(&mut connection, &finished.id, uploaded).unwrap(),
            Some(GarmothUploadStatus::Success)
        );
    }
    // A later first-time reservation must not inherit the repeat flag.
    connection
        .execute("DELETE FROM garmoth_uploads", [])
        .unwrap();
    assert!(!claim_garmoth_upload(&mut connection, &finished.id, false).unwrap());
    assert_eq!(
        resolve_unknown_garmoth_upload(&mut connection, &finished.id, false).unwrap(),
        None
    );
}

#[test]
fn uploaded_session_can_add_missing_consumables_without_clearing_upload_marker() {
    let mut connection = database();
    let finished = session(SessionStatus::Finished);
    save_session_record(&mut connection, &finished).unwrap();
    connection
        .execute(
            "INSERT INTO garmoth_uploads (session_id,status,updated_at) VALUES (?1,'success',0)",
            [&finished.id],
        )
        .unwrap();
    let updated = apply_finished_session_consumables_record(
        &mut connection,
        &finished,
        &[consumable_expense("new")],
    )
    .unwrap();
    assert_eq!(updated.entries.len(), finished.entries.len() + 1);
    assert_eq!(updated.status, SessionStatus::Finished);
    let status: String = connection
        .query_row(
            "SELECT status FROM garmoth_uploads WHERE session_id = ?1",
            [&finished.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "success");
    assert!(apply_finished_session_consumables_record(
        &mut connection,
        &updated,
        &[consumable_expense("replacement")],
    )
    .unwrap_err()
    .contains("cannot be replaced"));
    assert!(reopen_session_record(&mut connection, &finished.id).is_err());
}

#[test]
fn history_consumable_correction_rolls_back_failed_insertions() {
    let mut connection = database();
    let mut finished = session(SessionStatus::Finished);
    finished.entries.push(consumable_expense("old"));
    save_session_record(&mut connection, &finished).unwrap();
    let first = consumable_expense("new");
    let mut colliding = consumable_expense("entry-1");
    colliding.garmoth_consumable_id = Some(9692);
    assert!(apply_finished_session_consumables_record(
        &mut connection,
        &finished,
        &[first, colliding]
    )
    .is_err());
    assert_eq!(
        load_session_by_id(&connection, &finished.id).unwrap(),
        Some(finished)
    );
}

#[test]
fn migration_six_treats_existing_upload_rows_as_first_uploads() {
    let mut connection = database();
    let uploaded = session(SessionStatus::Finished);
    let mut unconfirmed = session(SessionStatus::Finished);
    unconfirmed.id = "unconfirmed".into();
    unconfirmed.entries.clear();
    for record in [&uploaded, &unconfirmed] {
        save_session_record(&mut connection, record).unwrap();
    }
    connection
        .execute_batch(
            "ALTER TABLE garmoth_uploads DROP COLUMN was_uploaded;
             DROP TABLE session_loot_events;
             DELETE FROM schema_migrations WHERE version >= 6;",
        )
        .unwrap();
    for (id, status) in [(&uploaded.id, "success"), (&unconfirmed.id, "unknown")] {
        connection
            .execute(
                "INSERT INTO garmoth_uploads (session_id, status, updated_at) VALUES (?1, ?2, 0)",
                [id.as_str(), status],
            )
            .unwrap();
    }

    migrate(&mut connection).unwrap();

    let flags: i64 = connection
        .query_row("SELECT SUM(was_uploaded) FROM garmoth_uploads", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(flags, 0);
    assert_eq!(
        resolve_unknown_garmoth_upload(&mut connection, &unconfirmed.id, false).unwrap(),
        None
    );
    assert_eq!(
        load_garmoth_upload_status(&connection, &uploaded.id).unwrap(),
        Some(GarmothUploadStatus::Success)
    );
    // The repeat flag only ever accompanies an unconfirmed upload.
    assert!(connection
        .execute(
            "UPDATE garmoth_uploads SET was_uploaded = 1 WHERE session_id = ?1",
            [&uploaded.id],
        )
        .is_err());
}

#[test]
fn unconfirmed_repeat_upload_stays_recorded_through_the_upload_command() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            use crate::garmoth::upload::{upload, GarmothUploadInput};
            let (path, mut connection) = temporary_database();
            let mut finished = session(SessionStatus::Finished);
            finished.grind_spot_id = "stars-end-revamp".into();
            finished.elapsed_ms = 3_600_000;
            finished.entries[0].name = "Corrupted Sanguine Crystal".into();
            finished.entries[0].quantity = 10.0;
            finished.entries[0].unit_price = 100;
            save_session_record(&mut connection, &finished).unwrap();
            save_settings(
                &mut connection,
                &[
                    ("garmoth.api_key", Some("test-key")),
                    (
                        "garmoth.characters",
                        Some(r#"[{"id":"character","name":"Test","classId":8,"spec":null}]"#),
                    ),
                    ("garmoth.selected_character_id", Some("character")),
                ],
            )
            .unwrap();
            let mut drops = serde_json::from_str::<serde_json::Value>(include_str!(
                "../../../src/data/garmothMappings.json"
            ))
            .unwrap()["stars-end-revamp"]["drops"]
                .as_object()
                .unwrap()
                .values()
                .map(|key| (key.as_str().unwrap().to_string(), 0_i64))
                .collect::<std::collections::BTreeMap<_, _>>();
            drops.insert("56339_0".into(), 10);
            let input: GarmothUploadInput = serde_json::from_value(serde_json::json!({
                "sessionId": finished.id, "expectedSession": finished, "grindspotId": 200,
                "minutes": 60, "hourly": 1000, "total": 1000, "drops": drops, "global": true,
                "agris": -1, "repeatUpload": true
            }))
            .unwrap();
            assert!(!claim_garmoth_upload(&mut connection, &finished.id, false).unwrap());
            finish_garmoth_upload(&connection, &finished.id).unwrap();
            // Windows retries a refused loopback connection for about two seconds before failing.
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();

            // A repeat that cannot connect was never sent, so the earlier upload stays recorded.
            let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let closed_url = format!("http://{}", closed.local_addr().unwrap());
            drop(closed);
            let result = serde_json::to_value(
                upload(&input, &path, client.clone(), &closed_url).await.unwrap(),
            )
            .unwrap();
            assert_eq!(result["status"], "failed");
            assert_eq!(
                load_garmoth_upload_status(&connection, &finished.id).unwrap(),
                Some(GarmothUploadStatus::Success)
            );

            // A repeat Garmoth rejects may have been recorded, so it waits for the user's check as a repeat.
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let server_url = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                use std::io::{Read, Write};
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0; 65536];
                let _ = stream.read(&mut request);
                stream
                    .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .unwrap();
            });
            let result = serde_json::to_value(
                upload(&input, &path, client.clone(), &server_url).await.unwrap(),
            )
            .unwrap();
            server.join().unwrap();
            assert_eq!(result["status"], "unknown");
            assert_eq!(
                load_garmoth_upload_status(&connection, &finished.id).unwrap(),
                Some(GarmothUploadStatus::Unknown)
            );
            assert_eq!(
                resolve_unknown_garmoth_upload(&mut connection, &finished.id, false).unwrap(),
                Some(GarmothUploadStatus::Success)
            );
            drop(connection);
            remove_temporary_database(&path);
        });
}

#[test]
fn reviewed_upload_keeps_saved_expenses_on_connect_failure_and_can_retry() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            use crate::garmoth::upload::{upload, GarmothUploadInput};
            let (path, mut connection) = temporary_database();
            let mut finished = session(SessionStatus::Finished);
            finished.grind_spot_id = "stars-end-revamp".into();
            finished.elapsed_ms = 3_600_000;
            finished.entries[0].name = "Corrupted Sanguine Crystal".into();
            finished.entries[0].quantity = 10.0;
            finished.entries[0].unit_price = 100;
            save_session_record(&mut connection, &finished).unwrap();
            save_settings(
                &mut connection,
                &[
                    ("garmoth.api_key", Some("test-key")),
                    (
                        "garmoth.characters",
                        Some(r#"[{"id":"character","name":"Test","classId":8,"spec":null}]"#),
                    ),
                    ("garmoth.selected_character_id", Some("character")),
                ],
            )
            .unwrap();
            let mut drops = serde_json::from_str::<serde_json::Value>(include_str!(
                "../../../src/data/garmothMappings.json"
            ))
            .unwrap()["stars-end-revamp"]["drops"]
                .as_object()
                .unwrap()
                .values()
                .map(|key| (key.as_str().unwrap().to_string(), 0_i64))
                .collect::<std::collections::BTreeMap<_, _>>();
            drops.insert("56339_0".into(), 10);
            let expense = consumable_expense("review-expense");
            let net = 1000 - expense.quantity as i64 * expense.unit_price;
            let mut json = serde_json::json!({"sessionId":finished.id,"expectedSession":finished,
            "grindspotId":200,"minutes":60,"hourly":net,"total":net,"drops":drops,"global":true,
            "agris":-1,"consumableEntries":[expense]});
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            drop(listener);
            // Windows retries a refused loopback connection for about two seconds before failing.
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();
            let base_url = format!("http://{address}");
            let operations = GarmothOperations::default();
            let input: GarmothUploadInput = serde_json::from_value(json.clone()).unwrap();
            // A stale draft must fail before changing any local entries or upload marker.
            json["expectedSession"]["elapsedMs"] = serde_json::json!(1);
            let stale = serde_json::from_value(json.clone()).unwrap();
            assert!(upload(&stale, &path, client.clone(), &base_url)
                .await
                .is_err());
            assert_eq!(
                load_session_by_id(&connection, &finished.id).unwrap(),
                Some(finished.clone())
            );
            let guard = operations.lock().await;
            let pending = async {
                let _guard = operations.lock().await;
                upload(&input, &path, client.clone(), &base_url).await
            };
            tokio::pin!(pending);
            assert!(
                tokio::time::timeout(Duration::from_millis(10), &mut pending)
                    .await
                    .is_err()
            );
            claim_garmoth_upload(&mut connection, &finished.id, false).unwrap();
            drop(guard);
            assert!(pending.await.is_err());
            assert_eq!(
                load_session_by_id(&connection, &finished.id).unwrap(),
                Some(finished.clone())
            );
            release_garmoth_upload(&connection, &finished.id).unwrap();
            let result = serde_json::to_value(
                upload(&input, &path, client.clone(), &base_url)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(result["status"], "failed");
            assert!(result["message"]
                .as_str()
                .unwrap()
                .contains("Consumables saved"));
            assert_eq!(
                result["savedSession"]["entries"].as_array().unwrap().len(),
                2
            );
            assert_eq!(
                load_garmoth_upload_status(&connection, &finished.id).unwrap(),
                None
            );
            // Retry uses the returned snapshot; it does not duplicate the saved expenses.
            json["expectedSession"] = result["savedSession"].clone();
            json.as_object_mut().unwrap().remove("consumableEntries");
            let input = serde_json::from_value(json).unwrap();
            let result = serde_json::to_value(
                upload(&input, &path, client.clone(), &base_url)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(result["status"], "failed");
            assert!(result["savedSession"].is_null());
            assert_eq!(
                load_session_by_id(&connection, &finished.id)
                    .unwrap()
                    .unwrap()
                    .entries
                    .len(),
                2
            );
            drop(connection);
            remove_temporary_database(&path);
        });
}

fn trend(connection: &Connection) -> Vec<(i64, i64)> {
    load_session_trend_records(connection, "session-1")
        .unwrap()
        .samples
        .into_iter()
        .map(|NetSample { elapsed_ms, net }| (elapsed_ms, net))
        .collect()
}

#[test]
fn records_net_samples_only_when_net_changes() {
    let mut connection = database();
    let mut record = session(SessionStatus::Paused);
    record.entries.clear();
    save_session_record(&mut connection, &record).unwrap();
    assert!(
        trend(&connection).is_empty(),
        "an empty session has no samples"
    );

    record.entries = session(SessionStatus::Paused).entries;
    save_session_record(&mut connection, &record).unwrap();
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(trend(&connection), vec![(5_000, 1_079_000)]);

    record.elapsed_ms = 9_000;
    record.entries[0].valuation = Valuation::Market;
    record.entries[0].sale_multiplier = 0.845;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        trend(&connection),
        vec![(5_000, 1_079_000), (9_000, 911_755)],
        "market values are stored after tax as whole silver"
    );

    record.elapsed_ms = 6_000;
    record.entries[0].quantity = 20.0;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        trend(&connection),
        vec![(5_000, 1_079_000), (6_000, 1_823_510)],
        "reducing elapsed time drops samples from the discarded span"
    );
}

#[test]
fn sessions_created_before_net_samples_existed_have_no_trend() {
    let mut connection = database();
    let record = session(SessionStatus::Paused);
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(trend(&connection), vec![(5_000, 1_079_000)]);

    // Created before migration 5, like a session reopened or still running after the upgrade.
    connection
        .execute(
            "UPDATE sessions SET created_at = created_at - 86400000 WHERE id = 'session-1'",
            [],
        )
        .unwrap();
    assert!(trend(&connection).is_empty());
}

#[test]
fn running_samples_include_the_current_segment_and_cascade_on_delete() {
    let mut connection = database();
    let mut record = session(SessionStatus::Running);
    record.started_at = Some(super::timestamp_ms() - 60_000);
    save_session_record(&mut connection, &record).unwrap();
    let samples = trend(&connection);
    assert_eq!(samples.len(), 1);
    assert!((65_000..70_000).contains(&samples[0].0), "{:?}", samples);

    record.status = SessionStatus::Finished;
    record.started_at = None;
    save_session_record(&mut connection, &record).unwrap();
    delete_finished_session_record(&connection, "session-1").unwrap();
    assert!(trend(&connection).is_empty());
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM session_loot_events", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

fn drops(connection: &Connection) -> Vec<(i64, String, i64, i64)> {
    load_session_trend_records(connection, "session-1")
        .unwrap()
        .drops
        .into_iter()
        .map(
            |LootEvent {
                 elapsed_ms,
                 name,
                 quantity,
                 value,
             }| (elapsed_ms, name, quantity, value),
        )
        .collect()
}

fn stone(quantity: i64) -> (i64, String, i64, i64) {
    (
        0,
        "Ancient Undersea Weapon Power Stone".into(),
        quantity,
        quantity * 107_900,
    )
}

fn at(
    elapsed_ms: i64,
    (_, name, quantity, value): (i64, String, i64, i64),
) -> (i64, String, i64, i64) {
    (elapsed_ms, name, quantity, value)
}

// Saves the session empty first, so its loot is gained while the saved session is already active.
fn save_from_empty(connection: &mut Connection, record: &SessionRecord) {
    let mut empty = record.clone();
    empty.entries.clear();
    save_session_record(connection, &empty).unwrap();
    save_session_record(connection, record).unwrap();
}

#[test]
fn records_loot_gained_while_the_session_is_active() {
    let mut connection = database();
    let mut record = session(SessionStatus::Paused);
    record.entries.push(SessionEntry {
        id: "expense".into(),
        name: "Elixir".into(),
        quantity: 2.0,
        unit_price: 1_000,
        valuation: Valuation::Expense,
        sale_multiplier: 1.0,
        source: EntrySource::Manual,
        created_at: 2_000,
        garmoth_consumable_id: None,
    });
    save_from_empty(&mut connection, &record);
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection),
        vec![at(5_000, stone(10))],
        "expenses and unchanged saves add no events"
    );

    record.elapsed_ms = 9_000;
    record.entries[0].quantity = 13.0;
    record.entries[0].valuation = Valuation::Market;
    record.entries[0].sale_multiplier = 0.845;
    record.entries.push(SessionEntry {
        id: "entry-2".into(),
        name: "Black Stone".into(),
        quantity: 4.0,
        unit_price: 100,
        valuation: Valuation::Vendor,
        sale_multiplier: 1.0,
        source: EntrySource::Recognition,
        created_at: 8_000,
        garmoth_consumable_id: None,
    });
    record.status = SessionStatus::Finished;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection),
        vec![
            (5_000, stone(10).1, 10, 911_755),
            (9_000, stone(3).1, 3, 273_527),
            (9_000, "Black Stone".into(), 4, 400),
        ],
        "loot saved with the finish is still marked, valued after tax at the current price"
    );
}

#[test]
fn loot_from_before_the_timer_starts_is_not_marked() {
    let mut connection = database();
    let mut record = session(SessionStatus::Idle);
    record.started_at = None;
    record.elapsed_ms = 0;
    record.entries.clear();
    save_session_record(&mut connection, &record).unwrap();

    // A Marni import, then Start before the next autosave: the start saves the imported loot as its baseline.
    record.elapsed_ms = 3_600_000;
    record.entries = session(SessionStatus::Idle).entries;
    record.status = SessionStatus::Running;
    record.started_at = Some(super::timestamp_ms());
    save_session_record(&mut connection, &record).unwrap();
    assert!(drops(&connection).is_empty());

    record.entries[0].quantity = 12.0;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection)
            .into_iter()
            .map(|(_, name, quantity, _)| (name, quantity))
            .collect::<Vec<_>>(),
        vec![(stone(2).1, 2)],
        "loot gained after the start is marked"
    );

    let mut direct = session(SessionStatus::Finished);
    direct.id = "session-2".into();
    direct.entries[0].id = "entry-2".into();
    save_session_record(&mut connection, &direct).unwrap();
    assert!(load_session_trend_records(&connection, "session-2")
        .unwrap()
        .drops
        .is_empty());
}

#[test]
fn entries_turned_into_expenses_lose_their_markers() {
    let mut connection = database();
    let mut record = session(SessionStatus::Paused);
    save_from_empty(&mut connection, &record);
    assert_eq!(drops(&connection), vec![at(5_000, stone(10))]);

    record.entries[0].valuation = Valuation::Expense;
    save_session_record(&mut connection, &record).unwrap();
    assert!(drops(&connection).is_empty());
}

#[test]
fn corrections_remove_the_newest_loot_events_first() {
    let mut connection = database();
    let mut record = session(SessionStatus::Paused);
    save_from_empty(&mut connection, &record);
    for (elapsed_ms, quantity) in [(6_000, 12.0), (7_000, 15.0)] {
        record.elapsed_ms = elapsed_ms;
        record.entries[0].quantity = quantity;
        save_session_record(&mut connection, &record).unwrap();
    }

    record.entries[0].quantity = 11.0;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection),
        vec![at(5_000, stone(10)), at(6_000, stone(1))]
    );

    record.elapsed_ms = 5_500;
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection),
        vec![at(5_000, stone(10))],
        "reducing elapsed time drops events from the discarded span"
    );

    record.entries[0].id = "replacement".into();
    save_session_record(&mut connection, &record).unwrap();
    assert_eq!(
        drops(&connection),
        vec![at(5_500, stone(11))],
        "a removed entry takes its events with it"
    );
}

#[test]
fn sessions_created_before_loot_events_existed_have_no_drops() {
    let mut connection = database();
    save_from_empty(&mut connection, &session(SessionStatus::Paused));
    assert_eq!(drops(&connection), vec![at(5_000, stone(10))]);
    connection
        .execute(
            "UPDATE schema_migrations SET applied_at = applied_at + 86400000 WHERE version = 7",
            [],
        )
        .unwrap();
    assert!(drops(&connection).is_empty());
    assert_eq!(trend(&connection), vec![(5_000, 1_079_000)]);
}

fn analytics_query() -> AnalyticsQuery {
    AnalyticsQuery {
        region: Some(Region::Eu),
        grind_spot_id: None,
        finished_from_ms: None,
        finished_before_ms: None,
        rare_min_unit_value: 100_000_000,
    }
}

fn loot(name: &str, quantity: f64, unit_price: i64, valuation: Valuation) -> SessionEntry {
    SessionEntry {
        id: String::new(),
        name: name.into(),
        quantity,
        unit_price,
        valuation,
        sale_multiplier: if valuation == Valuation::Market {
            0.845
        } else {
            1.0
        },
        source: EntrySource::Manual,
        created_at: 2_000,
        garmoth_consumable_id: None,
    }
}

fn analytics_fixture(
    connection: &mut Connection,
    id: &str,
    spot: &str,
    finished_at: i64,
    elapsed_ms: i64,
    entries: Vec<SessionEntry>,
) {
    let mut record = session(SessionStatus::Finished);
    record.id = id.into();
    record.grind_spot_id = spot.into();
    record.elapsed_ms = elapsed_ms;
    record.entries = entries
        .into_iter()
        .enumerate()
        .map(|(index, entry)| SessionEntry {
            id: format!("{id}-{index}"),
            ..entry
        })
        .collect();
    save_session_record(connection, &record).unwrap();
    connection
        .execute(
            "UPDATE sessions SET finished_at = ?1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![finished_at, id],
        )
        .unwrap();
}

const HOUR_MS: i64 = 3_600_000;

#[test]
fn analytics_split_rare_loot_and_rate_items_per_tracked_hour() {
    let mut connection = database();
    analytics_fixture(
        &mut connection,
        "first",
        "ash",
        1_000,
        HOUR_MS,
        vec![
            loot("Cloth", 1_000.0, 50_000, Valuation::Vendor),
            loot("Necklace", 1.0, 200_000_000, Valuation::Market),
            loot("Elixir", 10.0, 100_000, Valuation::Expense),
        ],
    );
    let mut recognized = loot("Cloth", 700.0, 50_000, Valuation::Vendor);
    recognized.source = EntrySource::Recognition;
    analytics_fixture(
        &mut connection,
        "second",
        "ash",
        2_000,
        2 * HOUR_MS,
        vec![
            loot("Cloth", 1_500.0, 50_000, Valuation::Vendor),
            recognized,
        ],
    );
    analytics_fixture(
        &mut connection,
        "untimed",
        "ash",
        3_000,
        0,
        vec![loot("Cloth", 100.0, 50_000, Valuation::Vendor)],
    );
    analytics_fixture(
        &mut connection,
        "elsewhere",
        "other",
        1_500,
        HOUR_MS,
        vec![loot("Cloth", 10.0, 50_000, Valuation::Vendor)],
    );
    let mut query = analytics_query();
    query.grind_spot_id = Some("ash".into());
    let analytics = load_history_analytics_records(&connection, &query).unwrap();
    let sessions = analytics
        .sessions
        .iter()
        .map(|s| {
            (
                s.id.as_str(),
                s.finished_at,
                s.elapsed_ms,
                s.net.round(),
                s.rare_value.round(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        sessions,
        [
            ("first", 1_000, HOUR_MS, 218_000_000.0, 169_000_000.0),
            ("second", 2_000, 2 * HOUR_MS, 110_000_000.0, 0.0),
            ("untimed", 3_000, 0, 5_000_000.0, 0.0),
        ]
    );
    let rounded = |item: &AnalyticsItem| AnalyticsItem {
        name: item.name.clone(),
        rare: item.rare,
        quantity: item.quantity,
        value: item.value.round(),
        session_count: item.session_count,
        min_rate: item.min_rate,
        max_rate: item.max_rate,
        market_quantity: item.market_quantity,
        market_value: item.market_value.round(),
    };
    assert_eq!(
        analytics.items.iter().map(rounded).collect::<Vec<_>>(),
        [
            AnalyticsItem {
                name: "Necklace".into(),
                rare: true,
                quantity: 1.0,
                value: 169_000_000.0,
                session_count: 1,
                min_rate: 1.0,
                max_rate: 1.0,
                market_quantity: 1.0,
                market_value: 169_000_000.0,
            },
            AnalyticsItem {
                name: "Cloth".into(),
                rare: false,
                quantity: 3_200.0,
                value: 160_000_000.0,
                session_count: 2,
                min_rate: 1_000.0,
                max_rate: 1_100.0,
                market_quantity: 0.0,
                market_value: 0.0,
            },
        ],
        "untimed sessions and expenses add no item rows; one item's rows in a session merge"
    );
    query.grind_spot_id = None;
    let every_spot = load_history_analytics_records(&connection, &query).unwrap();
    assert_eq!(every_spot.sessions.len(), 4);
    assert_eq!(every_spot.items[1].session_count, 3);
}

#[test]
fn analytics_classifies_rare_items_by_average_unit_value() {
    let mut connection = database();
    analytics_fixture(
        &mut connection,
        "high",
        "ash",
        1_000,
        HOUR_MS,
        vec![loot("Stone", 1.0, 150_000_000, Valuation::Vendor)],
    );
    analytics_fixture(
        &mut connection,
        "low",
        "ash",
        2_000,
        HOUR_MS,
        vec![loot("Stone", 1.0, 40_000_000, Valuation::Vendor)],
    );
    let analytics = load_history_analytics_records(&connection, &analytics_query()).unwrap();
    assert!(!analytics.items[0].rare);
    assert!(analytics.sessions.iter().all(|s| s.rare_value == 0.0));
    let mut query = analytics_query();
    query.finished_before_ms = Some(1_500);
    let analytics = load_history_analytics_records(&connection, &query).unwrap();
    assert!(analytics.items[0].rare);
    assert_eq!(analytics.sessions[0].rare_value, 150_000_000.0);
    analytics_fixture(
        &mut connection,
        "untimed",
        "ash",
        3_000,
        0,
        vec![loot("Stone", 1.0, 300_000_000, Valuation::Vendor)],
    );
    let analytics = load_history_analytics_records(&connection, &analytics_query()).unwrap();
    assert!(
        !analytics.items[0].rare,
        "sessions without tracked time do not make an item rare"
    );
    let mut query = analytics_query();
    query.grind_spot_id = Some("edge".into());
    for (index, id) in ["rounded-1", "rounded-2", "rounded-3"]
        .into_iter()
        .enumerate()
    {
        analytics_fixture(
            &mut connection,
            id,
            "edge",
            4_000 + index as i64,
            HOUR_MS,
            vec![loot("Ring", 1.0, 118_343_195, Valuation::Market)],
        );
        assert!(
            load_history_analytics_records(&connection, &query)
                .unwrap()
                .items[0]
                .rare,
            "99,999,999.775 silver after tax rounds to 100M, as the trend's markers count it, \
             with {} drops",
            index + 1
        );
    }
}

#[test]
fn analytics_follow_history_filters_and_reject_invalid_queries() {
    let mut connection = database();
    for (id, time) in [("a", 1_000), ("b", 2_000), ("c", 3_000)] {
        analytics_fixture(
            &mut connection,
            id,
            "ash",
            time,
            HOUR_MS,
            vec![loot("Cloth", 1.0, 1, Valuation::Vendor)],
        );
    }
    analytics_fixture(&mut connection, "na", "ash", 2_000, HOUR_MS, vec![]);
    connection
        .execute("UPDATE sessions SET region = 'na' WHERE id = 'na'", [])
        .unwrap();
    let mut unfinished = session(SessionStatus::Paused);
    unfinished.id = "open".into();
    unfinished.entries[0].id = "open-entry".into();
    save_session_record(&mut connection, &unfinished).unwrap();
    let ids = |query: &AnalyticsQuery| {
        load_history_analytics_records(&connection, query)
            .unwrap()
            .sessions
            .into_iter()
            .map(|s| s.id)
            .collect::<Vec<_>>()
    };
    let mut query = analytics_query();
    assert_eq!(ids(&query), ["a", "b", "c"]);
    query.finished_from_ms = Some(2_000);
    query.finished_before_ms = Some(3_000);
    assert_eq!(ids(&query), ["b"]);
    query.region = None;
    assert_eq!(ids(&query), ["b", "na"]);
    query.grind_spot_id = Some("other".into());
    assert!(ids(&query).is_empty());
    for invalid in [
        AnalyticsQuery {
            rare_min_unit_value: 0,
            ..analytics_query()
        },
        AnalyticsQuery {
            grind_spot_id: Some(" ".into()),
            ..analytics_query()
        },
        AnalyticsQuery {
            finished_from_ms: Some(2_000),
            finished_before_ms: Some(2_000),
            ..analytics_query()
        },
    ] {
        assert!(load_history_analytics_records(&connection, &invalid).is_err());
    }
}

#[test]
fn analytics_return_rare_drops_with_the_time_they_were_recorded() {
    let mut connection = database();
    let necklace = || loot("Necklace", 1.0, 200_000_000, Valuation::Vendor);
    let mut baseline = necklace();
    baseline.quantity = 2.0;
    analytics_fixture(
        &mut connection,
        "first",
        "ash",
        1_000,
        HOUR_MS,
        vec![baseline, loot("Cloth", 10.0, 1_000, Valuation::Vendor)],
    );
    let mut recognized = necklace();
    recognized.source = EntrySource::Recognition;
    analytics_fixture(
        &mut connection,
        "second",
        "ash",
        2_000,
        HOUR_MS,
        vec![necklace(), recognized],
    );
    analytics_fixture(
        &mut connection,
        "old",
        "ash",
        3_000,
        HOUR_MS,
        vec![necklace()],
    );
    analytics_fixture(
        &mut connection,
        "untimed",
        "ash",
        4_000,
        0,
        vec![necklace()],
    );
    connection
        .execute_batch(
            "UPDATE sessions SET created_at = 0 WHERE id = 'old';
             INSERT INTO session_loot_events (session_id, entry_id, elapsed_ms, quantity) VALUES
                ('first', 'first-0', 600000, 1),
                ('first', 'first-1', 900000, 10),
                ('second', 'second-0', 1200000, 1),
                ('second', 'second-1', 1200000, 1),
                ('old', 'old-0', 300000, 1);",
        )
        .unwrap();
    let mut query = analytics_query();
    query.grind_spot_id = Some("ash".into());
    let analytics = load_history_analytics_records(&connection, &query).unwrap();
    let rare_loot = |session: &str, quantity: f64| RareLoot {
        session_id: session.into(),
        name: "Necklace".into(),
        quantity,
    };
    assert_eq!(
        analytics.rare_loot,
        [
            rare_loot("first", 2.0),
            rare_loot("second", 2.0),
            rare_loot("old", 1.0)
        ],
        "sessions without tracked time have no rare drops to place"
    );
    let rare_event = |session: &str, elapsed_ms: i64, quantity: i64| RareEvent {
        session_id: session.into(),
        name: "Necklace".into(),
        elapsed_ms,
        quantity,
    };
    assert_eq!(
        analytics.rare_events,
        [
            rare_event("first", 600_000, 1),
            rare_event("second", 1_200_000, 2)
        ],
        "normal loot, and sessions from before loot events, have no rare events"
    );
    let every_spot = load_history_analytics_records(&connection, &analytics_query()).unwrap();
    assert!(
        every_spot.rare_loot.is_empty() && every_spot.rare_events.is_empty(),
        "rare drops are read for one spot only"
    );
}

#[test]
fn analytics_reduce_net_samples_to_quarter_hour_marks() {
    let mut connection = database();
    for (id, elapsed) in [
        ("paced", HOUR_MS),
        ("short", 10 * 60_000),
        ("old", HOUR_MS),
        ("blank", HOUR_MS),
        ("imported", 2 * HOUR_MS),
        ("idle", 2 * HOUR_MS),
        ("endless", 25 * HOUR_MS),
    ] {
        analytics_fixture(&mut connection, id, "ash", 1_000, elapsed, vec![]);
    }
    connection
        .execute_batch(
            "DELETE FROM session_net_samples;
             UPDATE sessions SET created_at = 0 WHERE id = 'old';
             INSERT INTO session_net_samples (session_id, elapsed_ms, net) VALUES
                ('paced', 0, 50),
                ('paced', 600000, 200),
                ('paced', 900000, 300),
                ('paced', 2400000, 900),
                ('short', 300000, 40),
                ('old', 600000, 70),
                ('imported', 7200000, 500),
                ('idle', 0, 500),
                ('endless', 600000, 80);",
        )
        .unwrap();
    let mut query = analytics_query();
    query.grind_spot_id = Some("ash".into());
    assert_eq!(
        load_history_analytics_records(&connection, &query)
            .unwrap()
            .pacing,
        [SessionPacing {
            session_id: "paced".into(),
            marks: vec![50, 300, 300, 900, 900],
        }],
        "a sample on a mark counts at that mark; sessions shorter than a stretch or over a day, without a sample \
         between start and end, or from before net samples were recorded are left out"
    );
    assert!(
        load_history_analytics_records(&connection, &analytics_query())
            .unwrap()
            .pacing
            .is_empty()
    );
}

#[test]
fn price_history_lists_every_import_of_the_requested_items() {
    let connection = database();
    connection
        .execute(
            "INSERT INTO price_snapshots (region, item_id, sub_id, base_price, fetched_at)
             VALUES ('eu', 16001, 0, 129000, 2000),
                    ('eu', 16001, 0, 100000, 1000),
                    ('eu', 16001, 3, 900000, 1000),
                    ('eu', 721003, 0, 2350000, 1500),
                    ('eu', 40383, 0, 70000000, 1500),
                    ('na', 16001, 0, 218000, 3000)",
            [],
        )
        .unwrap();
    let snapshot = |item_id: i64, base_price: i64, fetched_at: i64| MarketPriceSnapshot {
        item_id,
        sub_id: 0,
        base_price,
        fetched_at,
    };
    assert_eq!(
        load_price_history_records(&connection, Region::Eu, &[16_001, 721_003]).unwrap(),
        [
            snapshot(16_001, 129_000, 2_000),
            snapshot(16_001, 100_000, 1_000),
            snapshot(721_003, 2_350_000, 1_500)
        ],
        "imports keep their order, so the last is the current price; other regions, items and enhanced \
         variants are left out"
    );
    assert!(load_price_history_records(&connection, Region::Eu, &[])
        .unwrap()
        .is_empty());
    assert!(load_price_history_records(&connection, Region::Eu, &[0]).is_err());
    assert!(load_price_history_records(&connection, Region::Eu, &vec![1; 501]).is_err());
}

#[test]
fn analytics_flag_sessions_whose_hours_were_typed_in() {
    let mut connection = database();
    for id in ["played", "typed", "old"] {
        analytics_fixture(&mut connection, id, "ash", 1_000, HOUR_MS, vec![]);
    }
    connection
        .execute_batch(
            "DELETE FROM session_net_samples;
             UPDATE sessions SET created_at = 0 WHERE id = 'old';
             INSERT INTO session_net_samples (session_id, elapsed_ms, net) VALUES
                ('played', 600000, 10),
                ('typed', 3600000, 10),
                ('old', 3600000, 10);",
        )
        .unwrap();
    assert_eq!(
        load_history_analytics_records(&connection, &analytics_query())
            .unwrap()
            .sessions
            .iter()
            .map(|s| (s.id.as_str(), s.hours_typed_in))
            .collect::<Vec<_>>(),
        [("old", false), ("played", false), ("typed", true)],
        "only sessions with net samples but none between start and end are known to be typed in"
    );
}
