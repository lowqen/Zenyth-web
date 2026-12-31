#!/usr/bin/env python3
"""The versions Dependabot cannot see, against the newest stable ones.

Dependabot watches npm (one pnpm workspace: the root and desktop/), cargo
(desktop/src-tauri) and GitHub Actions. It does not watch the runner images,
Node, pnpm itself, the Rust toolchain or emsdk (docs/toolchain.md). This reads
what the repo pins, asks each upstream for its newest stable release, and
prints a Markdown table. Same shape as lowqen/Zenyth's script of the same name.

  python3 .github/scripts/toolchain_watch.py [--out report.md]

Exit 0 always; the last line is `outdated=<n>` (also written to
$GITHUB_OUTPUT when set). A lookup that fails is reported as such, never as
"up to date".
"""
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WF = ROOT / ".github" / "workflows"


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "zenyth-toolchain-watch"})
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8")


def vkey(v):
    return [int(x) for x in re.findall(r"\d+", v)]


def workflow_values(pattern):
    found = set()
    for f in sorted(WF.glob("*.yml")):
        found.update(re.findall(pattern, f.read_text(encoding="utf-8"), re.M))
    return found


def one(values, what):
    if len(values) != 1:
        raise ValueError(f"{what}: expected one pinned value, found {sorted(values) or 'none'}")
    return next(iter(values))


# --- what the repo pins -------------------------------------------------------

def pinned():
    p = {}
    p["runner"] = one(workflow_values(r"runs-on:\s*ubuntu-(\d+\.\d+)\s*$"), "Ubuntu runner")
    p["runner_win"] = one(workflow_values(r"runs-on:\s*windows-(\d+)\s*$"), "Windows runner")
    p["node"] = one(workflow_values(r'node-version:\s*"(\d+)"'), "setup-node")
    p["pnpm"] = re.search(r'"packageManager":\s*"pnpm@([\d.]+)"', read("package.json")).group(1)
    p["rust"] = re.search(r'^channel\s*=\s*"([\d.]+)"', read("desktop/src-tauri/rust-toolchain.toml"), re.M).group(1)
    # The analysis engine. The bot engine stays on its old emsdk on purpose (docs/toolchain.md).
    p["emsdk"] = re.search(r'^ *EMSDK_VERSION: "([\d.]+)"', read(".github/workflows/engine-zdb.yml"), re.M).group(1)
    return p


# --- newest stable upstream ---------------------------------------------------

def runner_images():
    tags = []
    for page in (1, 2, 3):
        rels = json.loads(fetch(f"https://api.github.com/repos/actions/runner-images/releases?per_page=100&page={page}"))
        tags += [r["tag_name"] for r in rels if not r.get("prerelease")]
        if len(rels) < 100:
            break
    return tags


_TAGS = None


def tags():
    global _TAGS
    if _TAGS is None:
        _TAGS = runner_images()
    return _TAGS


def latest_ubuntu():
    return f"{max(int(m.group(1)) for t in tags() if (m := re.match(r'ubuntu(\d+)/', t)))}.04"


def latest_windows():
    return f"20{max(int(m.group(1)) for t in tags() if (m := re.match(r'win(\d+)/', t)))}"


def latest_node_lts():
    for v in json.loads(fetch("https://nodejs.org/dist/index.json")):
        if v["lts"]:
            return v["version"].lstrip("v").split(".")[0]


def latest_pnpm():
    return json.loads(fetch("https://registry.npmjs.org/pnpm/latest"))["version"]


def latest_rust():
    return re.search(r'\[pkg\.rust\]\s*\nversion = "([\d.]+)', fetch("https://static.rust-lang.org/dist/channel-rust-stable.toml")).group(1)


def latest_emsdk():
    names = [t["name"] for t in json.loads(fetch("https://api.github.com/repos/emscripten-core/emsdk/tags?per_page=100"))]
    return max((n for n in names if re.fullmatch(r"\d+\.\d+\.\d+", n)), key=vkey)


# --- compare -------------------------------------------------------------------

ROWS = [
    # key, label, upstream lookup
    ("runner", "Ubuntu runner", latest_ubuntu),
    ("runner_win", "Windows runner (desktop)", latest_windows),
    ("node", "Node.js LTS", latest_node_lts),
    ("pnpm", "pnpm", latest_pnpm),
    ("rust", "Rust (desktop/src-tauri)", latest_rust),
    ("emsdk", "emsdk (WASM analysis engine — bump with an engine update)", latest_emsdk),
]


def main():
    out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    lines = ["| Item | Pinned | Newest stable | |", "|---|---|---|---|"]
    outdated = 0
    try:
        pins = pinned()
    except Exception as e:  # a pin the script cannot read is a failure, not "up to date"
        pins, err = {}, f"pin unreadable: {type(e).__name__}: {e}"
    for key, label, lookup in ROWS:
        have = pins.get(key, "?")
        try:
            if have == "?":
                raise RuntimeError(err)
            new = lookup()
            newer = vkey(new) > vkey(have)
            mark = "**update available**" if newer else "up to date"
            outdated += newer
        except Exception as e:  # report, never pass silently
            new, mark = "?", f"lookup failed: {type(e).__name__}"
        lines.append(f"| {label} | `{have}` | `{new}` | {mark} |")
    report = "\n".join(lines) + "\n"
    print(report)
    if out:
        Path(out).write_text(report, encoding="utf-8")
    print(f"outdated={outdated}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"outdated={outdated}\n")


if __name__ == "__main__":
    main()
