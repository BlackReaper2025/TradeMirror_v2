# TradeMirror — Project Status

Last updated: 2026-12-30 (America/New_York). The current MacBook handoff below supersedes the early desktop baseline and pre-install holds. See [DECISIONS.md](DECISIONS.md), [ROADMAP.md](ROADMAP.md), and [SESSION_LOG.md](SESSION_LOG.md) for decisions, next priorities, and session history.

## Current MacBook handoff

- Resume in `~/Desktop/TradeMirror_v2` on `macbook/integration-2026-12-30`. Use the branch tip with the visual update, bundled Geist font and indicator layout checks, following the Mac integration commit `81543a4`. Preserve the local macOS release instructions and private settings. See the [session log](SESSION_LOG.md) for the handoff.
- The visual update follows the Local Biz Legends dark theme. Selected headings and labels in the sidebar, Settings and the Analytics toolbar use local Geist. Analytics also uses Geist for indicator group headings, card names, subtitles, badge labels and strategy status text, including Favorites and expanded views. Scores, prices, timeframes and counts retain the original type. The original text metrics determine toolbar button sizes, card widths and line breaks. Compact subtitles follow the existing one- or two-line limit on resize. Dashboard headings and risk labels use Geist at widths of 1680 CSS pixels and above to keep compact controls in place. Body text retains the original font. Price changes and P&L use green for gains, red for losses and gray for flat values. The optional Blue / Purple chart palette remains available.
- The production build, 43 JavaScript tests and both isolated layout profiles passed. After authorized transfer, verify the native Windows layout at full and reduced widths. Check subtitle wrapping, toolbar and badge alignment, price colors and both linked Structure headers. Confirm only one machine is monitoring.
- The signed `/Applications/trademirror.app` and its alert companion were running at close. At the last alert settings check, Mac notifications were enabled and Telegram was off. See D-028 and D-029 for repeat touches, direction and local delivery. An earlier build delivered an authorized numbered test on both channels. The final direction and Mac-only display changes passed isolated tests.
- Next alert check, if authorized, is one Mac-only Test with Telegram off. Verify one system banner with the level, touch number and approach direction, no in-app card or duplicate sound, and unchanged live counters. Actual repeat hits and the 6 PM New York rollover remain unverified in live operation.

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
| Alerts | `TradeMirror_Alert_Test/price_alert.py`, `src/components/panels/AlertsPanel.tsx`, Analytics V3 and Tauri supervisor; OANDA stream/poll → JSON state/log → Telegram, in-app and native Mac notifications |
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
| Alerts | Integrated companion process; above/below/crosses/touches, RSI crossings, RSI-confirmed MACD histogram crossing, S/D reversal; active/paused/triggered management, Telegram, in-app toast/sound, Mac notifications and JSON logging. No dedicated application-wide history view; shared outputs not yet authoritative. |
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
- `_sqlx_migrations` ledger showed successful versions 1–10, including `purge_eurusd_daily_date_bug`. Migration 10 was subsequently committed with the desktop handoff. Do not rerun the purge on the merged Mac database. The same checkpoint showed the newer unique execution index `(account_id, broker, broker_position_id)`, zero duplicate position groups for that key and zero closed trades with legacy UTC `Z` closing timestamps. Zero NULL P&L values do not demonstrate complete broker reconciliation because P&L defaults to zero.
- Principal tables: `accounts`, `account_profiles`, `trades`, `trade_images`, `trade_journal`, `daily_stats`, `quotes`, `inspiration_folders`, `fatigue_settings`, `app_settings`, `trade_ideas`, `executions`, `cooldowns`, `candles_v3`, `alerts`, `economic_events`, `treasury_auctions`. Rust migrations (`src-tauri/migrations/*.sql`) and frontend raw-SQL migrations (`src/db/migrations.ts`) both participate in schema management. No direct database edits from code review.
- Candle key is `(symbol, timeframe, date)`; intraday backfill explicitly substitutes full timestamp for `date`. Preserve this until an approved schema change. OANDA daily dates represent forex business dates, not raw UTC opening dates.

