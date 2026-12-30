# TradeMirror — Project Status

Last updated: 2026-12-30 (America/New_York). This is the initial verified Codex handover baseline. See [DECISIONS.md](DECISIONS.md), [ROADMAP.md](ROADMAP.md), and [SESSION_LOG.md](SESSION_LOG.md) for decisions, next priorities, and session history.

## Mission and ownership

TradeMirror is a local-first desktop trading intelligence and psychology-first operating system, not an autonomous trading system. Geoff owns the vision, risk/trading decisions and final approvals. Codex is now the primary development assistant; Claude's historical documentation remains intact. Analytics V3 is the development and validation environment. Preserve the existing UI and architecture; validation and measurable edge precede automation.

## Architecture and key files

| Layer | Current implementation |
|---|---|
| App shell and navigation | `src/App.tsx`, `src/components/layout/`; lazy-loaded Dashboard, Trade Log, Analytics V3, Settings |
| Frontend | React 19, TypeScript, Tailwind CSS 4, Vite 7, Lightweight Charts, Recharts |
| Desktop/backend | Rust, Tauri 2, `src-tauri/src/lib.rs` (IPC, initialization, market data, process lifecycle) |
| Market data and persistence | `src-tauri/src/oanda_client.rs`, `candle_store.rs`; OANDA mid OHLCV, SQLite `candles_v3` |
| Technical indicators | `src-tauri/src/indicators.rs` is the intended authoritative engine; `scoring/` provides trend, momentum, structure, regime and synthesis outputs |
| Analytics | `src/pages/AnalyticsV3.tsx` (large existing page); `src/lib/supplyDemand.ts`, `trendlines.ts`, `brain/synthesis.ts`; chart/analysis/replay validation |
| Database | `src/db/index.ts`, `schema.ts`, `queries.ts`, `migrations.ts`, `DatabaseProvider.tsx`; Tauri SQL/Drizzle SQLite proxy plus Rust `rusqlite` |
| Broker read-only integration | `src-tauri/src/tradelocker_client.rs`, `oanda_account.rs`; `src/lib/tradelockerSync.ts`, `oandaSync.ts`, Settings manual synchronization |
| Trading/discipline | `src/lib/riskEngine.ts`, `tradeSave.ts`, `timezone.ts`, `serverTime.ts`, `tradeFormat.ts`; `src/components/analytics/TradeTabPanel.tsx` |
| Alerts | `TradeMirror_Alert_Test/price_alert.py`, `src/components/panels/AlertsPanel.tsx`, Analytics V3 and Tauri supervisor; OANDA stream/poll → JSON state/log → Telegram and in-app notifications |
| News/macroeconomics | `src-tauri/src/economic_events_store.rs`, `treasury_auctions_store.rs`, news/calendar commands in `lib.rs`; ForexLive, FXStreet RSS, Forex Factory calendar feed, TreasuryDirect |
| Backtesting | `src-tauri/src/backtest.rs`, CLI `src-tauri/src/bin/backtest.rs`, M15/M5 backfill CLIs |

Intended architecture: OANDA → one candle store → one indicator engine → structured outputs → Analytics V3, alerts and future validated consumers. Current implementation still has parallel OANDA fetches, UI-side calculations and separate Python indicator/zone calculations. Consolidate incrementally, without rebuilding the UI or prematurely expanding the platform.

## Feature inventory

Status describes implementation observed in source, not new runtime acceptance testing.

