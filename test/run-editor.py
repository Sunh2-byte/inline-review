"""Install the packaged extension and test it in a disposable VS Code window."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CODE = os.environ.get("VSCODE_BIN") or shutil.which("code")
if not CODE:
    sys.exit("Set VSCODE_BIN to the VS Code command-line executable.")
meta = json.loads((ROOT / "package.json").read_text())
identifier = f"{meta['publisher']}.{meta['name']}"
version = meta["version"]
if explicit_package := os.environ.get("INLINE_REVIEW_TEST_VSIX"):
    package = Path(explicit_package).resolve(strict=True)
else:
    subprocess.run([sys.executable, str(ROOT / "build.py")], cwd=ROOT, check=True)
    package = ROOT / f"dist/inline-review-{version}.vsix"
with ZipFile(package) as archive:
    packaged = json.loads(archive.read("extension/package.json"))
    for key in ("name", "publisher", "version"):
        if packaged.get(key) != meta[key]:
            sys.exit(f"Package {key} does not match the source manifest.")

with tempfile.TemporaryDirectory(prefix="inline-review-") as temp:
    base = Path(temp).resolve()
    data = base / "data"
    extensions = base / "installed"
    project = base / "test-project"
    (project / "cli/src").mkdir(parents=True)
    (project / "cli/src/main.rs").touch()
    (project / "second/src").mkdir(parents=True)
    (project / "second/src/module.py").write_text("# local change\n# separator\nvalue = 1\n")
    (project / "grouped.py").write_text(
        "# stable header\nold first\nold second\nold third\n# separate\nold tail"
    )
    (project / ".test-workspace").write_text("inline-review disposable fixture")
    (data / "User").mkdir(parents=True)
    (data / "User/settings.json").write_text(json.dumps({
        "workbench.startupEditor": "none", "editor.minimap.enabled": True,
        "files.autoSave": "afterDelay", "files.autoSaveDelay": 100,
        "editor.wordWrap": "on", "editor.fontSize": 12,
        "telemetry.telemetryLevel": "off", "update.mode": "none",
        "extensions.autoUpdate": False, "extensions.autoCheckUpdates": False,
    }))
    cli = [CODE, "--user-data-dir", str(data), "--extensions-dir", str(extensions)]
    subprocess.run([*cli, "--install-extension", str(package)], check=True)
    installed = extensions / f"{identifier}-{version}"
    with ZipFile(package) as archive:
        for name in archive.namelist():
            if not name.startswith("extension/"):
                continue
            rel = name.removeprefix("extension/")
            actual = (installed / rel).read_bytes()
            expected = archive.read(name)
            if rel == "package.json":
                obj = json.loads(actual)
                obj.pop("__metadata", None)
                if obj == json.loads(expected):
                    continue
            if actual != expected:
                raise ValueError(f"Installed file mismatch: {rel}")
    # Only the disposable fixture is writable by the test suite.
    for directory in ("examples", "skill", "src", "vendor"):
        shutil.copytree(ROOT / directory, project / directory)
    shutil.copyfile(ROOT / "package.json", project / "package.json")
    result = subprocess.run([
        CODE, "--user-data-dir", str(data), "--extensions-dir", str(base / "empty"),
        "--wait", "--new-window", "--skip-add-to-recently-opened", "--disable-extensions",
        "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes",
        "--extensionDevelopmentPath=" + str(installed),
        "--extensionTestsPath=" + str(ROOT / "test/electron.cjs"), str(project),
    ], cwd=base, timeout=120)
    completed = [n for n in ("bridge", "live", "ide", "map", "demo", "auto", "full") if (base / f"host-{n}-ok.txt").exists()]
    if result.returncode or len(completed) != 7:
        for log in (data / "logs").rglob("renderer.log"):
            print(log.read_text(errors="replace")[-2200:], file=sys.stderr)
        sys.exit(f"Editor tests incomplete. Finished: {completed}")
    print("VSIX install, file comparison and all seven editor checks passed.")
