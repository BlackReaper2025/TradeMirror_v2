use crate::{home_dir, oanda_client, read_oanda_key, to_oanda_instrument};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

fn folder() -> PathBuf {
    Path::new(&home_dir()).join(".trademirror")
}

// Shared with the alert companion. Absence preserves existing installations.
// An unreadable preference must never silently re-enable outgoing messages.
const TELEGRAM_SETTING: &str = "telegram-alerts.json";

fn read_telegram_setting(dir: &Path) -> Result<bool, String> {
    let error = "Could not read the Telegram switch. Telegram delivery paused.";
    match File::open(dir.join(TELEGRAM_SETTING)) {
        Ok(file) => serde_json::from_reader(file).map_err(|_| error.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(true),
        Err(_) => Err(error.into()),
    }
}

fn write_telegram_setting(dir: &Path, enabled: bool) -> Result<(), String> {
    let error = "Could not save the Telegram switch. Your previous setting is unchanged.";
    std::fs::create_dir_all(dir).map_err(|_| error)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| error)?;
    serde_json::to_writer(&mut temp, &enabled).map_err(|_| error)?;
    temp.persist(dir.join(TELEGRAM_SETTING))
        .map_err(|_| error)?;
    Ok(())
}

#[tauri::command]
pub fn telegram_alerts_enabled() -> Result<bool, String> {
    read_telegram_setting(&folder())
}

#[tauri::command]
pub fn set_telegram_alerts_enabled(enabled: bool) -> Result<(), String> {
    write_telegram_setting(&folder(), enabled)
}

// The evaluator takes the same lock around each read/decide/write cycle.
// Lock a stable sidecar, since alerts.json is replaced atomically.
fn edit<T>(dir: &Path, update: impl FnOnce(&mut Vec<Value>) -> T) -> Result<T, String> {
    let error = "Could not save alerts. Check access to the TradeMirror folder.";
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("alerts.lock"))
        .map_err(|_| error)?;
    lock.lock().map_err(|_| error)?;
    let path = dir.join("alerts.json");
    let mut rows: Vec<Value> = match File::open(&path) {
        Ok(file) => serde_json::from_reader(file)
            .map_err(|_| "Could not read the existing alerts. No changes were made.")?,
        Err(e) if e.kind() == ErrorKind::NotFound => vec![],
        Err(_) => return Err(error.into()),
    };
    let result = update(&mut rows);
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| error)?;
    serde_json::to_writer_pretty(&mut temp, &rows).map_err(|_| error)?;
    temp.persist(path).map_err(|_| error)?;
    Ok(result)
}

fn apply_changes(rows: &mut Vec<Value>, updates: Vec<Value>, deleted: Option<String>) {
    if let Some(id) = deleted {
        rows.retain(|a| a["id"] != id);
    }
    for mut update in updates {
        if let Some(row) = rows.iter_mut().find(|a| a["id"] == update["id"]) {
            // Preset targets, contact state and counters belong to the engine.
            // Saving an older draft must never roll them back or resume a pause.
            if is_level(row) {
                for key in ["name", "notifications", "sound"] {
                    if let Some(value) = update.get(key) {
                        row[key] = value.clone();
                    }
                }
                continue;
            }
            // A hit can land between a row edit and the next UI poll.
            for key in [
                "active",
                "status",
                "triggered_at_utc",
                "last_hit_price",
                "touch_approach",
                "sd_reversal_closed_at_utc",
            ] {
                if let Some(value) = row.get(key) {
                    update[key] = value.clone();
                }
            }
            *row = update;
        } else if !is_level(&update) {
            rows.push(update);
        }
    }
}

#[tauri::command]
pub fn save_alert_changes(updates: Vec<Value>, deleted: Option<String>) -> Result<(), String> {
    edit(&folder(), |rows| apply_changes(rows, updates, deleted))
}

fn is_level(row: &Value) -> bool {
    row["direction"] == "touches"
        && matches!(
            row["level_key"].as_str(),
            Some("Yesterday High" | "Yesterday Low" | "Last Week High" | "Last Week Low")
        )
}

