// ─── AccountSummaryPanel ──────────────────────────────────────────────────────
// Combined module: Account Balance (top) + Today's P&L + Stats with toggle.
// Replaces the two separate AccountBalance and StatsPanel cards with one
// integrated panel that spans both visual areas.
import { useState } from "react";
import { TrendingUp, TrendingDown, Trophy, Activity, Layers } from "lucide-react";
import { Panel } from "../ui/Panel";
import type { Account, AccountProfile, TodayLiveStats, AllTimeStats } from "../../db/queries";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtUSD(n: number, dec = 2) {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD",
    minimumFractionDigits: dec, maximumFractionDigits: dec,
  }).format(n);
}

function fmtStat(n: number, prefix = "") {
  return `${prefix}$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

// ─── Stats toggle ─────────────────────────────────────────────────────────────

type StatPeriod = "All Time" | "Monthly" | "Weekly" | "Today";
const PERIODS: StatPeriod[] = ["All Time", "Monthly", "Weekly", "Today"];

// ─── Props ────────────────────────────────────────────────────────────────────

interface Props {
  account:        Account | null;
  accountProfile: AccountProfile | null;
  todayStats:     TodayLiveStats;
  allTimeStats:   AllTimeStats;
  monthlyStats:   AllTimeStats;
  weeklyStats:    AllTimeStats;
  todayFullStats: AllTimeStats;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function AccountSummaryPanel({
  account, accountProfile, todayStats, allTimeStats, monthlyStats, weeklyStats, todayFullStats,
}: Props) {
  const [period, setPeriod] = useState<StatPeriod>("Today");

  if (!account) return (
    <Panel className="tm-account-summary h-full flex flex-col justify-center items-center gap-2 text-center">
      <h2 className="text-sm font-semibold">No active account</h2>
      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
        Choose Settings → Accounts → New to get started.
      </p>
    </Panel>
  );

  const s      = period === "All Time" ? allTimeStats : period === "Monthly" ? monthlyStats : period === "Weekly" ? weeklyStats : todayFullStats;

  const pnl        = s.totalPnl;
  const isPosToday = pnl >= 0;

  // ── Daily range gauge: today's P&L plotted between the daily drawdown
  // limit (loss side) and the daily target (profit side), rather than just
  // "% of target". Red/green only — no yellow, no in-between state.
  const todayPnl       = todayStats.totalPnl;
  const dailyDrawdown  = Math.max(0, accountProfile?.dailyDrawdownAmount ?? 0);
  const dailyTarget    = Math.max(0, account.dailyTarget ?? 0);
  const gaugeRange     = dailyDrawdown + dailyTarget;
  const zeroPct        = gaugeRange > 0 ? (dailyDrawdown / gaugeRange) * 100 : 0;
  const isTodayPos     = todayPnl >= 0;

  let gaugeFillLeftPct  = zeroPct;
  let gaugeFillWidthPct = 0;
  if (isTodayPos) {
    const posPct = dailyTarget > 0 ? Math.min(100, (todayPnl / dailyTarget) * 100) : 0;
    gaugeFillWidthPct = (posPct / 100) * (100 - zeroPct);
  } else {
    const negPct = dailyDrawdown > 0 ? Math.min(100, (Math.abs(todayPnl) / dailyDrawdown) * 100) : 0;
    gaugeFillWidthPct = (negPct / 100) * zeroPct;
    gaugeFillLeftPct  = zeroPct - gaugeFillWidthPct;
  }

  const gaugeTextColor = isTodayPos ? "var(--accent-text)" : "#f87171"; // matches Today P&L value styling — bar fill uses this too
  const gaugeLabel = isTodayPos
    ? (dailyTarget   > 0 ? `${Math.min(100, (todayPnl / dailyTarget) * 100).toFixed(0)}% to target` : "—")
    : (dailyDrawdown > 0 ? `${Math.min(100, (Math.abs(todayPnl) / dailyDrawdown) * 100).toFixed(0)}% of drawdown` : "—");

  const allTimeGain  = account.currentBalance - account.startingBalance;
  const allTimeIsPos = allTimeGain >= 0;
  const allTimePct   = account.startingBalance > 0
    ? ((allTimeGain / account.startingBalance) * 100).toFixed(2)
    : "0.00";

  const noData = s.tradeCount === 0;

  const statRows = [
    { icon: <Trophy size={12} />,       label: "Win Rate",      value: `${s.winRate.toFixed(0)}%`,       color: "var(--text-secondary)" },
    { icon: <TrendingUp size={12} />,   label: "Avg Win",       value: fmtStat(s.avgWin, "+"),           color: "var(--text-secondary)" },
    { icon: <TrendingDown size={12} />, label: "Avg Loss",      value: `-${fmtStat(s.avgLoss)}`,         color: "var(--text-secondary)" },
    { icon: <Activity size={12} />,     label: "Profit Factor", value: `${s.profitFactor.toFixed(2)}×`,  color: "var(--text-secondary)" },
    { icon: <TrendingUp size={12} />,   label: "Largest Win",   value: s.largestWin  > 0 ? fmtStat(s.largestWin, "+")   : "—", color: "var(--text-secondary)" },
    { icon: <TrendingDown size={12} />, label: "Largest Loss",  value: s.largestLoss > 0 ? `-${fmtStat(s.largestLoss)}` : "—", color: "var(--text-secondary)" },
    { icon: <Layers size={12} />,       label: "Total Trades",  value: `${s.tradeCount}`,                color: "var(--text-secondary)" },
  ];

  return (
    <div style={{ position: "relative", height: "100%" }}>

      {/* Border-only gradient overlay — CSS mask punches out the interior */}
      <div style={{
        position: "absolute", inset: 0, borderRadius: "14px", padding: "1.5px", pointerEvents: "none", zIndex: 1,
        background: "rgba(255,255,255,0.12)",
        WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
        WebkitMaskComposite: "xor",
        maskComposite: "exclude",
      } as React.CSSProperties} />

    <Panel state className="tm-account-summary h-full flex flex-col gap-0 p-0 overflow-hidden" style={{ border: "none", borderRadius: "14px", background: "radial-gradient(ellipse at top left, rgba(255,255,255,0.07) 0%, transparent 60%), rgba(8,12,18,0.55)", backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)", boxShadow: "none" } as React.CSSProperties}>

      {/* ══ ACCOUNT BALANCE ══════════════════════════════════════════════════ */}
      <div
        className="px-5 py-3 shrink-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        {/* Header row */}
        <div className="flex items-center justify-between mb-1">
          <div
            className="text-[14px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--text-secondary)" }}
          >
            Account Balance
          </div>
          <div
            className="flex items-center gap-1.5 px-2 py-0.5 rounded-full"
            style={{ background: "var(--accent-dim)", border: "1px solid var(--accent-border)" }}
          >
            <span className="w-1.5 h-1.5 rounded-full pulse-dot" style={{ background: "var(--accent)" }} />
            <span className="text-[10px] font-medium" style={{ color: "var(--accent-text)" }}>Live</span>
          </div>
        </div>

        {/* Account name */}
        <div className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
          {account.name} · {account.brokerOrFirm}
        </div>

        {/* Balance */}
        <div
          className="text-[38px] font-bold tabular-nums leading-none mt-2"
          style={{ color: "var(--text-primary)" }}
        >
          {fmtUSD(account.currentBalance)}
        </div>

        {/* All-time gain */}
        <div className="flex items-center gap-1.5 mt-1.5">
          {allTimeIsPos
            ? <TrendingUp size={12} style={{ color: "var(--accent)" }} />
            : <TrendingDown size={12} color="#f87171" />}
          <span
            className="text-[12px] font-medium tabular-nums"
            style={{ color: allTimeIsPos ? "var(--accent-text)" : "#f87171" }}
          >
            {allTimeIsPos ? "+" : ""}{fmtUSD(allTimeGain, 0)}
          </span>
          <span className="text-[12px]" style={{ color: "var(--text-secondary)" }}>
            ({allTimeIsPos ? "+" : ""}{allTimePct}%) all time
          </span>
        </div>
      </div>

      {/* ══ TODAY'S P&L ═══════════════════════════════════════════════════════ */}
      <div
        className="px-5 py-3 shrink-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div
          className="text-[14px] font-semibold uppercase tracking-widest mb-1"
          style={{ color: "var(--text-secondary)" }}
        >
          {period} P&amp;L
        </div>

        <div className="flex items-end gap-4">
          <div>
            <div
              className="text-[26px] font-bold tabular-nums leading-none"
              style={{ color: isPosToday ? "var(--accent-text)" : "#f87171" }}
            >
              {isPosToday ? "+" : ""}{fmtUSD(pnl)}
            </div>
            <div className="text-[11px] mt-1" style={{ color: "var(--text-secondary)" }}>
              {s.tradeCount} trades · {s.winCount}W / {s.lossCount}L
            </div>
          </div>

          {/* Daily range: drawdown limit ←→ profit target */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>Daily range</span>
              <span
                className="text-[11px] font-bold tabular-nums"
                style={{ color: gaugeTextColor }}
              >
                {gaugeLabel}
              </span>
            </div>
            <div className="relative h-1.5 rounded-full" style={{ background: "var(--border-subtle)" }}>
              <div
                className="absolute inset-y-0 rounded-full transition-all duration-500"
                style={{ left: `${gaugeFillLeftPct}%`, width: `${gaugeFillWidthPct}%`, background: gaugeTextColor }}
              />
              {/* Zero-P&L marker */}
              <div
                className="absolute top-1/2"
                style={{
                  left: `${zeroPct}%`, width: 2, height: 7,
                  background: "var(--text-muted)", opacity: 0.6,
                  transform: "translate(-50%, -50%)",
                }}
              />
            </div>
            <div className="flex items-center justify-between mt-1">
              <span className="text-[9px]" style={{ color: "var(--text-muted)" }}>
                {dailyDrawdown > 0 ? `-${fmtStat(dailyDrawdown)}` : "no DD limit"}
              </span>
              <span className="text-[9px]" style={{ color: "var(--text-muted)" }}>
                {dailyTarget > 0 ? `+${fmtStat(dailyTarget)}` : "no target"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ══ STATS WITH TOGGLE ════════════════════════════════════════════════ */}
      <div className="tm-account-stats flex-1 flex flex-col min-h-0">

        {/* Stats header + period pills */}
        <div
          className="flex items-center justify-between px-5 py-2 shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <span
            className="text-[14px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--text-secondary)" }}
          >
            Stats
          </span>

          <div
            className="flex items-center gap-0.5 p-0.5 rounded-lg"
            style={{ background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)" }}
          >
            {PERIODS.map(p => {
              const isActive = period === p;
              return (
                <button
                  key={p}
                  onClick={() => setPeriod(p)}
                  className="px-2 py-0.5 rounded-md text-[9px] font-semibold tracking-wide transition-all"
                  style={{
                    background: isActive ? "rgba(255,255,255,0.08)" : "transparent",
                    border:     isActive ? "1px solid rgba(255,255,255,0.15)" : "1px solid transparent",
                    color:      isActive ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                  onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.color = "var(--text-secondary)"; }}
                  onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.color = "var(--text-muted)"; }}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        {/* Stat rows */}
        <div className="flex-1 flex flex-col justify-center px-5 py-1 min-h-0">
          <div className="flex flex-col">
            {statRows.map((row, i) => (
              <div
                key={row.label}
                className="flex items-center justify-between py-1.5 px-1"
                style={i < statRows.length - 1 ? { borderBottom: "1px solid var(--border-subtle)" } : undefined}
              >
                <div className="flex items-center gap-2">
                  <span style={{ color: "var(--text-muted)" }}>{row.icon}</span>
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    {row.label}
                  </span>
                </div>
                <span
                  className="text-[13px] font-bold tabular-nums"
                  style={{ color: noData ? "var(--text-muted)" : row.color }}
                >
                  {noData ? "—" : row.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

    </Panel>
    </div>
  );
}

