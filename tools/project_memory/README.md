# TradeMirror Codex memory hooks

This is a project-local extension of the existing memory documents, not a new
memory system. No application code, broker operations, Git writes, transcripts,
credential files, or raw diffs are involved.

## Activate once per machine

Current Codex supports project `.codex/hooks.json`, with a one-time review/trust
of new or changed hook definitions. On 2026-12-30 Geoff installed Codex CLI
0.180.0 on Windows, copied this template to the protected project `.codex`
directory, and trusted all three hooks. Their active status and a real
SessionEnd checkpoint were verified. Each additional machine requires its own
local setup and trust review; do not assume trust transfers with Git.
Check the installed version and availability of `/hooks` in a local Codex session.
Use Python 3.9+ and Git on PATH (Windows: `python`, macOS: `python3`).

From the repository root in Windows PowerShell:

```powershell
codex.cmd --version
if (Test-Path .codex/hooks.json) { throw 'Existing hooks: review and merge manually.' }
New-Item -ItemType Directory -Path .codex -Force | Out-Null
Copy-Item tools/project_memory/hooks.json .codex/hooks.json
```

From the repository root on macOS:

```sh
codex --version
test ! -e .codex/hooks.json && mkdir -p .codex && cp tools/project_memory/hooks.json .codex/hooks.json
```

If the CLI is unavailable, install/use a supported local Codex version through
the normal application setup before enabling hooks. On Windows, the npm CLI
installation used successfully was `npm.cmd install -g @openai/codex`, followed
by `codex.cmd --version` and `codex.cmd`. Do not overwrite another
configuration, enable duplicate declarations, or bypass trust. Restart/start a
new local Codex session, confirm the project is trusted, enter `/hooks`, review
both the definitions and scripts, and explicitly trust the three handlers.
Consult the current [official hook reference](https://learn.chatgpt.com/docs/hooks).
The exact approval UI/availability may vary by installed client. Cloud-orchestrated
threads do not execute project-local command hooks, even with a connected computer.

## Behavior and safeguards

- **SessionStart** captures a working-tree baseline (including pre-existing
  unfinished work) before development. This supporting hook prevents dirty old
  work from being mistaken for a new task. Compaction does not reset the baseline.
- **Stop** compares eligible development-file content fingerprints and the session
  log with the prior snapshot. It stores an updated local checkpoint. A changed
  development fingerprint with no updated session log can request one Codex
  continuation to maintain the existing Markdown memory. It never fabricates
  test results or summaries. The assistant must obey the original scope; if
  documentation edits are forbidden, it must report the pending handoff.
- **SessionEnd** records the final checkpoint synchronously, without requiring
  a model call, blocking shutdown, or modifying Markdown. It cannot ensure
  semantic documentation if Codex closes abruptly. Switching conversations is
  not necessarily session termination.
- Each session owns one atomically replaced, ignored JSON file in
  `tools/project_memory/.state/`. It contains only UTC time, HEAD, monitored
  change counts, fingerprints, pending-memory flag and event information.
  It is **not a source or database backup**, and not intended for Git or transfer.
  No raw session identifiers, prompts, transcripts, file lists, raw diffs,
  private configuration values, or credentials are written.
- No hook writes the four memory Markdown documents directly; existing
  AGENTS.md instructions and the bounded Stop continuation produce human-readable
  summaries. A fingerprint is a heuristic, not proof of meaningful changes or
  adequate documentation. Unchanged, excluded or memory-only files do not
  trigger a continuation. A newly changed session log suppresses a reminder;
  the assistant still must check it for actual coverage.
- The first event without a baseline only establishes one. Hooks monitor
  allowlisted source/spec/config files, excluding secrets, ignored runtime
  artifacts, Claude worktrees and databases. Work outside Git, changes reverted
  before Stop, read-only findings, concurrent edits and unusually large files
  may not be captured accurately. Always follow AGENTS.md independently.
- A persisted requested fingerprint and Codex's `stop_hook_active` guard prevent
  repeated continuations for unchanged state and re-entry loops. No automatic
  continuation in plan mode. No subprocess launches Codex or a trading tool.

## Verify

Run `python -B tools/project_memory/test_hook.py` on Windows or
`python3 -B tools/project_memory/test_hook.py` on macOS. The test exercises
the configured commands in an isolated temporary Git repo (no commits).
After activation, confirm the hooks appear as trusted in the installed client;
use an authorized disposable development task or test repository to verify
real lifecycle dispatch and inspect the ignored checkpoint. Do not modify
application files merely to test hooks. If events are unsupported, trust is
pending, or the hook times out, the mandatory AGENTS.md workflow remains active.
