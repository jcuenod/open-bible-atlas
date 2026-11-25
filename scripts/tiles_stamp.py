"""Check that the committed tiles were rendered from the current code and data.

site/tiles/manifest.json records, for each zoom, a hash of the code that renders tiles
(tiles.py, render.py), a fingerprint of the input data (names and sizes of the files under
data/raw that tiles.py reads) and the palette. tiles.py rewrites the entries for the zooms it
renders. Standard library only, so it runs from a git hook or CI without the venv.

  python3 scripts/tiles_stamp.py           check the working tree (CI: no data/, so code only)
  python3 scripts/tiles_stamp.py --staged  check what is about to be committed (pre-commit hook)
  python3 scripts/tiles_stamp.py --update [--zooms 3-11]
                                           re-stamp without rendering, after a change you know
                                           leaves the tiles unchanged (e.g. a static-map tweak)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TILES = "site/tiles"
MANIFEST = f"{TILES}/manifest.json"
CODE = ("scripts/tiles.py", "scripts/render.py")
DATA = ROOT / "data" / "raw"
DATA_DIRS = ("etopo", "etopo60", "srtm", "ne")      # what tiles.py loads, via render.py
ZOOMS = range(3, 12)                                 # every zoom the site serves


def read_tree(path):
    p = ROOT / path
    return p.read_bytes() if p.exists() else None


def read_index(path):
    r = subprocess.run(["git", "show", f":{path}"], cwd=ROOT, capture_output=True)
    return r.stdout if r.returncode == 0 else None


def code_hash(read=read_tree):
    h = hashlib.sha256()
    for path in CODE:
        h.update(path.encode() + b"\0" + (read(path) or b"") + b"\0")
    return h.hexdigest()[:16]


def data_hash():
    """Fingerprint of the input files (path and size), or None where data/ is absent."""
    if not DATA.is_dir():
        return None
    h = hashlib.sha256()
    for d in DATA_DIRS:
        for f in sorted((DATA / d).rglob("*")):
            if f.is_file():
                h.update(f"{f.relative_to(DATA)}\0{f.stat().st_size}\0".encode())
    return h.hexdigest()[:16]


def load(read=read_tree):
    raw = read(MANIFEST)
    return json.loads(raw) if raw else {}


def save(manifest):
    p = ROOT / MANIFEST
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(dict(sorted(manifest.items(), key=lambda kv: int(kv[0]))), indent=1) + "\n")


def unstamp(zooms):
    """Forget zooms about to be re-rendered, so an interrupted build reads as stale."""
    m = load()
    for z in zooms:
        m.pop(str(z), None)
    save(m)


def stamp(zooms, palette):
    m = load()
    entry = {"code": code_hash(), "data": data_hash(), "palette": palette}
    for z in zooms:
        m[str(z)] = entry
    save(m)


def git_lines(*args):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    return [l for l in r.stdout.splitlines() if l]


def span(zooms):
    lo, hi = min(zooms), max(zooms)
    return str(lo) if lo == hi else f"{lo}-{hi}"


def check(staged):
    read = read_index if staged else read_tree
    m, code, data = load(read), code_hash(read), data_hash()
    stale, why = [], []
    for z in ZOOMS:
        e = m.get(str(z))
        if e is None:
            stale.append(z)
            why.append(f"z{z}: no stamp (never rendered, or its last build was interrupted)")
        elif e["code"] != code:
            stale.append(z)
            why.append(f"z{z}: tiles.py or render.py changed since it was rendered")
        elif data and e["data"] and e["data"] != data:
            stale.append(z)
            why.append(f"z{z}: data/raw changed since it was rendered")
    palettes = {e["palette"] for e in m.values()}
    if len(palettes) > 1:
        why.append(f"zooms were rendered with different palettes: {', '.join(sorted(palettes))}")

    loose = []
    if staged:   # rendered but not added: the manifest would vouch for tiles that aren't committed
        loose = git_lines("diff", "--name-only", "--", TILES) + \
                git_lines("ls-files", "--others", "--exclude-standard", "--", TILES)

    if not why and not loose:
        return 0
    where = "staged " if staged else ""
    print(f"tiles: {where}tiles are out of date", file=sys.stderr)
    for w in why:
        print(f"  {w}", file=sys.stderr)
    if loose:
        print(f"  {len(loose)} file(s) under {TILES} are changed but not staged, e.g. {loose[0]}",
              file=sys.stderr)
    print("Fix:", file=sys.stderr)
    if stale or len(palettes) > 1:
        zs = stale or list(ZOOMS)
        print(f"  .venv/bin/python scripts/tiles.py --zooms {span(zs)}", file=sys.stderr)
    print(f"  git add {TILES}", file=sys.stderr)
    if stale:
        print("If the change doesn't affect tiles, re-stamp instead:\n"
              f"  python3 scripts/tiles_stamp.py --update --zooms {span(stale)} && git add {MANIFEST}",
              file=sys.stderr)
    if staged:
        print("(git commit --no-verify skips this check; the Pages deploy repeats it.)", file=sys.stderr)
    return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--staged", action="store_true", help="check the git index (pre-commit)")
    ap.add_argument("--update", action="store_true", help="re-stamp zooms without rendering")
    ap.add_argument("--zooms", default=f"{ZOOMS[0]}-{ZOOMS[-1]}")
    a = ap.parse_args()
    if a.update:
        lo, _, hi = a.zooms.partition("-")
        zooms = range(int(lo), int(hi or lo) + 1)
        palettes = {e["palette"] for e in load().values()} or {"atlas"}
        if len(palettes) > 1:
            sys.exit(f"tiles: mixed palettes {sorted(palettes)}; re-render instead")
        stamp(zooms, palettes.pop())
        print(f"tiles: re-stamped z{span(zooms)}")
        return 0
    return check(a.staged)


if __name__ == "__main__":
    sys.exit(main())