### Trade and risk business logic

See [DECISIONS.md](DECISIONS.md) for permanent timezone, P&L, reconciliation and risk rules. Broker account sync is manual. TradeLocker sync reads current positions/orders/history and reconstructs positions/partial legs, including entirely between-sync trades. TradeLocker net P&L/fees are not reliably supplied by the existing API path; estimates were abandoned, and the broker CSV/manual entry is authoritative. OANDA sync reads broker `realizedPL` for detected closures; current history endpoint is capped at 50 closed trades. Daily stats are close-date/calendar based; the dashboard's current trading-day P&L/risk boundary can differ and is derived from broker server day. Account balance is starting balance plus net stored P&L, with payout reset adjusting the anchor. Risk validation measures a proposed dollar risk against the smallest applicable limit; current stop-out detection is a heuristic, not a confirmed close reason.

## Historical desktop Git baseline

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
| TM-04 high | 2026-12-30 mitigation. Tauri and Python now lock `alerts.lock` and atomically replace alert state. Row edits preserve engine-owned fields. Cross-process crash recovery and Windows runtime validation remain open. |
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

## Original desktop handoff and portability notes

1. Replacement OANDA token obtained by Geoff after revocation of the old token. On 2026-12-30, Geoff replaced the first-line token in `~/.trademirror/oanda-api-key.txt`; Codex updated only `OANDA_API_TOKEN` in `TradeMirror_Alert_Test/.env`, verified both effective credential sources match and preserved all other companion settings. Initial Geoff-run local account-list tests returned HTTP 401 on live and practice. Geoff identified and corrected a transcription error; Codex re-synchronized and verified the corrected token match. Geoff subsequently reported the desktop verification was working. Agent-side network calls remained blocked; this is user-reported successful local verification, not independently observed runtime app testing. No app or alert process was launched/restarted by Codex. A legacy ignored credential file exists in `docs/` and was not modified. Provision securely on each machine; Rust caches the key per process and Python reads environment at startup. Do not record credential values in docs or Git.
2. Before moving to MacBook, obtain an authorized recoverable source checkpoint, preserve uncommitted changes/worktrees/stash, and independently back up the database (consistently including committed WAL content), screenshots and applicable local runtime settings/alerts. Verify transfer, commit status and target app data paths before launch. Credentials must be separately provisioned, not copied through Git. Do not open the application just to inspect it: startup can run migrations, market-data sync and the alert companion.
3. After transfer and credential setup, follow [ROADMAP.md](ROADMAP.md). No feature or runtime fix was approved in this documentation task.

## Source documentation

**Device-aware UI (2026-12-30):** The approved DESKTOP/MACBOOK profiles are implemented in the shared native/frontend layout infrastructure. `DESKTOP` defaults on Windows; `MACBOOK` defaults on macOS, with a persistent local `~/.trademirror/device.json` override. Native startup logs the resolved profile, and the frontend applies it before the first render. MACBOOK-specific responsive sizing retains the Dashboard grid, reflows Analytics chart toolbars and panels, scrolls bounded content, and pins the existing planning-only action within its panel. No risk/indicator/broker/database behavior was changed. Four Rust tests, TypeScript check, production build and isolated actual React/Chromium checks for both profiles passed. See [DEVICE_LAYOUT.md](DEVICE_LAYOUT.md) for configuration and validation; native Windows/MacBook WebView acceptance remains outstanding. The layout changes were published at `41d937c`.

**Memory automation (2026-12-30):** Desktop Codex CLI 0.180.0 supports the three project-local hooks. Geoff installed `.codex/hooks.json` (verified byte-for-byte match with the tested template) and explicitly trusted SessionStart, Stop and SessionEnd; the CLI showed each active. All 12 isolated hook invocations passed again. After a read-only CLI test turn and normal exit, Codex independently verified an actual ignored checkpoint with event SessionEnd, unchanged HEAD, zero staged monitored files and no pending memory. The checkpoint retains only the latest event, so actual SessionStart and Stop dispatch were not independently observed separately after exit; their handlers passed isolated tests and are active. On MacBook, Codex CLI 0.180.0-alpha.5.1 and a matching project hook file were verified. Trust and dispatch remain unverified. No local hook checkpoint was present. See [setup guide](../tools/project_memory/README.md) and session log. No application code changed.

