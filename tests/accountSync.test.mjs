import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import ts from 'typescript';
const req = createRequire(import.meta.url);

// Use the real Drizzle adapter and application functions with no native process or network.
async function fixture() {
    const d = new DatabaseSync(':memory:');
    d.exec(readFileSync('src-tauri/migrations/0001_initial.sql', 'utf8'));
    d.exec("pragma foreign_keys=on;");
    // Every test loads fresh app modules and a private SQL binding.
    const registry = new Map();
    const replies = {}, storage = new Map();
    const mem = {
        execute: async (q, p = []) => { const r = d.prepare(q).run(...p); return { rowsAffected: r.changes, lastInsertId: r.lastInsertRowid }; },
        select: async (q, p = []) => d.prepare(q).all(...p)
    };
    const invoke = async (cmd, args) => {
        if (!(cmd in replies))
            throw Error('No fixture for ' + cmd);
        if (typeof replies[cmd] === 'function')
            return replies[cmd](args);
        return replies[cmd];
    };
    const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
    function load(file) {
        if (registry.has(file))
            return registry.get(file);
        const out = {};
        registry.set(file, out);
        const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
        const api = key => {
            if (key === '@tauri-apps/plugin-sql')
                return { load: async () => mem };
            if (key === '@tauri-apps/api/path')
                return { appDataDir: async () => '/fixture/', homeDir: async () => '/fixture/', join: async (...p) => p.join('/') };
            if (key === '@tauri-apps/api/core')
                return { invoke };
            if (key.startsWith('.'))
                return load(resolve(dirname(file), key + '.ts'));
            if (key.startsWith('drizzle-orm'))
                return req(key);
            throw Error(key);
        };
        new Function('exports', 'require', 'localStorage', 'window', 'console', code)(out, api, localStorage, { localStorage }, { ...console, log() { } });
        return out;
    }
    const use = n => load(resolve('src/' + n + '.ts'));
    await use('db/index').initDb();
    await use('db/migrations').runMigrations();
    d.exec(`INSERT INTO accounts(id,name,broker_or_firm,starting_balance,current_balance,daily_target,account_type,is_active) VALUES
 ('a','First','Fixture',10000,10000,100,'prop',1),('b','Second','Fixture',20000,20000,200,'prop',1),('x','Inactive','Fixture',10000,10000,100,'prop',0);
 INSERT INTO app_settings(id,selected_account_id) VALUES(1,'x');
 INSERT INTO account_profiles(id,account_id,oanda_account_id,tradelocker_account_id,tradelocker_acc_num) VALUES ('p1','a','fixtureA','tA','1'),('p2','b','fixtureB','tB','2');`);
    return { d, use, replies, q: use('db/queries'), one: sql => d.prepare(sql).get(), storage };
}

test("Account selection and preferences", async () => {
    const { q, d } = await fixture();
    assert.equal((await q.getSelectedAccount()).id, 'a');
    await q.upsertSelectedAccount('b');
    await q.setFavoritePairsInDb(['EUR/USD', 'USD/JPY']);
    await q.setSlideshowFolderInDb('/fixture/Wallpapers');
    assert.equal((await q.getSelectedAccount()).id, 'b');
    assert.deepEqual(await q.getFavoritePairsFromDb(), ['EUR/USD', 'USD/JPY']);
    assert.equal(await q.getSlideshowFolderFromDb(), '/fixture/Wallpapers');
    await q.archiveAccount('b');
    assert.equal((await q.getSelectedAccount()).id, 'a');
    await q.archiveAccount('a');
    assert.equal(await q.getSelectedAccount(), null);
    d.close();
});

test("Create and edit trade, journal, screenshots, balance, stats, remove fixture", async () => {
    const { d, q, use, one } = await fixture();
    const t = use('lib/tradeSave');
    const v = { openedAt: '2026-11-02T10:00', closedAt: '2026-11-02T11:00', instrument: 'EUR/USD', side: 'long', technicalNotes: 'test note', setupName: 'test', tradeRef: 'abc', syncNotes: '', tags: '', entryPrice: '1.1', exitPrice: '1.2', pnl: '50', fees: '0', size: '100', lessons: 'fixture', mistakes: '', confidenceScore: '4', freeformNotes: 'test', images: [{ kind: 'entry', id: 'i1', path: '/fixture/test.png', description: 'before' }] };
    const day = await t.saveNewTrade(await q.getAccount('a'), v);
    await t.finishTradeSave('a', [day.day]);
    const [trade] = await q.getAllTradesWithJournal('a');
    assert.equal(trade.instrument, 'EUR/USD');
    assert.equal(trade.journal.lessons, 'fixture');
    assert.equal((await q.getImagesByTradeId(trade.id))[0].description, 'before');
    assert.equal((await q.getAccount('a')).currentBalance, 10050);
    const change = await t.saveEditedTrade(trade, { ...v, closedAt: '2026-11-03T08:00', pnl: '-30', lessons: 'amended', images: [{ ...v.images[0], description: 'after' }, { id: 'i2', kind: 'exit', path: '/fixture/exit.png' }] });
    await t.finishTradeSave('a', [change.oldDay, change.newDay]);
    assert.equal((await q.getAccount('a')).currentBalance, 9970);
    assert.equal((await q.getJournalByTradeId(trade.id)).lessons, 'amended');
    assert.equal((await q.getImagesByTradeId(trade.id)).length, 2);
    assert.equal(one("select count(*) n from daily_stats where day='2026-11-03'").n, 1);
    await q.deleteTradeById(trade.id);
    await t.finishTradeSave('a', [change.newDay]);
    assert.equal((await q.getAccount('a')).currentBalance, 10000);
    for (const table of ['trades', 'trade_images', 'trade_journal'])
        assert.equal(one('select count(*) n from ' + table).n, 0);
    assert.deepEqual(d.prepare('pragma foreign_key_check').all(), []);
    d.close();
});

