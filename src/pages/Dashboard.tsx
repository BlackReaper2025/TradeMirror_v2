// ─── Dashboard — 12-column CSS grid collage layout ───────────────────────────
//
//  12 equal columns, 10 row tracks.
//  No margin/offset hacks — all placement via gridColumn / gridRow spans only.
//
//  AccountSummary  cols 1–3,  rows 1–5   (tall left anchor)
//  EquityChart     cols 4–9,  rows 1–4   (dominant centre-top)
//  SessionClock    cols 10–12, rows 1–3  (compact right-top)
//  QuotesPanel     cols 4–9,  rows 5–5   (shallow strip under chart)
//  FatigueTimer    cols 10–12, rows 4–5  (fills below session)
//  RiskCalc        cols 1–3,  rows 6–10  (tall left-bottom)
//  TradeLogPreview cols 4–7,  rows 6–10  (half-width centre-bottom)
//  CalendarPanel   cols 8–12, rows 6–10  (wide right-bottom)
//
//  Portfolio panel lives in the sidebar (not here).
//
import { useEffect, useState, useCallback, useRef } from "react";
import { AccountSummaryPanel }       from "../components/dashboard/AccountSummaryPanel";
import { EquityChart }               from "../components/dashboard/EquityChart";
import { SessionClockPanel }         from "../components/dashboard/SessionClockPanel";
import { QuotesPanel }               from "../components/dashboard/QuotesPanel";
import { FatigueTimer }              from "../components/dashboard/FatigueTimer";
import { RiskCalculatorPlaceholder } from "../components/dashboard/RiskCalculatorPlaceholder";
import { TradeLogPreview }           from "../components/dashboard/TradeLogPreview";
import { CalendarPanel }             from "../components/dashboard/CalendarPanel";
import { useWorkspaceState } from "../lib/workspace";
import { useDashboardData }          from "../hooks/useDashboardData";
import { useTheme }                  from "../theme/ThemeContext";
import { getTradesByDate, type Trade } from "../db/queries";
import { useDatabase }               from "../db/DatabaseProvider";

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function Dashboard() {
  const { data, loading } = useDashboardData();
  const { setThemeState } = useTheme();
  const { ready }         = useDatabase();
  const [pickedDate, setPickedDate] = useWorkspaceState<string | null>("dashboard.pickedDate", null,
    v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) ? v : undefined);
  const [selectedDate, setSelectedDate] = useState(pickedDate);
  const [selectedTrades, setSelectedTrades] = useState<Trade[]>([]);
  const userSelectedRef = useRef(false);

  useEffect(() => {
    if (!data.account || !data.todayStats) return;
    const pnl = data.todayStats.totalPnl ?? 0;
    setThemeState(pnl >= 0 ? "green" : "red");
  }, [data.account, data.todayStats, setThemeState]);

  const handleSelectDate = useCallback(async (date: string, isUserAction = true) => {
    if (isUserAction) {
      userSelectedRef.current = true;
      setPickedDate(date);
    }
    setSelectedDate(date);
    if (!data.account || !ready) return;
    try {
      const t = await getTradesByDate(data.account.id, date);
      setSelectedTrades(t);
    } catch { setSelectedTrades([]); }
  }, [data.account, ready, setPickedDate]);

  // Default to the most recent day with trade activity until the user picks a different day or logs a new trade
  useEffect(() => {
    if (userSelectedRef.current || !data.account || !ready) return;
    const lastActiveDay = data.calendarDays
      .filter(d => d.tradeCount > 0)
      .reduce((latest, d) => (!latest || d.date > latest ? d.date : latest), "");
    handleSelectDate(pickedDate ?? (lastActiveDay || todayStr()), false);
  }, [data.calendarDays, data.account, ready, handleSelectDate, pickedDate]);

  const handleTradeChanged = useCallback((opts?: { isNewTrade?: boolean; jumpToDay?: string }) => {
    if (opts?.isNewTrade) {
      setPickedDate(null);
      userSelectedRef.current = false;
      handleSelectDate(opts.jumpToDay ?? todayStr(), false);
    } else if (selectedDate) {
      handleSelectDate(selectedDate, false);
    }
  }, [selectedDate, handleSelectDate, setPickedDate]);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="text-[13px]" style={{ color: "var(--text-muted)" }}>Loading…</span>
      </div>
    );
  }

  return (
    <div
      className="tm-dashboard flex-1 overflow-hidden"
      style={{ padding: "var(--tm-page-padding, 12px 14px 14px)" }}
    >
      <div
        className="tm-dashboard-grid"
        style={{
          display: "grid",
          height: "100%",
          gridTemplateColumns: "repeat(12, minmax(0, 1fr))",
          //  r1–r3:  80px each — SessionClock (rows 1–3) = 264px (unchanged)
          //  r4:    138px   — EquityChart (rows 1–4) = 414px (+38px); FatigueTimer starts
          //  r5:     51px   — AccountSummary row 5
          //  r6:     51px   — AccountSummary ends (rows 1–6 = 540px); QuotesPanel starts
          //  r7:     51px   — QuotesPanel ends (rows 6–7 = 114px, −25%); FatigueTimer ends (rows 4–7 = 327px)
          //                   QuotesPanel center = 546px = gap center between AccountSummary/RiskCalc ✓
          //  r8–r12: 1fr    — bottom panels fill remaining space
          gridTemplateRows: "var(--tm-dashboard-rows, 80px 80px 80px 138px 51px 51px 51px repeat(5, 1fr))",
          gap: "var(--tm-panel-gap, 12px)",
        }}
      >

        {/* AccountSummary — tall left anchor, rows 1–6 */}
        <div className="tm-dashboard-card-container" style={{ gridColumn: "1 / 4", gridRow: "1 / 7" }}>
          <AccountSummaryPanel
            account={data.account}
            accountProfile={data.accountProfile}
            todayStats={data.todayStats}
            allTimeStats={data.allTimeStats}
            monthlyStats={data.monthlyStats}
            weeklyStats={data.weeklyStats}
            todayFullStats={data.todayFullStats}
          />
        </div>

        {/* EquityChart — dominant centre-top, rows 1–5 */}
        <div style={{ gridColumn: "4 / 10", gridRow: "1 / 6" }}>
          <EquityChart equityCurve={data.equityCurve} account={data.account} selectedDate={selectedDate} />
        </div>

        {/* SessionClock — compact right-top, rows 1–4 */}
        <div style={{ gridColumn: "10 / 13", gridRow: "1 / 5" }}>
          <SessionClockPanel />
        </div>

        {/* QuotesPanel — strip under equity chart, rows 6–7 (114px, center=546px aligns with AccountSummary/RiskCalc gap) */}
        <div style={{ gridColumn: "4 / 10", gridRow: "6 / 8" }}>
          <QuotesPanel quotes={data.quotes} />
        </div>

        {/* FatigueTimer — right column, rows 5–8 */}
        <div className="tm-dashboard-fatigue" style={{ gridColumn: "10 / 13", gridRow: "5 / 8", marginTop: "var(--tm-fatigue-offset, -54px)", height: "var(--tm-fatigue-height, calc(100% + 54px))" }}>
          <FatigueTimer />
        </div>

        {/* RiskCalc — tall left-bottom, rows 7–12 */}
        <div className="tm-dashboard-card-container" style={{ gridColumn: "1 / 4", gridRow: "7 / 13" }}>
          <RiskCalculatorPlaceholder />
        </div>

        {/* TradeLogPreview — half-width centre-bottom, rows 8–12 */}
        <div style={{ gridColumn: "4 / 8", gridRow: "8 / 13" }}>
          <TradeLogPreview hasAccount={!!data.account} trades={selectedTrades} selectedDate={selectedDate} onTradeChanged={handleTradeChanged} />
        </div>

        {/* CalendarPanel — wide right-bottom, rows 8–13 */}
        <div className="tm-dashboard-card-container" style={{ gridColumn: "8 / 13", gridRow: "8 / 13" }}>
          <CalendarPanel calendarDays={data.calendarDays} selectedDate={selectedDate} onSelectDate={handleSelectDate} />
        </div>

      </div>
    </div>
  );
}
