"""Render the atlas base-map tile pyramid (XYZ, Web Mercator, WebP) into site/tiles/.

  base/{z}/{x}/{y}.webp    z3-6   ETOPO 2022 60" over a wide extent (80W-140E, 40S-72N)
                           z7-8   ETOPO 2022 15" over the atlas region (10W-58E, 12-50N)
  detail/{z}/{x}/{y}.webp  z9-11  SRTM over the Levant (30-34N, 34-37E), fading at the edges

  .venv/bin/python scripts/tiles.py [--zooms 3-11] [--palette atlas]

Tiles are rendered in blocks of META x META with a BUF-pixel overlap, so hillshading and
blurs have no seams at tile edges. Each zoom's directory is cleared before it is rendered, and
site/tiles/manifest.json is stamped for it afterwards (see tiles_stamp.py).
"""
from __future__ import annotations

import argparse
import math
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np                                                    # noqa: E402
from PIL import Image                                                 # noqa: E402
from render import (DEM, R, Mercator, block_mean, compose, dem_water,  # noqa: E402
                    load_etopo, load_etopo60, load_srtm)
from tiles_stamp import stamp, unstamp                                # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TILES = ROOT / "site" / "tiles"
E = math.pi * R                                     # half the Web Mercator world width, metres
TS, META, BUF = 256, 8, 24

WIDE = (-80.0, -40.0, 140.0, 72.0)                  # w s e n: z3-6, so zoomed-out views have no margins
REGION = (-10.0, 12.0, 58.0, 50.0)                  # z7-8
ETOPO_BOX = (-15.0, 12.0, 60.0, 50.0)               # extent of the loaded 15" mosaic
DETAIL = (34.0, 30.0, 37.0, 34.0)
DETAIL_FADE = 96                                    # pixels at each native detail zoom
SRTM_LATS, SRTM_LONS = (30, 31, 32, 33), (34, 35, 36)

VE = {3: 24, 4: 19, 5: 15, 6: 11, 7: 8, 8: 6, 9: 4.5, 10: 3.2, 11: 2.3}       # vertical exaggeration
BLUR = {3: .6, 4: .7, 5: .8, 6: 1.0, 7: 1.1, 8: 1.2, 9: 1.0, 10: .8, 11: .6}   # px, before shading
ETOPO60_F = {3: 4, 4: 4, 5: 2, 6: 1}                                          # block-mean of 60" cells
ETOPO_F = {7: 2, 8: 1}                                                        # block-mean of 15" cells
SRTM_F = {9: 4, 10: 2, 11: 1}                                                 # block-mean of the 2" mosaic
RIVER = {3: .6, 4: .65, 5: .75, 6: .85, 7: 1.0, 8: 1.15, 9: 1.3, 10: 1.5, 11: 1.7}
OUTSIDE = (232, 226, 212)                           # fill beyond the ETOPO extent


class TileGrid:
    """Pixel grid for a block of tiles plus a buffer, with per-pixel lon/lat."""

    def __init__(self, z, tx, ty, nx, ny, buf=BUF):
        self.proj = Mercator()
        self.px = 2 * E / (2 ** z * TS)
        self.x0 = -E + tx * TS * self.px - buf * self.px
        self.y1 = E - ty * TS * self.px + buf * self.px
        self.W, self.H = nx * TS + 2 * buf, ny * TS + 2 * buf
        xs = self.x0 + (np.arange(self.W) + .5) * self.px
        ys = self.y1 - (np.arange(self.H) + .5) * self.px
        lon1, lat1 = self.proj.inv(xs, ys)
        self.lon, self.lat = np.meshgrid(lon1, lat1)
        self.box = (lon1.min() - 2, lat1.min() - 2, lon1.max() + 2, lat1.max() + 2)

    def to_px(self, lon, lat):
        x, y = self.proj.fwd(np.asarray(lon, float), np.asarray(lat, float))
        return (x - self.x0) / self.px, (self.y1 - y) / self.px

    def ground_px(self):
        return self.px / self.proj.scale(self.lat)


def ftile(lon, lat, z):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def tile_range(box, z):
    """Inclusive index ranges of tiles that overlap box."""
    w, s, e, n = box
    fx0, fy0 = ftile(w, n, z)
    fx1, fy1 = ftile(e, s, z)
    return math.floor(fx0), math.ceil(fx1) - 1, math.floor(fy0), math.ceil(fy1) - 1


def detail_alpha(grid):
    """Fade in from the source boundary, including within partially covered tiles."""
    west, south, east, north = DETAIL
    left, top = grid.to_px(west, north)
    right, bottom = grid.to_px(east, south)
    x = np.arange(grid.W) + .5
    y = np.arange(grid.H) + .5
    ax = np.clip(np.minimum(x - left, right - x) / DETAIL_FADE, 0, 1)
    ay = np.clip(np.minimum(y - top, bottom - y) / DETAIL_FADE, 0, 1)
    ax = ax**2 * (3 - 2 * ax)
    ay = ay**2 * (3 - 2 * ay)
    return Image.fromarray(np.rint(255 * ay[:, None] * ax[None, :]).astype(np.uint8))


