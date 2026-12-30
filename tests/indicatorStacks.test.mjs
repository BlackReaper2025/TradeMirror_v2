import assert from "node:assert/strict";
import test from "node:test";
import { indicatorStacks, trendStacks } from "../src/lib/indicatorStacks.ts";

const studies = new Map([...trendStacks, ...indicatorStacks].map(study => [study.id, study]));
const read = (id, ...rows) => studies.get(id + "-stack").compute(rows.at(-1), rows, "EUR/USD", "1D");

test("RSI 9 and 14 use different engine fields and include both momentum boundaries", () => {
  const candle = { rsi9: 60, rsi14: 40 };
  assert.deepEqual(read("rsi9", candle), { dir:"bullish", cond:"trending" });
  assert.deepEqual(read("rsi", candle), { dir:"bearish", cond:"trending" });
  assert.deepEqual(read("rsi9", {rsi9:50}), { dir:"neutral", cond:"consolidating" });
  assert.equal(read("rsi", {rsi14:59.9}).cond, "consolidating");
});

test("individual averages compare with close while EMA pairs retain crossover logic", () => {
  const row = { close: 101, ema9: 100, ema20: 102 };
  const rows = Array(20).fill(row);
  assert.equal(read("ema9", ...rows).dir, "bullish");
  assert.equal(read("ema20", ...rows).dir, "bearish");
  assert.deepEqual(read("ema", ...rows), { dir:"bearish", cond:"consolidating" });
  assert.equal(read("sma200", ...rows), undefined);
});

test("session and ROC use the correct lookbacks, including short histories", () => {
  const rows = [100, 102, 103, 104, 103, 101].map(close => ({close, high:close+1, low:close-1}));
  assert.equal(read("session", ...rows).dir, "bearish");
  assert.equal(read("roc", ...rows).dir, "bullish");
  assert.equal(read("avg-price", ...rows).dir, "bearish");
  assert.equal(read("roc", ...rows.slice(1)), undefined);
  assert.equal(read("session", {close:0}, {close:1}), undefined);
});

test("bands, pivots, cloud and volume distinguish active from neutral values", () => {
  const candle = { open:99, close:100, bb_upper:100, bb_lower:95, keltner_upper:98, keltner_lower:95,
    r1:110, s1:101, senkou_a:101, senkou_b:99, volume:110, volume_sma20:100 };
  assert.equal(read("bollinger", candle).dir, "neutral");
  assert.equal(read("keltner", candle).dir, "bullish");
  assert.equal(read("pivots", candle).dir, "bearish");
  assert.equal(read("ichimoku", candle).dir, "neutral");
  assert.equal(read("volume", candle).dir, "bullish");
  assert.equal(read("volume", {...candle, volume:109}).dir, "neutral");
  assert.equal(read("volume", {...candle, volume_sma20:0}), undefined);
});

test("ATR labels describe volatility independently of candle direction", () => {
  const base = Array(19).fill({atr14:10});
  assert.equal(read("atr", ...base), undefined);
  assert.equal(read("atr", ...base, {atr14:12}).label, "Expanding");
  assert.equal(read("atr", ...base, {atr14:8}).label, "Contracting");
  assert.equal(read("atr", ...base, {atr14:10}).label, "Normal");
});
