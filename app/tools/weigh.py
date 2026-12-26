#!/usr/bin/env python3
"""List the byte weight of every file in the static demo app (raw and gzip-9), and check the page budget.

Usage:  python tools/weigh.py [--budget-kb 600]
'Page weight' for the budget = everything a page loads except model.json/pets.json/data.js (data files are
listed separately). MIT License - Copyright (c) 2026 Kaushik Srinivasan.
"""
import argparse, gzip, os, sys

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = {"model.json", "pets.json", "data.js"}
SKIP_DIRS = {"tests", "tools", "__pycache__"}

PAGES = {  # page -> files it loads (no network beyond these)
    "index.html": ["index.html", "style.css", "engine.js", "common.js", "add.js", "LICENSE"],
    "give.html": ["give.html", "style.css", "engine.js", "common.js", "give.js", "LICENSE"],
    "widget-demo.html": ["widget-demo.html", "widget.js", "engine.js", "common.js"],
}


def size(p):
    raw = open(p, "rb").read()
    return len(raw), len(gzip.compress(raw, 9))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--budget-kb", type=float, default=600.0)
    a = ap.parse_args()
    files = {}
    for dp, dn, fn in os.walk(APP):
        dn[:] = [d for d in dn if d not in SKIP_DIRS]
        for f in fn:
            p = os.path.join(dp, f)
            files[os.path.relpath(p, APP).replace("\\", "/")] = size(p)
    print(f"{'file':28} {'bytes':>10} {'gzip':>10}")
    for k in sorted(files):
        print(f"{k:28} {files[k][0]:>10,} {files[k][1]:>10,}")
    code = sum(v[0] for k, v in files.items() if k not in DATA)
    codegz = sum(v[1] for k, v in files.items() if k not in DATA)
    print(f"{'-- all non-data files':28} {code:>10,} {codegz:>10,}")
    print("\nper-page weight (page + its assets, raw / gzip), excluding model.json:")
    bad = 0
    for pg, fs in PAGES.items():
        r = sum(files[f][0] for f in fs if f in files)
        g = sum(files[f][1] for f in fs if f in files)
        extra = files.get("pets.json", (0, 0))
        r2, g2 = r + extra[0], g + extra[1]
        ok = r2 <= a.budget_kb * 1024
        bad += (not ok)
        print(f"  {pg:20} {r:>9,} B raw / {g:>8,} B gz   (+pets.json: {r2:>9,} / {g2:>8,})  {'OK' if ok else 'OVER BUDGET'}")
    if "model.json" in files:
        print(f"\nmodel.json (excluded from budget): {files['model.json'][0]:,} B raw / {files['model.json'][1]:,} B gzip")
    print(f"budget {a.budget_kb:.0f} KB per page excluding model.json: {'PASS' if not bad else 'FAIL'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
