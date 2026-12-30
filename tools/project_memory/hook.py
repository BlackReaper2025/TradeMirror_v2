"""Local Codex memory checkpoint. No transcripts, credentials, or Git writes."""

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / "tools/project_memory/.state"
LOG = ROOT / "docs/SESSION_LOG.md"
# Restrict monitoring to development files. Never enumerate ignored runtime data.
PATHS = (
    "src", "src-tauri/src", "src-tauri/migrations", "public", "docs",
    "TradeMirror_Alert_Test", "tools/project_memory", "AGENTS.md",
    "Project.md", "Claude.md", "CLAUDE.md", "PriceAlertsEngine.md",
    "package.json", "package-lock.json", "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock", "src-tauri/tauri.conf.json", "index.html",
    "tsconfig.json", "tsconfig.node.json", "vite.config.ts", "drizzle.config.ts",
    ".gitignore",
)
MEMORY = {"docs/" + name for name in (
    "PROJECT_STATUS.md", "DECISIONS.md", "ROADMAP.md", "SESSION_LOG.md"
)}
SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs", ".rs", ".py",
            ".sql", ".css", ".html", ".md", ".toml", ".json", ".lock"}
PRIVATE = ("secret", "credential", "token", "api-key", "api_key", "account_id",
           "password", "alert_log", "alerts.json", "reversal_settings", "keyring")
REASON = (
    "TradeMirror memory check: development files changed since the previous "
    "checkpoint, but docs/SESSION_LOG.md did not. If the original task authorizes "
    "documentation maintenance, review the actual changes and test results, "
    "update the existing memory documents as appropriate, and append one concise "
    "session entry (avoid duplicates). If scope forbids further edits, do not "
    "modify documentation; report the pending handoff instead. Do not commit, "
    "push, change application code, or expose credentials. Then finish normally."
)


def git(*args, optional=False):
    result = subprocess.run(
        ["git", "--no-optional-locks", *args], cwd=ROOT,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2,
    )
    if result.returncode and not optional:
        raise RuntimeError("git inspection failed")
    return result.stdout if result.returncode == 0 else b""


def eligible(name):
    path = Path(name)
    lower = name.lower()
    if name in MEMORY or any(part.startswith(".") for part in path.parts
                             if part != ".gitignore"):
        return False
    if any(word in lower for word in PRIVATE):
        return False
    if lower.startswith("trademirror_alert_test/") and path.suffix != ".py":
        return False
    if lower.startswith("docs/") and path.suffix != ".md":
        return False
    return path.suffix.lower() in SUFFIXES or name == ".gitignore"


def digest_file(path):
    if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
        return "excluded"
    if not path.is_file():
        return "missing"
    # Do not read unusually large files; size/mtime only for those.
    stat = path.stat()
    if stat.st_size > 4 * 1024 * 1024:
        return f"large:{stat.st_size}:{stat.st_mtime_ns}"
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot():
    head = git("rev-parse", "--verify", "HEAD", optional=True).decode().strip()
    raw = git("status", "--porcelain=v1", "-z", "--no-renames",
              "--untracked-files=all", "--ignore-submodules=all", "--", *PATHS)
    fingerprint = hashlib.sha256(head.encode())
    counts = {"modified": 0, "untracked": 0, "staged": 0}
    for record in sorted(raw.split(b"\0")):
        if not record:
            continue
        status = record[:2].decode("ascii")
        name = os.fsdecode(record[3:]).replace("\\", "/")
        if not eligible(name):
            continue
        counts["untracked" if status == "??" else "modified"] += 1
        if status[0] not in " ?":
            counts["staged"] += 1
        fingerprint.update(record + b"\0")
        fingerprint.update(digest_file(ROOT / name).encode() + b"\0")
    return {"head": head or None, "work": fingerprint.hexdigest(),
            "log": digest_file(LOG), "counts": counts}


def save(path, value):
    STATE.mkdir(parents=True, exist_ok=True)
    if STATE.is_symlink() or not STATE.resolve().is_relative_to(ROOT):
        raise RuntimeError("unsafe checkpoint directory")
    fd, temp = tempfile.mkstemp(dir=STATE, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, indent=2)
            stream.write("\n")
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def run(payload):
    event = payload.get("hook_event_name")
    session = payload.get("session_id")
    if event not in {"SessionStart", "Stop", "SessionEnd"} or not session:
        return {}
    if not Path(payload.get("cwd", "")).resolve().is_relative_to(ROOT):
        return {}
    if STATE.is_symlink() or not STATE.resolve().is_relative_to(ROOT):
        raise RuntimeError("unsafe checkpoint directory")
    key = hashlib.sha256(session.encode()).hexdigest()[:32]
    path = STATE / f"{key}.json"
    previous = {}
    if path.is_file() and not path.is_symlink():
        previous = json.loads(path.read_text(encoding="utf-8"))
    current = snapshot()
    changed = bool(previous) and current["work"] != previous.get("work")
    logged = bool(previous) and current["log"] != previous.get("log")
    pending = bool(previous.get("pending_memory")) and not logged
    requested = previous.get("requested_work")
    if event != "SessionStart" and changed and not logged:
        pending = True
    # Never create a continuation just because the pre-existing tree is dirty.
    # A new fingerprint can request at most one continuation, independently
    # of the runtime's own stop_hook_active re-entry guard.
    block = (event == "Stop" and pending and changed
             and not payload.get("stop_hook_active")
             and payload.get("permission_mode") != "plan"
             and requested != current["work"])
    if block:
        requested = current["work"]
    value = dict(current, pending_memory=pending, requested_work=requested,
                 event=event, updated_utc=datetime.now(timezone.utc).isoformat())
    save(path, value)
    return {"decision": "block", "reason": REASON} if block else {}


def main():
    event = None
    try:
        payload = json.load(sys.stdin)
        event = payload.get("hook_event_name")
        result = run(payload)
        if event != "SessionEnd":
            print(json.dumps(result))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        # Fail open; do not dump data, paths, exceptions, or input payloads.
        if event == "SessionEnd":
            print("TradeMirror memory checkpoint unavailable.", file=sys.stderr)
            return 1
        print(json.dumps({"systemMessage":
                          "TradeMirror memory hook unavailable; follow AGENTS.md."}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