**Desktop-to-MacBook checkpoint (2026-12-30):** [MACBOOK_TRANSFER.md](MACBOOK_TRANSFER.md) is the next-session recovery guide. Geoff created and pushed the 33-file source checkpoint to `handoff/desktop-2026-12-30`, commit `f10e536c9afad3a37d3b0f1f1df506e743142a05`. Codex independently compared the GitHub branch with the local commit: identical, 0 ahead/0 behind. Main remains `45d36791bca2d691451d038528841ed3a254a22a`; both Claude local settings files were intentionally excluded. The code checkpoint preserves unfinished development, not a validated release. Geoff reported copying runtime files and that the corrected independent 7-Zip archive integrity test returned Everything is Ok (agent cannot inspect E: directly). Keep the archive and desktop originals. Mac repository/restore, database and Windows image paths, separate companion .env, app localStorage, TradeLocker keyring, hooks and toolchain/runtime validation remain outstanding. Do not launch the Mac app before those checks and authorization.

`AGENTS.md` defines rules; `Project.md` is the master historical project design; `CLAUDE.md` retains former assistant rules; `PriceAlertsEngine.md` and `docs/Alerts/` preserve historical alert design. Additional specs: `docs/trade_logging_guide.md` (legacy portions superseded by current timestamp/position-ID rules), `docs/supply_demand_zones.md`, `docs/candlestick_reversal_logic_spec.md`, `docs/Bot/Bot_Workflow.md`, `docs/Bot/Premortem_Report.txt`, `docs/General AI/TradeMirror_Roles_and_Workflow.md`. Historical PDFs and document-generator sources remain in place. PDFs were not independently extracted in full during the initial review. Keep older knowledge rather than deleting it; record conflicts and superseding decisions in DECISIONS.md.

### MacBook integration • 2026-12-30

The published device layout checkpoint is `41d937c`. The Mac integration retains its SQLite favorites and slideshow folder, chart redraw and selection fixes, cached calendar, single-install updater and tests. New builds use Apple Keychain support, a bundled Mac Python companion script and a private interpreter in Application Support. The companion reads the same home files as Tauri on macOS. Windows retains its existing dotenv flow. The desktop checkpoint's legacy migration 10 must only run after checking the ledger and preserving valid daily history. Following explicit approval, the live Mac database and alert files passed comparison to the rehearsed merge. All original Mac accounts remain inactive with their balances unchanged. There are no trades or broker links. The original database file now has the v10 ledger. Keep the previous build closed. See SESSION_LOG.md for verification. Native deployment and live integration tests remain separate.

### MacBook validation • 2026-12-30

Phases 7 and 8 passed the available pre-install checks. OANDA read access, streaming prices, the Sheets connector and Telegram bot and chat identification passed. The Mac has no saved TradeLocker sign-in. The alert engine received no live events for processing. Broker reconciliation and risk logic ran only with synthetic data. Keep the old app closed pending deployment. See the session log for native and delivery checks still outstanding.

### MacBook release • 2026-12-30

Phases 9 and 10 are complete. The updated app has replaced the old installation in Applications. Earlier pre-install holds are historical. The integration and release fixes are published at `81543a4`. The Dashboard displays quotes without requiring an active account. Settings and the sidebar distinguish inactive accounts from loading. On macOS, the chart camera uses the current WebKit view for single and four-chart previews. Other platforms retain DOM capture.

The installed app passed native launch, chart, screenshot preview and navigation checks. The private Mac data and runtime are independent of the transfer drive. The initial release checks excluded notification delivery, live broker sync and TradeLocker sign-in. See the subsequent alert checks below. See [the release entry](SESSION_LOG.md) for coverage and remaining checks.

### Mac app icon • 2026-12-30

