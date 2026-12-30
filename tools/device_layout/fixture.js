// Browser-only test harness. No real Tauri runtime, files, or broker calls.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const device = new URLSearchParams(location.search).get("device");
if (!["DESKTOP", "MACBOOK"].includes(device)) throw new Error("Invalid fixture device");
mockWindows("main");
globalThis.isTauri = true;
Object.defineProperty(navigator, "platform", { value: device === "MACBOOK" ? "MacIntel" : "Win32" });
// Detect in-app playback without opening an audio device.
window.AudioContext = class {
  constructor() {
    sessionStorage.webAudio = "attempted";
    throw new Error("Audio disabled in fixture");
  }
};

// Record actual stroke width in this disposable browser. A one-pixel
// antialiased curve rarely has pixels at the exact source RGB value.
const stroke = CanvasRenderingContext2D.prototype.stroke;
CanvasRenderingContext2D.prototype.stroke = function (...args) {
  if (this.strokeStyle === "#60a5fa") this.canvas.dataset.blueWidth = String(this.lineWidth);
  return stroke.apply(this, args);
};

function candles(pair = "EUR/USD", tf = "1D") {
  const minutes = { "1M": 1, "5M": 5, "15M": 15, "1H": 60, "4H": 240, "1D": 1440, "1W": 10080 }[tf] ?? 1440;
  return Array.from({ length: 240 }, (_, i) => {
    const timestamp = new Date(Date.UTC(2026, 10, 1) + i * minutes * 60000).toISOString();
    const close = 1.1 + 0.0001 * i + Math.sin(i / 6) * 0.001;
    return {
      date: timestamp.slice(0, 10), timestamp, symbol: pair,
      open: close - 0.0002, high: close + 0.0005, low: close - 0.0005, close,
      volume: 1000, volume_sma20: 1000, sma20: close, sma50: close, sma200: close,
      ema9: close, ema20: close, ema50: close, ema100: close, ema200: close,
      macd: 0.0001, macd_signal: 0.00005, macd_histogram: 0.00005,
      adx: 25, di_plus: 20, di_minus: 15, rsi9: 55, rsi14: 55, rsi_trend: "FLAT",
      stoch_rsi_k: 50, stoch_rsi_d: 50, cci: 15, pivot_point: close,
      r1: close + .001, r2: close + .002, r3: close + .003,
      s1: close - .001, s2: close - .002, s3: close - .003,
      kijun: close, tenkan: close, senkou_a: close, senkou_b: close,
      atr14: .001, bb_upper: close + .002, bb_middle: close, bb_lower: close - .002,
      keltner_upper: close + .002, keltner_middle: close, keltner_lower: close - .002,
      hist_vol: .1, price_above_cloud: false, price_above_kijun: false,
      inside_bar: false, rsi_divergence: false,
    };
  });
}

let fullscreen = false;
// None of these should light the default EUR/USD bell. Even a triggered alert
// may still have active=true in the on-disk format.
const fixtureAlert = { instrument: "EUR_USD", active: true, status: "watching", direction: "above",
  name: "Fixture", price: 1.2, notifications: { in_app: false, telegram: false } };
