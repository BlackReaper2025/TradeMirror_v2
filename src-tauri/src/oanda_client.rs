use serde::Deserialize;
use std::sync::OnceLock;

const BASE_URL: &str = "https://api-fxtrade.oanda.com/v3";

// Reused across every call instead of `reqwest::blocking::Client::new()` per
// fetch — a fresh client means a fresh connection pool and a fresh TLS
// handshake to OANDA every time. A pair switch fires 15-20+ of these calls
// concurrently (chart, zones, sessions, trendlines, pivots, strategy stacks),
// and switching pairs again before they finish piles more on top uncancelled
// — dozens of simultaneous cold TLS handshakes is enough to stall the whole
// screen. One shared client keeps connections alive and pooled instead.
fn client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(reqwest::blocking::Client::new)
}

// ─── Raw candle (OHLCV only) ──────────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct RawCandle {
    pub date:      String,   // "YYYY-MM-DD"
    pub timestamp: String,   // full ISO from OANDA
    pub open:      f64,
    pub high:      f64,
    pub low:       f64,
    pub close:     f64,
    pub volume:    f64,
}

// ─── OANDA response shapes ────────────────────────────────────────────────────

#[derive(Deserialize)]
struct OandaResponse {
    candles: Vec<OandaCandle>,
}

#[derive(Deserialize)]
struct OandaCandle {
    #[serde(default)]
    complete: bool,
    time:     String,
    volume:   u64,
    mid:      OandaMid,
}

#[derive(Deserialize)]
struct OandaMid {
    o: String,
    h: String,
    l: String,
    c: String,
}

// ─── Fetch ────────────────────────────────────────────────────────────────────

/// Daily-only convenience wrapper — identical to `fetch_raw_candles_tf(api_key,
/// instrument, "D", count)`, kept as a thin alias so existing daily-only call
/// sites don't need to spell out the granularity.
pub fn fetch_raw_candles(
    api_key:    &str,
    instrument: &str,       // e.g. "EUR_USD"
    count:      u32,
) -> Result<Vec<RawCandle>, String> {
    fetch_raw_candles_tf(api_key, instrument, "D", count)
}

pub fn fetch_raw_candles_tf(
    api_key:     &str,
    instrument:  &str,
    granularity: &str,
    count:       u32,
) -> Result<Vec<RawCandle>, String> {
    fetch_tf_inner(api_key, instrument, granularity, count, None)
}

/// Same as `fetch_raw_candles_tf` but returns `count` candles ending at `to_iso`
/// (RFC3339 UTC). Used for historical backfill (as-of synthesis) and resolving
/// expired snapshots whose intraday window is no longer in the latest candles.
pub fn fetch_raw_candles_tf_to(
    api_key:     &str,
    instrument:  &str,
    granularity: &str,
    count:       u32,
    to_iso:      &str,
) -> Result<Vec<RawCandle>, String> {
    fetch_tf_inner(api_key, instrument, granularity, count, Some(to_iso))
}

fn fetch_tf_inner(
    api_key:     &str,
    instrument:  &str,
    granularity: &str,
    count:       u32,
    to:          Option<&str>,
) -> Result<Vec<RawCandle>, String> {
    let parsed = request_candles(api_key, instrument, granularity, count, to)?;
    Ok(parsed.candles
        .into_iter()
        .map(|c| {
            let raw_date = c.time.get(..10).unwrap_or(&c.time);
            let date = if granularity == "D" {
                let utc_hour: u32 = c.time.get(11..13)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                if utc_hour >= 12 { advance_date(raw_date) } else { raw_date.to_string() }
            } else {
                raw_date.to_string()
            };
            RawCandle {
                date,
                timestamp: c.time,
                open:   parse_f64(&c.mid.o),
                high:   parse_f64(&c.mid.h),
                low:    parse_f64(&c.mid.l),
                close:  parse_f64(&c.mid.c),
                volume: c.volume as f64,
            }
        })
        .collect())
}

fn request_candles(
    api_key: &str,
    instrument: &str,
    granularity: &str,
    count: u32,
    to: Option<&str>,
) -> Result<OandaResponse, String> {
    let mut url = format!(
        "{}/instruments/{}/candles?granularity={}&count={}&price=M",
        BASE_URL, instrument, granularity, count,
    );
    if let Some(to_iso) = to {
        // Percent-encode the colons in the RFC3339 timestamp for the query string.
        url.push_str(&format!("&to={}", to_iso.replace(':', "%3A")));
    }

    let response = client()
        .get(&url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Accept-Datetime-Format", "RFC3339")
        .send()
        .map_err(|e| format!("OANDA request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        return Err(format!("OANDA error {}", status));
    }

    response.json()
        .map_err(|e| format!("OANDA parse error: {}", e))
}

pub fn last_completed_range(api_key: &str, instrument: &str, tf: &str) -> Result<(f64, f64), String> {
    completed_range(request_candles(api_key, instrument, tf, 3, None)?)
}

// The newest candle may itself be complete when the market is closed.
fn completed_range(response: OandaResponse) -> Result<(f64, f64), String> {
    let bar = response.candles.into_iter().rev().find(|c| c.complete)
        .ok_or("No completed candle")?;
    let high = parse_f64(&bar.mid.h);
    let low = parse_f64(&bar.mid.l);
    if !high.is_finite() || !low.is_finite() || low <= 0.0 || high < low {
        return Err("Invalid completed candle".into());
    }
    Ok((high, low))
}

#[cfg(test)]
mod completed_candle_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn require_confirmed_prices_and_use_most_recent_complete_candle() {
        let bar = |complete, high: &str| json!({"complete":complete,"time":"fixture","volume":1,
            "mid":{"o":"2","h":high,"l":"1","c":"2"}});
        let range = |candles| completed_range(serde_json::from_value(json!({"candles":candles})).unwrap());
        assert_eq!(range(vec![bar(true,"3"), bar(false,"9")]).unwrap(), (3.,1.));
        assert_eq!(range(vec![bar(true,"3"), bar(true,"4")]).unwrap(), (4.,1.));
        assert!(range(vec![bar(false,"3")]).is_err());
        for bad in ["0", "NaN", "bad", "0.5"] {
            assert!(range(vec![bar(true,"3"), bar(true,bad)]).is_err());
        }
    }
}

fn parse_f64(s: &str) -> f64 {
    s.parse().unwrap_or(0.0)
}

/// Advance a "YYYY-MM-DD" string by one calendar day.
fn advance_date(date: &str) -> String {
    let parts: Vec<&str> = date.splitn(3, '-').collect();
    if parts.len() != 3 { return date.to_string(); }
    let y: i32 = parts[0].parse().unwrap_or(0);
    let m: i32 = parts[1].parse().unwrap_or(0);
    let d: i32 = parts[2].parse().unwrap_or(0);
    let days_in_month = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) { 29 } else { 28 },
        _ => 30,
    };
    let (ny, nm, nd) = if d < days_in_month {
        (y, m, d + 1)
    } else if m < 12 {
        (y, m + 1, 1)
    } else {
        (y + 1, 1, 1)
    };
    format!("{:04}-{:02}-{:02}", ny, nm, nd)
}
