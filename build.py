"""Build the VSIX and matching source archives offline with Python 3.9+."""
import hashlib
import io
import json
from pathlib import Path
import re
import stat
from xml.sax.saxutils import escape, quoteattr
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"

# Explicit inputs keep local configs, fixtures, editor metadata and logs out.
RUNTIME = """
package.json LICENSE README.md CHANGELOG.md
media/icon.png
media/overview.js media/preview.js media/review.css media/review.html media/review.js
skill/vscode-review/SKILL.md skill/vscode-review/agents/openai.yaml
skill/vscode-review/scripts/submit.cjs
src/automatic.js src/bridge.js src/codex.js src/compose.js src/core.js src/decisions.js
src/demo.js src/extension.js src/files.js src/html.js src/inbox.js
src/live.js src/local-draft.js src/minimap.js src/review-hints.js src/source-preview.js
vendor/LICENSE.diff vendor/diff.min.js
""".split()
EXTRAS = """
.gitignore START-HERE.md build.py scripts/review.cjs examples/client.js examples/changes.json
test/automatic.test.js test/core.test.js test/decisions.test.js test/demo.test.js test/electron.cjs
test/ide.test.js test/server.test.js test/source-preview.test.js test/written.test.js
test/run-editor.py
""".split()


def read(name):
    file = ROOT / name
    if file.resolve(strict=True) != file or not file.is_file() or file.stat().st_nlink != 1:
        raise ValueError(f"Refusing linked or non-regular input: {name}")
    return file.read_bytes()


def archive(entries):
    data = io.BytesIO()
    with ZipFile(data, "w") as z:
        for name, content in sorted(entries.items()):
            item = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            z.writestr(item, content, compress_type=ZIP_DEFLATED, compresslevel=9)
    return data.getvalue()


def vsix(meta, files):
    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id={quoteattr(meta['name'])} Publisher={quoteattr(meta['publisher'])} Version={quoteattr(meta['version'])} />
    <DisplayName>{escape(meta['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(meta['description'])}</Description>
    <Icon>extension/media/icon.png</Icon>
    <Tags>{escape(','.join(meta['keywords']))}</Tags>
    <Categories>{escape(','.join(meta['categories']))}</Categories>
    <GalleryFlags>Private</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value={quoteattr(meta['engines']['vscode'])} />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
    <License>extension/LICENSE</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true" />
  </Assets>
</PackageManifest>"""
    mime = {
        "json": "application/json", "vsixmanifest": "text/xml", "css": "text/css",
        "html": "text/html", "js": "application/javascript", "cjs": "application/javascript",
        "yaml": "application/yaml", "md": "text/markdown", "diff": "text/plain", "png": "image/png",
    }
    types = '<?xml version="1.0" encoding="utf-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    for ext, kind in mime.items():
        types += f'\n  <Default Extension="{ext}" ContentType="{kind}" />'
    types += '\n  <Override PartName="/extension/LICENSE" ContentType="text/plain" />\n</Types>'
    data = {"extension/" + name: files[name] for name in RUNTIME}
    data["extension.vsixmanifest"] = manifest.encode()
    data["[Content_Types].xml"] = types.encode()
    return archive(data)


def build():
    files = {name: read(name) for name in RUNTIME + EXTRAS}
    meta = json.loads(files["package.json"])
    version = meta["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Expected a numeric release version")
    stem = "inline-review-" + version
    bundle = {
        stem + ".vsix": vsix(meta, files),
        stem + "-source.zip": archive({"inline-review/" + n: b for n, b in files.items()}),
        "START-HERE.md": files["START-HERE.md"],
    }
    bundle["SHA256SUMS.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n"
        for name, data in sorted(bundle.items())
    ).encode()
    bundle[stem + "-share.zip"] = archive({stem + "/" + n: b for n, b in bundle.items()})
    if DIST.is_symlink():
        raise ValueError("Refusing a linked dist directory")
    DIST.mkdir(exist_ok=True)
    for name, body in bundle.items():
        target = DIST / name
        if target.is_symlink() or (target.exists() and target.stat().st_nlink != 1):
            raise ValueError(f"Refusing a linked output: {name}")
        target.write_bytes(body)
        print(f"dist/{name}  {len(body)} bytes")


if __name__ == "__main__":
    build()
