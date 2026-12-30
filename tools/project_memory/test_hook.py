"""Exercise the real hook commands in a disposable, uncommitted Git repository."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest


class MemoryHookTest(unittest.TestCase):
    def test_lifecycle(self):
        source = Path(__file__).resolve().parent
        config = json.loads((source / "hooks.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory(prefix="tm-memory-") as temp:
            root = Path(temp)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            directory = root / "tools/project_memory"
            directory.mkdir(parents=True)
            for name in ("hook.py", ".gitignore"):
                shutil.copyfile(source / name, directory / name)
            (root / "docs").mkdir()
            log = root / "docs/SESSION_LOG.md"
            log.write_text("# Test memory\n", encoding="utf-8")
            (root / "src").mkdir()
            code = root / "src/test.ts"
            code.write_text("const existing = 1;\n", encoding="utf-8")
            secret = root / "docs/Oanda-API-Key.txt"
            secret.write_text("synthetic-secret-never-store", encoding="utf-8")
            payload = {"session_id": "synthetic-session-id", "cwd": str(root / "src"),
                       "transcript_path": "not-read", "last_assistant_message": "not-read"}
            times = []

            def fire(event, **extra):
                command = config["hooks"][event][0]["hooks"][0]
                command = command["commandWindows" if os.name == "nt" else "command"]
                start = time.monotonic()
                result = subprocess.run(
                    command, shell=True, cwd=root / "src",
                    input=json.dumps(dict(payload, hook_event_name=event, **extra)),
                    text=True, capture_output=True, timeout=10, check=True,
                )
                times.append((event, time.monotonic() - start))
                self.assertFalse(result.stderr)
                return json.loads(result.stdout) if result.stdout else {}

            self.assertEqual(fire("SessionStart", source="startup"), {})
            self.assertEqual(fire("Stop"), {})  # prior dirty work is baseline
            secret.write_text("changed-synthetic-secret", encoding="utf-8")
            self.assertEqual(fire("Stop"), {})  # secrets not monitored
            code.write_text("const existing = 2;\n", encoding="utf-8")
            first = fire("Stop")
            self.assertEqual(first["decision"], "block")
            self.assertEqual(fire("Stop", stop_hook_active=True), {})
            self.assertEqual(fire("Stop"), {})  # dedup even without runtime flag
            code.write_text("const existing = 22;\n", encoding="utf-8")
            self.assertEqual(fire("Stop", stop_hook_active=True), {})  # changed on re-entry
            self.assertEqual(fire("Stop"), {})
            log.write_text("# Test memory\n- Documented change.\n", encoding="utf-8")
            self.assertEqual(fire("Stop"), {})
            code.write_text("const existing = 3;\n", encoding="utf-8")
            log.write_text("# Test memory\n- Documented later change.\n", encoding="utf-8")
            self.assertEqual(fire("Stop"), {})  # already documented
            code.write_text("const existing = 4;\n", encoding="utf-8")
            self.assertEqual(fire("Stop", permission_mode="plan"), {})
            code.write_text("const existing = 5;\n", encoding="utf-8")
            self.assertEqual(fire("SessionEnd"), {})
            state_files = list((directory / ".state").glob("*.json"))
            self.assertEqual(len(state_files), 1)
            raw = state_files[0].read_text(encoding="utf-8")
            state = json.loads(raw)
            self.assertEqual(state["event"], "SessionEnd")
            self.assertTrue(state["pending_memory"])
            self.assertNotIn("synthetic", raw)
            self.assertNotIn("src/test.ts", raw)
            self.assertNotIn("not-read", raw)
            self.assertEqual(log.read_text(encoding="utf-8"),
                             "# Test memory\n- Documented later change.\n")
            ignored = subprocess.run(["git", "check-ignore", str(state_files[0])],
                                     cwd=root, capture_output=True)
            self.assertEqual(ignored.returncode, 0)
            print("Hook timings:", ", ".join(f"{e}={t:.2f}s" for e, t in times))
            self.assertLess(times[-1][1], 3, "SessionEnd exceeded documented limit")


if __name__ == "__main__":
    unittest.main()