fn set_watching(row: &mut Value, enabled: bool) {
    if row["active"] != enabled {
        // A move made while paused is not a crossing on resume.
        row.as_object_mut().unwrap().remove("level_side");
    }
    row["active"] = json!(enabled);
    row["status"] = json!(if enabled { "watching" } else { "paused" });
}

fn toggle_levels(
    rows: &mut [Value],
    instrument: &str,
    id: Option<&str>,
    enabled: bool,
) -> Vec<Value> {
    let mut changed = Vec::new();
    for row in rows {
        if is_level(row)
            && row["instrument"] == instrument
            && matches!(row["status"].as_str(), Some("watching" | "paused"))
            && id.is_none_or(|id| row["id"] == id)
        {
            set_watching(row, enabled);
            changed.push(row.clone());
        }
    }
    changed
}

#[tauri::command]
pub fn set_level_alerts_active(
    instrument: String,
    id: Option<String>,
    enabled: bool,
) -> Result<Vec<Value>, String> {
    edit(&folder(), |rows| {
        toggle_levels(rows, &instrument, id.as_deref(), enabled)
    })
}

fn add_levels(
    rows: &mut Vec<Value>,
    instrument: &str,
    stream: &str,
    day: (f64, f64),
    week: (f64, f64),
) -> Vec<Value> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut selected = Vec::new();
    for (name, price) in [
        ("Yesterday High", day.0),
        ("Yesterday Low", day.1),
        ("Last Week High", week.0),
        ("Last Week Low", week.1),
    ] {
        // One subscription per preset and instrument. The supervisor owns
        // rollovers, even for a paused row that crossed 6 PM while inactive.
        if let Some(existing) = rows.iter_mut().find(|a| {
            a["instrument"] == instrument
                && a["level_key"] == name
                && a["direction"] == "touches"
                && matches!(a["status"].as_str(), Some("watching" | "paused"))
        }) {
            set_watching(existing, true);
            selected.push(existing.clone());
            continue;
        }
        let row = json!({
            "id": uuid::Uuid::new_v4().to_string(), "name": name, "level_key": name,
            "instrument": instrument, "stream_instrument": stream, "direction": "touches",
            "price": price, "active": true, "status": "watching",
            "level_touch_count": 0, "level_sequence": 0,
            "notifications": {"in_app": true, "telegram": true, "mac": cfg!(target_os = "macos")},
            "sound": "chime", "created_at_utc": now, "triggered_at_utc": null, "last_hit_price": null,
        });
        rows.push(row.clone());
        selected.push(row);
    }
    selected
}

