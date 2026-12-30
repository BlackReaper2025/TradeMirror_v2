# TradeMirror desktop-to-MacBook handoff

## Current MacBook checkout • 2026-12-30

Resume from `macbook/integration-2026-12-30` in `~/Desktop/TradeMirror_v2`. The visual update follows `81543a4` and includes the UI, layout checks, `src/theme/priceColor.ts`, the Geist font and its license. Verify the branch tip before transfer and preserve local settings separately. See the [current handoff](PROJECT_STATUS.md#current-macbook-handoff) and [installed release](#installed-mac-release-2026-12-30).

The restoration and Mac installation are complete. Preserve the original desktop archive and private Mac backups. Do not repeat the merge or purge. Git excludes runtime data and credentials. Use `npm run update:mac` for the single installation in `/Applications/trademirror.app`. The following desktop steps describe the original transfer.

## Historical desktop checkpoint

- Desktop checkpoint branch: `handoff/desktop-2026-12-30`; source checkpoint
  commit `f10e536c9afad3a37d3b0f1f1df506e743142a05`. Geoff successfully
  committed and pushed the 33 approved files. A GitHub comparison independently
  confirmed the remote branch was identical to the local commit (0/0). Main
  remains unchanged. Local Claude settings remain intentionally excluded.
- Geoff reported the corrected encrypted archive integrity test succeeded.
  Retain it and the desktop originals until the target recovery is validated.
- The desktop Git checkpoint and backup creation steps below are historical
  procedures: **do not repeat branch creation or re-commit the source
  checkpoint**. Closing documentation may be saved in a later docs-only
  descendant commit on the same branch. Verify the actual remote revision at
  Mac startup rather than resetting to this older source checkpoint.
- Next: locate the existing Mac checkout, inspect its branch/working tree/HEAD
  and preserve any local work before fetching or checking out the handoff
  branch. Follow section 3 for restoration and validation. No Mac launch or
  restoration has yet been independently verified.

## Verified desktop inventory before source checkpoint

- Main HEAD `45d36791bca2d691451d038528841ed3a254a22a`, locally known
  `origin/main` divergence 0/0; zero staged files. 21 modified tracked files
  include local Claude permission changes. Preserve all; do not blindly stage
  them. There are 23 additional Claude worktrees (22 dirty), 35 local branches
  and one stash. No branch-only commits were outside locally known remote refs
  at inspection, but dirty worktrees and the stash are not transferred by a push.
- Approximately 34 GiB of project files including Windows build artifacts:
  `.claude/` ~10.26 GiB, `src-tauri/target/` ~23.15 GiB, `node_modules/`
  ~0.25 GiB. Keep the full private backup rather than deleting these during
  handoff. Rebuild dependencies/binaries on macOS.
- Windows app data: `%APPDATA%/com.geoff.trademirror/` contains the SQLite
  database (~186 MiB), WAL and SHM, and 58 screenshot files (~20.5 MiB).
  An immutable read-only database inspection (not including current WAL)
  found 22 `trade_images.path` entries, all absolute Windows paths and all
  present on disk. The Mac database must retain the trade/image relationships;
  an explicitly approved, validated path remap of a restored copy is needed.
  No database changes or migrations were performed in this review.
- `src/lib/preferences.ts` stores chart drawings, chart preferences, pair
  favorites, account preferences, panel arrangement, reversal settings and
  other UI state in localStorage rather than Git or SQLite. Windows WebView
  profile location was not verified. Back up/export relevant app localStorage
  separately before stopping the desktop if it is already running. Do not
  launch solely to export without reviewing startup side effects. Do not import
  the destructive `tm_reset_db` flag, arbitrary browser storage, or credentials
  through a chart-preferences export. Any external slideshow folders need
  separate transfer; the immutable DB inspection found no inspiration-folder
  records. Check actual user preferences independently.

## Runtime files to transfer privately

Windows `%USERPROFILE%/.trademirror/` -> Mac `~/.trademirror/`.
All ten files exist on the desktop. Never commit these or upload them to a
shared service; the archive below encrypts the files and filenames.

| File | Restore guidance |
|---|---|
| `telegram-bot-token.txt` | Required for built-in Telegram test notification; secret. |
| `telegram-chat-id.txt` | Required routing ID for built-in Telegram test; private. |
| `oanda-api-key.txt` | Required backend OANDA credential; preserve both lines, secret/private. |
| `alerts.json` | Required to preserve alert definitions and current state. |
| `alert_log.json` | Preserve alert history. |
| `reversal_settings.json` | Preserve reversal configuration; reconcile UI localStorage settings. |
| `economic_calendar_cache.json` | Rebuildable cache; archive, optional restore. |
| `alert_engine.log` | ~273 MiB diagnostic log; archive, optional restore. Could contain sensitive request information. |
| `sheets-api-key.txt` | Secret, used by existing Google Sheets connector; restore if needed. |
| `google-credentials.json` | Sensitive Google credential file; archive and provision only if needed. No current active-code consumer found in the inspected app/alert engine. |

**Also required:** ignored `TradeMirror_Alert_Test/.env` contains the three
credential assignments for the Python companion: OANDA token, Telegram bot
token, Telegram chat ID. The backend reads the separate home files; restoring
only those will not configure Python. Copy the existing ignored file privately
to the corresponding Mac checkout (or reconstruct it securely from the
authorized values), verify both configurations match without printing values.
Existing process environment can override dotenv assignments.

TradeLocker login is held in the platform keyring (Windows credential store /
macOS keychain), not in Git, the database, or these files. Re-enter the
legitimate login on Mac through existing supported UI when authorized; do not
export keys/passwords to source control. No broker sync, order submission,
Telegram test delivery or app launch was performed in this preparation.

## 1. Independent encrypted backup FIRST (Windows PowerShell)

Save any in-app alert edits. Stop the TradeMirror app and all its alert-engine
instances normally; stop development servers and other edits to this project.
Do not kill unrelated Python/Node processes. Verify the drive letter is the
intended external drive and has enough capacity for the archive; the agent
could not access E: directly. Use the installed desktop 7-Zip at the verified
path below. Select a strong unique archive password, keep it in a password
manager, and never include it in a command, screenshot, chat, or Git. When
prompted enter it privately (some console versions may display input).

```powershell
$ErrorActionPreference = 'Stop'
$repo = 'D:\Dev\TradeMirror_v2\TradeMirror'
$seven = 'C:\Program Files\7-Zip\7z.exe'
$runtime = Join-Path $env:USERPROFILE '.trademirror'
$appData = Join-Path $env:APPDATA 'com.geoff.trademirror'
$destination = 'E:\'
if (!(Test-Path -LiteralPath $destination)) { throw 'External drive unavailable.' }
foreach ($p in @($repo,$seven,$runtime,$appData)) {
    if (!(Test-Path -LiteralPath $p)) { throw "Required path unavailable: $p" }
}
$archive = Join-Path $destination ("TradeMirror-private-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.7z')
if (Test-Path -LiteralPath $archive) { throw 'Archive already exists.' }
& $seven a -t7z -mx=1 -mhe=on -p $archive $repo $runtime $appData
if ($LASTEXITCODE -ne 0) { throw 'Backup failed or had warnings; do not commit yet.' }
& $seven t $archive
if ($LASTEXITCODE -ne 0) { throw 'Archive integrity verification failed; do not proceed.' }
Get-Item -LiteralPath $archive | Select-Object Name,Length
```

This includes the complete project directory, `.git`, local branches/stash,
all nested dirty Claude worktrees, the ignored `.env`, all observed runtime
files and app data including database/WAL/SHM/screenshots. A synthetic test
confirmed this 7-Zip layout includes hidden Git metadata and worktree contents.
Geoff's screenshot confirmed archive creation succeeded but the separate test
failed with the bare `-p` switch. The installed 7-Zip 18.05 was independently
tested with a synthetic password-protected fixture: omitting `-p` on the test
command prompts for the password and passes, while bare `-p` fails without
prompting. Geoff subsequently reported the corrected real archive test
returned Everything is Ok. Agent cannot independently inspect E:. Inspect its
contents privately using `& $seven l $archive`; check the three root folders,
the worktrees, stash-containing Git metadata and the screenshot/database files.
Keep the desktop originals untouched and keep the archive independently of Git.
Never put the private archive or its extracted copy inside the Git repository.
The archive's linked Git worktree pointers may refer to original Windows
locations; preserve them for later recovery, not automatic merging/repair.
If a separately identified WebView profile or preference export is outside
these three folders, include it in a second encrypted backup.

## 2. Git checkpoint (after backup verification)

A content scan of 180 tracked/nonignored files found no exact match against the
current locally configured credential values/private identifiers and no
credential pattern in the files to be staged. An unchanged PNG in historical
documentation matched a broad token-shaped regex in its `caBX` metadata chunk;
it is not part of the proposed new commit. This is not a full history or
binary-image security audit. Verify the intended origin repository and its
access policy before pushing. The working tree includes unvalidated application
changes, so a dedicated checkpoint branch is recommended rather than silently
making them the new main baseline.

```powershell
cd D:\Dev\TradeMirror_v2\TradeMirror
git status --short --branch
git -c fetch.prune=false fetch origin
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed; stop.' }
git rev-list --left-right --count HEAD...origin/main
```

Proceed only if the divergence is `0 0`, main is still the expected branch,
there is no unexpected work, and the index is empty. Do not pull/reset/merge.
Create a separate remote checkpoint branch:

```powershell
git switch -c handoff/desktop-2026-12-30
if ($LASTEXITCODE -ne 0) { throw 'Branch creation failed; stop.' }
git add -u -- PriceAlertsEngine.md Project.md TradeMirror_Alert_Test/price_alert.py src src-tauri
if ($LASTEXITCODE -ne 0) { throw 'Staging failed; stop.' }
git add -- AGENTS.md .codex/hooks.json docs/PROJECT_STATUS.md docs/DECISIONS.md docs/ROADMAP.md docs/SESSION_LOG.md docs/MACBOOK_TRANSFER.md src-tauri/migrations/0010_purge_eurusd_daily_date_bug.sql tools/project_memory/.gitignore tools/project_memory/README.md tools/project_memory/hook.py tools/project_memory/hooks.json tools/project_memory/test_hook.py
if ($LASTEXITCODE -ne 0) { throw 'Staging failed; stop.' }
git diff --cached --check
if ($LASTEXITCODE -ne 0) { throw 'Staged diff check failed; stop.' }
git diff --cached --stat
git diff --cached --name-only
git status --short
```

Expected at preparation: 33 staged project/memory/tooling files, only
`.claude/settings.local.json` modified and `.claude/settings.json` untracked
remaining outside the checkpoint; preserve both in the encrypted backup.
Confirm the staged file list (no private paths, databases, logs, .env,
credential files or Claude local settings). Do not use `git add .`,
`git push --all`, force push, stash/drop/reset/clean or merge worktrees.

After inspection and explicit approval, run:

```powershell
git commit -m "WIP: preserve TradeMirror desktop development checkpoint"
if ($LASTEXITCODE -ne 0) { throw 'Commit failed; stop.' }
git push -u origin handoff/desktop-2026-12-30
if ($LASTEXITCODE -ne 0) { throw 'Push failed; stop.' }
git status --short --branch
git rev-parse HEAD
git ls-remote origin refs/heads/handoff/desktop-2026-12-30
```

The two commit hashes should match. Keep the desktop and encrypted archive
until Mac restoration is validated. No commits, pushes, staging or branch
changes were performed by Codex itself. Geoff subsequently performed the
approved source checkpoint and push; see the current handoff above.

## 3. MacBook restore and validation

1. Clone or safely fetch the checkpoint branch to a clean target directory.
   Never overwrite existing Mac work. Verify the commit matches the pushed
   source. Keep the private archive separate; do not attempt to run Windows
   target binaries, node_modules or archived worktrees as-is.
2. On an appropriately secured Mac, extract the encrypted archive to a private
   recovery folder outside the Git checkout. Transfer the required home files
   to `~/.trademirror/` and the separate `.env` to the ignored companion path.
   If destination already exists, back it up and reconcile rather than blindly
   overwrite. Restrict directory/files to the user (`chmod 700 ~/.trademirror`
   and `chmod 600` on credential files and .env). Keep the old log in the
   archive if not required in the new runtime.
3. Keep the complete raw DB/WAL/SHM backup and screenshots. From a separate
   extracted copy with the WAL beside the database, use SQLite's backup API
   with read-only source (not immutable) to produce a consistent single-file
   portable DB and run `PRAGMA integrity_check`; verify row counts/migration
   ledger. Restore the validated copy and screenshots into the verified Mac
   app-data directory (expected `~/Library/Application Support/com.geoff.trademirror/`).
   Do not restore an old SHM/WAL over a new live DB. Review all Windows absolute
   image paths and devise an approved transactional remap before app launch;
   keep the original database and private archive. Restore verified UI
   preference exports if available; do not blindly copy WebView2 browser
   profiles into macOS WebKit.
4. Reinstall dependencies on Mac: Node/npm, Rust/Tauri prerequisites and
   Python requests/python-dotenv in a local venv outside the repository. The
   Tauri supervisor calls `python`, not `python3`; ensure the selected venv's
   Python is on PATH before launching. Verify the local hook configuration
   and trust with `/hooks` and check the real session-end checkpoint.
5. Re-enter TradeLocker keyring credentials if needed. Verify OANDA and
   Telegram configuration locally without outputting secrets. Check alert
   state and routing; only one alert engine should be active during transition.
   Do not deliver a test Telegram message, start the companion or allow app
   startup migrations/market-data sync until authorized. Coordinate a separate
   validation and startup session.

Start the next Codex conversation with AGENTS.md's mandatory startup procedure
and this guide. The checkpoint and private archive are complementary: neither
alone proves a complete, functioning migration.

## MacBook handoff follow-up (2026-12-30)

The MacBook verified the archive and prepared the migration on independent copies. The legacy desktop restoration instructions above are historical. Keep the PC archive private and do not restore Windows credentials over the Mac. Only the Mac account records and balances are intended for this migration. The old PC trade history, screenshots, trade-related rows and broker links remain recoverable separately. After approval, the in-place merge was verified against the staged copy. The live database has the v10 ledger and all original Mac candle keys. Never re-run the purge manually or apply the merge a second time. Keep the previous app closed until the updated version is installed.

The integrated Mac bundle ships just the Python companion script. Its interpreter is the user-local venv at `~/Library/Application Support/TradeMirror Runtime/venv/bin/python`. Recreate that venv on another machine using Python 3.12 and `TradeMirror_Alert_Test/requirements.txt`. The Mac companion reads the OANDA first line and Telegram values from the same files as the Rust backend. A local .env is only used by the non-Mac flow. Keep the script, interpreter and working credentials available before native acceptance testing. The Mac Keychain is separate from Windows credentials.

## Installed Mac release (2026-12-30)

The verified update in `/Applications/trademirror.app` supersedes the pre-install instructions above. Launch only that installation. The Mac has all required runtime files locally. Expansion can be ejected for TradeMirror. Keep the original encrypted archive and Mac backup. Private recovery snapshots reside under `~/Library/Application Support/TradeMirror Migration`. The Phase 9 folder contains the original application archive, the merged data from before first launch and verified release sources. The automatic updater archive holds the most recent intermediate build. Never open the original build against the migrated database.

The validation lock was released after installation. The Mac companion was running at session close. Verify the current alert state before starting another machine to avoid duplicate notifications.