sessionStorage.fixtureAlerts = JSON.stringify([
  { ...fixtureAlert, id: "other", instrument: "GBP_USD" },
  { ...fixtureAlert, id: "off", active: false },
  ...["triggered", "paused", "deleted"].map(status => ({ ...fixtureAlert, id: status, status })),
]);
const localFetch = window.fetch.bind(window);
// Disallow all direct external frontend fetches as well as native operations.
window.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
  if (url.origin !== location.origin) return Promise.reject(new Error("External requests disabled in UI fixture"));
  return localFetch(input, init);
};
mockIPC(async (command, args = {}) => {
  switch (command) {
    case "send_test_notification":
      sessionStorage.testNotification = JSON.stringify(args);
      return null;
    case "telegram_alerts_enabled": return sessionStorage.telegramEnabled !== "false";
    case "set_telegram_alerts_enabled":
      if (sessionStorage.telegramError) throw new Error("Could not save the Telegram switch.");
      sessionStorage.telegramEnabled = String(args.enabled);
      return null;
    case "mac_notification_access":
      if (device !== "MACBOOK") return "unsupported";
      if (args.request) sessionStorage.macAccess = "allowed";
      return sessionStorage.macAccess || "prompt";
    case "open_notification_settings": sessionStorage.macSettings = "opened"; return null;
    case "open_alert_sound_settings": sessionStorage.macSound = "opened"; return null;
    case "set_level_alerts_active": {
      const list = JSON.parse(sessionStorage.fixtureAlerts);
      const rows = list.filter(a => a.instrument === args.instrument && a.level_key && (!args.id || args.id === a.id));
      for (const row of rows) Object.assign(row, { active:args.enabled, status:args.enabled ? "watching" : "paused" });
      sessionStorage.fixtureAlerts = JSON.stringify(list);
      return rows;
    }
    case "activate_level_alerts": {
      if (sessionStorage.noCandle) throw new Error("Could not load the last completed week.");
      const list = JSON.parse(sessionStorage.fixtureAlerts);
      const levels = ["Yesterday High", "Yesterday Low", "Last Week High", "Last Week Low"].map((name, i) => {
        const existing = list.find(a => a.instrument === args.instrument && a.name === name && a.status === "watching");
        if (existing) return existing;
        const row = { ...fixtureAlert, name, level_key:name, level_sequence:0, id: crypto.randomUUID(), instrument: args.instrument, direction:"touches",
          price: [1.15,1.1,1.18,1.08][i], notifications:{ in_app:true, telegram:true, mac:device === "MACBOOK" } };
        list.push(row);
        return row;
      });
      sessionStorage.fixtureAlerts = JSON.stringify(list);
      return levels;
    }
    case "save_alert_changes": {
      const list = JSON.parse(sessionStorage.fixtureAlerts).filter(a => a.id !== args.deleted);
      for (const row of args.updates) {
        const index = list.findIndex(a => a.id === row.id);
        if (index === -1) list.push(row);
        else list[index] = row;
      }
      sessionStorage.fixtureAlerts = JSON.stringify(list);
      return null;
    }
    case "get_device_profile": return { device, source: "override" };
    case "plugin:path|resolve_directory": return "/isolated-fixture/";
    case "plugin:path|join": return args.paths.join("/");
    case "plugin:window|is_fullscreen": return fullscreen;
    case "plugin:window|set_fullscreen": fullscreen = args.value; return null;
    case "plugin:sql|load": return "sqlite:fixture-memory-only";
    case "plugin:sql|select":
    case "plugin:sql|execute": {
      const response = await localFetch("/__device_fixture_sql", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command, query: args.query, values: args.values }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data;
    }
    case "get_candles_v3": return candles(args.pair);
    case "get_live_candles":
      return candles(args.pair, args.tf).map((bar, i) => ({
        ...bar, rsi14: i < 14 ? null : 50 + Math.sin(i / 7) * 22 + Math.cos(i) * 6,
        rsi14_sma5: i < 18 ? null : 50 + Math.sin((i - 2) / 7) * 21.55,
      }));
    case "get_live_candles_computed": return candles(args.pair, args.tf);
    case "get_live_price": return 1.12345;
    case "sync_oanda_candles_v3": return 0;
    case "get_synthesis": throw new Error("No synthesis in UI fixture");
    case "read_credentials_file":
      if (args.path.endsWith("alert_log.json")) return sessionStorage.fixtureHits || "[]";
      return args.path.endsWith("alerts.json") ? sessionStorage.fixtureAlerts : "[]";
    case "write_text_file":
      if (args.path.endsWith("alerts.json")) sessionStorage.fixtureAlerts = args.content;
      return null;
    case "get_economic_calendar":
      // A full calendar must scroll within its pane when the lower panels open.
      return Array.from({ length: 30 }, (_, i) => ({
        title: `Fixture event ${i + 1}`, country: "USD", impact: "High",
        date: new Date(Date.now() + (i + 1) * 3600000).toISOString(),
        forecast: "", previous: "",
      }));
    case "get_forex_news":
    case "get_stored_economic_events":
    case "get_stored_treasury_auctions": return [];
    case "sync_treasury_auctions":
    case "backfill_treasury_auctions": return 0;
    case "tradelocker_status": return { connected: false };
    default: throw new Error(`Native command unavailable in UI fixture: ${command}`);
  }
}, { shouldMockEvents: true });

await import("/src/main.tsx");
