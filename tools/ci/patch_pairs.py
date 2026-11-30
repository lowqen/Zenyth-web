#!/usr/bin/env python3
"""Engine patches that exist on both sides — this repository (WASM) and lowqen/Zenyth (Android).

The two engines are built from different upstream commits (web 1387d113, Android 3c94c2a9) with
different SIMD code, so the same change is kept as two patch files. tools/patches/android-pairs.json
lists the pairs and what kind each is:

  same      the two files change exactly the same lines (+/- lines equal; context and line numbers
            may differ). Editing one side alone fails here until the other side is edited too.
  adapted   the same change, re-fitted to the other base. The manifest records a hash of each side's
            +/- lines; editing either side fails until the change is ported and `--update` re-records.
  isa       the same idea in another instruction set (WASM SIMD vs NEON). Recorded like `adapted`.

  python3 tools/ci/patch_pairs.py --android <lowqen/Zenyth>/tools/patches [--update]

Run by .github/workflows/engine-patches.yml here and by lowqen/Zenyth's engine-source.yml, so a change
on either side is checked against the other. Exit 1 on any mismatch; `--update` rewrites the recorded
hashes after a port has been made (and reviewed) by hand.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "tools" / "patches"
MANIFEST = WEB / "android-pairs.json"


def body(path):
    """The +/- lines of a patch, without file headers or CRs: what it changes, not where."""
    out = []
    for line in path.read_bytes().decode("utf-8").replace("\r", "").split("\n"):
        if line.startswith(("+++", "---")):
            continue
        if line.startswith(("+", "-")):
            out.append(line)
    return "\n".join(out) + "\n"


def digest(path):
    return hashlib.sha256(body(path).encode("utf-8")).hexdigest()[:16]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--android", required=True, type=Path, help="lowqen/Zenyth tools/patches")
    ap.add_argument("--update", action="store_true", help="re-record the hashes of adapted/isa pairs")
    a = ap.parse_args()

    m = json.loads(MANIFEST.read_text(encoding="utf-8"))
    fail = 0
    rows = []
    for pair in m["pairs"]:
        w, d, kind = WEB / pair["web"], a.android / pair["android"], pair["kind"]
        missing = [str(p) for p in (w, d) if not p.is_file()]
        if missing:
            rows.append((pair["web"], pair["android"], kind, "MISSING " + ", ".join(missing)))
            fail = 1
            continue
        if kind == "same":
            ok = body(w) == body(d)
            rows.append((pair["web"], pair["android"], kind, "OK" if ok else "DIFFERENT — edit both sides"))
            fail |= not ok
        elif kind in ("adapted", "isa"):
            now = {"web": digest(w), "android": digest(d)}
            if a.update:
                pair["sha"] = now
                rows.append((pair["web"], pair["android"], kind, "re-recorded"))
                continue
            changed = [side for side in ("web", "android") if pair.get("sha", {}).get(side) != now[side]]
            rows.append((pair["web"], pair["android"], kind,
                         "OK" if not changed else f"CHANGED on {' and '.join(changed)} — port it, then --update"))
            fail |= bool(changed)
        else:
            rows.append((pair["web"], pair["android"], kind, "unknown kind"))
            fail = 1

    paired_w = {p["web"] for p in m["pairs"]}
    paired_d = {p["android"] for p in m["pairs"]}
    only_w = sorted(set(p.name for p in WEB.glob("*.patch")) - paired_w - set(m.get("web_only", [])))
    only_d = sorted(set(p.name for p in a.android.glob("*.patch")) - paired_d - set(m.get("android_only", [])))

    print("| web | android | kind | |")
    print("|---|---|---|---|")
    for r in rows:
        print("| " + " | ".join(r) + " |")
    for name in only_w:
        print(f"| {name} | — | ? | not in android-pairs.json: pair it or list it under web_only |")
    for name in only_d:
        print(f"| — | {name} | ? | not in android-pairs.json: pair it or list it under android_only |")
    fail |= bool(only_w or only_d)

    if a.update:
        MANIFEST.write_bytes((json.dumps(m, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
        print("\nandroid-pairs.json updated.")
    sys.exit(1 if fail and not a.update else 0)


if __name__ == "__main__":
    main()