test("Risk ceiling, drawdown, missing account, stop-out and cooldown", async () => {
    const { d, use } = await fixture();
    const r = use('lib/riskEngine');
    const testRisk = (n, id = 'a') => r.checkAccountRisk({ accountId: id, proposedRiskDollars: n });
    assert.equal((await testRisk(100)).approved, true);
    assert.equal((await testRisk(100.01)).approved, false);
    assert.equal((await testRisk(10, 'missing')).approved, false);
    d.exec("UPDATE account_profiles SET static_drawdown_amount=75,daily_drawdown_amount=60 where account_id='a'");
    assert.equal((await testRisk(61)).approved, false);
    assert.equal((await testRisk(60)).maxRiskDollars, 60);
    assert.equal(r.looksLikeStopOut('short', 1.1, 1.11), true);
    assert.equal(r.looksLikeStopOut('long', 1.1, 1.11), false);
    assert.equal((await r.checkCooldown()).ok, true);
    d.exec("insert into cooldowns (id,stop_out_at,cooldown_until,created_at) values ('test','2026-01-01','2099-01-01','2026-01-01')");
    assert.equal((await r.checkCooldown()).ok, false);
    d.close();
});
const feed = { id: '45', instrument: 'EUR_USD', price: '1.12', currentUnits: '100', openTime: new Date(Date.now() - 3600000).toISOString(), stopLossOrder: { price: '1.11' }, takeProfitOrder: { price: '1.14' } };

test('OANDA sync open, replay, stop-out close and history', async () => {
    const { d, use, replies, one } = await fixture();
    const f = use('lib/oandaSync').syncOandaAccount;
    replies.oanda_get_open_trades = { trades: [feed] };
    const first = await f('a');
    assert.deepEqual(first.errors, []);
    assert.equal(first.opened, 1);
    assert.equal((await f('a')).opened, 0);
    replies.oanda_get_open_trades = { trades: [] };
    replies.oanda_get_trades_history = { trades: [{ ...feed, closeTime: new Date().toISOString(), averageClosePrice: '1.11', realizedPL: '-1' }] };
    const close = await f('a');
    assert.deepEqual(close.errors, []);
    assert.equal(close.closed, 1);
    assert.equal(one('select pnl from trades').pnl, -1);
    assert.equal(one('select count(*) n from cooldowns').n, 1);
    assert.equal((await f('a')).closed, 0);
    assert.equal(one('select count(*) n from trades').n, 1);
    d.close();
});
function tl(replies) {
    replies.tradelocker_get_positions = [{ id: '45', tradableInstrumentId: 5, avgPrice: 1.12, qty: 1, openDate: Date.now() - 3600000, side: 'buy' }];
    replies.tradelocker_get_orders = [];
    replies.tradelocker_get_instruments = [{ tradableInstrumentId: 5, name: 'EURUSD' }];
    replies.tradelocker_get_orders_history = [];
}

test("TradeLocker and OANDA can share a position number", async () => {
    const { d, use, replies, one } = await fixture();
    tl(replies);
    const f = use('lib/tradelockerSync').syncTradeLockerAccount;
    const first = await f('a');
    assert.deepEqual(first.errors, []);
    assert.equal(first.opened, 1);
    replies.oanda_get_open_trades = { trades: [feed] };
    assert.equal((await use('lib/oandaSync').syncOandaAccount('a')).opened, 1);
    assert.equal((await f('a')).opened, 0);
    assert.equal(one('select count(*) n from trades').n, 2);
    replies.tradelocker_get_positions = [];
    replies.tradelocker_get_orders_history = [{ id: '47', positionId: '45', side: 'sell', status: 'Filled', qty: 1, avgPrice: 1.13, lastModified: Date.now() }];
    const done = await f('a');
    assert.deepEqual(done.errors, []);
    assert.equal(done.closed, 1);
    assert.equal(one("select count(*) n from executions where broker='oanda' and status='open'").n, 1);
    d.close();
});

for (const broker of ['oanda', 'tradelocker'])
    test(broker + " same position number in two accounts", async () => {
        const { d, use, replies, one } = await fixture();
        tl(replies);
        replies.oanda_get_open_trades = { trades: [feed] };
        const f = broker === 'oanda' ? use('lib/oandaSync').syncOandaAccount : use('lib/tradelockerSync').syncTradeLockerAccount;
        assert.equal((await f('a')).opened, 1);
        const second = await f('b');
        assert.deepEqual(second.errors, []);
        assert.equal(second.opened, 1);
        assert.equal(one('select count(distinct account_id) n from trades').n, 2);
        d.close();
    });

