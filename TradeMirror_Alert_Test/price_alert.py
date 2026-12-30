import os
import sys
import json
import time
import threading
import math
from contextlib import contextmanager
from tempfile import NamedTemporaryFile
from pathlib import Path
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import requests
from dotenv import load_dotenv

TRADEMIRROR_DIR = Path.home() / ".trademirror"

# Under the Mac supervisor stdout is a private event pipe. Keep all ordinary
# output in the existing log, including user-defined names with newlines.
_notification_pipe = None
if sys.platform == "darwin" and os.getenv("TRADEMIRROR_NOTIFICATION_PIPE") == "1":
    _notification_pipe, sys.stdout = sys.stdout, sys.stderr


def mac_credential(name):
    # Use the same files as Tauri, independent of inherited shell settings.
    with (TRADEMIRROR_DIR / name).open(encoding="utf-8") as stream:
        value = stream.readline().strip()
    if not value:
        raise ValueError(f"Missing value in {name}")
    return value


if sys.platform == "darwin":
    OANDA_API_TOKEN = mac_credential("oanda-api-key.txt")
else:
    load_dotenv()
    OANDA_API_TOKEN = os.getenv("OANDA_API_TOKEN")
    TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
    TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID")

OANDA_BASE = "https://api-fxtrade.oanda.com/v3"
OANDA_REST_URL = f"{OANDA_BASE}/accounts"
OANDA_STREAM_URL = "https://stream-fxtrade.oanda.com/v3/accounts"

# Same tf strings the app uses (see AlertsPanel.tsx ALL_TFS) mapped to OANDA's
# candle granularity codes (see to_oanda granularity match in src-tauri/src/lib.rs).
GRANULARITY = {
    "1W": "W", "1D": "D", "4H": "H4", "1H": "H1",
    "15M": "M15", "5M": "M5", "1M": "M1",
}
# OANDA candle "time" marks the candle's OPEN, not its close — needed to
# compute when a reversal candle actually closed for S/D reversal alerts.
GRANULARITY_SECONDS = {
    "W": 604800, "D": 86400, "H4": 14400, "H1": 3600,
    "M15": 900, "M5": 300, "M1": 60,
}
RSI_MACD_POLL_SECONDS = 60

# Shared with the TradeMirror app (see src/pages/AnalyticsV3.tsx), which reads/
# writes the same files so both processes agree regardless of OS or cwd.
ALERTS_FILE = TRADEMIRROR_DIR / "alerts.json"
ALERT_LOG_FILE = TRADEMIRROR_DIR / "alert_log.json"
REVERSAL_SETTINGS_FILE = TRADEMIRROR_DIR / "reversal_settings.json"

headers = {
    "Authorization": f"Bearer {OANDA_API_TOKEN}"
}

# Serialize the three evaluator threads and coordinate writes with the app.
_io_lock = threading.RLock()


@contextmanager
def alert_transaction():
    with _io_lock, (TRADEMIRROR_DIR / "alerts.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield  # Closing the sidecar releases the OS lock.


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def _format_et(iso_utc):
    # Matches the app's canonical display convention (America/New_York — see
    # SESSION_LOCAL_ZONE in src/pages/AnalyticsV3.tsx).
    dt = datetime.fromisoformat(iso_utc).astimezone(ZoneInfo("America/New_York"))
    return dt.strftime("%b %d, %I:%M %p ET").replace(" 0", " ")


def telegram_alerts_enabled():
    # Match alert_store.rs. Read on each delivery so a running companion
    # picks up the switch without restarting or rewriting individual alerts.
    try:
        with (TRADEMIRROR_DIR / "telegram-alerts.json").open(encoding="utf-8") as stream:
            return json.load(stream) is True
    except FileNotFoundError:
        return True
    except (OSError, ValueError):
        print("Telegram delivery paused. Could not read the Telegram switch.")
        return False


def send_telegram(message):
    if not telegram_alerts_enabled():
        return
    if sys.platform == "darwin":
        # A disabled or unconfigured Telegram route must not stop Mac alerts.
        token = mac_credential("telegram-bot-token.txt")
        chat_id = mac_credential("telegram-chat-id.txt")
    else:
        token, chat_id = TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    data = {"chat_id": chat_id, "text": message}
    response = requests.post(url, data=data, timeout=15)
    response.raise_for_status()


def deliver_alerts(deliveries):
    # Submit the whole batch locally before any blocking network requests.
    if _notification_pipe is not None:
        for alert, message in deliveries:
            if not get_notification_setting(alert, "mac"):
                continue
            title, _, body = message.removeprefix("🚨 ").partition("\n")
            try:
                with _io_lock:
                    event = {"title": title, "body": body, "sound": alert.get("sound", "chime")}
                    print(json.dumps(event), file=_notification_pipe, flush=True)
            except OSError:
                print("Mac notification connection unavailable.")
    for alert, message in deliveries:
        if get_notification_setting(alert, "telegram"):
            try:
                send_telegram(message)
            except (requests.exceptions.RequestException, OSError, ValueError) as exc:
                # A failed route must not undo a hit or prevent other alerts.
                print(f"Telegram delivery failed: {type(exc).__name__}")


def get_account_id():
    response = requests.get(OANDA_REST_URL, headers=headers)
    response.raise_for_status()
    return response.json()["accounts"][0]["id"]


def load_json_file(path, fallback):
    with _io_lock:
        try:
            with open(path, "r", encoding="utf-8") as file:
                return json.load(file)
        except FileNotFoundError:
            return fallback


def save_json_file(path, data):
    with _io_lock:
        temp = NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False)
        try:
            with temp:
                json.dump(data, temp, indent=2)
            os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def load_alerts():
    return load_json_file(ALERTS_FILE, [])


def save_alerts(alerts):
    save_json_file(ALERTS_FILE, alerts)


def load_alert_log():
    return load_json_file(ALERT_LOG_FILE, [])


def save_alert_log(log_entries):
    save_json_file(ALERT_LOG_FILE, log_entries)


def load_reversal_settings():
    """Reads the Reversal indicator's pattern-group + tapped-zone settings
    written by AnalyticsV3.tsx (reversalSettingsJsonPath effect) — this is
    how the S/D reversal alert engine sees the user's actual chart
    configuration instead of guessing at a hardcoded default that can
    silently drift from what's really enabled. Falls back to the app's own
    factory defaults if the file is missing (fresh install) or unreadable."""
    data = load_json_file(REVERSAL_SETTINGS_FILE, None)
    if not isinstance(data, dict):
        return DEFAULT_REVERSAL_PATTERN_NAMES, True
    names = data.get("patternNames")
    pattern_names = set(names) if isinstance(names, list) and names else DEFAULT_REVERSAL_PATTERN_NAMES
    show_tapped_zone = bool(data.get("showTappedZone", True))
    return pattern_names, show_tapped_zone


def get_notification_setting(alert, key):
    notifications = alert.get("notifications", {})
    # The MacBook uses the system banner for local delivery. Older rows have
    # only in_app. Respect explicit Mac opt-outs without rewriting the store.
    if key == "mac" and key not in notifications and os.getenv("TRADEMIRROR_DEVICE") == "MACBOOK":
        return bool(notifications.get("in_app", False))
    return bool(notifications.get(key, False))


