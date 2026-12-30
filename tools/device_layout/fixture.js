// Browser-only test harness. No real Tauri runtime, files, or broker calls.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const device = new URLSearchParams(location.search).get("device");
if (!["DESKTOP", "MACBOOK"].includes(device)) throw new Error("Invalid fixture device");
mockWindows("main");
globalThis.isTauri = true;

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
const localFetch = window.fetch.bind(window);
// Disallow all direct external frontend fetches as well as native operations.
window.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
  if (url.origin !== location.origin) return Promise.reject(new Error("External requests disabled in UI fixture"));
  return localFetch(input, init);
};
mockIPC(async (command, args = {}) => {
  switch (command) {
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
    case "get_live_candles_computed": return candles(args.pair, args.tf);
    case "get_live_price": return 1.12345;
    case "sync_oanda_candles_v3": return 0;
    case "get_synthesis": throw new Error("No synthesis in UI fixture");
    case "read_credentials_file": return "[]";
    case "write_text_file": return null;
    case "get_forex_news":
    case "get_economic_calendar":
    case "get_stored_economic_events":
    case "get_stored_treasury_auctions": return [];
    case "sync_treasury_auctions":
    case "backfill_treasury_auctions": return 0;
    case "tradelocker_status": return { connected: false };
    default: throw new Error(`Native command unavailable in UI fixture: ${command}`);
  }
}, { shouldMockEvents: true });

await import("/src/main.tsx");
