use tauri_plugin_sql::{Builder as SqlBuilder, Migration, MigrationKind};
use tauri::Manager;
use tauri_plugin_window_state::{StateFlags, WindowExt, DEFAULT_FILENAME};
mod device_profile;
mod alert_store;
mod notifications;
#[cfg(target_os = "macos")]
mod chart_snapshot;

// ─── List image files in a folder ─────────────────────────────────────────────

#[tauri::command]
fn list_images(folder: String) -> Vec<String> {
    use std::fs;
    use std::path::Path;

    let path = Path::new(&folder);
    if !path.is_dir() {
        return vec![];
    }

    let extensions = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];

    let mut paths: Vec<String> = fs::read_dir(path)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter_map(|e| {
                    let p = e.path();
                    if !p.is_file() { return None; }
                    let ext = p.extension()
                        .and_then(|x| x.to_str())
                        .map(|s| s.to_lowercase())
                        .unwrap_or_default();
                    if extensions.contains(&ext.as_str()) {
                        p.to_str().map(|s| s.to_string())
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    paths.sort();
    paths
}


// ─── Read a file from disk ────────────────────────────────────────────────────

#[tauri::command]
fn read_credentials_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

// ─── Copy a trade entry/exit screenshot into the app's data dir ───────────────

#[tauri::command]
fn save_trade_screenshot(app: tauri::AppHandle, source_path: String, kind: String) -> Result<String, String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let ext = std::path::Path::new(&source_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png");
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
    let file_name = format!("{}-{}-{}.{}", kind, now.as_millis(), now.subsec_nanos(), ext);
    let dest = dir.join(file_name);

    std::fs::copy(&source_path, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

// ─── Save an in-memory chart screenshot (base64 PNG) into the app's data dir ──

#[tauri::command]
fn save_chart_screenshot(app: tauri::AppHandle, data_base64: String, kind: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::time::{SystemTime, UNIX_EPOCH};

    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let bytes = STANDARD.decode(data_base64.as_bytes()).map_err(|e| e.to_string())?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
    let file_name = format!("{}-{}-{}.png", kind, now.as_millis(), now.subsec_nanos());
    let dest = dir.join(file_name);

    std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

// Send a labeled preview without registering or triggering an alert.
#[tauri::command]
async fn send_test_notification(title: String, body: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    notifications::post(&title, &format!("TEST · {body}"), None);
    // Never block the main thread (including Mac sound playback) on the network.
    tauri::async_runtime::spawn_blocking(move || {
        send_telegram_message(format!("🔔 TEST · {title}\n{body}"))
    })
    .await
    .map_err(|_| "Could not complete Telegram delivery.")?
}

#[tauri::command]
fn send_telegram_message(text: String) -> Result<(), String> {
    if !alert_store::telegram_alerts_enabled()? {
        return Ok(());
    }
    let token = std::fs::read_to_string(telegram_token_path())
        .map_err(|e| format!("Could not read Telegram token: {}", e))?
        .trim()
        .to_string();
    let chat_id = std::fs::read_to_string(telegram_chat_id_path())
        .map_err(|e| format!("Could not read Telegram chat ID: {}", e))?
        .trim()
        .to_string();

    let url = format!("https://api.telegram.org/bot{}/sendMessage", token);
    reqwest::blocking::Client::new()
        .post(&url)
        .json(&serde_json::json!({ "chat_id": chat_id, "text": text }))
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|e| format!("Telegram request failed: {}", e.without_url()))?;

    Ok(())
}

// ─── Price alert engine supervisor ───────────────────────────────────────────
//
// Price/RSI/MACD alert evaluation lives in the standalone Python process
// TradeMirror_Alert_Test/price_alert.py (streams OANDA prices, writes
// ~/.trademirror/alerts.json + alert_log.json — see AnalyticsV3.tsx's poll
// loop and AlertsPanel.tsx which read/write those same files). It used to
// have to be started by hand in its own terminal, which meant it silently
// stopped watching the moment that terminal was closed. This supervisor
// starts it with the app and restarts it if it ever exits.

/// Shared handle to the running alert-engine child process, so it can be
/// killed on app exit instead of orphaned.
struct AlertEngineHandle(std::sync::Arc<std::sync::Mutex<Option<std::process::Child>>>);

/// Set once ExitRequested fires, so the supervisor's restart loop knows to
/// stop instead of racing app shutdown to spawn a fresh price_alert.py —
/// without this, killing the current child during shutdown looks identical
/// to a crash to the supervisor, which would otherwise spawn a replacement
/// that can briefly run concurrently with a not-yet-fully-torn-down app.
struct AlertEngineShutdown(std::sync::Arc<std::sync::atomic::AtomicBool>);

#[cfg(any(not(target_os = "macos"), debug_assertions))]
fn alert_engine_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("TradeMirror_Alert_Test")
}

fn spawn_alert_engine_process(
    dir: &std::path::Path,
    log_path: &std::path::Path,
    _device: device_profile::DeviceId,
) -> std::io::Result<std::process::Child> {
    let log_file = std::fs::OpenOptions::new().create(true).append(true).open(log_path)?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        // Finder doesn't inherit the interactive shell's Python or PATH.
        let python = std::path::Path::new(&home_dir())
            .join("Library/Application Support/TradeMirror Runtime/venv/bin/python");
        let mut python = std::process::Command::new(python);
        python.args(["-I", "-B", "-u"]);
        python.env("TRADEMIRROR_NOTIFICATION_PIPE", "1");
        python.env("TRADEMIRROR_DEVICE", _device.as_str());
        python.stdout(std::process::Stdio::piped());
        python.env("TRADEMIRROR_PARENT_PID", std::process::id().to_string());
        python
    };
    #[cfg(not(target_os = "macos"))]
    let mut cmd = std::process::Command::new("python");
    #[cfg(not(target_os = "macos"))]
    cmd.stdout(log_file.try_clone()?);
    cmd.arg("price_alert.py").current_dir(dir).stderr(log_file);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn()?;
    #[cfg(target_os = "macos")]
    let child = {
        let mut child = child;
        if let Some(stream) = child.stdout.take() {
            notifications::listen(stream);
        }
        child
    };
    Ok(child)
}

/// Creates a Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so the
/// alert-engine child is reaped automatically however trademirror.exe exits —
/// clean shutdown, crash, or force-kill. The OS closes our handle to the job
/// (there's no other) whenever this process ends, and that close is what
/// triggers the kill; without it, an exit that skips the ExitRequested
/// handler orphans price_alert.py to run unsupervised indefinitely, which is
/// exactly what let two instances race on ~/.trademirror/alerts.json and the
/// OANDA stream token.
#[cfg(windows)]
fn create_alert_engine_job() -> Option<win32job::Job> {
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    match win32job::Job::create_with_limit_info(&info) {
        Ok(job) => Some(job),
        Err(e) => {
            eprintln!("[alert-engine] failed to create job object (child won't be auto-killed on crash): {}", e);
            None
        }
    }
}

/// Runs for the lifetime of the app on its own thread: spawns the alert
/// engine, waits for it to exit (crash, killed, whatever), and restarts it
/// after a short backoff. `handle` always holds the currently-running
/// child (or None while restarting) so app shutdown can kill it.
fn run_alert_engine_supervisor(
    dir: std::path::PathBuf,
    device: device_profile::DeviceId,
    handle: std::sync::Arc<std::sync::Mutex<Option<std::process::Child>>>,
    shutdown: std::sync::Arc<std::sync::atomic::AtomicBool>,
) {
    use std::sync::atomic::Ordering;
    let log_path = std::path::Path::new(&home_dir()).join(".trademirror").join("alert_engine.log");

    // Created once and kept alive for the life of this thread (i.e. the app).
    // Dropping it early would kill the child immediately; never exiting this
    // function is what makes "the app is gone" and "the job handle closed"
    // the same event.
    #[cfg(windows)]
    let job = create_alert_engine_job();

    while !shutdown.load(Ordering::SeqCst) {
        match spawn_alert_engine_process(&dir, &log_path, device) {
            Ok(child) => {
                println!("[alert-engine] started (pid {})", child.id());

                #[cfg(windows)]
                if let Some(ref j) = job {
                    use std::os::windows::io::AsRawHandle;
                    if let Err(e) = j.assign_process(child.as_raw_handle() as isize) {
                        eprintln!("[alert-engine] failed to assign child to job object: {}", e);
                    }
                }

                {
                    let mut guard = handle.lock().unwrap();
                    if shutdown.load(Ordering::SeqCst) {
                        let mut child = child;
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                    *guard = Some(child);
                }

                // Poll rather than block on Child::wait() so app shutdown can
                // still take the lock and kill this child at any moment.
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(500));
                    if shutdown.load(Ordering::SeqCst) { break; }
                    let mut guard = handle.lock().unwrap();
                    let exited = match guard.as_mut() {
                        Some(c) => matches!(c.try_wait(), Ok(Some(_)) | Err(_)),
                        None => true, // killed externally (app shutting down)
                    };
                    drop(guard);
                    if exited { break; }
                }
                if let Some(mut child) = handle.lock().unwrap().take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            Err(e) => {
                eprintln!("[alert-engine] failed to start: {}", e);
            }
        }
        // Checked again before the restart backoff so a shutdown that lands
        // while the child was exiting doesn't still spawn one more instance.
        if shutdown.load(Ordering::SeqCst) { break; }
        std::thread::sleep(std::time::Duration::from_secs(5));
    }
}

// ─── Analytics V3 — sync OANDA → indicators → SQLite ─────────────────────────

/// Home directory, cross-platform ($HOME on macOS/Linux, %USERPROFILE% on Windows).
fn home_dir() -> String {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default()
}

fn oanda_key_path() -> String { format!("{}/.trademirror/oanda-api-key.txt", home_dir()) }
fn telegram_token_path() -> String { format!("{}/.trademirror/telegram-bot-token.txt", home_dir()) }
fn telegram_chat_id_path() -> String { format!("{}/.trademirror/telegram-chat-id.txt", home_dir()) }

/// Normalizes a display pair ("EURUSD", "EUR/USD", "EUR_USD") to OANDA's
/// underscored instrument form. Mirrors the conversion already used by
/// get_live_candles / get_live_candles_computed / get_synthesis.
///
/// CFD indices/energy don't derive from the display symbol via the generic
/// 3+3 split (e.g. "US500" is not "US5_00") and OANDA's own codes for them
/// don't match the display name at all, so they need an explicit table.
fn to_oanda_instrument(pair: &str) -> String {
    if pair.contains('_') {
        return pair.to_string();
    }
    if pair.contains('/') {
        return pair.replace('/', "_");
    }
    match pair {
        "US500" => "SPX500_USD".to_string(),
        "US100" => "NAS100_USD".to_string(),
        "US30"  => "US30_USD".to_string(),
        "USOIL" => "WTICO_USD".to_string(),
        "NATGAS" => "NATGAS_USD".to_string(),
        "US02Y" => "USB02Y_USD".to_string(),
        "US05Y" => "USB05Y_USD".to_string(),
        "US10Y" => "USB10Y_USD".to_string(),
        "US30Y" => "USB30Y_USD".to_string(),
        "DE30"  => "DE30_EUR".to_string(),
        "UK100" => "UK100_GBP".to_string(),
        "JP225" => "JP225_USD".to_string(),
        "FR40"  => "FR40_EUR".to_string(),
        "EU50"  => "EU50_EUR".to_string(),
        "HK33"  => "HK33_HKD".to_string(),
        "AU200" => "AU200_AUD".to_string(),
        _ => format!("{}_{}", &pair[..3], &pair[3..]),
    }
}

/// Core sync logic — usable from both the Tauri command and the background thread.
/// `pair` is a display pair like "EURUSD"; it is normalized to the OANDA instrument
/// form for the fetch and back to a bare symbol (no separators) for storage.
fn background_sync(db_path: &str, pair: &str) -> Result<usize, String> {
    let api_key = read_oanda_key()?;
    let instrument = to_oanda_instrument(pair);
    let symbol = instrument.replace('_', "");
    let raw = oanda_client::fetch_raw_candles(&api_key, &instrument, 500)?;
    let rows = indicators::compute(raw, &symbol);
    let count = rows.len();
    candle_store::upsert_candles(db_path, &symbol, "D", &rows)?;
    Ok(count)
}

/// Seconds until next 22:10 UTC (≈ 18:10 ET). If already past today's window, schedules for tomorrow.
fn secs_until_daily_sync() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let secs_in_day = now % 86400;
    let target: u64 = 22 * 3600 + 10 * 60; // 22:10 UTC
    if secs_in_day < target {
        target - secs_in_day
    } else {
        86400 - secs_in_day + target
    }
}

#[tauri::command]
fn sync_oanda_candles_v3(app: tauri::AppHandle, pair: String) -> Result<usize, String> {
    let db_path = app.path().app_data_dir()
        .map_err(|e: tauri::Error| e.to_string())?
        .join("trademirror.db");
    background_sync(db_path.to_str().unwrap_or(""), &pair)
}

// ─── Analytics V3 ─────────────────────────────────────────────────────────────
mod analytics_v3_demo;
mod candle_store;
mod economic_events_store;
mod oanda_client;
mod treasury_auctions_store;
mod indicators;
mod scoring;
mod backtest;
mod tradelocker_client;
mod oanda_account;
use analytics_v3_demo::CandleV3;

// ─── TradeLocker — read-only broker connection (Phase 5) ─────────────────────
// No order placement/modification/cancellation is exposed — read-only by design.

#[tauri::command]
fn tradelocker_connect(email: String, password: String, server: String, env: String) -> Result<Vec<tradelocker_client::TlAccountSummary>, String> {
    tradelocker_client::connect(&email, &password, &server, &env)
}

#[tauri::command]
fn tradelocker_disconnect() -> Result<(), String> {
    tradelocker_client::disconnect()
}

#[tauri::command]
fn tradelocker_status() -> tradelocker_client::TlStatus {
    tradelocker_client::status()
}

#[tauri::command]
fn tradelocker_list_accounts() -> Result<Vec<tradelocker_client::TlAccountSummary>, String> {
    tradelocker_client::list_accounts()
}

#[tauri::command]
fn tradelocker_get_account_state(account_id: String, acc_num: String) -> Result<std::collections::HashMap<String, serde_json::Value>, String> {
    tradelocker_client::get_account_state(&account_id, &acc_num)
}

#[tauri::command]
fn tradelocker_get_positions(account_id: String, acc_num: String) -> Result<Vec<std::collections::HashMap<String, serde_json::Value>>, String> {
    tradelocker_client::get_positions(&account_id, &acc_num)
}

#[tauri::command]
fn tradelocker_get_orders(account_id: String, acc_num: String) -> Result<Vec<std::collections::HashMap<String, serde_json::Value>>, String> {
    tradelocker_client::get_orders(&account_id, &acc_num)
}

#[tauri::command]
fn tradelocker_get_orders_history(account_id: String, acc_num: String) -> Result<Vec<std::collections::HashMap<String, serde_json::Value>>, String> {
    tradelocker_client::get_orders_history(&account_id, &acc_num)
}

#[tauri::command]
fn tradelocker_get_instruments(account_id: String, acc_num: String) -> Result<Vec<tradelocker_client::TlInstrument>, String> {
    tradelocker_client::get_instruments(&account_id, &acc_num)
}

#[tauri::command]
fn tradelocker_get_instrument_details(acc_num: String, tradable_instrument_id: String, route_id: String) -> Result<serde_json::Value, String> {
    tradelocker_client::get_instrument_details(&acc_num, &tradable_instrument_id, &route_id)
}

// ─── OANDA trading account — read-only (Phase 8) ──────────────────────────────
// Reuses the same OANDA API key already on file for market data.

#[tauri::command]
fn oanda_list_accounts() -> Result<serde_json::Value, String> {
    oanda_account::get_accounts(&read_oanda_key()?)
}

#[tauri::command]
fn oanda_get_account_summary(account_id: String) -> Result<serde_json::Value, String> {
    oanda_account::get_account_summary(&read_oanda_key()?, &account_id)
}

#[tauri::command]
fn oanda_get_open_positions(account_id: String) -> Result<serde_json::Value, String> {
    oanda_account::get_open_positions(&read_oanda_key()?, &account_id)
}

#[tauri::command]
fn oanda_get_open_trades(account_id: String) -> Result<serde_json::Value, String> {
    oanda_account::get_open_trades(&read_oanda_key()?, &account_id)
}

#[tauri::command]
fn oanda_get_trades_history(account_id: String) -> Result<serde_json::Value, String> {
    oanda_account::get_trades_history(&read_oanda_key()?, &account_id)
}

#[tauri::command]
fn oanda_get_pending_orders(account_id: String) -> Result<serde_json::Value, String> {
    oanda_account::get_pending_orders(&read_oanda_key()?, &account_id)
}

/// Read the OANDA API key from disk (first non-empty line), cached for the
/// process lifetime — this used to be re-read from disk on every single
/// command call (get_live_price polls every 5s, others every 10-60s), which
/// added a filesystem round-trip to each one for a value that's effectively
/// constant during a session. Same OnceLock pattern as oanda_client::client().
/// A key file edit while the app is running needs a restart to pick up —
/// acceptable given how rarely the key itself changes.
fn read_oanda_key() -> Result<String, String> {
    use std::sync::OnceLock;
    static KEY: OnceLock<Result<String, String>> = OnceLock::new();
    KEY.get_or_init(|| {
        let contents = std::fs::read_to_string(oanda_key_path())
            .map_err(|e| format!("Could not read OANDA key file: {}", e))?;
        let key = contents.lines().next().unwrap_or("").trim().to_string();
        if key.is_empty() { Err("OANDA API key is empty".into()) } else { Ok(key) }
    }).clone()
}

#[tauri::command]
fn get_candles_v3(app: tauri::AppHandle, pair: String) -> Result<Vec<CandleV3>, String> {
    let db_path = app.path().app_data_dir()
        .map_err(|e: tauri::Error| e.to_string())?
        .join("trademirror.db");

    let symbol = to_oanda_instrument(&pair).replace('_', "");
    let rows = candle_store::read_candles(
        db_path.to_str().unwrap_or(""),
        &symbol, "D", 500,
    ).unwrap_or_default();

    if rows.is_empty() {
        Ok(analytics_v3_demo::demo_rows())
    } else {
        Ok(rows)
    }
}


// ─── Forex news — RSS fetch ───────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
struct NewsItem {
    title: String,
    link: String,
    pub_date: String,
    source: String,
}

fn parse_rss(xml: &str, source: &str) -> Vec<NewsItem> {
    use quick_xml::Reader;
    use quick_xml::events::Event;

    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut items: Vec<NewsItem> = Vec::new();
    let mut buf = Vec::new();
    let mut in_item = false;
    let mut cur_tag = String::new();
    let mut cur_title = String::new();
    let mut cur_link = String::new();
    let mut cur_date = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let name = std::str::from_utf8(e.local_name().as_ref()).unwrap_or("").to_string();
                if matches!(name.as_str(), "item" | "entry") {
                    in_item = true;
                    cur_title.clear(); cur_link.clear(); cur_date.clear();
                }
                cur_tag = name;
            }
            Ok(Event::End(ref e)) => {
                let ln = e.local_name();
                let name = std::str::from_utf8(ln.as_ref()).unwrap_or("");
                if matches!(name, "item" | "entry") && in_item && !cur_title.is_empty() {
                    items.push(NewsItem {
                        title: cur_title.clone(),
                        link: cur_link.clone(),
                        pub_date: cur_date.clone(),
                        source: source.to_string(),
                    });
                    in_item = false;
                }
                cur_tag.clear();
            }
            Ok(Event::Text(ref e)) => {
                if in_item {
                    if let Ok(text) = e.unescape() {
                        let text = text.trim().to_string();
                        if !text.is_empty() {
                            match cur_tag.as_str() {
                                "title" => cur_title = text,
                                "link" => { if cur_link.is_empty() { cur_link = text; } }
                                "pubDate" | "published" | "updated" | "date" => cur_date = text,
                                _ => {}
                            }
                        }
                    }
                }
            }
            Ok(Event::CData(ref e)) => {
                if in_item {
                    let text = std::str::from_utf8(e.as_ref()).unwrap_or("").trim().to_string();
                    if !text.is_empty() && cur_tag == "title" {
                        cur_title = text;
                    }
                }
            }
            Ok(Event::Empty(ref e)) => {
                let eln = e.local_name();
                let name = std::str::from_utf8(eln.as_ref()).unwrap_or("");
                if in_item && name == "link" {
                    for attr in e.attributes().flatten() {
                        let key = std::str::from_utf8(attr.key.as_ref()).unwrap_or("");
                        if key == "href" {
                            if let Ok(val) = std::str::from_utf8(&attr.value) {
                                cur_link = val.to_string();
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    items
}

fn fetch_rss_items(url: &str, source_name: &str) -> Vec<NewsItem> {
    let xml = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("TradeMirror/1.0")
        .build()
        .ok()
        .and_then(|c| c.get(url).send().ok())
        .and_then(|r| r.text().ok());
    match xml {
        Some(text) => parse_rss(&text, source_name),
        None => vec![],
    }
}

#[tauri::command]
fn get_forex_news() -> Vec<NewsItem> {
    let sources: &[(&str, &str)] = &[
        ("https://www.forexlive.com/feed/news", "ForexLive"),
        ("https://www.fxstreet.com/rss/news",   "FXStreet"),
    ];
    let handles: Vec<_> = sources.iter().map(|&(url, name)| {
        let url  = url.to_string();
        let name = name.to_string();
        std::thread::spawn(move || fetch_rss_items(&url, &name))
    }).collect();
    let mut all: Vec<NewsItem> = handles.into_iter()
        .filter_map(|h| h.join().ok())
        .flatten()
        .collect();
    all.truncate(60);
    all
}

// ─── Economic calendar — unofficial ForexFactory JSON feed ───────────────────
// No official free economic-calendar API exists with impact ratings; this feed
// is undocumented and unauthenticated (used widely by open-source calendar
// widgets) and is rate-limited, so the frontend polls it infrequently.
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct EconomicEvent {
    title: String,
    country: String,
    date: String,
    impact: String,
    forecast: String,
    previous: String,
    #[serde(default)]
    actual: String,
}

#[tauri::command]
async fn get_economic_calendar(app: tauri::AppHandle) -> Result<Vec<EconomicEvent>, String> {
    // Don't block the webview's cache read behind the network request.
    tauri::async_runtime::spawn_blocking(move || fetch_economic_calendar(app))
        .await
        .map_err(|e| e.to_string())?
}

fn fetch_economic_calendar(app: tauri::AppHandle) -> Result<Vec<EconomicEvent>, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("Mozilla/5.0 (compatible; TradeMirror/1.0)")
        .build()
        .map_err(|e| e.to_string())?;

    // "thisweek" is the only window this free feed actually serves — there is
    // no "ff_calendar_nextweek.json" (confirmed: 404s, always has). A prior
    // attempt to pull it and merge it in silently failed on every single call
    // since the .json() parse of that 404 page never succeeds, so it merged
    // nothing while still burning one of the ~2-requests-per-5-minutes this
    // host allows — meaning the one call that *does* work only got half its
    // rate-limit budget. Late in the calendar week (Fri/Sat) "thisweek" will
    // legitimately thin out toward zero remaining events; that's a ceiling of
    // this data source, not something fixable client-side.
    let response = client
        .get("https://nfs.faireconomy.media/ff_calendar_thisweek.json")
        .send().map_err(|e| format!("request: {}", e))?;
    if !response.status().is_success() {
        return Err(format!("Calendar HTTP {}", response.status().as_u16()));
    }
    let events = response.json::<Vec<EconomicEvent>>()
        .map_err(|e| format!("parse: {}", e))?;

    // Best-effort persistence: this feed drops every event once it scrolls out
    // of its own current-week window, which is what makes a past release's
    // actual/forecast/previous unrecoverable for the News indicator's
    // surprise tooltip. Saving each poll (keyed on title+date, so the same
    // event just gets its `actual` filled in once released) is what lets that
    // data survive. A save failure shouldn't break the calendar feature the
    // rest of the app already relies on, so it's logged, not propagated.
    if let Ok(db_path) = app.path().app_data_dir().map(|d| d.join("trademirror.db")) {
        if let Err(e) = economic_events_store::upsert_events(db_path.to_str().unwrap_or(""), &events) {
            eprintln!("[economic_events] persist failed: {}", e);
        }
    }

    Ok(events)
}

/// All economic events ever persisted by `get_economic_calendar`'s polling —
/// the News indicator's only source for actual/forecast/previous on releases
/// that have scrolled out of the live feed's current-week window.
#[tauri::command]
fn get_stored_economic_events(app: tauri::AppHandle) -> Result<Vec<EconomicEvent>, String> {
    let db_path = app.path().app_data_dir().map_err(|e: tauri::Error| e.to_string())?
        .join("trademirror.db");
    economic_events_store::read_events(db_path.to_str().unwrap_or(""))
}

// ─── Treasury auctions — TreasuryDirect's official auction-results API ───────
// The ForexFactory calendar feed only carries 2 of the 7 fields the News
// indicator's auction marker wants (high yield, bid-to-cover) and doesn't
// reliably include USD auctions at all. TreasuryDirect's own public API
// (treasurydirect.gov, no key required) has the real published results —
// confirmed field names by fetching it directly, not guessed. It has no
// "tail"/"when-issued yield" field either (Treasury's results simply don't
// publish that; it's a market-quoted figure, not an auction-result one), so
// those two stay genuinely unavailable rather than invented.
#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TreasuryAuction {
    cusip: String,
    security_term: String,
    // TreasuryDirect renamed fields on both the recent and search feeds.
    // Keep the existing JSON names on the WebView and database boundary.
    #[serde(alias = "competitiveAuctionCloseDate")]
    auction_date: String,
    issue_date: String,
    #[serde(default)]
    high_yield: String,
    #[serde(default)]
    bid_to_cover_ratio: String,
    #[serde(default, alias = "indirectBiddersCompetitiveParAwarded")]
    indirect_bidder_accepted: String,
    #[serde(default, alias = "directBiddersCompetitiveParAwarded")]
    direct_bidder_accepted: String,
    #[serde(default, alias = "primaryDealersCompetitiveParAwarded")]
    primary_dealer_accepted: String,
    #[serde(default, alias = "grandTotalParAwarded")]
    total_accepted: String,
    #[serde(default)]
    offering_amount: String,
    // auctionDate is date-only (midnight, no timezone) — not the real
    // auction time, and parsing it naively is what put markers on the
    // wrong hour depending on the app's local system timezone. Real
    // auctions close for competitive bidding, and results become official,
    // at this field instead — confirmed "01:00 PM" (always US Eastern) on
    // every recent 10Y/30Y auction checked against the live API.
    #[serde(default, alias = "competitiveAuctionCloseTime")]
    closing_time_competitive: String,
}

/// Fetches recent 10-Year note and 30-Year bond auctions (including their
/// later reopenings — TreasuryDirect terms a reopening by its remaining
/// maturity, "9-Year Xx-Month" for the 10-Year and "29-Year Xx-Month" for
/// the 30-Year) from TreasuryDirect, persists them, and returns the
/// freshly-fetched set.
/// `days` bounds the query window — a modest recent window is enough since
/// this polls periodically and every past auction is already in the DB from
/// a prior poll; it just needs to not miss whatever's newest.
#[tauri::command]
fn sync_treasury_auctions(app: tauri::AppHandle) -> Result<Vec<TreasuryAuction>, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (compatible; TradeMirror/1.0)")
        .build()
        .map_err(|e| e.to_string())?;

    let fetch_type = |security_type: &str| -> Result<Vec<TreasuryAuction>, String> {
        client
            .get(format!(
                "https://www.treasurydirect.gov/TA_WS/securities/auctioned?type={}&days=120&format=json",
                security_type
            ))
            .send().map_err(|e| format!("request: {}", e))?
            .json::<Vec<TreasuryAuction>>()
            .map_err(|e| format!("parse: {}", e))
    };

    let mut auctions: Vec<TreasuryAuction> = fetch_type("Note")?
        .into_iter()
        .filter(|a| a.security_term == "10-Year" || a.security_term.starts_with("9-Year"))
        .collect();
    auctions.extend(
        fetch_type("Bond")?
            .into_iter()
            .filter(|a| a.security_term == "30-Year" || a.security_term.starts_with("29-Year")),
    );

    if let Ok(db_path) = app.path().app_data_dir().map(|d| d.join("trademirror.db")) {
        if let Err(e) = treasury_auctions_store::upsert_auctions(db_path.to_str().unwrap_or(""), &auctions) {
            eprintln!("[treasury_auctions] persist failed: {}", e);
        }
    }

    Ok(auctions)
}

/// All 10Y/30Y auctions ever persisted by `sync_treasury_auctions`.
#[tauri::command]
fn get_stored_treasury_auctions(app: tauri::AppHandle) -> Result<Vec<TreasuryAuction>, String> {
    let db_path = app.path().app_data_dir().map_err(|e: tauri::Error| e.to_string())?
        .join("trademirror.db");
    treasury_auctions_store::read_auctions(db_path.to_str().unwrap_or(""))
}

/// One-time deep backfill of 10Y/30Y auction history — `sync_treasury_auctions`
/// only reaches back ~120 days because it hits `securities/auctioned`, which
/// caps out around 250 total records across every note/bond term regardless
/// of the `days` value requested (confirmed directly against the live API —
/// larger `days` values returned the identical record count). The
/// `securities/search` endpoint instead accepts an exact `securityTerm`
/// filter and returns TreasuryDirect's true full history for that term
/// alone — genuinely back to 1979 for both 10-Year notes and 30-Year bonds.
/// Six term variants cover both buckets' original issuances and their later
/// reopenings (TreasuryDirect labels a reopening by its remaining maturity
/// at issuance, not by its original term — e.g. a 30-Year bond's second-year
/// reopening is termed "29-Year 10-Month", confirmed against the live API).
#[tauri::command]
fn backfill_treasury_auctions(app: tauri::AppHandle) -> Result<usize, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (compatible; TradeMirror/1.0)")
        .build()
        .map_err(|e| e.to_string())?;

    let terms: [(&str, &str); 6] = [
        ("Note", "10-Year"), ("Note", "9-Year 10-Month"), ("Note", "9-Year 11-Month"),
        ("Bond", "30-Year"), ("Bond", "29-Year 10-Month"), ("Bond", "29-Year 11-Month"),
    ];

    let mut auctions: Vec<TreasuryAuction> = Vec::new();
    for (security_type, term) in terms {
        let url = format!(
            "https://www.treasurydirect.gov/TA_WS/securities/search?type={}&securityTerm={}&format=json",
            security_type,
            term.replace(' ', "%20"),
        );
        let batch: Vec<TreasuryAuction> = client
            .get(&url)
            .send().map_err(|e| format!("request ({}): {}", term, e))?
            .json::<Vec<TreasuryAuction>>()
            .map_err(|e| format!("parse ({}): {}", term, e))?;
        auctions.extend(batch);
    }

    let count = auctions.len();
    let db_path = app.path().app_data_dir().map_err(|e: tauri::Error| e.to_string())?
        .join("trademirror.db");
    treasury_auctions_store::upsert_auctions(db_path.to_str().unwrap_or(""), &auctions)?;
    Ok(count)
}

// ─── OANDA live price streaming ───────────────────────────────────────────────

/// Fetch the latest mid price for the given pair (defaults to EUR_USD).
/// Uses M1 candles — universally available on all OANDA accounts.
/// Reads the API key exactly as background_sync does (proven to work).
#[tauri::command]
async fn get_live_price(pair: Option<String>) -> Result<f64, String> {
    let api_key = read_oanda_key()?;

    let pair = pair.unwrap_or_else(|| "EUR/USD".to_string());
    let instrument = to_oanda_instrument(&pair);

    let url = format!(
        "https://api-fxtrade.oanda.com/v3/instruments/{}/candles?granularity=M1&count=1&price=M",
        instrument
    );
    let resp: serde_json::Value = reqwest::Client::new()
        .get(&url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Accept-Datetime-Format", "RFC3339")
        .send().await.and_then(|r| r.error_for_status())
        .map_err(|e| format!("OANDA price request: {}", e.without_url()))?
        .json().await.map_err(|e| format!("OANDA price response: {}", e.without_url()))?;

    resp["candles"][0]["mid"]["c"].as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .ok_or_else(|| "OANDA price response did not contain a closing price".to_string())
}

// ─── Live candles for any timeframe (price chart) ────────────────────────────

#[tauri::command]
fn get_live_candles(pair: String, tf: String) -> Result<Vec<indicators::ChartCandle>, String> {
    let api_key = read_oanda_key()?;

    let instrument = to_oanda_instrument(&pair);

    let granularity = match tf.as_str() {
        "1W"  => "W",
        "1D"  => "D",
        "4H"  => "H4",
        "1H"  => "H1",
        "15M" => "M15",
        "5M"  => "M5",
        "1M"  => "M1",
        _     => return Err(format!("Unknown timeframe: {}", tf)),
    };

    oanda_client::fetch_raw_candles_tf(&api_key, &instrument, granularity, 1000)
        .map(indicators::chart_candles)
}

// ─── Live candles with computed indicators for any timeframe ─────────────────

#[tauri::command]
fn get_live_candles_computed(pair: String, tf: String) -> Result<Vec<CandleV3>, String> {
    let api_key = read_oanda_key()?;

    let instrument = to_oanda_instrument(&pair);
    let symbol = instrument.replace('_', "");

    let granularity = match tf.as_str() {
        "1W"  => "W",
        "1D"  => "D",
        "4H"  => "H4",
        "1H"  => "H1",
        "15M" => "M15",
        "5M"  => "M5",
        "1M"  => "M1",
        _     => return Err(format!("Unknown timeframe: {}", tf)),
    };

    let raw = oanda_client::fetch_raw_candles_tf(&api_key, &instrument, granularity, 1000)?;
    Ok(indicators::compute(raw, &symbol))
}

// ─── Synthesis: regime-weighted multi-timeframe scoring ──────────────────────

#[tauri::command]
fn get_synthesis(pair: String, tf: String) -> Result<scoring::Synthesis, String> {
    let api_key = read_oanda_key()?;

    let instrument = to_oanda_instrument(&pair);
    let symbol = instrument.replace('_', "");

    let primary_tf = match tf.as_str() {
        "1D" | "D"  => "D",
        "4H" | "H4" => "H4",
        "1H" | "H1" => "H1",
        other       => return Err(format!("Unsupported primary timeframe for synthesis: {}", other)),
    };

    let fetch = |gran: &str, n: u32| -> Result<Vec<CandleV3>, String> {
        let raw = oanda_client::fetch_raw_candles_tf(&api_key, &instrument, gran, n)?;
        Ok(indicators::compute(raw, &symbol))
    };

    // 250 bars give all indicator series ample warm-up (incl. EMA200, ADX 2x period seed).
    // The three granularities are independent OANDA requests — run them concurrently
    // instead of paying three sequential network round-trips.
    let (candles_d, candles_h4, candles_h1) = std::thread::scope(|scope| {
        let d  = scope.spawn(|| fetch("D",  250));
        let h4 = scope.spawn(|| fetch("H4", 250));
        let h1 = scope.spawn(|| fetch("H1", 250));
        (
            d.join().unwrap_or_else(|_| Err("D candle fetch thread panicked".to_string())),
            h4.join().unwrap_or_else(|_| Err("H4 candle fetch thread panicked".to_string())),
            h1.join().unwrap_or_else(|_| Err("H1 candle fetch thread panicked".to_string())),
        )
    });
    let candles_d = candles_d?;
    let candles_h4 = candles_h4?;
    let candles_h1 = candles_h1?;

    Ok(scoring::build_synthesis(
        primary_tf,
        &pair,
        &candles_d, &candles_h4, &candles_h1,
    ))
}

// ─── Headless positioning cron (runs without the GUI) ────────────────────────

/// Database path used by the headless cron, matching Tauri's app_data_dir for
/// identifier "com.geoff.trademirror": %APPDATA%\com.geoff.trademirror\ on
/// Windows, ~/Library/Application Support/com.geoff.trademirror/ on macOS,
/// ~/.local/share/com.geoff.trademirror/ elsewhere.
fn cron_db_path() -> String {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var("APPDATA").unwrap_or_default();
        format!("{}\\com.geoff.trademirror\\trademirror.db", base)
    }
    #[cfg(target_os = "macos")]
    {
        format!("{}/Library/Application Support/com.geoff.trademirror/trademirror.db", home_dir())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        format!("{}/.local/share/com.geoff.trademirror/trademirror.db", home_dir())
    }
}

/// One-shot backtest runner for the headless binary (src/bin/backtest.rs).
/// Reads daily EURUSD from the shared DB, runs the strategy-validation harness,
/// and prints the results. Read-only: never writes trades or places orders.
pub fn run_backtest_cli() {
    let db_path = cron_db_path();
    // Timeframe from CLI arg (e.g. `cargo run --bin backtest -- M5`); default M15.
    let tf = std::env::args().nth(1).unwrap_or_else(|| "M15".to_string());

    if tf != "D" {
        let rows = candle_store::read_candles(&db_path, "EURUSD", &tf, 5_000_000).unwrap_or_default();
        if rows.len() < 320 {
            println!("[backtest] only {} {} candles. Backfill first (e.g. `cargo run --bin backfill_m5`).", rows.len(), tf);
            return;
        }
        let cfg = backtest::BtConfig::m15();
        let reports = backtest::run_all(&rows, &cfg, &backtest::m15_suite(&rows));
        let label = format!("EURUSD {} (MTF confluence)", tf);
        println!("{}", backtest::format_reports(&reports, &cfg, rows.len(), &label));
        return;
    }

    let d = candle_store::read_candles(&db_path, "EURUSD", "D", 100_000).unwrap_or_default();
    let cfg = backtest::BtConfig::daily();
    if d.len() < cfg.warmup + 20 {
        println!("[backtest] only {} daily candles.", d.len());
        return;
    }
    let reports = backtest::run_all(&d, &cfg, &backtest::all_strategies());
    println!("{}", backtest::format_reports(&reports, &cfg, d.len(), "EURUSD Daily"));
}

/// Backfill ~`target_bars` of an intraday timeframe into candles_v3 by paging
/// backward through OANDA's `to` cursor, then computing indicators once over the
/// full continuous series. Intraday rows are keyed by full timestamp in `date`
/// so they don't collide on the day-only unique key used by daily candles.
fn backfill_tf(
    db_path: &str, api_key: &str,
    instrument: &str, store_symbol: &str, granularity: &str, target_bars: usize,
) -> Result<usize, String> {
    use std::collections::BTreeMap;
    const PAGE: u32 = 5000;
    const MAX_PAGES: usize = 60;

    let mut by_ts: BTreeMap<String, oanda_client::RawCandle> = BTreeMap::new();

    let batch = oanda_client::fetch_raw_candles_tf(api_key, instrument, granularity, PAGE)?;
    if batch.is_empty() { return Err("OANDA returned no candles".into()); }
    let mut oldest = batch.iter().map(|c| c.timestamp.clone()).min().unwrap_or_default();
    for c in batch { by_ts.insert(c.timestamp.clone(), c); }

    let mut pages = 1usize;
    while by_ts.len() < target_bars && pages < MAX_PAGES {
        let b = oanda_client::fetch_raw_candles_tf_to(api_key, instrument, granularity, PAGE, &oldest)?;
        if b.len() <= 1 { break; }
        let new_oldest = b.iter().map(|c| c.timestamp.clone()).min().unwrap_or_default();
        for c in b { by_ts.insert(c.timestamp.clone(), c); }
        pages += 1;
        if new_oldest == oldest { break; } // no progress → end of history
        oldest = new_oldest;
        println!("[backfill] page {} — {} bars so far, oldest {}", pages, by_ts.len(), oldest);
    }

    let raw: Vec<oanda_client::RawCandle> = by_ts.into_values().collect();
    println!("[backfill] fetched {} raw {} candles over {} page(s); computing indicators…",
        raw.len(), granularity, pages);

    let mut rows = indicators::compute(raw, store_symbol);
    for r in rows.iter_mut() { r.date = r.timestamp.clone(); } // unique key for intraday
    let n = rows.len();
    candle_store::upsert_candles(db_path, store_symbol, granularity, &rows)?;
    Ok(n)
}

/// Headless entry: backfill ~3 years of EURUSD M15 into the shared DB.
pub fn backfill_m15_cli() {
    let db_path = cron_db_path();
    let api_key = match read_oanda_key() {
        Ok(k) => k,
        Err(e) => { eprintln!("[backfill] {}", e); return; }
    };
    println!("[backfill] EURUSD M15 → {}", db_path);
    match backfill_tf(&db_path, &api_key, "EUR_USD", "EURUSD", "M15", 80_000) {
        Ok(n)  => println!("[backfill] done — stored {} M15 candles", n),
        Err(e) => eprintln!("[backfill] failed: {}", e),
    }
}

/// Headless entry: backfill ~3 years of EURUSD M5 into the shared DB.
pub fn backfill_m5_cli() {
    let db_path = cron_db_path();
    let api_key = match read_oanda_key() {
        Ok(k) => k,
        Err(e) => { eprintln!("[backfill] {}", e); return; }
    };
    println!("[backfill] EURUSD M5 → {}", db_path);
    match backfill_tf(&db_path, &api_key, "EUR_USD", "EURUSD", "M5", 240_000) {
        Ok(n)  => println!("[backfill] done — stored {} M5 candles", n),
        Err(e) => eprintln!("[backfill] failed: {}", e),
    }
}

// ─── App entry point ──────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let migrations = vec![
        Migration {
            version: 1,
            description: "initial_schema",
            sql: include_str!("../migrations/0001_initial.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "candles_v3",
            sql: include_str!("../migrations/0002_candles_v3.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "add_ema100",
            sql: include_str!("../migrations/0003_add_ema100.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "alerts",
            sql: include_str!("../migrations/0004_alerts.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "positioning",
            sql: include_str!("../migrations/0005_positioning.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "drop_positioning",
            sql: include_str!("../migrations/0006_drop_positioning.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "economic_events",
            sql: include_str!("../migrations/0007_economic_events.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            description: "treasury_auctions",
            sql: include_str!("../migrations/0008_treasury_auctions.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 9,
            description: "treasury_auctions_closing_time",
            sql: include_str!("../migrations/0009_treasury_auctions_closing_time.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 10,
            description: "purge_eurusd_daily_date_bug",
            sql: include_str!("../migrations/0010_purge_eurusd_daily_date_bug.sql"),
            kind: MigrationKind::Up,
        },
    ];

    tauri::Builder::default()
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .skip_initial_state("main")
                .with_state_flags(
                    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN,
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            SqlBuilder::default()
                .add_migrations("sqlite:trademirror.db", migrations)
                .build(),
        )
        .setup(|app| {
            // macOS reports a fullscreen Space as both maximized and fullscreen.
            // Restore just one presentation mode, after the main window exists.
            if let Some(window) = app.get_webview_window("main") {
                let path = app.path().app_config_dir()?.join(DEFAULT_FILENAME);
                let fullscreen = std::fs::read(path).ok()
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                    .and_then(|state| state["main"]["fullscreen"].as_bool())
                    .unwrap_or(true);
                let mut flags = StateFlags::SIZE | StateFlags::POSITION;
                if !fullscreen {
                    flags |= StateFlags::MAXIMIZED;
                }
                if let Err(err) = window.restore_state(flags) {
                    eprintln!("Could not restore window geometry: {err}");
                }
                if fullscreen {
                    let _ = window.set_fullscreen(true);
                }
            }
            let home = app.path().home_dir().ok();
            let profile = device_profile::load(home.as_deref());
            println!("[device] {} ({})", profile.device.as_str(), profile.source);
            app.manage(profile);

            let db_path = app.path().app_data_dir()?.join("trademirror.db");
            let path_str = db_path.to_str().unwrap_or("").to_string();

            // Background sync thread — syncs on startup then again every day at 22:10 UTC.
            let bg_path = path_str.clone();
            std::thread::spawn(move || {
                // Sync immediately on startup to catch any missed candles.
                let _ = background_sync(&bg_path, "EURUSD");
                // Then loop: wait until next 22:10 UTC, sync, repeat.
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(secs_until_daily_sync()));
                    let _ = background_sync(&bg_path, "EURUSD");
                }
            });

            // Price alert engine (TradeMirror_Alert_Test/price_alert.py) — used to
            // require someone to leave it running in its own terminal, and quietly
            // stopped watching the moment that terminal closed. Now the app owns
            // its lifecycle: start it here, restart it if it ever exits, kill it
            // on app shutdown (see the ExitRequested handler below).
            #[cfg(target_os = "macos")]
            notifications::setup();
            let engine_handle = app.state::<AlertEngineHandle>().0.clone();
            let engine_shutdown = app.state::<AlertEngineShutdown>().0.clone();
            #[cfg(all(target_os = "macos", not(debug_assertions)))]
            let engine_dir = app.path().resource_dir()?.join("alerts");
            #[cfg(any(not(target_os = "macos"), debug_assertions))]
            let engine_dir = alert_engine_dir();
            std::thread::spawn(move || run_alert_engine_supervisor(engine_dir, profile.device, engine_handle, engine_shutdown));

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")] chart_snapshot::capture_chart_snapshot,
            #[cfg(target_os = "macos")] notifications::open_notification_settings,
            #[cfg(target_os = "macos")] notifications::open_alert_sound_settings,
            alert_store::telegram_alerts_enabled, alert_store::set_telegram_alerts_enabled,
            notifications::mac_notification_access, alert_store::activate_level_alerts,
            alert_store::set_level_alerts_active, alert_store::save_alert_changes,
            device_profile::get_device_profile, list_images, read_credentials_file, write_text_file, save_trade_screenshot, save_chart_screenshot, get_candles_v3, sync_oanda_candles_v3, send_test_notification, send_telegram_message, get_forex_news, get_economic_calendar, get_stored_economic_events, sync_treasury_auctions, get_stored_treasury_auctions, backfill_treasury_auctions, get_live_price, get_live_candles, get_live_candles_computed, get_synthesis, tradelocker_connect, tradelocker_disconnect, tradelocker_status, tradelocker_list_accounts, tradelocker_get_account_state, tradelocker_get_positions, tradelocker_get_orders, tradelocker_get_orders_history, tradelocker_get_instruments, tradelocker_get_instrument_details, oanda_list_accounts, oanda_get_account_summary, oanda_get_open_positions, oanda_get_open_trades, oanda_get_trades_history, oanda_get_pending_orders])
        .manage(AlertEngineHandle(std::sync::Arc::new(std::sync::Mutex::new(None))))
        .manage(AlertEngineShutdown(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false))))
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                // Set the shutdown flag before killing the child so the
                // supervisor thread sees "shutting down," not "crashed," and
                // doesn't race the app's own teardown to spawn a replacement.
                if let Some(shutdown) = app_handle.try_state::<AlertEngineShutdown>() {
                    shutdown.0.store(true, std::sync::atomic::Ordering::SeqCst);
                }
                if let Some(state) = app_handle.try_state::<AlertEngineHandle>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}

#[cfg(test)]
mod treasury_feed_tests {
    use super::TreasuryAuction;
    use serde_json::json;

    #[test]
    fn renamed_fields_round_trip_through_the_existing_frontend_format() {
        let current = json!({
            "cusip": "fixture", "securityTerm": "10-Year",
            "competitiveAuctionCloseDate": "2026-01-08T00:00:00",
            "competitiveAuctionCloseTime": "01:00 PM", "issueDate": "2026-01-15T00:00:00",
            "indirectBiddersCompetitiveParAwarded": "120",
            "directBiddersCompetitiveParAwarded": "50",
            "primaryDealersCompetitiveParAwarded": "30", "grandTotalParAwarded": "220"
        });
        let record: TreasuryAuction = serde_json::from_value(current).unwrap();
        let old = serde_json::to_value(&record).unwrap();
        assert_eq!(old["auctionDate"], "2026-01-08T00:00:00");
        assert_eq!(old["closingTimeCompetitive"], "01:00 PM");
        assert_eq!(old["indirectBidderAccepted"], "120");
        assert_eq!(old["directBidderAccepted"], "50");
        assert_eq!(old["primaryDealerAccepted"], "30");
        assert_eq!(old["totalAccepted"], "220");
        let restored: TreasuryAuction = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), old);
    }
}
