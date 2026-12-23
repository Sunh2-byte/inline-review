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
subprocess.run([sys.executable, str(ROOT / "build.py")], cwd=ROOT, check=True)

with tempfile.TemporaryDirectory(prefix="inline-review-") as temp:
    base = Path(temp).resolve()
    data = base / "data"
    extensions = base / "installed"
    project = base / "test-project"
    (project / "cli/src").mkdir(parents=True)
    (project / "cli/src/main.rs").touch()
    (project / ".test-workspace").write_text("inline-review disposable fixture")
    (data / "User").mkdir(parents=True)
    (data / "User/settings.json").write_text(json.dumps({
        "workbench.startupEditor": "none", "editor.minimap.enabled": True,
        "files.autoSave": "afterDelay", "files.autoSaveDelay": 100,
        "editor.wordWrap": "on", "editor.fontSize": 12,
        "telemetry.telemetryLevel": "off", "update.mode": "none",
        "extensions.autoUpdate": False, "extensions.autoCheckUpdates": False,
    }))
    package = ROOT / f"dist/inline-review-{version}.vsix"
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
    completed = [n for n in ("bridge", "live", "ide", "map", "demo") if (base / f"host-{n}-ok.txt").exists()]
    if result.returncode or len(completed) != 5:
        for log in (data / "logs").rglob("renderer.log"):
            print(log.read_text(errors="replace")[-2200:], file=sys.stderr)
        sys.exit(f"Editor tests incomplete. Finished: {completed}")
    print("VSIX install, file comparison and all five editor checks passed.")
