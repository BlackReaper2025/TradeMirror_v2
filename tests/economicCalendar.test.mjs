import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { startCalendarSync } from "../src/lib/economicCalendar.ts";

const cached = [{ title: "Past", country: "USD", date: "2026-12-06T14:00:00-05:00", impact: "High", forecast: "", previous: "" }];
const current = [{ ...cached[0], title: "New", date: "2026-12-30T14:00:00-05:00" }];

function run(t, options = {}) {
  const updates = [];
  const statuses = [];
  const stop = startCalendarSync({
    readCache: async () => JSON.stringify(cached),
    fetchEvents: async () => current,
    onEvents: (items, source) => updates.push([source, items]),
    onStatus: status => statuses.push(status),
    ...options,
  });
  t.after(stop);
  return { updates, statuses, stop };
}

test("a late cache read cannot overwrite the live week, even if it is empty", async t => {
  for (const live of [current, []]) {
    const disk = Promise.withResolvers();
    const { updates, statuses } = run(t, { readCache: () => disk.promise, fetchEvents: async () => live });
    await settle();
    disk.resolve(JSON.stringify(cached));
    await settle();
    assert.deepEqual(updates, [["live", live]]);
    assert.deepEqual(statuses, ["ready"]);
  }
});

test("cache appears immediately while waiting for this week's events", async t => {
  const network = Promise.withResolvers();
  const { updates } = run(t, { fetchEvents: () => network.promise });
  await settle();
  assert.deepEqual(updates, [["cache", cached]]);
  network.resolve(current);
  await settle();
  assert.deepEqual(updates, [["cache", cached], ["live", current]]);
});

test("missing or invalid disk data never prevents a live refresh", async t => {
  for (const content of [null, "not json", "{}", "[null]", '[{"title":"incomplete"}]']) {
    const { updates } = run(t, { readCache: async () => {
      if (content === null) throw new Error("missing");
      return content;
    }});
    await settle();
    assert.deepEqual(updates, [["live", current]]);
  }
});

test("network errors preserve saved events and retry once, then resume normal polling", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const { statuses, updates, stop } = run(t, { fetchEvents: async () => {
    if (++calls === 1) throw new Error("offline");
    return current;
  }});
  await settle();
  assert.deepEqual(updates, [["cache", cached]]);
  t.mock.timers.tick(15_000);
  await settle();
  assert.deepEqual(statuses, ["unavailable", "ready"]);
  assert.deepEqual(updates.at(-1), ["live", current]);
  t.mock.timers.tick(299_999);
  assert.equal(calls, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls, 3);
  stop();
  t.mock.timers.tick(300_000);
  assert.equal(calls, 3);
});

test("HTTP 429 waits a full poll interval instead of a fast retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const { statuses } = run(t, { fetchEvents: async () => {
    if (++calls === 1) throw "Calendar HTTP 429";
    return current;
  }});
  await settle();
  t.mock.timers.tick(299_999);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(statuses, ["rateLimited", "ready"]);
});

test("closing Analytics cancels late responses and prevents further polls", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const { stop, updates, statuses } = run(t, { fetchEvents: async () => { calls++; return current; } });
  stop();
  await settle();
  t.mock.timers.tick(300_000);
  assert.equal(calls, 1);
  assert.deepEqual(updates, []);
  assert.deepEqual(statuses, []);
});
