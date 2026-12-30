import test from "node:test";
import assert from "node:assert/strict";
import { chartViewport } from "../src/lib/chartWorkspace.ts";
import { readWorkspace, saveWorkspace } from "../src/lib/workspace.ts";

function storage(t) {
  const map = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value),
  } });
  t.after(() => { delete globalThis.localStorage; });
  return map;
}

const sample = { pair: "EUR/USD", timeframe: "1H", span: 8.25, offset: 2 };
const times = Array.from({ length: 20 }, (_, i) => 3600 * i);
const read = (batch = times) => chartViewport("chart", "EUR/USD", "1H", batch);

test("live view follows new candles, keeping zoom and manual price scale", t => {
  storage(t);
  const price = { from: 1.01, to: 1.03 };
  saveWorkspace("chart.viewport", { ...sample, price });
  assert.deepEqual(read(), { time: { from: 12.75, to: 21 }, price });
  assert.deepEqual(read([...times, 72000]), { time: { from: 13.75, to: 22 }, price });
  assert.equal(chartViewport("chart", "EUR/USD", "1D", times), undefined);
  assert.equal(chartViewport("chart", "AUD/JPY", "1H", times), undefined);
  assert.equal(chartViewport("quad.0", "EUR/USD", "1H", times), undefined);
});

test("historical view stays anchored until that candle leaves the batch", t => {
  storage(t);
  saveWorkspace("chart.viewport", { ...sample, anchor: times[12], offset: 0.5 });
  assert.deepEqual(read().time, { from: 4.25, to: 12.5 });
  assert.deepEqual(read(times.slice(2)).time, { from: 2.25, to: 10.5 });
  assert.equal(read(times.slice(15)), undefined);
});

test("unreadable or invalid saved views fall back to normal chart fitting", t => {
  const map = storage(t);
  map.set("tm_workspace_v1.chart.viewport", "{");
  assert.equal(read(), undefined);
  for (const span of [0, -10, "5", null]) {
    saveWorkspace("chart.viewport", { ...sample, span });
    assert.equal(read(), undefined);
  }
  saveWorkspace("chart.viewport", { ...sample, price: { from: 5, to: 4 } });
  assert.equal(read().price, undefined);
  localStorage.getItem = localStorage.setItem = () => { throw new Error("unavailable"); };
  assert.doesNotThrow(() => saveWorkspace("page", "settings"));
  assert.equal(readWorkspace("page"), null);
});