The installed Mac release uses the approved lime chart and violet reflection in `src-tauri/icons/icon.icns` and matching PNGs. The existing Dock shortcut resolves to the single installation in Applications. At the icon update, the rollback archive contained the earlier release with the original icon.

### Reopening the workspace • 2026-12-30

The main window uses Tauri window state to remember size, position, maximization and fullscreen on a normal quit. First launch defaults to fullscreen. Display preferences save as they change. They include the active page and sidebar, Dashboard calendar selection and equity interval, Settings tab, Trade Log scroll, Analytics panel visibility, expanded indicator, calendar tab and filters, and scroll positions in Analytics, Favorites and Strategies. Quad View remembers the lock, pairs, timeframes and individual tile toolbars. A matching chart restores zoom, manual price scale and the RSI divider. Historical views use a candle timestamp when available. A chart at the right edge follows new bars. Forms, confirmations, temporary menus and live data are excluded. See D-024.

### Analytics toolbar • 2026-12-30

The chart toolbar stays on one row. Chart displays the active timeframe. Click it to choose from 1W, 1D, 4H, 1H, 15M, 5M and 1M. Selecting one closes the popup and saves the choice. Quad View uses the same popup with a value-only button and respects the tile lock. Click Supply / Demand for five timeframe switches, tapped-zone visibility and fade duration. Click Trend Lines for seven timeframe switches, line counts and colors. Both buttons list enabled timeframes from longest to shortest and show only the label when none are selected. Narrow layouts shorten labels or use icons for adjacent tools.

The bell immediately left of the Snapshot divider opens Alerts for the current instrument. Quad View uses the primary chart’s instrument. The bell turns yellow when at least one alert for that instrument is enabled and watching. The existing ten-second refresh picks up triggers even during unsaved edits. The popup grows and shrinks with its rows up to 92% of the window height. Longer lists scroll below the header and price level controls. Close the dialog with Escape, the close button or a click outside.

**Activate all four** enables Yesterday High, Yesterday Low, Last Week High and Last Week Low for the selected instrument. Each stays on until switched off or removed. Use its On/Off switch individually or **Turn all off** for the full set. Re-enabling reuses the existing rows and route preferences. Custom alerts keep their existing one-shot behavior.

At 6 PM America/New_York, the companion refreshes enabled targets from the latest completed daily and weekly midpoint candles and resets each touch count. It catches up after sleep, restart or reactivation. Failed refreshes retry with stale targets suspended. Each new midpoint touch or crossing is counted separately. Repeated quotes at a held level count once. Each notification names the instrument, preset, touch number, approach direction, target and observed price. Preset and custom touches use the previous quote’s side even on a gap through a level. A first observation at the level shows Direction unknown. See D-028.

On the MacBook, macOS handles local delivery for tests and market hits. The bell and counts update without an in-app alert card or playback. The gear offers Mac and Telegram. New alerts default to Mac delivery. Older alerts without a Mac preference inherit their in-app choice. An explicit Mac off stays off. The first preset activation or Enable Mac notifications requests permission. Notification Settings opens macOS. DESKTOP retains the in-app option. Keep TradeMirror running. See D-029.

**Test** sits immediately left of **Telegram**. It previews a labeled Yesterday High second touch from below for the selected instrument, using its active level or a sample price. Tests leave real touch counts and history unchanged. The Telegram switch applies to every instrument, including existing and new alerts. Turning it off pauses Telegram for tests and triggers. Individual route selections, Mac alerts and in-app delivery remain intact. The local boolean in `~/.trademirror/telegram-alerts.json` defaults to on when absent. Both senders check it before sending. Read errors pause Telegram.

Mac notification permission was granted and confirmed in TradeMirror and System Settings on 2026-12-30. TradeMirror’s macOS alert style is Persistent on this Mac. Banners stay until dismissed independently of the alert’s on/off state. The local Mac build signs the full app ad hoc. The updater verifies the sealed bundle and its signing identifier before replacement. See D-026. The authorized Test button check produced both a native TradeMirror banner and a Telegram notification on the Mac. Automatic market-triggered delivery remains untested.

