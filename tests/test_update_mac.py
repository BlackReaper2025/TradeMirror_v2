"""Exercise the macOS installer with temporary apps and a simulated Tauri build."""

from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from scripts import update_mac as updater


def bundle(app, version, signing_id="com.geoff.trademirror"):
    binary = app / "Contents/MacOS/trademirror"
    binary.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy("/usr/bin/true", binary)
    if version == "new":
        companion = app / "Contents/Resources/alerts/price_alert.py"
        companion.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(updater.ROOT / "TradeMirror_Alert_Test/price_alert.py", companion)
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
        "CFBundleIdentifier": "com.geoff.trademirror",
        "CFBundleExecutable": "trademirror",
        "CFBundlePackageType": "APPL",
        "CFBundleVersion": version,
    }))
    if version == "new":
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none",
                        "--identifier", signing_id, app], check=True)


@unittest.skipUnless(sys.platform == "darwin", "requires macOS bundle tools")
class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(suffix=".noindex")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        paths = patch.multiple(updater,
            INSTALLED=root / "Applications/trademirror.app",
            PERSONAL=root / "home/Applications",
            BUILT=root / "build/trademirror.app",
            BACKUPS=root / "Backups")
        paths.start()
        self.addCleanup(paths.stop)
        bundle(updater.INSTALLED, "old")
        self.build = lambda: bundle(updater.BUILT, "new")
        self.running = False
        run = subprocess.run

        def simulate(args, **options):
            if args[0] == updater.ROOT / "node_modules/.bin/tauri":
                self.build()
                return subprocess.CompletedProcess(args, 0)
            if args[0] == "/usr/bin/pgrep":
                return subprocess.CompletedProcess(args, 0 if self.running else 1)
            return run(args, **options)

        commands = patch.object(subprocess, "run", side_effect=simulate)
        commands.start()
        self.addCleanup(commands.stop)

    def installed_version(self):
        return plistlib.loads((updater.INSTALLED / "Contents/Info.plist").read_bytes())["CFBundleVersion"]

    def test_replaces_in_place_and_archives_old_bundle(self):
        updater.update(False)
        self.assertEqual(self.installed_version(), "new")
        with ZipFile(updater.BACKUPS / "previous-app.zip") as archive:
            old = plistlib.loads(archive.read("trademirror.app/Contents/Info.plist"))
            self.assertEqual(old["CFBundleVersion"], "old")
        self.assertFalse(updater.PERSONAL.exists())
        self.assertFalse(updater.BUILT.exists())
        self.assertEqual(list(updater.INSTALLED.parent.iterdir()), [updater.INSTALLED])

    def test_wrong_notification_identity_keeps_current_installation(self):
        self.build = lambda: bundle(updater.BUILT, "new", "test.wrong.signing.id")
        with self.assertRaises(subprocess.CalledProcessError):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")
        self.assertFalse(updater.BACKUPS.exists())

    def test_broken_resource_seal_blocks_update(self):
        def broken():
            bundle(updater.BUILT, "new")
            (updater.BUILT / "Contents/Resources/extra.txt").write_text("unexpected")
        self.build = broken
        with self.assertRaises(subprocess.CalledProcessError):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")
        self.assertFalse(updater.BACKUPS.exists())

    def test_check_while_open(self):
        self.running = True
        updater.update(True)
        self.assertEqual(self.installed_version(), "old")
        self.assertFalse(updater.BUILT.exists())
        self.assertFalse(updater.BACKUPS.exists())

    def test_personal_copy_blocks_update(self):
        bundle(updater.PERSONAL / "TradeMirror.app", "other")
        with self.assertRaisesRegex(ValueError, "Another TradeMirror"):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")

    def test_missing_alert_script_blocks_update(self):
        self.build = lambda: bundle(updater.BUILT, "incomplete")
        with self.assertRaisesRegex(ValueError, "bundled price alert script"):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")
        self.assertFalse(updater.BACKUPS.exists())

    def test_outdated_alert_script_blocks_update(self):
        def stale_script():
            bundle(updater.BUILT, "new")
            (updater.BUILT / "Contents/Resources/alerts/price_alert.py").write_text("# stale")
        self.build = stale_script
        with self.assertRaisesRegex(ValueError, "bundled price alert script"):
            updater.update(True)
        self.assertEqual(self.installed_version(), "old")

    def test_stale_output_cannot_be_installed(self):
        bundle(updater.BUILT, "stale")
        self.build = lambda: None
        with self.assertRaisesRegex(ValueError, "No fresh"):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")

    def test_app_reopened_during_build(self):
        def reopen():
            bundle(updater.BUILT, "new")
            self.running = True
        self.build = reopen
        with self.assertRaisesRegex(ValueError, "Quit TradeMirror"):
            updater.update(False)
        self.assertEqual(self.installed_version(), "old")