| System | Status and scope |
|---|---|
| Dashboard | Implemented: account/portfolio, statistics, equity, calendar, drawdown/target gauges, risk calculator, session clocks, psychology/quotes, fatigue timer |
| Trade Log | Implemented: manual/synced records, journaling, entry/exit/SL/TP/size, net P&L/fees, MAE/MFE, screenshots/descriptions, account archive/export |
| Settings | Implemented: account selection/profiles, display preferences, broker links/Sync Now, quotes, export, archive/balance reset |
| Analytics V3 | Implemented: 1M/5M/15M/1H/4H/1D/1W live charts; single/quad, drawing tools (trendlines, rays, rectangles, Fibonacci, Gann, text), magnet/layers/persistence, chart screenshots, indicator views and multi-TF stacks, OR/session boxes, pivots, zones/reversal filters, macro overlays |
| Backend indicators | Implemented: SMA/EMA, RSI9/14, MACD, ADX/DMI, ATR, Bollinger/Keltner, Ichimoku, Stoch RSI, CCI, historical volatility, pivots; structured scoring and D/H4/H1 synthesis. Partial: some fields are stubs and implementations are duplicated. |
| Market structure | Implemented in UI and Rust scoring: fractal swings, HH/HL/LH/LL, BOS/CHOCH and state; not yet one shared, validated output |
| Regime detection | Implemented in UI and Rust; existing five-state classification uses ADX/DI and ATR/BB ratios, UI adds smoothing. Requires consolidated descriptive states and explicit uncertainty. |
| Supply/demand/reversals | Implemented: FVG origin, impulse/displacement, prior structure break, tap tracking; candle pattern and location filters. Detailed spec: `supply_demand_zones.md`, `candlestick_reversal_logic_spec.md`. Duplicate Python port needs parity testing. |
| Alerts | Integrated companion process; above/below/crosses, RSI crossings, RSI-confirmed MACD histogram crossing, S/D reversal; active/paused/triggered management, Telegram, in-app toast/sound, JSON logging. No dedicated application-wide history view; shared outputs not yet authoritative. |
| Broker integration | Read-only OANDA/TradeLocker account and market data; manual Sync Now; no order submission/modification/cancellation path in main app |
| Trade planning/copy trade | Planning/validation only: one parent trade idea, per-account execution rows, independent risk quantities, chart SL/TP/entry preview; no live submission |
| Risk engine | Foundational: per-account risk, daily/static buffer, one active idea, mandatory stop and persistent post-stop-out cooldown. Incomplete firm-specific/floating-risk accounting; manual point-value sizing. |
| Backtesting | Prototype: EUR/USD D and M15/M5 CLI, shared computed candles, next-open entry, one position at a time, ATR target/trail, spread, R metrics and in-/out-of-sample split; MTF aggregation. Not verified production replay. |
| Paper trading / live execution / ML | Deferred; no validated automated trading engine. Historical positioning feature was removed by migration 6. |

### Alert conditions and runtime

S/D reversal tiers: 1 = 1H reversal / Daily zone; 2 = 15M / 4H; 3 = 5M / 1H. Python fetches candles and detects patterns against live-recomputed zones; settings are mirrored from UI to local `reversal_settings.json`. RSI/MACD poll and S/D poll run every 60 seconds; S/D uses completed bars, while RSI/MACD intentionally includes the forming bar. Price stream uses mid prices and directional arming/cross detection. UI polls JSON status every 10 seconds while Analytics is mounted. Tauri manages Python startup/restart/shutdown, with uncommitted Windows child-lifecycle protection. Alert state and history are separate local JSON files; SQLite `alerts` exists but is not the companion's active store. Do not assume alerts run after the app closes; verify lifecycle first.

## Database baseline (read-only checkpoint, 2026-12-30)

