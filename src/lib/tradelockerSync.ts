// ─── TradeLocker → Trade Log synchronization (Phase 6) ────────────────────────
// Reads open positions / non-final orders / order history from the broker
// (via the Rust commands added in Phase 5) and reconciles them into the
// existing Trade Log (trades table), without redesigning it. Every broker
// position is tracked by a linked `executions` row keyed on brokerPositionId,
// which is how a repeated or restarted sync avoids ever creating a duplicate
// Trade Log record for the same position (also backstopped by a DB-level
// unique index — see migrations.ts v12).
//
// Manual trigger only for now (a "Sync Now" button in Settings) rather than a
// background poll — this is still the validation phase for the integration,
// and a human-in-the-loop sync is easier to reason about and verify.

import { invoke } from "@tauri-apps/api/core";
import { eq, and, isNotNull } from "drizzle-orm";
import { getDb } from "../db/index";
import { trades, executions, tradeIdeas } from "../db/schema";
import { getAccountProfile, recalculateDailyStats, updateAccountBalance } from "../db/queries";
import { tradeEvents } from "./tradeEvents";
import { looksLikeStopOut, recordStopOutCooldown } from "./riskEngine";
import { utcMsToZonedWallTimeStr, STORAGE_ZONE } from "./timezone";

type TlRow = Record<string, string | null>;
interface TlInstrument { tradableInstrumentId: string | number; name: string; }

export interface TlSyncResult {
  opened: number;
  closed: number;
  updated: number;
  split: number;
  errors: string[];
}

// The rest of the app stores trades.openedAt/closedAt as NAIVE wall-clock
// strings in STORAGE_ZONE (imported above from ./timezone) — not raw UTC ISO
// strings. A plain `new Date(ms).toISOString()` (what this used to do)
// produces a "...Z"-suffixed UTC string, which silently broke
// recalculateDailyStats's day-boundary comparison (a naive string range
// check against trades.closedAt) and could shift a trade onto the wrong
// calendar day or off any day entirely, depending on the gap between UTC
// and this zone. Broker timestamps are UTC, so they need the same
// zone conversion "Server Time" manual entries already get.

function msToStorageZone(ms: string | number | null | undefined): string | null {
  if (ms == null) return null;
  const n = typeof ms === "string" ? parseInt(ms, 10) : ms;
  if (!Number.isFinite(n) || n <= 0) return null;
  return utcMsToZonedWallTimeStr(n, STORAGE_ZONE) + ":00";
}

function nowStorageZone(): string {
  return utcMsToZonedWallTimeStr(Date.now(), STORAGE_ZONE) + ":00";
}