**Alerts → Mac Sound…** opens the native sound picker. By default each alert keeps its own sound, with the two-tone Chime for Test and unspecified sounds. Save a preset, a Mac sound or a mono/stereo file shorter than 30 seconds to override all native TradeMirror sounds on this Mac, including Test. Preview is local. A saved override uses the same file and player as Preview after macOS accepts a silent banner and reports notifications and sound enabled. App playback may still be audible when Focus hides a banner. Choose **Use each alert’s sound** to restore system-managed sound delivery. Telegram and Desktop in-app sounds remain independent. Disabling Mac notifications does not restore the MacBook’s in-app card or fallback sound.

The Mac preference uses TradeMirror’s local defaults. A selected external sound is saved as a uniquely named PCM WAV in `~/Library/Sounds`. Leave user audio and preferences off Git. If the copy disappears, delivery falls back to the alert’s own sound. TradeMirror registers Apple’s app notification settings callback. On this Mac the Notifications pane showed only the sound switch, with no link or picker.

The chart follows the instrument bar directly. The AI Synthesis panel and its divider are removed. The shared analytics result colors the instrument status dots. Older layouts skip both retired pinned slots and retain indicator order.

On MACBOOK, opening the lower panels leaves 60% of viewport height for the chart, bounded to 220–740 pixels. Favorites follows immediately below. The calendar and drawing tools scroll within the available chart height. Verified in the installed app with a populated Economic Calendar.

RSI 14 starts in a resizable pane below price, above the time axis. The initial split is 80% price and 20% RSI for a single chart. Quad View keeps its 75% / 25% split. The chart Indicators menu controls it independently of the lower indicator cards. Single-chart visibility persists in `tm_chart_view_settings.showRsi14`. Quad tiles use their local or locked toolbar controls. Prices and RSI use the same timestamped batch from `get_live_candles` with the engine's Wilder RSI. The first fourteen bars have no reading. The engine supplies the dashed amber five-bar average after five valid readings. The chart’s blue RSI line is 1 px and shares its shading with the cards below. The 40–60 center uses the chosen preview B tint (#d2def0 at 8.2% opacity). The 30–40 and 60–70 bands use the same color at 2% opacity. The layout fixture samples rendered pixels to check contrast. Outside 30–70 the background stays clear. The default 20–80 range expands for extremes. The pane shares pan, zoom and crosshair with price. Drag its divider to resize it.

### Analytics indicator favorites and strategies • 2026-12-30

Click a lower group header or focus it and press Enter or Space to collapse or reopen its cards. All groups default to open. Either **Price Structure** or **Regime & Structure** toggles both groups in their shared row. If the two previous settings disagree, both start open. Favorites and the other categories toggle independently. The local workspace remembers these choices across instruments, navigation and restarts. The divider below the chart toggles the entire area and preserves those choices.

Favorites shows live copies of any of the 57 lower cards. Use a star on a card or its expanded view, or the searchable + picker. Yellow means selected. With two or more favorites, drag a six-dot handle along the row or focus it and press Left or Right. The row scrolls at its edges during a drag. Escape cancels. Selection and order save locally across instruments in `tm_analytics_favorite_indicators`, independently of the original grid and sidebar instruments.

Strategies has 35 stacks in one horizontally scrollable row, with previous and next buttons and a visible range. The original eight keep their IDs and rules. RSI Stack is now labeled RSI 14 Stack. The new stacks cover the other indicator cards, individual moving averages, Stoch RSI, historical volatility and session VWAP. Each reads the existing computed candle cache across seven timeframes. Expand for the applicable rules. A dash means no reading, including daily and weekly VWAP and averages with insufficient history. For ATR and historical volatility, the colors describe volatility changes. The previous grid order loads with new slots inserted after the original eight stacks.

RSI (9) and RSI (14) show the same faint outer bands, softly tinted center and labeled 40 and 60 guides in the original cards, Favorites and expanded views. Existing levels, scales and calculations are unchanged.