def is_active_untriggered(alert):
    return alert.get("active") is True and alert.get("status") == "watching"


def get_active_instruments(alerts):
    # Only price alerts need a live tick stream — rsi/rsi_macd_cross
    # alerts are evaluated separately against polled candles (see
    # run_rsi_macd_supervisor), so there's no need to subscribe to their
    # instrument here too.
    instruments = {
        alert.get("stream_instrument", alert["instrument"])
        for alert in alerts
        if is_active_untriggered(alert) and alert.get("direction") in ("above", "below", "crosses", "touches")
    }

    return ",".join(sorted(instruments))


# Per-alert arming state for "above"/"below" alerts. An alert can only
# trigger after we have observed the price on the non-trigger side at
# least once since the engine first saw the alert. This prevents an
# alert from firing immediately on creation when price is already past
# the level.
armed_state = {}

# Per-alert last-known side of the level for "crosses" alerts — which
# side of alert_price the price was on the previous time we checked.
crosses_last_side = {}


def _is_in_trigger_zone(price, alert):
    direction = alert["direction"]
    alert_price = alert["price"]

    if direction == "above":
        return price >= alert_price

    if direction == "below":
        return price <= alert_price

    return False


def _directional_hit(price, alert):
    alert_id = alert["id"]
    in_zone = _is_in_trigger_zone(price, alert)

    armed = armed_state.get(alert_id)

    if armed is None:
        # First time we see this alert. If price is already in the
        # trigger zone, do NOT fire — wait for price to leave and
        # come back. If price is on the safe side, arm immediately.
        armed_state[alert_id] = not in_zone
        return False

    if not armed:
        # Still waiting for price to reach the safe side first.
        if not in_zone:
            armed_state[alert_id] = True
        return False

    # Armed — fire on first entry into the trigger zone.
    return in_zone


def _crosses_hit(price, alert):
    # Fires the moment price crosses alert_price from either direction —
    # unlike above/below, there's no "safe side" to re-arm from, just a
    # side change since the last price we saw for this alert.
    alert_id = alert["id"]
    alert_price = alert["price"]
    side = "above" if price > alert_price else "below" if price < alert_price else None

    prev_side = crosses_last_side.get(alert_id)
    crosses_last_side[alert_id] = side

    if prev_side is None or side is None:
        # First observation (establish baseline) or an exact price match
        # (ambiguous which side it crossed from) — don't fire either way.
        return False

    return side != prev_side


LEVEL_KEYS = {
    "Yesterday High": ("D", "high"), "Yesterday Low": ("D", "low"),
    "Last Week High": ("W", "high"), "Last Week Low": ("W", "low"),
}


def is_level(alert):
    return alert.get("direction") == "touches" and alert.get("level_key") in LEVEL_KEYS


def level_reset_at(now):
    # Use the local calendar, not a fixed UTC offset or 24-hour interval.
    local = now.astimezone(ZoneInfo("America/New_York"))
    boundary = local.replace(hour=18, minute=0, second=0, microsecond=0)
    if local < boundary:
        boundary -= timedelta(days=1)
    return boundary.astimezone(timezone.utc)


def level_due(alert, boundary):
    stamp = alert.get("level_refreshed_at_utc") or alert.get("created_at_utc")
    try:
        return datetime.fromisoformat(stamp.replace("Z", "+00:00")) < boundary
    except (AttributeError, TypeError, ValueError):
        return True


def completed_level_range(instrument, timeframe):
    # Bypass the indicator cache at rollover. Match the activation command's
    # last completed midpoint candle, including when the market is closed.
    candles = fetch_candles(instrument, timeframe, 3, timeout=10)
    bar = next((c for c in reversed(candles) if c["complete"]), None)
    if not bar or not 0 < bar["low"] <= bar["high"] < math.inf:
        raise ValueError("Missing or invalid completed candle")
    return bar


def refresh_due_levels(now):
    boundary = level_reset_at(now)
    groups = {}
    for row in load_alerts():
        if is_level(row) and is_active_untriggered(row) and level_due(row, boundary):
            instrument = row.get("stream_instrument", row["instrument"])
            groups.setdefault(instrument, {})[row["id"]] = row["level_key"]

    for instrument, pending in groups.items():
        # Network access stays outside the lock. Commit a complete set per
        # instrument, checking for edits, pauses and deletions after the fetch.
        try:
            frames = {LEVEL_KEYS[key][0] for key in pending.values()}
            bars = {tf: completed_level_range(instrument, tf) for tf in sorted(frames)}
        except (requests.RequestException, KeyError, TypeError, ValueError) as exc:
            print(f"Level refresh pending for {instrument}: {type(exc).__name__}")
            bars = None
        with alert_transaction():
            rows = load_alerts()
            changed = False
            for row in rows:
                if not (is_level(row) and pending.get(row["id"]) == row["level_key"]
                        and is_active_untriggered(row) and level_due(row, boundary)
                        and row.get("stream_instrument", row["instrument"]) == instrument):
                    continue
                if bars is None:
                    if not row.get("level_refresh_pending"):
                        row["level_refresh_pending"] = True
                        changed = True
                    continue
                tf, key = LEVEL_KEYS[row["level_key"]]
                price = bars[tf][key]
                # Keep a held touch latched when a weekly price is unchanged.
                if row["price"] != price:
                    row.pop("level_side", None)
                row.update(price=price, level_refreshed_at_utc=now.isoformat(), level_touch_count=0)
                row.pop("level_refresh_pending", None)
                changed = True
            if changed:
                save_alerts(rows)


def run_level_supervisor():
    # Run immediately on startup and catch up after sleep or a failed request.
    while True:
        try:
            refresh_due_levels(datetime.now(timezone.utc))
        except Exception as exc:
            print(f"Level refresh error: {type(exc).__name__}")
        now = datetime.now(timezone.utc)
        local = now.astimezone(ZoneInfo("America/New_York"))
        next_reset = local.replace(hour=18, minute=0, second=0, microsecond=0)
        if local >= next_reset:
            next_reset += timedelta(days=1)
        time.sleep(min(10, (next_reset.astimezone(timezone.utc) - now).total_seconds()))


def touch_side(price, target):
    # Midpoints can be one floating-point step away from an exact match.
    if math.isclose(price, target, rel_tol=1e-14, abs_tol=1e-12):
        return 0
    return 1 if price > target else -1


def touch_approach(previous):
    # On a gap through the level the new quote is on the opposite side.
    # An initial quote exactly at the target has no observed approach.
    return {1: "From above", -1: "From below"}.get(previous, "Direction unknown")


def level_touch(price, alert):
    # A zero side represents continuous contact. Persist the side so neither
    # repeated quotes nor an engine restart can count the same contact twice.
    side = touch_side(price, alert["price"])
    previous = alert.get("level_side")
    alert["level_side"] = side
    return (side == 0 and previous != 0) or (side != 0 and previous == -side)


def ordinal(n):
    suffix = "th" if 11 <= n % 100 <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def alert_hit(price, alert):
    direction = alert["direction"]

    if direction == "touches":
        # One-shot custom touches keep a separate baseline for each target.
        key = (alert["id"], alert["price"])
        side = touch_side(price, alert["price"])
        previous = crosses_last_side.get(key)
        if side:
            crosses_last_side[key] = side
        if side and previous != -side:
            return False
        alert["touch_approach"] = touch_approach(previous)
        return True

    if direction == "crosses":
        return _crosses_hit(price, alert)

    return _directional_hit(price, alert)


