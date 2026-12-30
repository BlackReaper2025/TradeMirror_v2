import { and, eq, ne, notExists } from "drizzle-orm";
import { getDb } from "../db/index";
import { tradeIdeas, trades, executions } from "../db/schema";

// A position number is unique only within a broker account. Keep the broker's
// original number in tradeRef and brokerPositionId for display and matching.
export function positionIds(broker: "oanda" | "tradelocker", accountId: string, positionId: string) {
  const key = [broker, accountId, positionId].map(encodeURIComponent).join(":");
  return { ideaId: "idea:" + key, tradeId: "trade:" + key, executionId: "exec:" + key };
}

// The SQL proxy doesn't support multi-statement transactions. If an insert
// fails, undo only rows inserted by this call. A duplicate must never remove
// an existing execution, a trade with a journal, or another account's data.
export async function insertBrokerPosition(
  idea: typeof tradeIdeas.$inferInsert,
  trade: typeof trades.$inferInsert,
  execution: typeof executions.$inferInsert,
) {
  const db = getDb();
  await db.insert(tradeIdeas).values(idea);
  let tradeInserted = false;
  try {
    await db.insert(trades).values(trade);
    tradeInserted = true;
    await db.insert(executions).values(execution);
  } catch (error) {
    if (tradeInserted) {
      await db.delete(trades).where(and(eq(trades.id, trade.id), eq(trades.accountId, trade.accountId)));
    }
    await db.delete(tradeIdeas).where(eq(tradeIdeas.id, idea.id));
    throw error;
  }
}

// A copied idea stays active until its last execution closes. A separate
// cooldown still gates planning after a stop-out.
export async function closeSettledIdea(ideaId: string, closedAt: string) {
  const db = getDb();
  const outstanding = db.select({ id: executions.id }).from(executions).where(and(
    eq(executions.tradeIdeaId, ideaId), ne(executions.status, "closed"),
  ));
  await db.update(tradeIdeas).set({ lifecycleState: "closed", closedAt }).where(and(
    eq(tradeIdeas.id, ideaId), eq(tradeIdeas.lifecycleState, "open"), notExists(outstanding),
  ));
}
