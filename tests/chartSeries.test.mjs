import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { fitChartSeries, watchChartData, watchChartPaint } from "../src/lib/chartSeries.ts";

function fixture() {
  const calls = [];
  let priceFormatter;
  const chart = {
    priceScale: side => ({ setAutoScale: enabled => calls.push([side, enabled]) }),
    timeScale: () => ({
      fitContent: () => calls.push("fit"),
      setVisibleLogicalRange: range => calls.push(range),
    }),
    resize: (...args) => calls.push(args),
  };
  const series = { applyOptions: ({ priceFormat, priceLineVisible, lastValueVisible }) => {
    assert.equal(priceLineVisible, false);
    assert.equal(lastValueVisible, false);
    priceFormatter = priceFormat.formatter;
    calls.push({ type: priceFormat.type, minMove: priceFormat.minMove });
  } };
  const container = { clientWidth: 1120, clientHeight: 480 };
  const fit = (pair, rows) => fitChartSeries(chart, pair, rows, container, series);
  return { calls, fit, label: price => priceFormatter(price) };
}

test("weekly ticks and intraday prices use the active series precision across 100", () => {
  const { fit, label } = fixture();
  fit("AUD/JPY", [{ close: 84 }, { close: 105.746 }]);
  assert.deepEqual([84, 100, 116].map(label), ["84.000", "100.000", "116.000"]);
  fit("EUR/USD", [{ close: 1.06241 }]);
  assert.deepEqual([1.06, 1.06241].map(label), ["1.06000", "1.06241"]);
  fit("AUD/JPY", [{ close: 99.999 }]);
  assert.deepEqual([99.999, 100.001].map(label), ["99.999", "100.001"]);
  fit("XAU/USD", [{ close: 2200 }]);
  assert.deepEqual([100, 2200].map(label), ["100", "2,200"]);
});

test("switches precision and fits the new instrument without any window resize", () => {
  const { calls, fit } = fixture();
  for (const [pair, close, precision] of [
    ["EUR/USD", 1.06328, 5], ["AUD/JPY", 105.766, 3], ["US100", 24150, 1], ["EUR/USD", 1.0634, 5],
  ]) {
    fit(pair, Array(1000).fill({ close }));
    assert.deepEqual(calls.splice(0), [
      { type: "custom", minMove: 1 / 10 ** precision },
      ["right", true], { from: 880, to: 1002 }, [1120, 480, true],
    ]);
  }
});

test("rapid switches discard late responses, even on return to the original pair", async () => {
  const pending = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const prices = [];
  const errors = [];
  let stop;
  for (const request of pending) {
    stop?.();
    stop = watchChartData(() => request.promise, p => prices.push(p), 0, e => errors.push(e));
  }
  pending[2].resolve(1.06789);
  pending[1].resolve(105.7);
  pending[0].reject(new Error("old request"));
  await settle();
  stop();
  assert.deepEqual(prices, [1.06789]);
  assert.deepEqual(errors, []);
});

test("a poll in flight cannot replace the next timeframe's candles", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const poll = Promise.withResolvers();
  const rows = [];
  let reads = 0;
  const stop = watchChartData(() => ++reads === 1 ? Promise.resolve("1D") : poll.promise,
    batch => rows.push(batch), 10000);
  await settle();
  t.mock.timers.tick(20000);
  assert.equal(reads, 2);
  stop();
  watchChartData(async () => "1H", batch => rows.push(batch));
  poll.resolve("late 1D");
  await settle();
  t.mock.timers.tick(10000);
  assert.equal(reads, 2);
  assert.deepEqual(rows, ["1D", "1H"]);
});

test("a failed initial read retries and the first short batch fits the chart", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { calls, fit } = fixture();
  let reads = 0;
  const stop = watchChartData(async () => {
    if (!reads++) throw new Error("offline");
    return [{ close: 105.7 }];
  }, rows => fit("AUD/JPY", rows), 10000, () => fit("AUD/JPY", []));
  await settle();
  assert.deepEqual(calls, []);
  t.mock.timers.tick(10000);
  await settle();
  stop();
  assert.deepEqual(calls.slice(1), [["right", true], "fit", [1120, 480, true]]);
});

test("only stalled frames trigger a redraw and a discarded chart never repaints", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let nextFrame;
  globalThis.requestAnimationFrame = fn => { nextFrame = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { nextFrame = undefined; };
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const sizes = [];
  const paint = watchChartPaint({ resize: (...size) => sizes.push(size) },
    { clientWidth: 1100, clientHeight: 550 });
  paint.request();
  nextFrame();
  t.mock.timers.tick(300);
  assert.deepEqual(sizes, []);
  paint.request();
  paint.request();
  t.mock.timers.tick(300);
  assert.deepEqual(sizes, [[0, 0], [1100, 550, true]]);
  paint.request();
  paint.cancel();
  t.mock.timers.tick(300);
  assert.equal(sizes.length, 2);
});
