"""Build and replace the existing macOS installation of TradeMirror."""

import argparse
import ctypes
import os
from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
BUNDLE_ID = "com.geoff.trademirror"
INSTALLED = Path("/Applications/trademirror.app")
PERSONAL = Path.home() / "Applications"
TARGET = ROOT / "src-tauri/target"
BUILT = TARGET / "release/bundle/macos/trademirror.app"
BACKUPS = Path.home() / "Library/Application Support/com.geoff.trademirror/Backups"


def verify_bundle(app):
    if app.is_symlink() or not app.is_dir():
        raise ValueError(f"Expected a TradeMirror application at {app}")
    with (app / "Contents/Info.plist").open("rb") as file:
        info = plistlib.load(file)
    binary = app / "Contents/MacOS/trademirror"
    if (info.get("CFBundleIdentifier") != BUNDLE_ID
            or info.get("CFBundleExecutable") != "trademirror"
            or not binary.is_file() or not os.access(binary, os.X_OK)):
        raise ValueError(f"Unexpected app identity or missing executable at {app}")


def preflight(check_only):
    verify_bundle(INSTALLED)
    for folder in (INSTALLED.parent, PERSONAL):
        if not folder.exists():
            continue
        for entry in folder.iterdir():
            if entry.name.casefold() == INSTALLED.name and not entry.samefile(INSTALLED):
                raise ValueError(f"Another TradeMirror copy exists at {entry}. Resolve it before updating.")
    if not os.access(INSTALLED.parent, os.W_OK):
        raise PermissionError(f"Cannot update {INSTALLED} in place.")
    if not check_only:
        status = subprocess.run(["/usr/bin/pgrep", "-ix", "trademirror"],
                                stdout=subprocess.DEVNULL).returncode
        if status == 0:
            raise ValueError("Quit TradeMirror before running npm run update:mac.")
        if status != 1:
            raise ValueError("Could not check whether TradeMirror is running.")


def replace_installed(candidate):
    # macOS swaps the two complete directories atomically, even if both are nonempty.
    rename_swap = 0x00000002  # RENAME_SWAP from sys/stdio.h
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    if rename(os.fsencode(candidate), os.fsencode(INSTALLED), rename_swap) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), INSTALLED)


def update(check_only):
    if sys.platform != "darwin":
        raise ValueError("TradeMirror's macOS updater requires macOS.")
    preflight(check_only)
    if BUILT.resolve() != BUILT:
        raise ValueError(f"Refusing to use a redirected bundle path at {BUILT}.")
    # Tauri writes Info.plist on each bundle build. Reject stale output if the
    # build configuration redirected this release to a different target.
    manifest = BUILT / "Contents/Info.plist"
    old_stamp = manifest.stat().st_ctime_ns if manifest.exists() else None
    subprocess.run([ROOT / "node_modules/.bin/tauri", "build", "--bundles", "app"],
                   cwd=ROOT, env={**os.environ, "CARGO_TARGET_DIR": str(TARGET)}, check=True)
    verify_bundle(BUILT)
    if manifest.stat().st_ctime_ns == old_stamp:
        raise ValueError("No fresh macOS bundle was built.")
    # The previous installation can predate the companion. Only a new release
    # needs this resource at the exact path used by the native supervisor.
    companion = BUILT / "Contents/Resources/alerts/price_alert.py"
    source = ROOT / "TradeMirror_Alert_Test/price_alert.py"
    if (not companion.is_file() or companion.resolve() != companion
            or companion.read_bytes() != source.read_bytes()):
        raise ValueError("The bundled price alert script is missing or differs from the source.")
    with TemporaryDirectory(dir=INSTALLED.parent, prefix=".trademirror-", suffix=".noindex") as stage:
        candidate = Path(stage) / INSTALLED.name
        BUILT.rename(candidate)
        # UserNotifications checks the running executable's signing identifier
        # against the bundle ID. A linker-only signature cannot establish it.
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep",
                        "-R", f'=identifier = "{BUNDLE_ID}"', candidate], check=True)
        if check_only:
            print(f"Build verified. Would update only {INSTALLED}.")
            return

        BACKUPS.mkdir(mode=0o700, parents=True, exist_ok=True)
        with TemporaryDirectory(dir=BACKUPS) as temp:
            archive = Path(temp) / "previous-app.zip"
            subprocess.run(["/usr/bin/ditto", "-ck", "--keepParent", INSTALLED, archive], check=True)
            subprocess.run(["/usr/bin/unzip", "-tq", archive], check=True)
            archive.replace(BACKUPS / archive.name)
        preflight(check_only)  # The app might have been opened during the build.
        replace_installed(candidate)
        print(f"Updated {INSTALLED}. Previous build saved in {BACKUPS / 'previous-app.zip'}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Build and verify without installing.")
    try:
        update(parser.parse_args().check)
    except (OSError, ValueError, plistlib.InvalidFileException, subprocess.CalledProcessError) as error:
        sys.exit(f"TradeMirror update stopped. {error}")