- Windows: `%APPDATA%/com.geoff.trademirror/trademirror.db`; macOS: `~/Library/Application Support/com.geoff.trademirror/trademirror.db` (resolve actual app data path on target machine).
- Windows file existed (195,371,008 bytes, approximately 186 MiB) with existing WAL/SHM. The handover inspected an immutable, query-only SQLite checkpoint without reading its WAL; findings are not guaranteed to reflect the newest WAL-backed state. No migration or data write was executed by Codex.
- Checkpoint had 342,153 market candles: 22,153 daily across 43 instruments, 80,000 EUR/USD M15, 240,000 EUR/USD M5. Intraday timestamps span March 2023–May 25, 2026; EUR/USD daily last timestamp December 10, 2026. AUD/JPY daily last timestamp December 8, 2026. This is not proof of seamless coverage/current data. Live chart availability is wider than persisted history; startup daily sync fetches 500 EUR/USD bars and other pairs sync on selection; backfill CLIs target EUR/USD only.
- `_sqlx_migrations` ledger showed successful versions 1–10, including `purge_eurusd_daily_date_bug`. The migration SQL is still untracked in this source tree; it must accompany any future authorized commit/transfer. The same checkpoint showed the newer unique execution index `(account_id, broker, broker_position_id)`, zero duplicate position groups for that key and zero closed trades with legacy UTC `Z` closing timestamps. Zero NULL P&L values do not demonstrate complete broker reconciliation because P&L defaults to zero.
- Principal tables: `accounts`, `account_profiles`, `trades`, `trade_images`, `trade_journal`, `daily_stats`, `quotes`, `inspiration_folders`, `fatigue_settings`, `app_settings`, `trade_ideas`, `executions`, `cooldowns`, `candles_v3`, `alerts`, `economic_events`, `treasury_auctions`. Rust migrations (`src-tauri/migrations/*.sql`) and frontend raw-SQL migrations (`src/db/migrations.ts`) both participate in schema management. No direct database edits from code review.
- Candle key is `(symbol, timeframe, date)`; intraday backfill explicitly substitutes full timestamp for `date`. Preserve this until an approved schema change. OANDA daily dates represent forex business dates, not raw UTC opening dates.

### Trade and risk business logic

See [DECISIONS.md](DECISIONS.md) for permanent timezone, P&L, reconciliation and risk rules. Broker account sync is manual. TradeLocker sync reads current positions/orders/history and reconstructs positions/partial legs, including entirely between-sync trades. TradeLocker net P&L/fees are not reliably supplied by the existing API path; estimates were abandoned, and the broker CSV/manual entry is authoritative. OANDA sync reads broker `realizedPL` for detected closures; current history endpoint is capped at 50 closed trades. Daily stats are close-date/calendar based; the dashboard's current trading-day P&L/risk boundary can differ and is derived from broker server day. Account balance is starting balance plus net stored P&L, with payout reset adjusting the anchor. Risk validation measures a proposed dollar risk against the smallest applicable limit; current stop-out detection is a heuristic, not a confirmed close reason.

## Git and active work

Prior to memory creation: `main` at `45d36791bca2d691451d038528841ed3a254a22a`, tracking `origin/main` with no locally reported divergence (no remote fetch). 21 modified tracked files, 3 untracked, 0 staged; tracked diff +1,395/−173 lines; `git diff --check` clean. See 2026-12-30 entry in [SESSION_LOG.md](SESSION_LOG.md) for exact working-tree groups. The four memory documents and AGENTS addition are new authorized documentation work, not previous Claude changes.

Recent commits: `45d3679` calendar layout; `9162763` alert lifecycle/E8 day P&L/TradeLocker fixes; `4c9ec6d` broker integration/risk/alerts/analytics; `18ae620` Settings and timezone; `725d131` drawings/reversals; `7f9cb1c` macOS portability; `d5b9b35` quad/session/news/treasury; `f6dc10c` news lines and performance.

Local preservation: 23 additional Claude worktrees (22 dirty), no worktree HEAD has a commit unreachable from `main`; one stash (`48856f8`). An older worktree `suspicious-elion-11180a` has untracked `src-tauri/src/live_engine.rs` and edits to integrate an experimental live candle engine. Do not infer they are merged or discard them. Separate worktree diffs include sidebar/analytics/layout, candle handling and supervisor changes. Do not clean/prune or rely on a Git push alone to preserve this local-only work.

## Known issues and technical debt

Severity is initial triage from source inspection, not runtime reproduction. Address within approved scope and test before marking resolved.

