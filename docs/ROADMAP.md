# TradeMirror — Development Roadmap

Updated 2026-12-30. Priorities derive from `AGENTS.md`, `Project.md` and the verified handover. This is a proposed execution sequence, not authorization to edit code, migrate a database, commit, push or conduct live operations. Geoff approves individual changes. See [PROJECT_STATUS.md](PROJECT_STATUS.md) for issue IDs and [DECISIONS.md](DECISIONS.md) for guardrails.

## Current milestone: portable, recoverable development baseline

- [x] Read-only handover of code, documentation, Git and immutable database checkpoint.
- [x] Establish persistent startup/close memory documents; preserve historical Claude documentation.
- [x] Prepare and locally test portable memory lifecycle hook commands, deduplication and metadata checkpoints.
- [x] Desktop: confirm Codex CLI 0.180.0 supports hooks, install the matching project configuration, explicitly trust all three hooks, pass isolated lifecycle tests and independently verify the actual SessionEnd checkpoint.
- [ ] Verify MacBook hook trust and actual lifecycle dispatch. CLI and project configuration were checked. Continue manual memory maintenance. See the [setup guide](../tools/project_memory/README.md).
- [x] Rotate the revoked OANDA credential locally in both existing backend and companion runtime sources; matching effective configuration verified, other settings preserved.
- [x] Verify OANDA authentication and market data read access. Mac streaming was confirmed during pre-install checks. Live broker reconciliation is a separate gate.
- [x] Review and explicitly checkpoint the primary working-tree source changes, including migration 10, memory and hook configuration. Geoff pushed the 33-file dedicated handoff branch and Codex independently confirmed GitHub matches local commit `f10e536`; main unchanged.
- [ ] Validate recovery of archived Claude worktrees, stash and both excluded local settings files when needed. Do not automatically merge, clean or discard unfinished work.
- [x] Inventory actual desktop runtime files, app data, linked worktrees, stash, secret mechanisms and portability issues; prepare encrypted backup and explicit Git checkpoint commands in [MACBOOK_TRANSFER.md](MACBOOK_TRANSFER.md).
- [x] Create encrypted independent desktop archive containing repository/worktrees/stash, runtime files, DB/WAL/SHM and screenshots; user screenshot confirms successful creation.
- [x] Verify archive integrity using 7-Zip 18.05 without the bare test `-p` switch; Geoff reported the corrected test returned Everything is Ok. Agent cannot independently access E:.
- [x] Validate the authorized Mac data merge using a consistent SQLite snapshot with WAL, image linkage checks, rollback rehearsal and final database comparison. Preserve the excluded desktop history and private backups.
- [x] Verify the Mac checkout, local runtime, release build, installation path and companion. The Mac integration checkpoint `81543a4` was verified on GitHub. See [MACBOOK_TRANSFER.md](MACBOOK_TRANSFER.md).
- [x] Record the Mac build, migration ledger, data integrity, isolated layout and read-only integration baselines in [SESSION_LOG.md](SESSION_LOG.md).
- [ ] Complete remaining native acceptance on both platforms using [DEVICE_LAYOUT.md](DEVICE_LAYOUT.md). Mac launch, navigation, chart and capture checks passed. Windows native acceptance and the final Mac-only notification flow still need validation.

## Immediate development phase — stabilize the foundation

Follow this order, keeping tasks surgical and preserving functional UI. Issues are tracked in PROJECT_STATUS.md.

1. **App and data stabilization** (TM-01, 06, 07, 12, 13, 15): distinguish unavailable/demo/provisional/stale candles; validate UTC/business-date rules, OHLC constraints, completion, duplicates, expected gaps and warm-up; review migration safeguards, startup/process behavior and fetch performance. Establish deterministic fixtures and safe isolated test data before any migration test.
2. **Trading journal and reconciliation** (TM-05, 08, 09, 16): validate latest TradeLocker changes against verified records, multi-account identity, partial closes, between-sync trades, P&L/fee semantics, daily/server-day DST boundaries and drawdown calculation. Preserve journal/screenshot linkage and account isolation. Check OANDA read-only history limitations. No trade-log rewriting without approval.
3. **Shared indicator engine** (TM-02, 10, 11): validate Rust formula/seed/displacement conventions against reference fixtures and prefix replay; define availability/eligibility and structured output contract. Make existing UI a faithful consumer; remove duplicate calculations only with proven visual/behavioral parity. Do not build parallel pipelines.
4. **Market structure and regime** (TM-02, 12): provide reusable confirmed swing/BOS/CHOCH/HH/HL/LH/LL states, and descriptive trending/ranging/unclear outputs; reconcile current five-state UI and Rust logic without redesigning panels. Document/validate historical as-of confirmation and non-repainting behavior.
5. **Alerts and notification routing** (TM-03, 04): stabilize current price/RSI/MACD/S/D evaluator and lifecycle; exact alert-created-vs-candle-close semantics, atomic state updates, idempotency, no stale or duplicate triggers, zone/pattern settings parity, app-wide monitoring/history. Consume shared candle/indicator/structure outputs; add future EMA/ADX/ATR/Bollinger/Keltner/structure alert conditions only after this gate.
6. **Structured and observable outputs**: expose numerical values, directional states, trend strength, normalized values, volatility/regime and alert-ready conditions with unavailable/unclear metadata. Keep confidence explicitly descriptive, not an uncalibrated probability or execution permission. Validate all consumers against the same snapshots.

**Acceptance gate:** documented test fixtures/results for candle/indicator correctness, migration safety, alert timing/delivery, journal and risk math; no silent data substitution; existing Dashboard, Trade Log and Analytics V3 UI behavior preserved. Open defects or unsupported data explicitly documented. No live broker order actions.

## Post-validation stabilization

- [ ] Validate replay reproducibility: prefix-only computation, completed-bar MTF availability, drawdown and cost semantics, stable input/output versions, live/replay comparison and audit trail.
- [ ] Validate one narrow strategy with explicitly approved instrument/timeframe/rules, reliable spread/slippage/fees, sealed out-of-sample data, no look-ahead or inflated scoring. Do not assume the existing EUR/USD CLI prototype or historical studies establish an edge.
- [ ] Validate a paper-trading workflow, metrics, discipline rules, position sizing and broker-specific risk controls, with manual review of skipped and executed signals.
- [ ] Review the risk foundation's gaps (TM-14), including floating exposure, trailing/static/daily prop-firm limits, real contract specs, account-specific risk and protective lockouts. Planning output remains informational.

## Later, explicitly gated expansion

Only after the foundation and measurable research/paper-trading evidence are approved: fuller multi-timeframe storage/architecture, strategy engine, complete risk engine, mature backtesting and paper trading, intelligence center, then limited manually confirmed execution with kill switch and broker-confirmed safeguards. Autonomous execution, deep strategy automation, utility scoring expansion and ML remain deferred. Do not revive removed/experimental systems or broaden scope solely because they exist in historical plans or old worktrees.

## Operating rule

Prioritize correctness, recoverability, explainability and measurable validation over additional features. Before each task check current status and recorded decisions; obtain approval for scope, then record the result and any unresolved issues in the session log. Leave the next task precise enough for a new conversation to resume without chat history.
