# Codex Rules — TradeMirror

# Core Rules
- Only perform the exact task requested
- Only modify the specified file
- Do not change anything else
- Preserve all functionality
- Preserve architecture consistency

---

# Persistent Project Memory (MANDATORY)

The repository is TradeMirror's durable memory. Do not rely on previous chat history or on a particular computer. Geoff is the final authority; Codex is the primary development assistant. Preserve the historical Claude Code documentation and work.

## Startup procedure for every new Codex conversation

Before development or proposing changes:

1. Confirm the current repository and working directory; read this `AGENTS.md`.
2. Read `docs/PROJECT_STATUS.md`, `docs/DECISIONS.md`, and `docs/ROADMAP.md` in full, plus the latest entries in `docs/SESSION_LOG.md` (older entries when relevant).
3. Read `Project.md`, `CLAUDE.md` (may appear as `Claude.md` on Windows), `PriceAlertsEngine.md`, and other relevant specifications when needed for the task. Historical plans are context, not proof of current implementation.
4. Inspect the current branch, HEAD, Git status, relevant diffs and existing code before editing. Identify uncommitted work and do not overwrite, reset, discard, stash, clean or merge it without Geoff's explicit authorization. Check worktree/stash state if relevant.
5. Reconcile stale documentation against the actual repository; distinguish implemented, validated, partial, planned and unknown status. If a requested change conflicts with a recorded decision or authorization, ask Geoff rather than silently changing direction.
6. Work only on the authorized task and files, following existing architecture, coding conventions and the current roadmap. Do not initiate migrations, broker sync, alert delivery, live operations, commits or pushes without appropriate authorization.

## Memory document responsibilities

- `docs/PROJECT_STATUS.md`: current architecture, implemented features, verified baseline, active work and known issues. Update after meaningful changes.
- `docs/DECISIONS.md`: significant architectural, business-logic and workflow decisions, reasons and consequences. Amend or supersede decisions with dates; do not erase history.
- `docs/ROADMAP.md`: prioritized remaining work, validation gates and deferred scope. Record changes of priority only when approved.
- `docs/SESSION_LOG.md`: dated session history, completed work, outstanding issues, test/verification results, recovery or Git state, and the recommended next step. Append concise entries; never rewrite historical outcomes.

Maintain these documents as development progresses, using verified source/Git/test evidence and explicit dates. Keep each document concise, with one authoritative location per fact and links rather than duplicated specifications. Do not treat assumptions, static review or historical test results as current runtime validation. If documentation maintenance would exceed an explicitly limited edit scope, request authorization before editing additional files; these memory rules do not override Geoff's task scope.

## Automatic memory maintenance

- For every meaningful authorized development task, maintain the relevant memory documents and append one concise session-log entry before the final response; do not wait for Geoff to remind you. Skip duplicate or purely conversational entries. The original task scope always controls whether extra documentation edits are permitted.
- Project-local lifecycle hook configuration and tests live in `tools/project_memory/` (see its README for setup). Once explicitly installed and trusted, SessionStart captures the baseline, Stop checks for unrecorded development changes and may request one bounded documentation pass, and SessionEnd saves a lightweight ignored local checkpoint. Check pending handoffs when present; treat checkpoints as change-detection metadata only, not validated documentation or backups.
- Do not rely on hook availability or success. Continue the mandatory startup and closing procedures even if hooks are unavailable, untrusted, unsupported, or fail. Never override an explicitly restricted scope, generate duplicate entries, bypass hook trust, automatically commit/push, or store sensitive values/transcripts in project memory or hook artifacts.

## End-of-session handoff

Before closing a development session, review the final diff and Git status, record meaningful changes and actual test outcomes (including tests not run), update the affected memory documents, note unresolved issues and the precise next task, and identify any preservation or cross-computer transfer requirements. Preserve unfinished work; never commit/push/reset/discard it solely to make the status clean. Ask if authorization is needed to save a checkpoint or transfer work. A new session must be able to resume from these records without prior chat history.

## Security and portability

- Never store passwords, API keys, access tokens, login details, private account identifiers, secret values, or sensitive credentials in project memory documents, logs, patches or Git.
- Keep runtime credentials and user databases outside tracked project memory. Use existing OS keyring/local secret mechanisms; do not copy credentials into Git during a machine transition. Record only the configuration mechanism, non-secret file names, and verified setup status.
- Preserve the existing desktop/macOS-compatible architecture and verify paths on the actual machine. Before migrating or launching on another computer, verify the source revision, recoverable unfinished work, required runtime data, independent backup and local credential configuration. Never assume Git includes ignored files, databases, screenshots, worktrees, local stashes or secrets.

---