function toNum(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// TradeLocker's instrument names come back bare ("EURUSD"), but the rest of
// the app — the Trade Log, Analytics chart's pair selector, and the "open
// trade" matching in AnalyticsV3.tsx (t.instrument.toUpperCase() === pair) —
// uses a slash for 6-letter pair codes ("EUR/USD", "XAU/USD", "BTC/USD") and
// bare tickers only for indices/commodities ("US30", "GOLD", "NAS100").
// Without this, a synced trade's instrument string would never match the
// chart's pair and its Entry/SL/TP lines would silently never appear.
//
// Matches a 6-letter PREFIX rather than requiring the whole string to be
// exactly 6 letters — a real E8/TradeLocker account confirmed this matters:
// broker/white-label instrument names can carry a suffix (account-type or
// route marker) that an exact-length match silently falls through on,
// leaving the symbol unslashed and permanently unmatched to any chart pair.
function normalizeInstrumentName(raw: string): string {
  const upper = raw.toUpperCase().trim();
  if (upper.includes("/")) return upper;
  const match = upper.match(/^([A-Z]{6})/);
  if (match) {
    const code = match[1];
    return `${code.slice(0, 3)}/${code.slice(3)}`;
  }
  return upper;
}

/**
 * Syncs one TradeMirror account's linked TradeLocker account into the Trade
 * Log. Safe to call repeatedly (e.g. a manual "Sync Now" button) — already-
 * tracked positions are only updated, never re-inserted.
 */
export async function syncTradeLockerAccount(accountId: string): Promise<TlSyncResult> {
  const result: TlSyncResult = { opened: 0, closed: 0, updated: 0, split: 0, errors: [] };
  // Local calendar days touched by any trade this sync closes/creates with a
  // closedAt — daily_stats (which the Dashboard and Calendar panel actually
  // read, not the trades table directly) is a derived aggregate that has to
  // be explicitly recalculated after writing trades, same as the normal
  // Trade Log save path (src/lib/tradeSave.ts's finishTradeSave) already
  // does. Without this, synced trades existed in the DB but never showed up
  // anywhere that reads daily_stats.
  const touchedDays = new Set<string>();

  const profile = await getAccountProfile(accountId);
  if (!profile?.tradelockerAccountId || !profile?.tradelockerAccNum) {
    result.errors.push("No TradeLocker account is linked to this TradeMirror account yet — link one in Settings first.");
    return result;
  }
  const tlAccountId = profile.tradelockerAccountId;
  const accNum = profile.tradelockerAccNum;

  let positions: TlRow[] = [];
  let openOrders: TlRow[] = [];
  let instruments: TlInstrument[] = [];
  try {
    [positions, openOrders, instruments] = await Promise.all([
      invoke<TlRow[]>("tradelocker_get_positions", { accountId: tlAccountId, accNum }),
      invoke<TlRow[]>("tradelocker_get_orders", { accountId: tlAccountId, accNum }),
      invoke<TlInstrument[]>("tradelocker_get_instruments", { accountId: tlAccountId, accNum }),
    ]);
  } catch (err) {
    result.errors.push(String(err));
    return result;
  }

  const instrumentName = new Map(instruments.map((i) => [String(i.tradableInstrumentId), i.name]));
  const orderById = new Map(openOrders.map((o) => [String(o.id), o]));
  const db = getDb();

  // Lazily fetched and shared by both the partial-close check below and the
  // full-closure loop further down, so a sync with neither doesn't pay for it.
  let history: TlRow[] | null = null;
  async function getHistory(): Promise<TlRow[]> {
    if (history === null) {
      try {
        history = await invoke<TlRow[]>("tradelocker_get_orders_history", { accountId: tlAccountId, accNum });
      } catch (err) {
        result.errors.push(String(err));
        history = [];
      }
    }
    return history;
  }

  // Recognizes a line this sync (in any past or current version) writes
  // automatically, vs. the user's own commentary — used to migrate stray
  // auto-generated lines that older code wrote into technicalNotes (before
  // syncNotes existed) out into syncNotes where they belong.
  function isSyncGeneratedLine(line: string): boolean {
    return (
      line.startsWith("[Estimated P&L") || // dead feature — see isEstimateLine below
      line.startsWith("[P&L estimate unavailable") ||
      line.startsWith("[Partial close ") || // superseded format, pre-dates leg-splitting
      line.startsWith("Partial close leg") ||
      line.startsWith("P&L for the closed portion not captured")
    );
  }

  // The P&L auto-estimate (tickCost, then lotSize-based contract math) was
  // tried and abandoned — confirmed wrong against known-real TradeLocker Net
  // P&L values, with no further data source available to fix it. The user
  // now enters P&L/fees manually. These lines are actively deleted (not
  // migrated) wherever they're found, rather than left around as clutter.
  function isEstimateLine(line: string): boolean {
    return line.startsWith("[Estimated P&L") || line.startsWith("[P&L estimate unavailable");
  }

  // All "Filled" orders against this position on the reducing side (opposite
  // the position's own side), oldest first — a position can accumulate
  // several of these over time (one or more partial closes, then the final
  // close), and TradeLocker's own journal shows exactly this: one entry per
  // reducing fill, sharing the same entry price/time but each with its own
  // exit price/time/size. Mirrored here rather than collapsing to "the
  // latest fill" so the Trade Log matches what the broker itself shows.
  function findAllReducingFills(rows: TlRow[], positionId: string, positionSide: "long" | "short"): TlRow[] {
    const reducingSide = positionSide === "long" ? "sell" : "buy";
    const candidates = rows.filter(
      (o) => String(o.positionId) === positionId && String(o.status) === "Filled" && String(o.side).toLowerCase() === reducingSide
    );
    candidates.sort((a, b) => (toNum(a.lastModified) ?? toNum(a.createdDate) ?? 0) - (toNum(b.lastModified) ?? toNum(b.createdDate) ?? 0));
    return candidates;
  }

  // A reducing fill is "already recorded" once a trades row exists with the
  // deterministic id this sync gives every split-leg row (see
  // createSplitLegTrade below) — checked against the row's own id rather
  // than tradeRef so tradeRef stays free to always display the broker
  // Position ID (never an order id) on every row this sync writes.
  async function tradeExistsForOrderId(brokerPositionId: string, orderId: string): Promise<boolean> {
    const rows = await db.select().from(trades).where(eq(trades.id, `t-tl-${brokerPositionId}-${orderId}`)).limit(1);
    return rows.length > 0;
  }

  // Shared by both the partial-close-while-still-open path and the
  // final-closure path below — each needs "every reducing fill against this
  // position that doesn't have a Trade Log row yet," oldest first.
  async function findUnrecordedReducingFills(
    rows: TlRow[], positionId: string, positionSide: "long" | "short"
  ): Promise<TlRow[]> {
    const fills = findAllReducingFills(rows, positionId, positionSide);
    const alreadyRecorded = await Promise.all(fills.map((f) => tradeExistsForOrderId(positionId, String(f.id))));
    return fills.filter((_, i) => !alreadyRecorded[i]);
  }

  // Best-effort compensating cleanup for a partial tradeIdeas -> trades ->
  // executions insert failure. There's no real DB transaction available here
  // (Drizzle over this app's sqlite-proxy driver has no db.transaction()
  // anywhere in the codebase), so without this, a failure partway through
  // that sequence leaves a tradeIdeas row committed with nothing else —
  // every future sync retries the identical insert and hits a permanent
  // primary-key conflict, silently and forever failing to reconcile that
  // position. Deleting is safe even for a row that was never created (a
  // DELETE with no match is a no-op), so this unconditionally attempts every
  // table regardless of how far the failed insert sequence actually got.
  async function rollbackPartialInsert(ideaId: string, tradeId: string): Promise<void> {
    try { await db.delete(executions).where(eq(executions.tradeId, tradeId)); } catch { /* best-effort */ }
    try { await db.delete(trades).where(eq(trades.id, tradeId)); } catch { /* best-effort */ }
    try { await db.delete(tradeIdeas).where(eq(tradeIdeas.id, ideaId)); } catch { /* best-effort */ }
  }

  // Creates one Trade Log row for a single reducing fill — a completed leg
  // of a position that was (or is still being) closed in pieces. Entry/SL/TP
  // are shared with the parent position; size and exit are this fill's own.
  // pnl/fees are intentionally left unset — TradeLocker's API exposes
  // neither, and an auto-estimate was tried and abandoned as unfixably wrong
  // (see isEstimateLine above); the user enters these manually now.
  async function createSplitLegTrade(params: {
    brokerPositionId: string; fill: TlRow; symbol: string; side: "long" | "short";
    entryPrice: number | null; stopPrice: number | null; targetPrice: number | null; openedAtIso: string;
  }): Promise<void> {
    const { brokerPositionId, fill, symbol, side, entryPrice, stopPrice, targetPrice, openedAtIso } = params;
    const orderId = String(fill.id);
    const legQty = toNum(fill.filledQty);
    const legExitPrice = toNum(fill.avgPrice);
    const legClosedAt = msToStorageZone(fill.lastModified) ?? msToStorageZone(fill.createdDate) ?? nowStorageZone();
    const note = "Partial close leg — split from a larger position closed in pieces on TradeLocker.";

    await db.insert(trades).values({
      id: `t-tl-${brokerPositionId}-${orderId}`,
      accountId, openedAt: openedAtIso,
      instrument: symbol, side,
      entryPrice: entryPrice ?? undefined,
      stopPrice: stopPrice ?? undefined,
      targetPrice: targetPrice ?? undefined,
      size: legQty ?? undefined,
      closedAt: legClosedAt,
      exitPrice: legExitPrice ?? undefined,
      tradeRef: brokerPositionId,
      syncNotes: note,
    });
    touchedDays.add(legClosedAt.slice(0, 10));
  }

  // ── Create or update Trade Log entries for currently-open positions ──
  for (const pos of positions) {
    const brokerPositionId = String(pos.id);
    const rawName = instrumentName.get(String(pos.tradableInstrumentId)) ?? `#${pos.tradableInstrumentId}`;
    const symbol = normalizeInstrumentName(rawName);
    const side: "long" | "short" = String(pos.side).toLowerCase() === "sell" ? "short" : "long";
    const entryPrice = toNum(pos.avgPrice);
    const qty = toNum(pos.qty);
    const openedAtIso = msToStorageZone(pos.openDate) ?? nowStorageZone();

    const slOrder = pos.stopLossId ? orderById.get(String(pos.stopLossId)) : null;
    const tpOrder = pos.takeProfitId ? orderById.get(String(pos.takeProfitId)) : null;
    const stopPrice   = slOrder ? (toNum(slOrder.stopPrice) ?? toNum(slOrder.price)) : null;
    const targetPrice = tpOrder ? (toNum(tpOrder.price) ?? toNum(tpOrder.stopPrice)) : null;

    const existing = await db.select().from(executions)
      .where(and(
        eq(executions.accountId, accountId),
        eq(executions.broker, "tradelocker"),
        eq(executions.brokerPositionId, brokerPositionId),
      ))
      .limit(1);

    if (existing.length === 0) {
      const ideaId  = `idea-tl-${brokerPositionId}`;
      const tradeId = `t-tl-${brokerPositionId}`;
      try {
        await db.insert(tradeIdeas).values({
          id: ideaId, symbol, direction: side, orderType: "market",
          intendedEntry: entryPrice ?? undefined,
          intendedStop: stopPrice ?? undefined,
          intendedTarget: targetPrice ?? undefined,
          lifecycleState: "open",
          disciplineState: "Synced from TradeLocker — opened outside TradeMirror's planning flow.",
          createdAt: openedAtIso,
        });
        await db.insert(trades).values({
          id: tradeId, accountId, openedAt: openedAtIso,
          instrument: symbol, side,
          entryPrice: entryPrice ?? undefined,
          stopPrice: stopPrice ?? undefined,
          targetPrice: targetPrice ?? undefined,
          size: qty ?? undefined,
          tradeRef: brokerPositionId,
        });
        await db.insert(executions).values({
          id: `exec-${brokerPositionId}`, tradeIdeaId: ideaId, accountId, tradeId,
          broker: "tradelocker", brokerPositionId, status: "open",
          entryPrice: entryPrice ?? undefined,
          stopPrice: stopPrice ?? undefined,
          targetPrice: targetPrice ?? undefined,
          quantity: qty ?? undefined,
          openedAt: openedAtIso,
        });
        result.opened++;
      } catch (err) {
        result.errors.push(`Position ${brokerPositionId}: ${String(err)}`);
        await rollbackPartialInsert(ideaId, tradeId);
      }
    } else {
      // Already tracked and still open — refresh SL/TP in case they were
      // changed directly on the broker platform since the last sync, and
      // re-normalize the symbol too: a row created before a normalizer fix
      // (or before /trade/config's instrument metadata was fully resolved)
      // would otherwise stay wrong forever, since this is the only place
      // an already-tracked row's fields ever get touched again.
      const exec = existing[0];
      if (exec.status === "open" && exec.tradeId) {
        // A partial close leaves the position id unchanged and still in the
        // open-positions list — it only shows up as a smaller quantity than
        // last synced. Mirrors TradeLocker's own journal: split off a
        // separate Trade Log row for each reducing fill not already
        // recorded, sized and priced to that specific fill, and keep this
        // row representing whatever's still actually open.
        const EPS = 1e-9;
        const isPartialClose = exec.quantity != null && qty != null && qty < exec.quantity - EPS;
        if (isPartialClose) {
          const pendingFills = await findUnrecordedReducingFills(await getHistory(), brokerPositionId, side);
          for (const fill of pendingFills) {
            try {
              await createSplitLegTrade({ brokerPositionId, fill, symbol, side, entryPrice, stopPrice, targetPrice, openedAtIso });
              result.split++;
            } catch (err) {
              result.errors.push(`Position ${brokerPositionId} split leg ${String(fill.id)}: ${String(err)}`);
            }
          }
        }

        await db.update(trades).set({
          instrument: symbol,
          // Refreshed every sync (not just at initial insert) because the
          // broker recomputes avgPrice whenever the trader adds to this
          // position — without this, entryPrice went stale forever the
          // moment a position was scaled, corrupting every downstream P&L/
          // R-multiple calculation for the rest of its life.
          entryPrice: entryPrice ?? undefined,
          stopPrice: stopPrice ?? undefined,
          targetPrice: targetPrice ?? undefined,
          size: qty ?? undefined, // broker-reported current remaining size — authoritative
        }).where(eq(trades.id, exec.tradeId));
        await db.update(executions).set({
          entryPrice: entryPrice ?? undefined,
          stopPrice: stopPrice ?? undefined,
          targetPrice: targetPrice ?? undefined,
          quantity: qty ?? undefined,
        }).where(eq(executions.id, exec.id));
        result.updated++;
      }
    }
  }

  // ── Backfill positions that were opened AND closed entirely between two
  // syncs (or before the very first sync ever ran) ──
  // The loop above only ever discovers a position by seeing it in the
  // currently-open positions list, and the closure-detection loop below only
  // ever closes a position this sync already knows about (tracked via an
  // executions row). A trade that round-tripped open-to-closed inside that
  // gap was never open at the moment of any sync, so neither loop ever sees
  // it — it's simply missing, with no error to report. This reconstructs
  // those from order history: any positionId that appears in filled history
  // but has neither a live position nor an existing executions row.
  {
    const trackedRows = await db.select({ brokerPositionId: executions.brokerPositionId }).from(executions)
      .where(and(eq(executions.accountId, accountId), eq(executions.broker, "tradelocker")));
    const trackedPositionIds = new Set(trackedRows.map((r) => r.brokerPositionId).filter((id): id is string => id != null));
    const openPositionIdSet = new Set(positions.map((p) => String(p.id)));

    const filledByPosition = new Map<string, TlRow[]>();
    for (const row of await getHistory()) {
      if (String(row.status) !== "Filled") continue;
      const pid = row.positionId != null ? String(row.positionId) : null;
      if (!pid || trackedPositionIds.has(pid) || openPositionIdSet.has(pid)) continue;
      if (!filledByPosition.has(pid)) filledByPosition.set(pid, []);
      filledByPosition.get(pid)!.push(row);
    }

    for (const [brokerPositionId, fills] of filledByPosition) {
      fills.sort((a, b) => (toNum(a.createdDate) ?? 0) - (toNum(b.createdDate) ?? 0));
      const openingSide = String(fills[0].side).toLowerCase();
      const side: "long" | "short" = openingSide === "sell" ? "short" : "long";
      const entryFills = fills.filter((f) => String(f.side).toLowerCase() === openingSide);
      const exitFills  = fills.filter((f) => String(f.side).toLowerCase() !== openingSide);
      // No reducing fill yet means this position is still genuinely open but
      // absent from the live positions list for some other reason (stale
      // read, race with the broker) — safer to leave it alone this sync than
      // guess at a close that hasn't happened, since it'll be picked up
      // correctly next time either way.
      if (exitFills.length === 0) continue;

      const entryQty = entryFills.reduce((sum, f) => sum + (toNum(f.filledQty) ?? 0), 0);
      const entryPrice = entryQty > 0
        ? entryFills.reduce((sum, f) => sum + (toNum(f.avgPrice) ?? 0) * (toNum(f.filledQty) ?? 0), 0) / entryQty
        : toNum(entryFills[0].avgPrice);

      const rawName = instrumentName.get(String(fills[0].tradableInstrumentId)) ?? `#${fills[0].tradableInstrumentId}`;
      const symbol = normalizeInstrumentName(rawName);
      const openedAtIso = msToStorageZone(entryFills[0].createdDate) ?? msToStorageZone(entryFills[0].lastModified) ?? nowStorageZone();

      const finalExit = exitFills[exitFills.length - 1];
      const earlierExits = exitFills.slice(0, -1);
      const closedAtIso = msToStorageZone(finalExit.lastModified) ?? msToStorageZone(finalExit.createdDate) ?? nowStorageZone();
      const exitPrice = toNum(finalExit.avgPrice);
      // Earlier exits get split off into their own rows below (createSplitLegTrade,
      // each sized to its own fill) — this row's own size must be only what
      // its own final fill closed, not the full original entry size, or the
      // split leg(s) and the main row double-count the quantity already
      // accounted for in the split-off leg(s).
      const earlierExitQty = earlierExits.reduce((sum, f) => sum + (toNum(f.filledQty) ?? 0), 0);
      const finalLegQty = Math.max(0, entryQty - earlierExitQty);

      const ideaId  = `idea-tl-${brokerPositionId}`;
      const tradeId = `t-tl-${brokerPositionId}`;
      let coreInsertOk = false;
      try {
        await db.insert(tradeIdeas).values({
          id: ideaId, symbol, direction: side, orderType: "market",
          intendedEntry: entryPrice ?? undefined,
          lifecycleState: "closed",
          disciplineState: "Synced from TradeLocker — opened and closed outside TradeMirror's planning flow, reconstructed from order history because it was already closed the first time TradeMirror saw this account.",
          createdAt: openedAtIso,
          closedAt: closedAtIso,
        });
        await db.insert(trades).values({
          id: tradeId, accountId, openedAt: openedAtIso,
          instrument: symbol, side,
          entryPrice: entryPrice ?? undefined,
          size: finalLegQty || undefined,
          closedAt: closedAtIso,
          exitPrice: exitPrice ?? undefined,
          tradeRef: brokerPositionId,
          syncNotes: "Backfilled from TradeLocker order history — no SL/TP available since this position had already closed before TradeMirror ever saw it open.",
        });
        await db.insert(executions).values({
          id: `exec-${brokerPositionId}`, tradeIdeaId: ideaId, accountId, tradeId,
          broker: "tradelocker", brokerPositionId, status: "closed",
          entryPrice: entryPrice ?? undefined,
          quantity: finalLegQty || undefined,
          openedAt: openedAtIso,
          closedAt: closedAtIso,
        });
        touchedDays.add(closedAtIso.slice(0, 10));
        result.opened++;
        result.closed++;
        coreInsertOk = true;
      } catch (err) {
        result.errors.push(`Position ${brokerPositionId} (backfilled from history): ${String(err)}`);
        await rollbackPartialInsert(ideaId, tradeId);
      }

      // Split-leg rows are independent of the main row above (their own id,
      // their own idempotency check) — a failure here shouldn't roll back a
      // main row that already inserted successfully, and a failure in the
      // main row above means there's nothing valid left to split legs onto.
      if (!coreInsertOk) continue;
      for (const fill of earlierExits) {
        try {
          if (await tradeExistsForOrderId(brokerPositionId, String(fill.id))) continue;
          await createSplitLegTrade({
            brokerPositionId, fill, symbol, side,
            entryPrice, stopPrice: null, targetPrice: null, openedAtIso,
          });
          result.split++;
        } catch (err) {
          result.errors.push(`Position ${brokerPositionId} split leg ${String(fill.id)}: ${String(err)}`);
        }
      }
    }
  }

  // ── Detect closures: tracked "open" executions no longer in the open-positions list ──
  const openPositionIds = new Set(positions.map((p) => String(p.id)));
  const trackedOpen = await db.select().from(executions)
    .where(and(eq(executions.accountId, accountId), eq(executions.status, "open"), eq(executions.broker, "tradelocker")));

  const stillOpenTracked = trackedOpen.filter(
    (e) => e.brokerPositionId && !openPositionIds.has(e.brokerPositionId)
  );

  for (const exec of stillOpenTracked) {
    let closedAtIso = nowStorageZone();
    let closedAtUtcMs = Date.now(); // for cooldown math — never derive a moment back out of the naive storage string
    if (exec.tradeId) {
      const tradeRow = (await db.select().from(trades).where(eq(trades.id, exec.tradeId)).limit(1))[0];
      // Every fill except the last is an earlier partial close that hasn't
      // been split into its own row yet (e.g. the position went from open
      // straight to fully-closed between two syncs, so the "still open"
      // branch above never got a chance to split it off). The last fill is
      // what actually closes this row — matches TradeLocker's own journal:
      // one row per reducing fill, this row representing the final leg.
      const pending = tradeRow && exec.brokerPositionId
        ? await findUnrecordedReducingFills(await getHistory(), exec.brokerPositionId, tradeRow.side)
        : [];
      const finalFill = pending.length > 0 ? pending[pending.length - 1] : null;
      const earlierFills = pending.slice(0, -1);

      if (tradeRow) {
        for (const f of earlierFills) {
          try {
            await createSplitLegTrade({
              brokerPositionId: exec.brokerPositionId!, fill: f, symbol: tradeRow.instrument, side: tradeRow.side,
              entryPrice: tradeRow.entryPrice, stopPrice: exec.stopPrice, targetPrice: exec.targetPrice, openedAtIso: tradeRow.openedAt,
            });
            result.split++;
          } catch (err) {
            result.errors.push(`Position ${exec.brokerPositionId} split leg ${String(f.id)}: ${String(err)}`);
          }
        }
      }

      const exitPrice = finalFill ? toNum(finalFill.avgPrice) : null;
      if (finalFill) {
        closedAtIso = msToStorageZone(finalFill.lastModified) ?? msToStorageZone(finalFill.createdDate) ?? closedAtIso;
        closedAtUtcMs = toNum(finalFill.lastModified) ?? toNum(finalFill.createdDate) ?? closedAtUtcMs;
      }

      // pnl/fees intentionally left unset — see the note on createSplitLegTrade above.
      // tradeRef is deliberately NOT touched here — it was set to the broker
      // Position ID when this row was created (open-positions loop above)
      // and stays that way for the row's whole lifecycle; the closing fill
      // has its own order id, which is never what should show as this
      // trade's Trade ID/Ref.
      await db.update(trades).set({
        closedAt: closedAtIso,
        exitPrice: exitPrice ?? undefined,
      }).where(eq(trades.id, exec.tradeId));
      touchedDays.add(closedAtIso.slice(0, 10));

      if (tradeRow && looksLikeStopOut(tradeRow.side, exec.stopPrice, exitPrice)) {
        await recordStopOutCooldown({
          executionId: exec.id,
          accountId,
          stopOutAtMs: closedAtUtcMs,
          cooldownHours: profile.cooldownHours ?? 12,
        });
      }
    }
    await db.update(executions).set({
      status: "closed",
      closedAt: closedAtIso,
    }).where(eq(executions.id, exec.id));
    result.closed++;
  }

  // ── Housekeeping pass over every closed trade this account has: move any
  // sync-generated lines that strayed into the user's own technicalNotes
  // over to syncNotes, repair rows written before the storage-zone fix
  // existed, and re-validate daily_stats. Runs every sync (not just on
  // rows freshly closed this pass) so nothing is stuck unrepaired forever.
  const closedTrades = await db.select().from(trades)
    .where(and(eq(trades.accountId, accountId), isNotNull(trades.closedAt), isNotNull(trades.exitPrice)));
  for (const t of closedTrades) {
    // One-time repair: earlier versions of this sync wrote its own
    // auto-generated lines (partial-close leg notices, P&L estimate debug)
    // into technicalNotes, which is meant for the user's own commentary —
    // move any such lines already sitting there into syncNotes instead.
    // Estimate lines specifically are deleted rather than migrated: the
    // auto-estimate was tried and abandoned as unfixably wrong (see
    // isEstimateLine above), so there's nothing worth keeping in either
    // field. Harmless to re-check every sync: once a row is clean, there's
    // nothing left to move or strip.
    const technicalLines = (t.technicalNotes ?? "").split("\n");
    const strayedSyncLines = technicalLines.filter((l) => isSyncGeneratedLine(l) && !isEstimateLine(l));
    const syncLines = (t.syncNotes ?? "").split("\n").filter((l) => l.length > 0 && !isEstimateLine(l));
    const needsCleanup = strayedSyncLines.length > 0
      || technicalLines.some(isSyncGeneratedLine)
      || (t.syncNotes ?? "").split("\n").some(isEstimateLine);
    if (needsCleanup) {
      const remainingTechnicalNotes = technicalLines.filter((l) => !isSyncGeneratedLine(l)).join("\n").trim();
      const cleanedSyncNotes = [...syncLines, ...strayedSyncLines].filter(Boolean).join("\n");
      await db.update(trades).set({
        technicalNotes: remainingTechnicalNotes || null,
        syncNotes: cleanedSyncNotes || null,
      }).where(eq(trades.id, t.id));
      t.technicalNotes = remainingTechnicalNotes || null;
      t.syncNotes = cleanedSyncNotes || null;
    }

    // Repair rows written before the storage-zone fix above existed — they
    // have a UTC "...Z" closedAt/openedAt instead of the naive
    // America/New_York string the rest of the app expects, which is exactly
    // what made recalculateDailyStats silently miss them. A future sync
    // can't otherwise touch these again once closed, so this has to run
    // every time and fix them in place, not just going forward.
    let fixedClosedAt = t.closedAt!;
    let fixedOpenedAt = t.openedAt;
    let needsDateFix = false;
    if (fixedClosedAt.endsWith("Z")) {
      const ms = Date.parse(fixedClosedAt);
      if (Number.isFinite(ms)) { fixedClosedAt = msToStorageZone(ms) ?? fixedClosedAt; needsDateFix = true; }
    }
    if (fixedOpenedAt.endsWith("Z")) {
      const ms = Date.parse(fixedOpenedAt);
      if (Number.isFinite(ms)) { fixedOpenedAt = msToStorageZone(ms) ?? fixedOpenedAt; needsDateFix = true; }
    }
    if (needsDateFix) {
      await db.update(trades).set({ closedAt: fixedClosedAt, openedAt: fixedOpenedAt }).where(eq(trades.id, t.id));
      t.closedAt = fixedClosedAt;
      t.openedAt = fixedOpenedAt;
    }

    // Re-validate daily_stats for every closed trade's day on every sync, not
    // just ones touched by fresh activity this run — touchedDays otherwise
    // only gets one chance to fire (the exact sync that first detects a
    // closure), and if anything ever went wrong in that one narrow window,
    // there was no way for the day to ever get recalculated again.
    if (t.closedAt) touchedDays.add(t.closedAt.slice(0, 10));
  }

  for (const day of touchedDays) {
    await recalculateDailyStats(accountId, day);
  }
  if (touchedDays.size > 0) {
    await updateAccountBalance(accountId);
  }

  if (result.opened > 0 || result.closed > 0 || result.updated > 0 || result.split > 0) {
    tradeEvents.notify();
  }
  return result;
}