| ID / priority | Finding and evidence |
|---|---|
| TM-01 critical | `lib.rs:get_candles_v3` falls back to demo rows on empty/error; Analytics also has static synthesis fallback. Real research must visibly separate stale/missing/demo data from validated data. |
| TM-02 high | Rust `indicators.rs`, Python `compute_ema_series`/`compute_rsi_series`/`compute_macd_histogram`, and UI `computeEMA`, BB/Ichimoku/regime/structure/zone logic overlap. Validate parity before consolidation. |
| TM-03 high | `price_alert.py` creation-time guards compare candle **open** timestamp against alert creation (`evaluate_rsi_and_macd_alerts`, `evaluate_sd_reversal_alerts`); risk of missing an alert created during the candle that closes afterward. Establish deliberate live/closed semantics. |
| TM-04 high | Python `save_json_file` and Tauri `write_text_file` write shared alert JSON separately; in-process locks do not ensure cross-process atomicity or prevent stale overwrite. Review lifecycle, idempotency and concurrency. |
| TM-05 high | TradeLocker P&L/fees may be absent but defaults are zero; avoid treating unknown P&L as confirmed zero. Reconstruct partial legs and reconcile broker CSV without losing journals. |
| TM-06 high | `src/db/migrations.ts:runMigrations` catches all errors; recurring migration statements include exit-price backfill and index drop/create. Migration 10 deletes EUR/USD daily rows once; verify backup/ledger and restoration before any run on another DB. |
| TM-07 high | Rust `oanda_client.rs:RawCandle` omits provider completion flag; `parse_f64` falls back to 0.0. Validate OHLC, timestamps, missing bars and eligibility, and distinguish provisional data. |
| TM-08 high | Some deterministic broker trade/idea/execution primary IDs omit account identity (`tradelockerSync.ts`, `oandaSync.ts`); cross-account collision risk remains despite broker-aware unique index. Multi-insert compensation is not atomic. |
| TM-09 medium | `queries.ts:recalculateDailyStats` currently sets `maxDrawdown = avgLoss`, not chronological peak-to-trough drawdown. Trade counts/profit factor edge cases also need tests. |
| TM-10 medium | Early indicator seed values are backfilled from later observations; warm-up boundaries must prevent look-ahead. Persisted indicator versions and replay window parity need verification. |
| TM-11 medium | `indicators.rs` still outputs stub `rsi_trend = FLAT`, `inside_bar = false`, `rsi_divergence = false`. Existing scoring confidence is magnitude, not calibrated probability. |
| TM-12 medium | Analytics V3 is ~17k lines; frequent overlapping fetch/poll paths and UI-side logic add maintenance/performance cost. Preserve user-visible layout while improving internal boundaries gradually. |
| TM-13 review | Tauri has broad asset/file access and `csp: null`; generic file read/write commands and development-path Python spawn need least-privilege/packaged portability review. Credentials and ignored runtime files must never be committed. |
| TM-14 review | Risk checks are approximate (realized daily P&L, starting-balance static usage, no total floating exposure or complete instrument-spec table); no live order submission should be enabled until validated. |
| TM-15 review | No established automated regression suite was found in handover; no build/tests run. Documentation contains legacy alert, architecture and time-zone descriptions; treat current code and approved decision records as authoritative for status. |
| TM-16 review | OANDA sync only reconciles known open trades with a limited recent closed-history fetch; verify between-sync openings/closures, data completeness, and error behavior before trusting full journals. |

## Immediate handoff / portability

1. Replacement OANDA token obtained by Geoff after revocation of the old token. On 2026-12-30, Geoff replaced the first-line token in `~/.trademirror/oanda-api-key.txt`; Codex updated only `OANDA_API_TOKEN` in `TradeMirror_Alert_Test/.env`, verified both effective credential sources match and preserved all other companion settings. Initial Geoff-run local account-list tests returned HTTP 401 on live and practice. Geoff identified and corrected a transcription error; Codex re-synchronized and verified the corrected token match. Geoff subsequently reported the desktop verification was working. Agent-side network calls remained blocked; this is user-reported successful local verification, not independently observed runtime app testing. No app or alert process was launched/restarted by Codex. A legacy ignored credential file exists in `docs/` and was not modified. Provision securely on each machine; Rust caches the key per process and Python reads environment at startup. Do not record credential values in docs or Git.
2. Before moving to MacBook, obtain an authorized recoverable source checkpoint, preserve uncommitted changes/worktrees/stash, and independently back up the database (consistently including committed WAL content), screenshots and applicable local runtime settings/alerts. Verify transfer, commit status and target app data paths before launch. Credentials must be separately provisioned, not copied through Git. Do not open the application just to inspect it: startup can run migrations, market-data sync and the alert companion.
3. After transfer and credential setup, follow [ROADMAP.md](ROADMAP.md). No feature or runtime fix was approved in this documentation task.