# Output Rules
- While actively working on a coding task, DO NOT stream progress updates
- DO NOT describe steps, actions, or intermediate changes
- Only respond when the task is complete OR blocked
- Keep ALL responses as short and to the point as possible to conserve tokens
- DO NOT show progress text or running commentary while executing a task

Allowed responses:
- "DONE"
- A direct question if clarification is required
- A concise error or blocker message if something fails

No other output is permitted during execution

- Show only changed code
- No full file unless asked
- No explanations unless asked
- Keep responses minimal

Last line must always be:
DONE

---

# UI Protection Rules
- DO NOT modify Dashboard layout
- DO NOT rebuild Analytics V3
- DO NOT break Trade Log structure

## Supported development environments (approved 2026-12-30)

- `DESKTOP`: Windows desktop, 16:9 reference aspect ratio. Preserve its existing layout and functionality.
- `MACBOOK`: Apple MacBook, 1710 × 1107 effective reference display (approximately 1.545:1). Responsive sizing/reflow within the existing Dashboard grid and other existing UI structures is approved for this profile; this is not permission to redesign the Dashboard or Analytics V3.
- Maintain one shared codebase and both device profiles. Determine machine identity once at startup; adapt layout to the actual CSS viewport and container dimensions independently of machine identity, including resizing and fullscreen.
- Keep profile-specific CSS scoped to `html[data-device="MACBOOK"]` or the explicitly intended profile. Never hide essential controls, use global zoom, duplicate application logic, or introduce margin/offset hacks. Allow intended panel-local scrolling; retain risk guards and business logic.
- Machine-specific overrides are local `~/.trademirror/device.json`, never Git-tracked configuration. Use the centralized profile resolver and startup log; see [device layout guide](docs/DEVICE_LAYOUT.md).
- Future UI changes must validate both profiles (including reduced viewport sizes, navigation, controls, fullscreen and chart modes), and record actual test outcomes and any outstanding native-device validation. Keep native startup/migrations/broker operations separately authorized; use isolated fixtures for UI checks.

DO NOT:
- use margin hacks
- use manual offsets
- break grid layout

---

# Architecture Rules
- Backend separate from UI
- Do not compute indicators in UI
- Keep systems modular
- Preserve centralized architecture
- Prioritize simplicity and explainability
- Avoid unnecessary abstraction
- Avoid premature architecture expansion

---

# Analytics-First Development Rule (CRITICAL)

Analytics V3 is the primary development sandbox.

New intelligence systems should appear in:
> Analytics V3 first

before:
- automation
- execution
- autonomous trading systems

Analytics V3 is:
- strategy validation system
- debugging system
- signal visualization system
- intelligence validation layer
- indicator alert validation layer

Preserve compatibility at all times.

Important clarification:

Analytics V3 is currently:
> validation infrastructure

NOT:
> autonomous intelligence infrastructure

---

# Current Development Priorities (CRITICAL)

Current priority order:

1. Minor app stabilization
2. Market Structure enhancement
3. Regime Detection panel
4. Alerts system integration
5. Indicator-based alerts
6. Structured indicator outputs
7. Multi-timeframe architecture later
8. Bot systems later

Codex must NOT prematurely prioritize:
- autonomous execution
- deep strategy automation
- ML systems
- overbuilt bot infrastructure
- advanced confidence systems
- utility scoring expansion

The current focus is:
> strengthening the intelligence foundation first

---

# Shared Indicator Engine Rule (CRITICAL)

TradeMirror must maintain:
- ONE candle source
- ONE indicator engine
- ONE structured indicator output layer

Codex must NEVER:
- create duplicate EMA calculations
- create duplicate RSI calculations
- create duplicate MACD calculations
- create separate bot-only pipelines
- create separate alert-only indicator pipelines

Consumers include:
- Analytics V3
- Alerts Engine
- Strategy Engine
- Backtester
- Paper Trader
- Live Execution
- ML later

---

# Structured Indicator Output Rule

Indicators must expose:
- numerical values
- bullish/bearish states
- confidence scores
- trend strength
- volatility regime
- normalized outputs
- alert-ready condition states

All systems must consume:
> shared structured outputs

Important constraint:

Structured outputs are currently intended for:
- validation
- observability
- explainability
- replay consistency

NOT:
- autonomous decision authority

---

# Market Structure Rule (CRITICAL)

Market Structure is NOT just another indicator panel.

It is a foundational intelligence layer.

Market Structure systems should support:
- Swing High detection
- Swing Low detection
- Higher High / Higher Low logic
- Lower High / Lower Low logic
- BOS detection
- CHOCH detection
- Bullish/Bearish/Range states

Codex should architect Market Structure systems as:
> reusable intelligence infrastructure

NOT:
> isolated panel logic

Important constraint:

Market Structure is currently:
> descriptive infrastructure

NOT:
> predictive trade intelligence

---

# Regime Detection Rule (CRITICAL)

Regime Detection is a foundational intelligence system.

Regime logic must remain reusable and centralized.

Initial regime states:
- Trending
- Ranging
- Unclear

Regime systems should support:
- alerts
- validation
- contextual interpretation
- replay analysis

DO NOT:
- overengineer regime classification
- create highly granular regime states early
- treat regime outputs as predictive certainty

Initial regime logic is:
> descriptive infrastructure

NOT:
> predictive intelligence

---

# Alerts Engine Rules

## Shared Indicator Rule

Indicator alerts MUST consume:
> the centralized indicator engine

Codex must NEVER:
- create separate RSI calculations for alerts
- create separate MACD calculations for alerts
- create duplicate EMA crossover logic
- create duplicate indicator pipelines

Alerts must use:
- shared candle data
- shared indicator outputs
- shared structured states

---

# Alerts Architecture Rule

Alerts are part of:
> the unified TradeMirror platform

NOT:
> a disconnected side utility

Alerts should integrate with:
- Analytics V3
- Strategy Engine later
- Risk Engine later
- TradeMirror Intelligence Center
- Telegram routing system

Important constraint:

Alerts are currently:
> validation and monitoring tools

NOT:
> automated execution triggers

The alerts system should primarily validate:
- indicator consistency
- structure consistency
- timing consistency
- live vs replay consistency

---

# Alerts Screen Rule

The Alerts screen should support:
- active alerts
- paused alerts
- triggered alerts
- alert history
- Telegram routing
- in-app routing
- indicator alerts
- future strategy alerts

---

# Indicator Alert Support

Codex should architect alerts to support:
- RSI thresholds
- MACD crossovers
- EMA crossovers
- ATR expansion
- ADX thresholds
- Market structure events
- BOS / CHOCH detection

Indicator alerts MUST consume:
> centralized structured outputs

---

# Notification Rule

Notification routing must remain modular.

Support:
- Telegram via AlphaAlert
- in-app alerts
- future desktop notifications

Avoid hardcoded notification logic.

---

# Replay Consistency Rule (CRITICAL)

TradeMirror must prioritize:
- replay consistency
- historical reproducibility
- live vs replay consistency
- indicator integrity
- timestamp consistency

Codex should avoid creating systems that:
- behave differently live vs replay
- recalculate inconsistently
- depend on hidden UI assumptions
- mutate historical indicator states

Replay correctness is more important than feature expansion.

---

# Survivability Rule (CRITICAL)

TradeMirror must avoid:
- architecture sprawl
- intelligence inflation
- false confidence from analytics
- premature automation
- unnecessary complexity
- excessive abstraction

Every major new system must justify itself by improving at least one of:
- data integrity
- explainability
- validation quality
- replay consistency
- debugging capability
- measurable trading performance

Sophistication alone is NOT progress.

---

# Development Order

## Current Immediate Phase
1. Stabilize candle pipeline
2. Stabilize centralized indicator engine
3. Improve Market Structure systems
4. Build Regime Detection system
5. Integrate Alerts system
6. Add indicator alert support
7. Build structured outputs
8. Validate data integrity

## Post-Validation Stabilization Phase
9. Validate replay consistency
10. Validate indicator integrity
11. Validate live vs replay behavior
12. Validate one small strategy path
13. Validate paper trading workflows

## Later Phase
14. Multi-timeframe systems
15. Strategy engine
16. Risk engine
17. Backtesting
18. Paper trading
19. Execution layer
20. ML later

---

# Do Not Prematurely Automate Rule

Codex must NOT:
- jump ahead into autonomous trading
- overbuild execution systems
- prematurely optimize ML systems
- tightly couple execution to unfinished intelligence systems
- prematurely build advanced scoring systems
- create predictive abstractions without validation

The intelligence layer must stabilize first.

---

# Constraints
- Local-first
- No paid services
- Use existing stack:
  - React
  - TypeScript
  - SQLite
  - Drizzle
  - Tauri

---

# Launch Command
Codex --dangerously-skip-permissions

---

# Prompt Discipline

Every prompt should include:
- exact file name
- exact task
- “Only modify this file”
- “Do not change anything else”

Prompts should remain:
- surgical
- token-efficient
- one-task-at-a-time

---

# Philosophy

- Replace systems, not rebuild them
- Preserve working UI
- Centralize indicator logic
- Maintain long-term scalability
- Alerts are a core platform consumer
- Analytics V3 is part of the engine itself
- Intelligence infrastructure comes before automation
- Validation comes before prediction
- Explainability comes before sophistication
- Stability comes before expansion
- Measurable edge comes before automation