def coarsen(dem, k):
    """DEM block-averaged by k (pixel-is-area georeferencing)."""
    if k == 1:
        return dem
    top, left = dem.lat0 + dem.d / 2, dem.lon0 - dem.d / 2
    d = dem.d * k
    return DEM(block_mean(dem.a, k), top - d / 2, left + d / 2, d)


def fresh(layer, z):
    shutil.rmtree(TILES / layer / str(z), ignore_errors=True)


def save_block(img, layer, z, tx, ty, nx, ny, keep=lambda x, y: True):
    n = 0
    for i in range(nx):
        for j in range(ny):
            if not keep(tx + i, ty + j):
                continue
            d = TILES / layer / str(z) / str(tx + i)
            d.mkdir(parents=True, exist_ok=True)
            img.crop((BUF + i * TS, BUF + j * TS, BUF + (i + 1) * TS, BUF + (j + 1) * TS)).save(
                d / f"{ty + j}.webp", "WEBP", quality=82, method=5)
            n += 1
    return n


def blocks(x0, x1, y0, y1):
    for tx in range(x0, x1 + 1, META):
        for ty in range(y0, y1 + 1, META):
            yield tx, ty, min(META, x1 - tx + 1), min(META, y1 - ty + 1)


def render_wide(zooms, pal):
    etopo = load_etopo60(WIDE)
    for z in [z for z in zooms if z in ETOPO60_F]:
        t0, n = time.time(), 0
        fresh("base", z)
        dem = coarsen(etopo, ETOPO60_F[z])
        for tx, ty, nx, ny in blocks(*tile_range(WIDE, z)):
            g = TileGrid(z, tx, ty, nx, ny)
            zz = dem.sample(g.lon, g.lat)
            img = compose(g, zz, zz, pal, ve=VE[z], blur=BLUR[z], ss=2, river_scale=RIVER[z])
            n += save_block(img, "base", z, tx, ty, nx, ny)
        print(f"base z{z}: {n} tiles in {time.time() - t0:.0f}s", flush=True)
    return etopo                                        # 60" = the 15" mosaic block-averaged by 4


def render_base(zooms, pal):
    zooms = [z for z in zooms if z in ETOPO_F]
    if not zooms:
        return
    etopo = load_etopo(1, cols=("W015", "E000", "E015", "E030", "E045"), north=50, south=12)
    for z in zooms:
        t0, n = time.time(), 0
        fresh("base", z)
        dem = coarsen(etopo, ETOPO_F[z])
        for tx, ty, nx, ny in blocks(*tile_range(REGION, z)):
            g = TileGrid(z, tx, ty, nx, ny)
            zz = dem.sample(g.lon, g.lat)
            img = compose(g, zz, zz, pal, ve=VE[z], blur=BLUR[z], ss=2, river_scale=RIVER[z])
            w, s, e, nn = ETOPO_BOX
            out = (g.lon < w) | (g.lon > e) | (g.lat < s) | (g.lat > nn)
            if out.any():
                a = np.asarray(img).copy()
                a[out] = OUTSIDE
                img = Image.fromarray(a)
            n += save_block(img, "base", z, tx, ty, nx, ny)
        print(f"base z{z}: {n} tiles in {time.time() - t0:.0f}s", flush=True)


def render_detail(zooms, pal, bathy):
    zooms = [z for z in zooms if z in SRTM_F]
    if not zooms:
        return
    srtm = load_srtm(2, SRTM_LATS, SRTM_LONS)
    water = DEM(dem_water(srtm.a, min_px=1500), srtm.lat0, srtm.lon0, srtm.d)
    for z in zooms:
        t0, n = time.time(), 0
        fresh("detail", z)
        dem = coarsen(srtm, SRTM_F[z])
        for tx, ty, nx, ny in blocks(*tile_range(DETAIL, z)):
            g = TileGrid(z, tx, ty, nx, ny)
            zl = dem.sample(g.lon, g.lat)
            wm = np.clip(water.sample(g.lon, g.lat), 0, 1)
            zs = np.where(wm > .5, np.minimum(bathy.sample(g.lon, g.lat), -1), 0).astype(np.float32)
            img = compose(g, zl, zs, pal, ve=VE[z], blur=BLUR[z], dem_water=wm, ss=2, river_scale=RIVER[z])
            img.putalpha(detail_alpha(g))
            n += save_block(img, "detail", z, tx, ty, nx, ny)
        print(f"detail z{z}: {n} tiles in {time.time() - t0:.0f}s", flush=True)


def main():
    global META
    ap = argparse.ArgumentParser()
    ap.add_argument("--zooms", default="3-11")
    ap.add_argument("--palette", default="atlas")
    ap.add_argument("--meta", type=int, default=8, help="tiles per render block side (lower = less memory)")
    a = ap.parse_args()
    META = a.meta
    lo, _, hi = a.zooms.partition("-")
    zooms = list(range(int(lo), int(hi or lo) + 1))
    unstamp(zooms)                                    # an interrupted build leaves them stale
    bathy = render_wide(zooms, a.palette)             # also the sea floor for the detail tiles
    render_base(zooms, a.palette)
    render_detail(zooms, a.palette, bathy)
    stamp(zooms, a.palette)


if __name__ == "__main__":
    main()