#[tauri::command]
pub async fn activate_level_alerts(instrument: String) -> Result<Vec<Value>, String> {
    if instrument.len() < 4
        || !instrument
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err("Unsupported instrument.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let stream = to_oanda_instrument(&instrument);
        let key = read_oanda_key().map_err(|_| "Check the OANDA connection and try again.")?;
        // Resolve both ranges at click time before opening the file. Never arm a partial set.
        let day = oanda_client::last_completed_range(&key, &stream, "D")
            .map_err(|_| "Could not load the last completed day. Try again.")?;
        let week = oanda_client::last_completed_range(&key, &stream, "W")
            .map_err(|_| "Could not load the last completed week. Try again.")?;
        edit(&folder(), |rows| {
            add_levels(rows, &instrument, &stream, day, week)
        })
    })
    .await
    .map_err(|_| "Could not activate alerts.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telegram_switch_persists_without_rewriting_alerts() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let rows = dir.join("alerts.json");
        let existing =
            r#"[{"notifications":{"telegram":true}},{"notifications":{"telegram":false}}]"#;
        std::fs::write(&rows, existing).unwrap();
        assert_eq!(read_telegram_setting(dir), Ok(true));
        for enabled in [false, true, false] {
            write_telegram_setting(dir, enabled).unwrap();
            assert_eq!(read_telegram_setting(dir), Ok(enabled));
            assert_eq!(std::fs::read_to_string(&rows).unwrap(), existing);
        }
        std::fs::write(dir.join(TELEGRAM_SETTING), "corrupt").unwrap();
        assert!(read_telegram_setting(dir).is_err());
        assert!(write_telegram_setting(&rows, false).is_err());
    }

    #[test]
    fn reuse_watching_levels_and_preserve_one_shot_history() {
        let mut rows = vec![json!({"id":"custom", "instrument":"US500", "name":"Yesterday High"})];
        let arm =
            |rows: &mut Vec<Value>| add_levels(rows, "US500", "SPX500_USD", (9., 5.), (12., 5.));
        let four = arm(&mut rows);
        assert_eq!(four.len(), 4);
        assert_eq!(four, arm(&mut rows));
        assert_eq!(rows.len(), 5);
        for (row, price) in four.iter().zip([9., 5., 12., 5.]) {
            assert_eq!(row["price"], price);
            assert_eq!(row["direction"], "touches");
            assert_eq!(row["stream_instrument"], "SPX500_USD");
            assert_eq!(row["notifications"]["mac"], cfg!(target_os = "macos"));
            assert_eq!(row["notifications"]["telegram"], true);
        }
        rows[1]["status"] = json!("triggered");
        let rearmed = arm(&mut rows);
        assert_ne!(rearmed[0]["id"], four[0]["id"]);
        assert_eq!(rows.len(), 6);
        apply_changes(&mut rows, vec![four[0].clone()], None);
        assert_eq!(rows[1]["status"], "triggered");
        add_levels(&mut rows, "EUR_USD", "EUR_USD", (9., 5.), (12., 5.));
        assert_eq!(rows.len(), 10);
    }

    #[test]
    fn pausing_resuming_and_saving_drafts_preserves_live_level_state() {
        let mut rows = Vec::new();
        let arm =
            |rows: &mut Vec<Value>| add_levels(rows, "US500", "SPX500_USD", (9., 5.), (12., 5.));
        let mut draft = arm(&mut rows)[0].clone();
        let id = draft["id"].as_str().unwrap().to_owned();
        add_levels(&mut rows, "EUR_USD", "EUR_USD", (3., 1.), (4., 1.));
        rows[0]["price"] = json!(10.);
        rows[0]["level_touch_count"] = json!(2);
        rows[0]["level_sequence"] = json!(7);
        rows[0]["level_side"] = json!(1);
        assert_eq!(toggle_levels(&mut rows, "US500", Some(&id), false).len(), 1);
        assert!(rows[0].get("level_side").is_none());
        draft["notifications"]["telegram"] = json!(false);
        apply_changes(&mut rows, vec![draft.clone()], None);
        assert_eq!(rows[0]["status"], "paused");
        assert_eq!(rows[0]["price"], 10.);
        assert_eq!(rows[0]["level_touch_count"], 2);
        assert_eq!(rows[0]["level_sequence"], 7);
        assert_eq!(toggle_levels(&mut rows, "US500", None, false).len(), 4);
        assert_eq!(rows[4]["status"], "watching");
        let resumed = arm(&mut rows);
        assert_eq!(rows.len(), 8);
        assert_eq!(resumed[0]["id"], id);
        assert_eq!(resumed[0]["notifications"]["telegram"], false);
        assert!(resumed.iter().all(|r| r["active"] == true));
        apply_changes(&mut rows, vec![], Some(id));
        apply_changes(&mut rows, vec![draft], None);
        assert_eq!(rows.len(), 7);
    }

    #[test]
    fn fresh_file_concurrent_clicks_and_invalid_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let activate = || {
            edit(dir, |r| {
                add_levels(r, "EUR_USD", "EUR_USD", (2., 1.), (3., 0.9))
            })
        };
        std::thread::scope(|scope| {
            let first = scope.spawn(activate);
            assert_eq!(activate().unwrap(), first.join().unwrap().unwrap());
        });
        let path = dir.join("alerts.json");
        let rows: Vec<Value> = serde_json::from_reader(File::open(&path).unwrap()).unwrap();
        assert_eq!(rows.len(), 4);
        std::fs::write(&path, "broken").unwrap();
        assert!(activate().is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "broken");
    }
}