def log_triggered_alert(alert, instrument, hit_price, extra=None):
    log_entries = load_alert_log()

    log_entries.append({
        "event_id": f'{alert["id"]}_{datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")}',
        "alert_id": alert["id"],
        "triggered_at_utc": utc_now(),
        "name": alert["name"],
        "instrument": instrument,
        "direction": alert["direction"],
        "alert_price": alert["price"],
        "hit_price": round(hit_price, 5),
        "notifications": alert.get("notifications", {}),
        **(extra or {}),
    })

    save_alert_log(log_entries)


def print_watched_alerts(alerts):
    active_alerts = [alert for alert in alerts if is_active_untriggered(alert)]

    print("TradeMirror Price Alerts Engine started")
    print("Watching alerts:")

    for alert in active_alerts:
        print(
            f'- {alert["name"]} | {alert["instrument"]} | '
            f'{alert["direction"]} {alert["price"]} | '
            f'telegram={get_notification_setting(alert, "telegram")} | '
            f'in_app={get_notification_setting(alert, "in_app")}'
        )


def handle_price_update(instrument, price):
    print(f"{instrument}: {price:.5f}")

    # Whole read-decide-write cycle is one atomic unit — otherwise the RSI/MACD
    # thread could load its own copy of alerts.json between our load and our
    # save below and overwrite this trigger when it writes back.
    deliveries = []
    with alert_transaction():
        alerts = load_alerts()
        now = datetime.now(timezone.utc)
        changed = False
        for alert in alerts:
            if not is_active_untriggered(alert):
                continue

            if alert.get("stream_instrument", alert["instrument"]) != instrument:
                continue

            level = is_level(alert)
            if level:
                # Never report a stale price while the new ranges are loading.
                if level_due(alert, level_reset_at(now)):
                    continue
                previous = alert.get("level_side")
                hit = level_touch(price, alert)
                changed |= previous != alert["level_side"]
                if not hit:
                    continue
            elif not alert_hit(price, alert):
                continue

            extra = None
            if level:
                count = alert.get("level_touch_count", 0) + 1
                alert["level_touch_count"] = count
                # Unlike the session count, the sequence never resets. The UI
                # can recover every hit between polls, even across a reset.
                alert["level_sequence"] = alert.get("level_sequence", 0) + 1
                pair = alert["instrument"].replace("_", "/")
                title = f'{pair} · {alert["level_key"]} · {ordinal(count)} touch'
                approach = touch_approach(previous)
                body = f'{approach} · Level {alert["price"]} · Price {round(price, 8)}'
                message = f"🚨 {title}\n{body}"
                extra = {"level_key": alert["level_key"], "touch_number": count, "touch_approach": approach,
                         "level_sequence": alert["level_sequence"], "title": title, "body": body}
            else:
                alert["status"] = "triggered"
                prefix = ""
                if alert["direction"] == "touches":
                    extra = {"touch_approach": alert["touch_approach"]}
                    prefix = f'{alert["touch_approach"]} · '
                message = (
                    f'🚨 {alert["name"]}\n'
                    f'{prefix}{alert["instrument"]} hit {price:.5f}\n'
                    f'Alert level: {alert["price"]}'
                )
            alert["triggered_at_utc"] = utc_now()
            alert["last_hit_price"] = round(price, 5)
            log_triggered_alert(alert, alert["instrument"], price, extra)
            deliveries.append((alert, message))
            changed = True
            print(f'Alert triggered and logged: {alert["name"]}')

        if changed:
            save_alerts(alerts)
    deliver_alerts(deliveries)


def stream_prices(account_id, instruments):
    """Stream prices for the given instruments string.

    Returns when the active instrument set in alerts.json changes
    (so the caller can reconnect with the new subscription) or when
    no active alerts remain.
    """
    url = f"{OANDA_STREAM_URL}/{account_id}/pricing/stream"
    params = {"instruments": instruments}

    print(f"\nStreaming prices for: {instruments}")

    with requests.get(url, headers=headers, params=params, stream=True) as response:
        response.raise_for_status()

        for line in response.iter_lines():
            if not line:
                continue

            data = json.loads(line.decode("utf-8"))

            msg_type = data.get("type")

            # On every heartbeat, re-check alerts.json so newly-added
            # instruments get picked up without a manual restart.
            if msg_type == "HEARTBEAT":
                current = get_active_instruments(load_alerts())
                if current != instruments:
                    print(f"Instrument set changed: {instruments} -> {current}. Reconnecting...")
                    return current
                continue

            if msg_type != "PRICE":
                continue

            instrument = data["instrument"]
            bid = float(data["bids"][0]["price"])
            ask = float(data["asks"][0]["price"])
            mid = (bid + ask) / 2

            handle_price_update(instrument, mid)

    return get_active_instruments(load_alerts())


def run_stream_supervisor(account_id):
    """Keep the price stream alive and resubscribe when the
    active-alert instrument set changes."""
    alerts = load_alerts()
    print_watched_alerts(alerts)

    while True:
        instruments = get_active_instruments(load_alerts())

        if not instruments:
            print("No active watching alerts found. Waiting for new alerts...")
            time.sleep(5)
            continue

        try:
            stream_prices(account_id, instruments)
        except requests.exceptions.RequestException as exc:
            print(f"Stream error: {type(exc).__name__}. Reconnecting in 3s...")
            time.sleep(3)


# ─── RSI / RSI×MACD Cross alerts ───────────────────────────────────────────
#
# These can't ride the tick stream above — RSI/MACD are computed over closed
# candles, not raw ticks — so they get their own poll loop against OANDA's
# REST candles endpoint. The math here (Wilder RSI, EMA-seeded MACD) mirrors
# src-tauri/src/indicators.rs's rsi_series/ema_series/macd_series and the
# trigger conditions mirror the evaluate() effect in src/pages/AnalyticsV3.tsx,
# so a "watching" alert behaves identically whether the app is open or not.

def compute_ema_series(closes, period):
    n = len(closes)
    if n == 0 or period == 0:
        return [0.0] * n
    k = 2.0 / (period + 1)
    result = [0.0] * n
    seed_end = min(period, n)
    seed = sum(closes[:seed_end]) / seed_end
    result[seed_end - 1] = seed
    for i in range(seed_end, n):
        result[i] = closes[i] * k + result[i - 1] * (1 - k)
    for i in range(seed_end - 1):
        result[i] = result[seed_end - 1]
    return result


def compute_rsi_series(closes, period=14):
    n = len(closes)
    if n < 2 or period == 0:
        return [50.0] * n
    result = [50.0] * n
    seed_len = min(period, n - 1)
    avg_gain = 0.0
    avg_loss = 0.0
    for i in range(1, seed_len + 1):
        diff = closes[i] - closes[i - 1]
        if diff > 0:
            avg_gain += diff
        else:
            avg_loss += abs(diff)
    avg_gain /= seed_len
    avg_loss /= seed_len
    seed_rsi = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
    result[seed_len] = seed_rsi
    for i in range(seed_len + 1, n):
        diff = closes[i] - closes[i - 1]
        gain = diff if diff > 0 else 0.0
        loss = -diff if diff < 0 else 0.0
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        result[i] = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
    for i in range(seed_len):
        result[i] = seed_rsi
    return result


