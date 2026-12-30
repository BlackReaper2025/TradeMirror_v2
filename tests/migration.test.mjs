import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { decodeReversalMirror, REVERSAL_PATTERN_GROUPS } from "../src/lib/reversalGroups.ts";

const text = file => readFileSync(new URL(file, import.meta.url), "utf8");

// Exercise the real startup module with an in-memory equivalent of Tauri's
// SQLite interface. Each load represents a fresh app process.
export function boot(db) {
  const code = ts.transpileModule(text("../src/db/migrations.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const api = {
    select: async sql => db.prepare(sql).all(),
    execute: async sql => db.exec(sql),
  };
  Function("require", "exports", code)(name => {
    assert.equal(name, "./index");
    return { getRawSqlite: () => api };
  }, exports);
  return exports.runMigrations;
}

test("Mac fields and PC account tables coexist across concurrent and repeated starts", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(text("../src-tauri/migrations/0001_initial.sql"));
  const first = boot(db);
  await Promise.all([first(), first()]);
  db.exec(`INSERT INTO app_settings(id,favorite_pairs,slideshow_folder) VALUES(1,'["USD/JPY"]','/sample');
    INSERT INTO accounts(id,name,broker_or_firm,starting_balance,current_balance,daily_target,account_type)
    VALUES ('a','demo','demo',100,100,1,'demo');
    INSERT INTO trades(id,account_id,opened_at,instrument,side,entry_price,size,target_price)
    VALUES('t','a','2026-01-01','USD/JPY','long',100,1,105);
    INSERT INTO trade_ideas(id,symbol,direction,order_type,created_at) VALUES('i','USD/JPY','long','market','2026-01-01');
    INSERT INTO executions(id,trade_idea_id,account_id,broker,broker_position_id)
    VALUES ('a','i','a','oanda','1'),('b','i','a','tradelocker','1');`);
  await boot(db)();
  assert.equal(db.prepare("select exit_price from trades").get().exit_price, null);
  assert.equal(db.prepare("select count(*) as n from executions").get().n, 2);
  const prefs = db.prepare("select * from app_settings").get();
  assert.equal(prefs.favorite_pairs, '["USD/JPY"]');
  assert.equal(prefs.slideshow_folder, "/sample");
  db.close();
});

test("a missing table surfaces an error during startup", async () => {
  const db = new DatabaseSync(":memory:");
  await assert.rejects(boot(db)(), /no such table/);
  db.close();
});

test("only complete known reversal groups are recovered", () => {
  const patterns = REVERSAL_PATTERN_GROUPS.flatMap(g => g.patterns);
  const decode = names => decodeReversalMirror(JSON.stringify({patternNames:names, showTappedZone:false}));
  assert.deepEqual(decode(patterns), {patternGroups:REVERSAL_PATTERN_GROUPS.map(g=>g.label), showTappedZone:false});
  assert.equal(decode(patterns.slice(1)), null);
  assert.equal(decode(["unknown"]), null);
});