test('Invalid or inactive planning inputs fail closed', async () => {
    const { d, use } = await fixture();
    const r = use('lib/riskEngine');
    for (const [id, amount] of [['x', 10], ['a', NaN], ['a', -1], ['a', Infinity]]) {
        assert.equal((await r.checkAccountRisk({ accountId: id, proposedRiskDollars: amount })).approved, false);
    }
    assert.equal((await r.validateTradeIdea({ stopPrice: 1.2, accounts: [] })).approved, false);
    assert.equal((await r.validateTradeIdea({ stopPrice: null, accounts: [{ accountId: 'a', proposedRiskDollars: 54 }] })).approved, false);
    d.close();
});

for (const broker of ['oanda', 'tradelocker'])
    test(broker + ' closes the last execution and releases that idea', async () => {
        const { d, use, replies, one } = await fixture();
        tl(replies);
        replies.oanda_get_open_trades = { trades: [feed] };
        const f = broker === 'oanda' ? use('lib/oandaSync').syncOandaAccount : use('lib/tradelockerSync').syncTradeLockerAccount;
        await f('a');
        assert.equal((await use('lib/riskEngine').checkOneActiveTradeIdea()).ok, false);
        replies.tradelocker_get_positions = [];
        replies.oanda_get_open_trades = { trades: [] };
        replies.oanda_get_trades_history = { trades: [{ ...feed, closeTime: new Date().toISOString(), averageClosePrice: '1.14', realizedPL: '2' }] };
        replies.tradelocker_get_orders_history = [{ id: '47', positionId: '45', side: 'sell', status: 'Filled', filledQty: 1, avgPrice: 1.14, lastModified: Date.now() }];
        assert.equal((await f('a')).closed, 1);
        assert.equal(one('select status from executions').status, 'closed');
        assert.equal((await use('lib/riskEngine').checkOneActiveTradeIdea()).ok, true);
        d.close();
    });

test('TradeLocker split fills do not leak between accounts or repeat on replay', async () => {
    const { d, use, replies, one } = await fixture();
    tl(replies);
    const f = use('lib/tradelockerSync').syncTradeLockerAccount;
    for (const id of ['a', 'b'])
        await f(id);
    replies.tradelocker_get_positions[0].qty = 0.6;
    replies.tradelocker_get_orders_history = [{ id: '47', positionId: '45', side: 'sell', status: 'Filled', filledQty: 0.4, avgPrice: 1.13, lastModified: Date.now() }];
    for (const id of ['a', 'b']) {
        const r = await f(id);
        assert.deepEqual(r.errors, []);
        assert.equal(r.split, 1);
        assert.equal((await f(id)).split, 0);
    }
    assert.equal(one('select count(*) n from trades').n, 4);
    d.close();
});

test('Simultaneous sync retains the successful position and execution', async () => {
    const { d, use, replies, one } = await fixture();
    tl(replies);
    const f = use('lib/tradelockerSync').syncTradeLockerAccount;
    await Promise.all([f('a'), f('a')]);
    for (const t of ['trades', 'executions', 'trade_ideas'])
        assert.equal(one('select count(*) n from ' + t).n, 1);
    d.close();
});

for (const broker of ['oanda', 'tradelocker'])
    test(broker + ' history failure does not fabricate a close', async () => {
        const { d, use, replies, one } = await fixture();
        tl(replies);
        replies.oanda_get_open_trades = { trades: [feed] };
        const f = broker === 'oanda' ? use('lib/oandaSync').syncOandaAccount : use('lib/tradelockerSync').syncTradeLockerAccount;
        await f('a');
        replies.oanda_get_open_trades = { trades: [] };
        replies.tradelocker_get_positions = [];
        replies.tradelocker_get_orders_history = replies.oanda_get_trades_history = () => { throw Error('offline fixture'); };
        const r = await f('a');
        assert(r.errors.length > 0);
        assert.equal(r.closed, 0);
        assert.equal(one('select status from executions').status, 'open');
        assert.equal(one('select closed_at from trades').closed_at, null);
        d.close();
    });

test("A copied idea stays open until both accounts close", async () => {
    const { d, use, one } = await fixture();
    d.exec("insert into trade_ideas(id,symbol,direction,order_type,lifecycle_state,created_at) values('shared','EURUSD','long','market','open','2026-01-01');insert into executions(id,account_id,trade_idea_id,status) values('first','a','shared','closed'),('second','b','shared','open')");
    const settle = use('lib/brokerRecords').closeSettledIdea;
    await settle('shared', '2026-01-02');
    assert.equal(one('select lifecycle_state from trade_ideas').lifecycle_state, 'open');
    d.exec("update executions set status='closed' where id='second'");
    await settle('shared', '2026-01-03');
    assert.equal(one('select lifecycle_state from trade_ideas').lifecycle_state, 'closed');
    d.close();
});
