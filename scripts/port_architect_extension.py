#!/usr/bin/env python3
"""Builds the Safari copy of the :\\ARCHITECT\\ extension from InfinitumCorp/architect.

    git clone --depth 1 https://github.com/InfinitumCorp/architect.git /tmp/architect
    python3 scripts/port_architect_extension.py /tmp/architect
    python3 scripts/generate.py

Copies architect/extension into Extensions/Architect/Resources and adapts it for Safari:
the side panel becomes the toolbar popup, Chrome-only permissions are dropped, and the shim in
Extensions/Architect/safari/ is loaded first in every page and in the background. Hex colours in
stylesheets and pages are turned into grey (the product UI is black, white and grey only).

This repository has its own changes on top of the port. The new copy is built aside first; if it
would change or remove any file already in Resources, those files are listed and nothing is
written. Pass --overwrite to replace them anyway, then merge the local changes back from git.
"""
from __future__ import annotations

import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "Extensions" / "Architect" / "Resources"
SHIM = ROOT / "Extensions" / "Architect" / "safari"
SKIP = {"README.md", "i18n.config.json"}
# The Cumulus ID mirror (reachable from Russia without a VPN); matches CID_ISSUERS in src/cid.js.
ID_MIRROR = "https://ru.id.cumuluscloud.app"


# A hex colour, but not an HTML entity such as &#8593; or a longer word.
HEX = re.compile(r"(?<![&\w])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])")


SCRIPTING = re.compile(r"\b(?:chrome|browser)\.scripting\b")


def grey(match: re.Match) -> str:
    """The grey of equal brightness for a hex colour; greys are left as they are."""
    digits = match.group(1)
    if len(digits) < 6:
        digits = "".join(c * 2 for c in digits)
    r, g, b = (int(digits[i : i + 2], 16) for i in (0, 2, 4))
    if r == g == b:
        return match.group(0)
    level = round(0.299 * r + 0.587 * g + 0.114 * b)
    return "#" + f"{level:02x}" * 3 + digits[6:]


def lost(new: Path) -> list[str]:
    """Files in OUT that the freshly built copy would change or remove."""
    if not OUT.exists():
        return []
    names = []
    for old in sorted(OUT.rglob("*")):
        if not old.is_file() or old.name == ".DS_Store":
            continue
        rel = old.relative_to(OUT)
        if not (new / rel).is_file() or (new / rel).read_bytes() != old.read_bytes():
            names.append(rel.as_posix())
    return names


def main(src_repo: str, overwrite: bool = False) -> int:
    src = Path(src_repo) / "extension"
    if not (src / "manifest.json").exists():
        print(f"No extension/manifest.json under {src_repo}", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        new = Path(tmp) / "Resources"
        build(src, new)
        changed = lost(new)
        if changed and not overwrite:
            print("Nothing written. The port would change or remove these files:", file=sys.stderr)
            for name in changed:
                print(f"  {name}", file=sys.stderr)
            print("Run again with --overwrite to replace them, then merge the local changes back.", file=sys.stderr)
            return 2
        if OUT.exists():
            shutil.rmtree(OUT)
        shutil.copytree(new, OUT)

    print(f"Safari extension written to {OUT.relative_to(ROOT)}")
    return 0


def build(src: Path, out: Path) -> None:
    """Writes the Safari copy of the extension in src to out."""
    shutil.copytree(src, out, ignore=lambda d, names: [n for n in names if n in SKIP and Path(d) == src])
    for name in ("safari-shim.js", "safari-background.js", "safari.css"):
        shutil.copy(SHIM / name, out / "src" / name)

    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    manifest.pop("side_panel", None)
    manifest.pop("minimum_chrome_version", None)
    perms = [p for p in manifest.get("permissions", []) if p not in ("sidePanel", "identity")]
    # "scripting" lets the extension run code in pages; ask for it only if some script uses it.
    if not any(SCRIPTING.search(f.read_text(encoding="utf-8")) for f in out.rglob("*.js")):
        perms = [p for p in perms if p != "scripting"]
    if "tabs" not in perms:
        perms.append("tabs")
    manifest["permissions"] = perms
    hosts = manifest.setdefault("host_permissions", [])
    if f"{ID_MIRROR}/*" not in hosts:
        hosts.append(f"{ID_MIRROR}/*")
    policy = manifest.get("content_security_policy", {})
    pages = policy.get("extension_pages", "")
    if "connect-src " in pages and ID_MIRROR not in pages:
        policy["extension_pages"] = pages.replace("connect-src ", f"connect-src {ID_MIRROR} ", 1)
    manifest.setdefault("action", {})["default_popup"] = "src/panel.html"
    manifest["browser_specific_settings"] = {"safari": {"strict_min_version": "17.0"}}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    bg = out / "src" / "background.js"
    bg.write_text('import "./safari-shim.js";\nimport "./safari-background.js";\n' + bg.read_text(encoding="utf-8"), encoding="utf-8")

    for page in ("panel.html", "options.html"):
        path = out / "src" / page
        html = path.read_text(encoding="utf-8")
        first_script = html.index("<script")
        inject = '<script type="module" src="safari-shim.js"></script>\n  '
        if page == "panel.html":
            inject = '<link rel="stylesheet" href="safari.css" />\n  ' + inject
        path.write_text(html[:first_script] + inject + html[first_script:], encoding="utf-8")

    for path in [*out.rglob("*.css"), *out.rglob("*.html")]:
        path.write_text(HEX.sub(grey, path.read_text(encoding="utf-8")), encoding="utf-8")


if __name__ == "__main__":
    paths = [a for a in sys.argv[1:] if a != "--overwrite"]
    sys.exit(main(paths[0] if paths else "../architect", overwrite="--overwrite" in sys.argv[1:]))