## Source documentation

**Device-aware UI (2026-12-30):** The approved DESKTOP/MACBOOK profiles are implemented in the shared native/frontend layout infrastructure. `DESKTOP` defaults on Windows; `MACBOOK` defaults on macOS, with a persistent local `~/.trademirror/device.json` override. Native startup logs the resolved profile, and the frontend applies it before the first render. MACBOOK-specific responsive sizing retains the Dashboard grid, reflows Analytics chart toolbars and panels, scrolls bounded content, and pins the existing planning-only action within its panel. No risk/indicator/broker/database behavior was changed. Four Rust tests, TypeScript check, production build and isolated actual React/Chromium checks for both profiles passed. See [DEVICE_LAYOUT.md](DEVICE_LAYOUT.md) for configuration and validation; native Windows/MacBook WebView acceptance remains outstanding. Source changes are uncommitted on the handoff branch.

**Memory automation (2026-12-30):** Desktop Codex CLI 0.180.0 supports the three project-local hooks. Geoff installed `.codex/hooks.json` (verified byte-for-byte match with the tested template) and explicitly trusted SessionStart, Stop and SessionEnd; the CLI showed each active. All 12 isolated hook invocations passed again. After a read-only CLI test turn and normal exit, Codex independently verified an actual ignored checkpoint with event SessionEnd, unchanged HEAD, zero staged monitored files and no pending memory. The checkpoint retains only the latest event, so actual SessionStart and Stop dispatch were not independently observed separately after exit; their handlers passed isolated tests and are active. MacBook setup/trust and runtime checks remain outstanding. See [setup guide](../tools/project_memory/README.md) and session log. No application code changed.

**Desktop-to-MacBook checkpoint (2026-12-30):** [MACBOOK_TRANSFER.md](MACBOOK_TRANSFER.md) is the next-session recovery guide. Geoff created and pushed the 33-file source checkpoint to `handoff/desktop-2026-12-30`, commit `f10e536c9afad3a37d3b0f1f1df506e743142a05`. Codex independently compared the GitHub branch with the local commit: identical, 0 ahead/0 behind. Main remains `45d36791bca2d691451d038528841ed3a254a22a`; both Claude local settings files were intentionally excluded. The code checkpoint preserves unfinished development, not a validated release. Geoff reported copying runtime files and that the corrected independent 7-Zip archive integrity test returned Everything is Ok (agent cannot inspect E: directly). Keep the archive and desktop originals. Mac repository/restore, database and Windows image paths, separate companion .env, app localStorage, TradeLocker keyring, hooks and toolchain/runtime validation remain outstanding. Do not launch the Mac app before those checks and authorization.

`AGENTS.md` defines rules; `Project.md` is the master historical project design; `CLAUDE.md` retains former assistant rules; `PriceAlertsEngine.md` and `docs/Alerts/` preserve historical alert design. Additional specs: `docs/trade_logging_guide.md` (legacy portions superseded by current timestamp/position-ID rules), `docs/supply_demand_zones.md`, `docs/candlestick_reversal_logic_spec.md`, `docs/Bot/Bot_Workflow.md`, `docs/Bot/Premortem_Report.txt`, `docs/General AI/TradeMirror_Roles_and_Workflow.md`. Historical PDFs and document-generator sources remain in place. PDFs were not independently extracted in full during the initial review. Keep older knowledge rather than deleting it; record conflicts and superseding decisions in DECISIONS.md.
