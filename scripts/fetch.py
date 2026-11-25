"""Download the public-domain source data for the relief samples into data/raw/.

  ETOPO 2022 15" surface elevation + bathymetry (NOAA NCEI, public domain), 15 deg tiles
  ETOPO 2022 60" global (one 466 MB file) for the zoomed-out tiles
  SRTM 1" elevation (NASA/USGS, public domain) via the Tilezen "skadi" mirror on AWS
  Natural Earth 1:10m ocean, lakes, rivers (public domain)
  OpenBible.info Bible Geocoding Data (CC BY 4.0): places and the shapes of regions

Re-running skips files that already exist.
"""
from __future__ import annotations

import json
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
UA = {"User-Agent": "open-bible-atlas/0.1 (relief samples)"}

ETOPO = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/15s/15s_surface_elev_gtif/ETOPO_2022_v1_15s_{t}_surface.tif"
# tiles are named by their NW corner and span 15 deg: 0-60N for 15W-60E (Spain to Persis, the Danube
# to Kush and Sheba)
ETOPO_TILES = [f"{ns}{ew}" for ns in ("N60", "N45", "N30", "N15") for ew in ("W015", "E000", "E015", "E030", "E045")]

ETOPO60 = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/60s/60s_surface_elev_gtif/ETOPO_2022_v1_60s_N90W180_surface.tif"

SKADI = "https://s3.amazonaws.com/elevation-tiles-prod/skadi/{ns}/{t}.hgt.gz"
# 1-deg tiles named by SW corner: Dan to the northern Negev, coast to Damascus and the Transjordan plateau.
# Note: the skadi mirror merges ETOPO bathymetry into the sea, so sea pixels are negative.
SRTM_TILES = [f"N{la:02d}E{lo:03d}" for la in (30, 31, 32, 33) for lo in (34, 35, 36)]

NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/{f}.geojson"
NE_FILES = ["ne_10m_ocean", "ne_10m_lakes", "ne_10m_rivers_lake_centerlines"]


def get(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    print(f"  {url}", file=sys.stderr)
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.rename(dest)


OBI = "https://raw.githubusercontent.com/openbibleinfo/Bible-Geocoding-Data/main/{f}"
OBI_FILES = ["data/ancient.jsonl", "data/modern.jsonl", "data/geometry.jsonl", "readme.md"]
# place types drawn as regions; their shapes (isobands, polygons, circles) shade passage regions
OBI_REGION_TYPES = {"region", "natural area", "valley"}
# the geometry roles that hold a path, simplest first (shared with build_site.py)
PATH_ROLES = ("simplified_precise", "simplified_geometry", "simplified_local", "precise", "geometry", "local")


def openbible() -> None:
    """OpenBible.info Bible Geocoding Data (CC BY 4.0): places, plus the GeoJSON of region shapes."""
    for f in OBI_FILES:
        get(OBI.format(f=f), RAW / "openbible" / Path(f).name)
    files = set()
    for line in open(RAW / "openbible" / "ancient.jsonl"):
        r = json.loads(line)
        ids = r.get("identifications") or []
        if not ids:
            continue
        res = (ids[0].get("resolutions") or [{}])[0]
        roles = res.get("geojson_roles") or {}
        region = OBI_REGION_TYPES & set(r.get("types") or []) and "geometry" in roles
        # rivers (and the odd valley) drawn as paths: the course is shown along the line
        path = res.get("ancient_geometry") == "path" and roles.keys() & set(PATH_ROLES)
        if region or path:
            files.add(r["geojson_file"])
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda f: get(OBI.format(f=f"geometry/{f}"), RAW / "openbible" / "geometry" / f), sorted(files)))


def main() -> None:
    openbible()
    for t in ETOPO_TILES:
        get(ETOPO.format(t=t), RAW / "etopo" / f"{t}.tif")
    get(ETOPO60, RAW / "etopo60" / "global.tif")
    for t in SRTM_TILES:
        get(SKADI.format(ns=t[:3], t=t), RAW / "srtm" / f"{t}.hgt.gz")
    for f in NE_FILES:
        get(NE.format(f=f), RAW / "ne" / f"{f}.geojson")
    print("done", file=sys.stderr)


if __name__ == "__main__":
    main()