def compute_macd_histogram(closes, fast=12, slow=26, signal=9):
    ema_fast = compute_ema_series(closes, fast)
    ema_slow = compute_ema_series(closes, slow)
    macd_line = [f - s for f, s in zip(ema_fast, ema_slow)]
    signal_line = compute_ema_series(macd_line, signal)
    return [m - s for m, s in zip(macd_line, signal_line)]


def alert_created_epoch(alert):
    """Parses an alert's created_at_utc (JS Date.toISOString(), e.g.
    '2026-08-30T15:04:05.123Z') into UTC epoch seconds, or None if missing/
    unparseable. Used to gate every candle-poll-based alert kind (RSI, RSI×
    MACD, S/D reversal) against firing on a candle that closed BEFORE the
    alert existed — without this, a freshly created alert immediately fires
    on whatever the current latest candle happens to already satisfy (e.g.
    a cross or reversal from days ago, still "latest" because the market's
    been closed since), which looks exactly like a retroactive/stale
    trigger to the user. This is the same problem above/below/crosses
    alerts already solve with their armed_state arming logic — this is that
    same guarantee for candle-close-based alert kinds."""
    t = alert.get("created_at_utc")
    if not t:
        return None
    if t.endswith("Z"):
        t = t[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(t).timestamp()
    except ValueError:
        return None


RSI_CONDITION_LABEL = {
    "cross_above_70": "RSI crossed above 70",
    "cross_below_30": "RSI crossed below 30",
    "hit_50": "RSI hit 50",
}


def evaluate_rsi_and_macd_alerts():
    # Snapshot read — deliberately outside the lock below. Building the
    # candidate list and fetching candles from OANDA can take a few seconds
    # across several instrument/timeframe pairs, and holding _io_lock for all
    # of that would stall the tick-stream thread's price alerts for just as
    # long. Configs (timeframes/condition/directionBias) don't change fast
    # enough for a snapshot to matter here.
    snapshot = load_alerts()
    rsi_alerts = [a for a in snapshot if is_active_untriggered(a) and a.get("direction") == "rsi" and a.get("rsiConfig")]
    macd_alerts = [a for a in snapshot if is_active_untriggered(a) and a.get("direction") == "rsi_macd_cross" and a.get("rsiMacdConfig")]
    if not rsi_alerts and not macd_alerts:
        return

    needed = set()
    for a in rsi_alerts:
        for tf in a["rsiConfig"]["timeframes"]:
            needed.add((a["instrument"], tf))
    for a in macd_alerts:
        for tf in a["rsiMacdConfig"]["timeframes"]:
            needed.add((a["instrument"], tf))

    candles_by_key = {}
    for instrument, tf in needed:
        granularity = GRANULARITY.get(tf)
        if not granularity:
            continue
        try:
            # Shared with the S/D reversal loop below — an RSI/MACD alert and
            # an S/D reversal alert on the same (instrument, timeframe) reuse
            # one fetch instead of each hitting OANDA separately. Includes
            # the still-forming last candle deliberately (same as the old
            # fetch_closes), since RSI/MACD alerts are meant to react live.
            candles = fetch_candles_cached(instrument, granularity, 200)
            if len(candles) >= 40:
                candles_by_key[(instrument, tf)] = candles
        except requests.exceptions.RequestException as exc:
            print(f"Candle fetch failed for {instrument} {tf}: {type(exc).__name__}")

    # id -> (tf, hit_price, message) for every alert whose condition fired
    # against the snapshot. Nothing is written yet.
    fires_for = {}

    for alert in rsi_alerts:
        config = alert["rsiConfig"]
        created_epoch = alert_created_epoch(alert)
        for tf in config["timeframes"]:
            candles = candles_by_key.get((alert["instrument"], tf))
            if not candles:
                continue
            # The RSI cross detected below (prev bar -> last bar) happened AT
            # the last bar's close time — if that's before this alert existed,
            # it's a stale, already-happened cross, not a fresh signal, and
            # must not fire (see alert_created_epoch's docstring).
            if created_epoch is not None and _candle_time_epoch(candles[-1]) <= created_epoch:
                continue
            closes = [c["close"] for c in candles]
            rsi = compute_rsi_series(closes, 14)
            prev_rsi, curr_rsi = rsi[-2], rsi[-1]
            condition = config["condition"]

            if condition == "cross_above_70":
                fires = prev_rsi <= 70 and curr_rsi > 70
            elif condition == "cross_below_30":
                fires = prev_rsi >= 30 and curr_rsi < 30
            elif condition == "hit_50":
                fires = (prev_rsi < 50 and curr_rsi >= 50) or (prev_rsi > 50 and curr_rsi <= 50)
            else:
                fires = False

            if fires:
                message = (
                    f'🚨 {alert["name"]}\n'
                    f'{alert["instrument"].replace("_", "/")} · {RSI_CONDITION_LABEL[condition]}\n'
                    f'Timeframe: {tf}'
                )
                fires_for[alert["id"]] = (tf, closes[-1], message)
                break

    for alert in macd_alerts:
        config = alert["rsiMacdConfig"]
        created_epoch = alert_created_epoch(alert)
        for tf in config["timeframes"]:
            candles = candles_by_key.get((alert["instrument"], tf))
            if not candles:
                continue
            if created_epoch is not None and _candle_time_epoch(candles[-1]) <= created_epoch:
                continue
            closes = [c["close"] for c in candles]
            rsi = compute_rsi_series(closes, 14)
            hist = compute_macd_histogram(closes, 12, 26, 9)
            prev_hist, curr_hist = hist[-2], hist[-1]
            curr_rsi = rsi[-1]

            is_bullish = prev_hist <= 0 and curr_hist > 0 and curr_rsi < 30
            is_bearish = prev_hist >= 0 and curr_hist < 0 and curr_rsi > 70

            bias = config["directionBias"]
            fires = (
                (bias == "bullish" and is_bullish) or
                (bias == "bearish" and is_bearish) or
                (bias == "both" and (is_bullish or is_bearish))
            )

            if fires:
                dir_label = "Bullish" if is_bullish else "Bearish"
                message = (
                    f'🚨 {alert["name"]}\n'
                    f'{alert["instrument"].replace("_", "/")} · {dir_label} MACD×RSI cross\n'
                    f'Timeframe: {tf}'
                )
                fires_for[alert["id"]] = (tf, closes[-1], message)
                break

    if not fires_for:
        return

    # Commit phase — fresh read, re-validated, single atomic write. A fresh
    # read matters here: the alert could have been edited or already handled
    # by the tick-stream thread since the snapshot above.
    deliveries = []
    with alert_transaction():
        alerts = load_alerts()
        for alert in alerts:
            hit = fires_for.get(alert["id"])
            if hit is None or not is_active_untriggered(alert):
                continue
            tf, hit_price, message = hit
            alert["status"] = "triggered"
            alert["triggered_at_utc"] = utc_now()
            alert["last_hit_price"] = round(hit_price, 5)
            log_triggered_alert(alert, alert["instrument"], hit_price)
            print(f'Alert triggered and logged: {alert["name"]}')
            deliveries.append((alert, message))
        if deliveries:
            save_alerts(alerts)
    deliver_alerts(deliveries)


def run_rsi_macd_supervisor():
    print("RSI / RSI×MACD alert evaluator started (polling every 60s)")
    while True:
        try:
            evaluate_rsi_and_macd_alerts()
        except Exception as exc:  # keep the loop alive across any single bad cycle
            print(f"RSI/MACD evaluation error: {type(exc).__name__}")
        time.sleep(RSI_MACD_POLL_SECONDS)


# ─── Supply/Demand Reversal alerts ─────────────────────────────────────────
#
# Fires when a reversal candle closes on/inside a supply or demand zone, at
# one of three fixed timeframe pairings. Neither zone detection nor
# reversal-candle detection can ride the tick stream or the RSI/MACD poll
# above, so this gets its own poll loop, same shape as
# run_rsi_macd_supervisor. The zone math below is a line-for-line port of
# src/lib/supplyDemand.ts's computeSupplyDemandZones, and the pattern math is
# a port of detectCandlePatterns in src/pages/AnalyticsV3.tsx — keep both in
# sync with this file if the TS side ever changes, the same way the RSI/MACD
# math above mirrors src-tauri/src/indicators.rs.

SD_REVERSAL_POLL_SECONDS = 60

# tier -> (reversal candle granularity, zone granularity). Mirrors
# SD_REVERSAL_TIERS in src/components/panels/AlertsPanel.tsx.
SD_REVERSAL_TIERS = {
    1: ("1H", "1D"),
    2: ("15M", "4H"),
    3: ("5M", "1H"),
}

# Same default set the chart uses out of the box (DEFAULT_REVERSAL_GROUPS in
# AnalyticsV3.tsx, expanded via REVERSAL_PATTERN_GROUPS) — fixed here rather
# than reading the user's on-chart preference, since that preference lives in
# the browser/webview and isn't visible to this process, and the user wants
# this alert to work the same regardless of what's toggled on the chart.
DEFAULT_REVERSAL_PATTERN_NAMES = {
    "Bullish Engulfing", "Bearish Engulfing",
    "Bullish Engulfing Variant", "Bearish Engulfing Variant",
    "Hammer", "Hanging Man",
    "Dragonfly Doji",
    "Inverted Hammer", "Shooting Star",
}


def fetch_candles(instrument, granularity, count=200, *, timeout=None):
    """Full OHLC + completeness + timestamp per candle, chronological
    (oldest -> newest, same order OANDA returns them in) — keeps everything
    compute_supply_demand_zones and detect_candle_patterns need, unlike a
    closes-only fetch."""
    url = f"{OANDA_BASE}/instruments/{instrument}/candles"
    params = {"granularity": granularity, "count": count, "price": "M"}
    response = requests.get(url, headers=headers, params=params, timeout=timeout)
    response.raise_for_status()
    out = []
    for c in response.json()["candles"]:
        mid = c["mid"]
        out.append({
            "time": c["time"],
            "complete": bool(c["complete"]),
            "open": float(mid["o"]),
            "high": float(mid["h"]),
            "low": float(mid["l"]),
            "close": float(mid["c"]),
        })
    return out


# Shared cache across the RSI/MACD and S/D reversal poll loops, keyed by
# (instrument, granularity). Without this, an RSI alert and an S/D reversal
# alert referencing the same (instrument, timeframe) pair each independently
# fetch it every ~60s cycle, and a slow-moving timeframe (e.g. the "1D" zone
# candles behind a tier-1 S/D reversal alert) gets refetched and its zones
# recomputed every single cycle even though a daily bar only closes once a
# day. TTLs are chosen relative to how often a candle of that granularity can
# actually produce new information, not the poll cadence.
CANDLE_CACHE_TTL_SECONDS = {
    "D":   900,   # 15 min — a daily bar only closes once a day
    "H4":  300,   # 5 min
    "H1":  120,   # 2 min
    "M15": 45,
    "M5":  20,
    "M1":  10,
}
DEFAULT_CANDLE_CACHE_TTL_SECONDS = 30

_candle_cache = {}
_candle_cache_lock = threading.Lock()


def fetch_candles_cached(instrument, granularity, count):
    """TTL-cached wrapper around fetch_candles, shared by every poll loop.
    A cached entry serves a request as long as it was fetched within this
    granularity's TTL and holds at least as many candles as asked for
    (returning the most recent `count` of them); otherwise it fetches fresh
    and replaces the cache entry."""
    key = (instrument, granularity)
    ttl = CANDLE_CACHE_TTL_SECONDS.get(granularity, DEFAULT_CANDLE_CACHE_TTL_SECONDS)
    now = time.monotonic()
    with _candle_cache_lock:
        cached = _candle_cache.get(key)
        if cached and cached["count"] >= count and (now - cached["fetched_monotonic"]) < ttl:
            return cached["candles"][-count:]
    candles = fetch_candles(instrument, granularity, count)
    with _candle_cache_lock:
        _candle_cache[key] = {"fetched_monotonic": now, "count": count, "candles": candles}
    return candles


def _candle_time_epoch(candle):
    # OANDA candle "time" is RFC3339 UTC, e.g. "2026-08-29T12:00:00.000000000Z".
    # Python's fromisoformat doesn't accept nanosecond precision or a bare
    # "Z" suffix, so trim to microseconds and normalize the offset first.
    t = candle["time"]
    if t.endswith("Z"):
        t = t[:-1] + "+00:00"
    if "." in t:
        head, rest = t.split(".", 1)
        frac, offset = rest[:-6], rest[-6:]
        t = f"{head}.{frac[:6].ljust(6, '0')}{offset}"
    return datetime.fromisoformat(t).timestamp()


# ── Supply/demand zone detection — port of src/lib/supplyDemand.ts ─────────

def _sd_is_bullish(c): return c["close"] > c["open"]
def _sd_is_bearish(c): return c["close"] < c["open"]
def _sd_body(c): return abs(c["close"] - c["open"])
def _sd_range(c): return c["high"] - c["low"]
def _sd_body_pct(c):
    r = _sd_range(c)
    return 0.0 if r == 0 else _sd_body(c) / r
def _sd_is_indecision(c): return _sd_body_pct(c) < 0.35


def _sd_median_body(candles, end_idx_exclusive, lookback=20):
    start = max(0, end_idx_exclusive - lookback)
    bodies = sorted(_sd_body(c) for c in candles[start:end_idx_exclusive])
    if not bodies:
        return 0.0
    mid = len(bodies) // 2
    if len(bodies) % 2:
        return bodies[mid]
    return (bodies[mid - 1] + bodies[mid]) / 2


def _sd_find_pivots(candles, lookback=2):
    n = len(candles)
    pivot_highs, pivot_lows = [], []
    for i in range(lookback, n - lookback):
        is_high, is_low = True, True
        for k in range(i - lookback, i + lookback + 1):
            if k == i:
                continue
            if candles[k]["high"] >= candles[i]["high"]:
                is_high = False
            if candles[k]["low"] <= candles[i]["low"]:
                is_low = False
        if is_high:
            pivot_highs.append(i)
        if is_low:
            pivot_lows.append(i)
    return pivot_highs, pivot_lows


def compute_supply_demand_zones(candles):
    """Chronological (oldest -> newest) candles in, zone dicts out. Direct
    port of computeSupplyDemandZones in src/lib/supplyDemand.ts — keep the
    two in sync."""
    n = len(candles)
    if n < 10:
        return []

    pivot_highs, pivot_lows = _sd_find_pivots(candles, 2)

    def nearest_prior_pivot_high(idx):
        best = None
        for p in pivot_highs:
            if p < idx:
                best = p
        return best

    def nearest_prior_pivot_low(idx):
        best = None
        for p in pivot_lows:
            if p < idx:
                best = p
        return best

    raw = []

    for i in range(1, n - 1):
        A, C = candles[i - 1], candles[i + 1]

        # Bullish FVG -> demand candidate
        if A["high"] < C["low"]:
            origin_idx = i - 1
            while origin_idx > 0 and _sd_is_bullish(candles[origin_idx]) and not _sd_is_indecision(candles[origin_idx]):
                origin_idx -= 1
            origin = candles[origin_idx]
            nxt = candles[origin_idx + 1]
            zone_low, zone_high = min(origin["low"], nxt["low"]), origin["high"]
            dep_end = i + 1
            dep_candles = candles[origin_idx + 1:dep_end + 1]
            med_body = _sd_median_body(candles, origin_idx, 20)
            max_dep_body = max(_sd_body(c) for c in dep_candles)
            displacement_ok = med_body > 0 and max_dep_body >= 1.5 * med_body
            pivot_idx = nearest_prior_pivot_high(origin_idx)
            pivot_high = candles[pivot_idx]["high"] if pivot_idx is not None else None
            max_dep_close = max(c["close"] for c in dep_candles)
            structure_break = pivot_high is not None and max_dep_close > pivot_high

            tap_index = None
            for t in range(dep_end + 1, n):
                if candles[t]["low"] <= zone_high and candles[t]["high"] >= zone_low:
                    tap_index = t
                    break

            if displacement_ok and structure_break:
                raw.append({
                    "type": "demand", "origin_index": origin_idx,
                    "origin_time_epoch": _candle_time_epoch(origin),
                    "zone_low": zone_low, "zone_high": zone_high,
                    "tap_index": tap_index, "fresh": tap_index is None,
                })

        # Bearish FVG -> supply candidate
        if A["low"] > C["high"]:
            origin_idx = i - 1
            while origin_idx > 0 and _sd_is_bearish(candles[origin_idx]) and not _sd_is_indecision(candles[origin_idx]):
                origin_idx -= 1
            origin = candles[origin_idx]
            nxt = candles[origin_idx + 1]
            zone_low, zone_high = origin["low"], max(origin["high"], nxt["high"])
            dep_end = i + 1
            dep_candles = candles[origin_idx + 1:dep_end + 1]
            med_body = _sd_median_body(candles, origin_idx, 20)
            max_dep_body = max(_sd_body(c) for c in dep_candles)
            displacement_ok = med_body > 0 and max_dep_body >= 1.5 * med_body
            pivot_idx = nearest_prior_pivot_low(origin_idx)
            pivot_low = candles[pivot_idx]["low"] if pivot_idx is not None else None
            min_dep_close = min(c["close"] for c in dep_candles)
            structure_break = pivot_low is not None and min_dep_close < pivot_low

            tap_index = None
            for t in range(dep_end + 1, n):
                if candles[t]["low"] <= zone_high and candles[t]["high"] >= zone_low:
                    tap_index = t
                    break

            if displacement_ok and structure_break:
                raw.append({
                    "type": "supply", "origin_index": origin_idx,
                    "origin_time_epoch": _candle_time_epoch(origin),
                    "zone_low": zone_low, "zone_high": zone_high,
                    "tap_index": tap_index, "fresh": tap_index is None,
                })

    seen = {}
    for z in raw:
        key = (z["type"], z["origin_index"])
        if key not in seen:
            seen[key] = z
    return sorted(seen.values(), key=lambda z: z["origin_index"])


def candle_touches_zone(low, high, time_epoch, zone):
    """Port of candleTouchesZone in AnalyticsV3.tsx: the candle's high/low
    range overlaps the zone's price band, and the zone must have already
    originated by that candle's time."""
    return time_epoch >= zone["origin_time_epoch"] and low <= zone["zone_high"] and high >= zone["zone_low"]


def select_active_zones(zones, zone_type, zone_candles, current_price=None, show_tapped_zone=True):
    """Port of the zone-relevance logic in AnalyticsV3.tsx's zoneBoxesRef
    effect: a zone only counts as "in play" while it's still fresh (never
    tapped) AND among the 4 closest-to-price fresh zones of this type, or —
    for at most one zone — the single most-recently-tapped zone of this
    type, and only until a fully closed candle breaks all the way through
    it. Without this, compute_supply_demand_zones' raw output (every zone
    ever detected, tapped or not, regardless of how far from current price)
    lets a reversal candle match against an ancient, long-invalidated or
    long-irrelevant zone just because price happens to overlap its old
    price band again — a false alert the chart itself would never show,
    since it only ever renders the nearest fresh zones plus that one live
    tapped zone. show_tapped_zone mirrors the chart's own toggle of the
    same name (see load_reversal_settings) — off means tapped zones never
    count here either, matching what's actually drawn."""
    same_type = [z for z in zones if z["type"] == zone_type]
    fresh = [z for z in same_type if z["fresh"]]
    if current_price is not None:
        fresh = sorted(fresh, key=lambda z: abs((z["zone_low"] + z["zone_high"]) / 2 - current_price))[:4]
    tapped = [z for z in same_type if not z["fresh"] and z["tap_index"] is not None] if show_tapped_zone else []
    active = list(fresh)
    if tapped and zone_candles:
        most_recent = max(tapped, key=lambda z: z["tap_index"])
        last_closed_close = zone_candles[-1]["close"]
        broken_through = (
            last_closed_close < most_recent["zone_low"] if zone_type == "demand"
            else last_closed_close > most_recent["zone_high"]
        )
        if not broken_through:
            active.append(most_recent)
    return active


# ── Reversal candle detection — port of detectCandlePatterns in AnalyticsV3.tsx ──

def _rc_btop(r): return max(r["open"], r["close"])
def _rc_bbot(r): return min(r["open"], r["close"])
def _rc_bmid(r): return (r["open"] + r["close"]) / 2
def _rc_bull(r): return r["close"] >= r["open"]
def _rc_bear(r): return r["close"] < r["open"]


def _rc_is_doji_body(r):
    b = abs(r["close"] - r["open"])
    rng = r["high"] - r["low"]
    return rng > 0 and b / rng < 0.10


def _rc_is_small_body(r):
    b = abs(r["close"] - r["open"])
    rng = r["high"] - r["low"]
    return rng > 0 and b / rng < 0.30


def _rc_prior_trend_down(cs, end_idx, lookback):
    start_idx = end_idx - lookback
    if start_idx < 0 or end_idx < 0 or end_idx >= len(cs):
        return False
    return cs[end_idx]["close"] < cs[start_idx]["close"]


def _rc_prior_trend_up(cs, end_idx, lookback):
    start_idx = end_idx - lookback
    if start_idx < 0 or end_idx < 0 or end_idx >= len(cs):
        return False
    return cs[end_idx]["close"] > cs[start_idx]["close"]


def _rc_body_in_upper_third(r):
    rng = r["high"] - r["low"]
    if rng <= 0:
        return False
    return (_rc_bbot(r) - r["low"]) >= rng * 0.6


def _rc_body_in_lower_third(r):
    rng = r["high"] - r["low"]
    if rng <= 0:
        return False
    return (r["high"] - _rc_btop(r)) >= rng * 0.6


def detect_candle_patterns(candles):
    """candles: chronological list of {open,high,low,close} dicts, at least
    2 long, ending at the candle being tested. Returns a list of
    {"name": str, "bias": "bullish"|"bearish", "tier": int} dicts, direct
    port of detectCandlePatterns in AnalyticsV3.tsx (sorted by tier)."""
    n = len(candles)
    if n < 2:
        return []
    out = []
    i0, i1, i2 = n - 1, n - 2, n - 3
    c0, c1 = candles[i0], candles[i1]
    c2 = candles[i2] if n >= 3 else None
    c0_body = abs(c0["close"] - c0["open"])
    c1_body = abs(c1["close"] - c1["open"])

    bull_engulf = (_rc_bear(c1) and _rc_bull(c0)
                   and c0["open"] < c1["close"] and c0["close"] > c1["open"]
                   and c0_body > c1_body * 1.2)
    if bull_engulf:
        out.append({"name": "Bullish Engulfing", "bias": "bullish", "tier": 1})

    bear_engulf = (_rc_bull(c1) and _rc_bear(c0)
                   and c0["open"] > c1["close"] and c0["close"] < c1["open"]
                   and c0_body > c1_body * 1.2)
    if bear_engulf:
        out.append({"name": "Bearish Engulfing", "bias": "bearish", "tier": 1})

    if not bull_engulf and _rc_bear(c1) and _rc_bull(c0) and c0["low"] < c1["low"] and c0["close"] > c1["open"]:
        out.append({"name": "Bullish Engulfing Variant", "bias": "bullish", "tier": 1})

    if not bear_engulf and _rc_bull(c1) and _rc_bear(c0) and c0["high"] > c1["high"] and c0["close"] < c1["open"]:
        out.append({"name": "Bearish Engulfing Variant", "bias": "bearish", "tier": 1})

    if _rc_bear(c1) and _rc_bull(c0) and c0["open"] < c1["close"] and c0["close"] > _rc_bmid(c1) and c0["close"] < _rc_btop(c1):
        out.append({"name": "Piercing Line", "bias": "bullish", "tier": 1})

    if _rc_bull(c1) and _rc_bear(c0) and c0["open"] > c1["close"] and c0["close"] < _rc_bmid(c1) and c0["close"] > _rc_bbot(c1):
        out.append({"name": "Dark Cloud Cover", "bias": "bearish", "tier": 1})

    if c2 is not None:
        c2_body = abs(c2["close"] - c2["open"])
        c0_strong = c0_body >= c2_body * 0.5

        if (_rc_bear(c2) and _rc_is_small_body(c1) and _rc_bull(c0) and c0_strong
                and c1["open"] < c2["close"] and c0["open"] > c1["close"] and c0["close"] > _rc_bmid(c2)):
            out.append({"name": "Morning Star", "bias": "bullish", "tier": 1})

        if (_rc_bear(c2) and _rc_is_doji_body(c1) and _rc_bull(c0) and c0_strong
                and c1["open"] < c2["close"] and c0["open"] > c1["close"] and c0["close"] > _rc_bmid(c2)):
            out.append({"name": "Doji Morning Star", "bias": "bullish", "tier": 1})

        if (_rc_bull(c2) and _rc_is_small_body(c1) and _rc_bear(c0) and c0_strong
                and c1["open"] > c2["close"] and c0["open"] < c1["close"] and c0["close"] < _rc_bmid(c2)):
            out.append({"name": "Evening Star", "bias": "bearish", "tier": 1})

        if (_rc_bull(c2) and _rc_is_doji_body(c1) and _rc_bear(c0) and c0_strong
                and c1["open"] > c2["close"] and c0["open"] < c1["close"] and c0["close"] < _rc_bmid(c2)):
            out.append({"name": "Doji Evening Star", "bias": "bearish", "tier": 1})

    c0_uw = c0["high"] - _rc_btop(c0)
    c0_lw = _rc_bbot(c0) - c0["low"]
    trend_down_before_c0 = _rc_prior_trend_down(candles, i1, 3)
    trend_up_before_c0 = _rc_prior_trend_up(candles, i1, 3)

    if c0_body > 0 and c0_lw >= 2 * c0_body and c0_uw <= c0_body and _rc_body_in_upper_third(c0):
        if trend_down_before_c0:
            out.append({"name": "Hammer", "bias": "bullish", "tier": 2})
        elif trend_up_before_c0:
            out.append({"name": "Hanging Man", "bias": "bearish", "tier": 2})

    c0_range = c0["high"] - c0["low"]
    if c0_range > 0 and _rc_is_doji_body(c0) and (c0_uw / c0_range) <= 0.10 and (c0_lw / c0_range) >= 0.60 and trend_down_before_c0:
        out.append({"name": "Dragonfly Doji", "bias": "bullish", "tier": 2})

    if c0_body > 0 and c0_uw >= 2 * c0_body and c0_lw <= c0_body and _rc_body_in_lower_third(c0):
        if trend_down_before_c0:
            out.append({"name": "Inverted Hammer", "bias": "bullish", "tier": 2})
        elif trend_up_before_c0:
            out.append({"name": "Shooting Star", "bias": "bearish", "tier": 2})

    tol = max(c0["high"] - c0["low"], c1["high"] - c1["low"]) * 0.08
    prev_body = c1_body
    trend_down_before_tw = _rc_prior_trend_down(candles, i2, 2)
    trend_up_before_tw = _rc_prior_trend_up(candles, i2, 2)

    if _rc_bear(c1) and _rc_bull(c0) and abs(c0["low"] - c1["low"]) <= tol and trend_down_before_tw:
        out.append({"name": "Tweezers Bottom", "bias": "bullish", "tier": 3})

    if _rc_bull(c1) and _rc_bear(c0) and abs(c0["high"] - c1["high"]) <= tol and trend_up_before_tw:
        out.append({"name": "Tweezers Top", "bias": "bearish", "tier": 3})

    if prev_body > 0 and c0_body < prev_body * 0.50 and _rc_btop(c0) < _rc_btop(c1) and _rc_bbot(c0) > _rc_bbot(c1):
        if _rc_bear(c1):
            if _rc_is_doji_body(c0):
                out.append({"name": "Bullish Harami Cross", "bias": "bullish", "tier": 3})
            else:
                out.append({"name": "Bullish Harami", "bias": "bullish", "tier": 3})
        if _rc_bull(c1):
            if _rc_is_doji_body(c0):
                out.append({"name": "Bearish Harami Cross", "bias": "bearish", "tier": 3})
            else:
                out.append({"name": "Bearish Harami", "bias": "bearish", "tier": 3})

    return sorted(out, key=lambda p: p["tier"])


# ── Alert evaluation ────────────────────────────────────────────────────────

def evaluate_sd_reversal_alerts():
    # Snapshot read, same rationale as evaluate_rsi_and_macd_alerts: building
    # the candidate list and fetching candles across several instrument/tier
    # pairs can take a few seconds, and holding _io_lock for all of it would
    # stall the tick-stream thread's price alerts for just as long.
    snapshot = load_alerts()
    sd_alerts = [a for a in snapshot if is_active_untriggered(a) and a.get("direction") == "sd_reversal" and a.get("sdReversalConfig")]
    if not sd_alerts:
        return

    reversal_pattern_names, show_tapped_zone = load_reversal_settings()

    needed = set()
    for a in sd_alerts:
        tier = a["sdReversalConfig"]["tier"]
        if tier in SD_REVERSAL_TIERS:
            needed.add((a["instrument"], tier))

    # (instrument, tier) -> (reversal candles, zone candles), both complete-only
    # and chronological. Zone candles get a large window (matching the
    # chart's own up-to-1000-bar fetch) since the zone list must reflect the
    # same history the chart would show; reversal candles only need enough
    # for detect_candle_patterns' trailing window.
    data_by_key = {}
    for instrument, tier in needed:
        reversal_gran = GRANULARITY.get(SD_REVERSAL_TIERS[tier][0])
        zone_gran = GRANULARITY.get(SD_REVERSAL_TIERS[tier][1])
        if not reversal_gran or not zone_gran:
            continue
        try:
            reversal_candles = [c for c in fetch_candles_cached(instrument, reversal_gran, 50) if c["complete"]]
            zone_candles = [c for c in fetch_candles_cached(instrument, zone_gran, 1000) if c["complete"]]
            if len(reversal_candles) >= 5 and len(zone_candles) >= 10:
                data_by_key[(instrument, tier)] = (reversal_candles, zone_candles)
        except requests.exceptions.RequestException as exc:
            print(f"S/D reversal candle fetch failed for {instrument} tier {tier}: {type(exc).__name__}")

    fires_for = {}

    for alert in sd_alerts:
        config = alert["sdReversalConfig"]
        tier = config["tier"]
        side = config["side"]
        data = data_by_key.get((alert["instrument"], tier))
        if not data:
            continue
        reversal_candles, zone_candles = data
        target = reversal_candles[-1]
        target_epoch = _candle_time_epoch(target)

        zones = compute_supply_demand_zones(zone_candles)
        wanted_zone_type = "demand" if side == "bullish" else "supply"
        matching_zones = select_active_zones(zones, wanted_zone_type, zone_candles,
                                              current_price=target["close"], show_tapped_zone=show_tapped_zone)
        if not matching_zones:
            continue

        reversal_gran = GRANULARITY.get(SD_REVERSAL_TIERS[tier][0])
        closed_at_epoch = target_epoch + GRANULARITY_SECONDS.get(reversal_gran, 0)
        closed_at_utc = datetime.fromtimestamp(closed_at_epoch, tz=timezone.utc).isoformat()
        # The latest closed reversal candle must have closed AFTER this alert
        # was created — otherwise a brand-new alert immediately "fires" on
        # whatever reversal-in-zone already happened before it existed (e.g.
        # market closed over a weekend, so the latest closed candle is still
        # Friday's, from before the alert was ever made). See
        # alert_created_epoch's docstring for why this check exists.
        created_epoch = alert_created_epoch(alert)
        if created_epoch is not None and target_epoch <= created_epoch:
            continue

        window = reversal_candles[max(0, len(reversal_candles) - 5):]
        patterns = [p for p in detect_candle_patterns(window)
                    if p["name"] in reversal_pattern_names and p["bias"] == side]
        if not patterns:
            continue

        qualifying_zone = next(
            (z for z in matching_zones if candle_touches_zone(target["low"], target["high"], target_epoch, z)),
            None,
        )
        if qualifying_zone is None:
            continue

        reversal_tf, zone_tf = SD_REVERSAL_TIERS[tier]
        side_label = "Bullish" if side == "bullish" else "Bearish"
        zone_label = "Demand" if side == "bullish" else "Supply"
        closed_at_et = _format_et(closed_at_utc)
        message = (
            f'🚨 {alert["name"]}\n'
            f'{alert["instrument"].replace("_", "/")} · {side_label} {reversal_tf} reversal in {zone_tf} {zone_label} zone\n'
            f'Pattern: {patterns[0]["name"]}\n'
            f'Zone: {qualifying_zone["zone_low"]:.5f}–{qualifying_zone["zone_high"]:.5f}\n'
            f'Reversal candle closed: {closed_at_et}'
        )
        fires_for[alert["id"]] = (target["close"], message, closed_at_utc)

    if not fires_for:
        return

    deliveries = []
    with alert_transaction():
        alerts = load_alerts()
        for alert in alerts:
            hit = fires_for.get(alert["id"])
            if hit is None or not is_active_untriggered(alert):
                continue
            hit_price, message, closed_at_utc = hit
            alert["status"] = "triggered"
            alert["triggered_at_utc"] = utc_now()
            alert["last_hit_price"] = round(hit_price, 5)
            alert["sd_reversal_closed_at_utc"] = closed_at_utc
            log_triggered_alert(alert, alert["instrument"], hit_price,
                                 extra={"sd_reversal_closed_at_utc": closed_at_utc})
            print(f'Alert triggered and logged: {alert["name"]}')
            deliveries.append((alert, message))
        if deliveries:
            save_alerts(alerts)
    deliver_alerts(deliveries)


def run_sd_reversal_supervisor():
    print("Supply/Demand Reversal alert evaluator started (polling every 60s)")
    while True:
        try:
            evaluate_sd_reversal_alerts()
        except Exception as exc:  # keep the loop alive across any single bad cycle
            print(f"S/D reversal evaluation error: {type(exc).__name__}")
        time.sleep(SD_REVERSAL_POLL_SECONDS)


def guard_mac_supervisor():
    # Keep the descriptor open for this process's lifetime. The OS releases
    # the lock on crashes, and a second app cannot start a second evaluator.
    import fcntl
    token = (TRADEMIRROR_DIR / "alert_engine.lock").open("a")
    try:
        fcntl.flock(token, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        token.close()
        raise SystemExit("Another TradeMirror alert engine is active.")
    expected = os.getenv("TRADEMIRROR_PARENT_PID")
    if expected:
        parent = int(expected)
        if parent != os.getppid():
            raise SystemExit("TradeMirror supervisor has exited.")

        def monitor():
            while os.getppid() == parent:
                time.sleep(0.5)
            os._exit(0)

        threading.Thread(target=monitor, daemon=True).start()
    return token


def main():
    guard = guard_mac_supervisor() if sys.platform == "darwin" else None
    account_id = get_account_id()
    threading.Thread(target=run_level_supervisor, daemon=True).start()
    threading.Thread(target=run_rsi_macd_supervisor, daemon=True).start()
    threading.Thread(target=run_sd_reversal_supervisor, daemon=True).start()
    run_stream_supervisor(account_id)


if __name__ == "__main__":
    try:
        main()
    except requests.exceptions.RequestException as exc:
        # URLs in exception messages may contain the Telegram bot token.
        raise SystemExit(f"Alert connection failed: {type(exc).__name__}") from None
