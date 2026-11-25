"""Render shaded-relief samples from public-domain data (run scripts/fetch.py first).

  .venv/bin/python scripts/render.py          -> out/*.png + out/index.html

Samples:
  overview-{atlas,parchment}-merc   ETOPO 2022, 20-42N 22-52E, Web Mercator (what MapLibre/Leaflet use)
  overview-atlas-lcc                ETOPO 2022, same area, Lambert conformal conic (a print-atlas projection)
  levant-{atlas,parchment}          SRTM 1", 30.6-33.4N 34.2-36.0E, Web Mercator
  *-labels                          the same with sample labels: OBBD Iron IIB regions + OpenBible.info places

No GDAL: DEMs are read with numpy/tifffile, reprojected by inverse-projecting every
output pixel, and vectors are rasterised with Pillow.
"""
from __future__ import annotations

import gzip
import json
import math
import re
from functools import lru_cache
from pathlib import Path

import numpy as np
import tifffile
import yaml
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "out"
OBBD = ROOT.parent / "obbd"          # sample labels come from the OBBD repo next door
FONTS = Path("/usr/share/fonts/OTF")
R = 6378137.0

# Natural Earth "Lake" features that are modern (reservoirs are dropped by class already)
MODERN_LAKES = {"Lake Razazah"}
# Natural Earth river lines that are modern canals
MODERN_RIVERS = {"Suez Canal", "Ismailiya Canal"}


# ------------------------------------------------------------------ projections

class Mercator:
    def fwd(self, lon, lat):
        lat = np.clip(lat, -85, 85)
        return R * np.radians(lon), R * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))

    def inv(self, x, y):
        return np.degrees(x / R), np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2)

    def scale(self, lat):                      # projected metres per ground metre
        return 1 / np.cos(np.radians(lat))


class LambertConic:
    """Spherical Lambert conformal conic."""

    def __init__(self, lat1=26.0, lat2=40.0, lat0=32.0, lon0=37.0):
        p1, p2, self.l0 = math.radians(lat1), math.radians(lat2), math.radians(lon0)
        t = lambda p: math.tan(math.pi / 4 + p / 2)
        self.n = math.log(math.cos(p1) / math.cos(p2)) / math.log(t(p2) / t(p1))
        self.F = math.cos(p1) * t(p1) ** self.n / self.n
        self.rho0 = self._rho(math.radians(lat0))

    def _rho(self, p):
        return R * self.F / np.tan(np.pi / 4 + p / 2) ** self.n

    def fwd(self, lon, lat):
        lat = np.clip(lat, -80, 89)
        rho, th = self._rho(np.radians(lat)), self.n * (np.radians(lon) - self.l0)
        return rho * np.sin(th), self.rho0 - rho * np.cos(th)

    def inv(self, x, y):
        rho = np.hypot(x, self.rho0 - y)
        th = np.arctan2(x, self.rho0 - y)
        lat = 2 * np.arctan((R * self.F / rho) ** (1 / self.n)) - np.pi / 2
        return np.degrees(self.l0 + th / self.n), np.degrees(lat)

    def scale(self, lat):
        p = np.radians(lat)
        return self.n * self._rho(p) / (R * np.cos(p))


class Grid:
    """Output raster covering a lon/lat box in a projection."""

    def __init__(self, proj, west, south, east, north, width):
        self.proj = proj
        t = np.linspace(0, 1, 400)
        lons = np.concatenate([west + (east - west) * t, np.full_like(t, east), east - (east - west) * t, np.full_like(t, west)])
        lats = np.concatenate([np.full_like(t, south), south + (north - south) * t, np.full_like(t, north), north - (north - south) * t])
        x, y = proj.fwd(lons, lats)
        self.x0, self.x1, self.y0, self.y1 = x.min(), x.max(), y.min(), y.max()
        self.W = width
        self.px = (self.x1 - self.x0) / width
        self.H = int(round((self.y1 - self.y0) / self.px))
        xs = self.x0 + (np.arange(self.W) + 0.5) * self.px
        ys = self.y1 - (np.arange(self.H) + 0.5) * self.px
        X, Y = np.meshgrid(xs, ys)
        self.lon, self.lat = proj.inv(X, Y)
        self.box = (west - 8, south - 8, east + 8, north + 8)   # vertices are clamped here before projecting

    def to_px(self, lon, lat):
        x, y = self.proj.fwd(np.asarray(lon, float), np.asarray(lat, float))
        return (x - self.x0) / self.px, (self.y1 - y) / self.px

    def ground_px(self):
        return self.px / self.proj.scale(self.lat)


# ------------------------------------------------------------------ elevation

class DEM:
    def __init__(self, a, lat0, lon0, d):
        self.a, self.lat0, self.lon0, self.d = a, lat0, lon0, d   # lat0/lon0: centre of pixel [0, 0]

    def sample(self, lon, lat):
        r = (self.lat0 - lat) / self.d
        c = (lon - self.lon0) / self.d
        return ndimage.map_coordinates(self.a, [r, c], order=1, mode="nearest", output=np.float32)


def block_mean(a, f):
    if f == 1:
        return a
    H, W = a.shape[0] // f * f, a.shape[1] // f * f
    return a[:H, :W].reshape(H // f, f, W // f, f).mean(axis=(1, 3), dtype=np.float32)


def load_etopo(f=2, cols=("E015", "E030", "E045"), north=45, south=15):
    """ETOPO 2022 15" mosaic between south and north for the given 15-degree columns (tiles named
    by NW corner, e.g. N45E030 = 30-45N, 30-45E), block-averaged by f. Stored as whole metres
    (int16) to halve memory; missing tiles are left at 0."""
    d, n = 15 / 3600, 3600
    a = np.zeros((round((north - south) * 240), n * len(cols)), np.int16)
    for top in (75, 60, 45, 30, 15):
        if top - 15 >= north or top <= south:
            continue
        r0, r1 = max(0, round((top - north) * 240)), min(n, round((top - south) * 240))
        dst = round((north - top) * 240) + r0
        for j, ew in enumerate(cols):
            path = RAW / "etopo" / f"N{top:02d}{ew}.tif"
            if path.exists():
                a[dst:dst + r1 - r0, j * n:(j + 1) * n] = np.round(tifffile.imread(path)[r0:r1])
    a = block_mean(a, f)
    west = int(cols[0][1:]) * (-1 if cols[0][0] == "W" else 1)
    return DEM(a, north - d * f / 2, west + d * f / 2, d * f)


def load_etopo60(box, f=1):
    """ETOPO 2022 60" (global, one file) cropped to box = (w, s, e, n), block-averaged by f.
    Only the file's 256-px internal tiles that overlap the box are decoded; stored as int16."""
    w, s, e, n = box
    tf = tifffile.TiffFile(RAW / "etopo60" / "global.tif")
    p = tf.pages[0]
    r0, r1, c0, c1 = round((90 - n) * 60), round((90 - s) * 60), round((w + 180) * 60), round((e + 180) * 60)
    a = np.zeros((r1 - r0, c1 - c0), np.int16)
    tl, tw = p.tilelength, p.tilewidth
    ncol = -(-p.imagewidth // tw)
    for ty in range(r0 // tl, (r1 - 1) // tl + 1):
        for tx in range(c0 // tw, (c1 - 1) // tw + 1):
            i = ty * ncol + tx
            tf.filehandle.seek(p.dataoffsets[i])
            seg = p.decode(tf.filehandle.read(p.databytecounts[i]), i)[0].reshape(tl, tw)
            y0, x0 = ty * tl, tx * tw
            ya, yb, xa, xb = max(y0, r0), min(y0 + tl, r1), max(x0, c0), min(x0 + tw, c1)
            a[ya - r0:yb - r0, xa - c0:xb - c0] = np.round(seg[ya - y0:yb - y0, xa - x0:xb - x0])
    tf.close()
    d = 1 / 60
    return DEM(block_mean(a, f), n - d * f / 2, w + d * f / 2, d * f)


def load_srtm(f=2, lats=(30, 31, 32, 33), lons=(34, 35)):
    """SRTM 1" mosaic of the given 1-degree tiles (named by SW corner), block-averaged by f.
    Each tile is reduced on its own (dropping the row/column it shares with its neighbour),
    so peak memory stays near one full-resolution tile."""
    n, m = 3600, 3600 // f
    north, west = max(lats) + 1, min(lons)
    a = np.zeros((len(lats) * m, len(lons) * m), np.float32)
    for la in lats:
        for lo in lons:
            t = np.frombuffer(gzip.open(RAW / "srtm" / f"N{la}E{lo:03d}.hgt.gz").read(), ">i2").reshape(n + 1, n + 1)
            t = t[:n, :n].astype(np.float32)
            t[t < -1000] = 0                            # voids
            r0, c0 = (north - 1 - la) * m, (lo - west) * m
            a[r0:r0 + m, c0:c0 + m] = block_mean(t, f)
    d = 1 / 3600
    return DEM(a, north - d * (f - 1) / 2, west + d * (f - 1) / 2, d * f)


def hillshade(z, gpx, ve, alt=45.0, lights=((315, .55), (270, .15), (0, .15), (225, .15))):
    """Multi-directional Lambertian shade normalised so flat ground = 1."""
    zy, zx = np.gradient(z)
    zx = zx / gpx * ve
    zy = -zy / gpx * ve                                  # rows run south; make +y north
    norm = np.sqrt(1 + zx * zx + zy * zy)
    h = math.radians(alt)
    s = np.zeros_like(z)
    for az, w in lights:
        a = math.radians(az)
        s += w * (-zx * math.sin(a) * math.cos(h) - zy * math.cos(a) * math.cos(h) + math.sin(h)) / norm
    return np.clip(s / math.sin(h), 0, 1.6)


# ------------------------------------------------------------------ vectors

def _rings(geom):
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    for poly in polys:
        for k, ring in enumerate(poly):
            yield k == 0, ring


def _lines(geom):
    return [geom["coordinates"]] if geom["type"] == "LineString" else geom["coordinates"]


def _xy(grid, coords, ss):
    a = np.asarray(coords, float)[:, :2]
    w, s, e, n = grid.box
    x, y = grid.to_px(np.clip(a[:, 0], w, e), np.clip(a[:, 1], s, n))
    return list(zip((x * ss).tolist(), (y * ss).tolist()))


def _inside(grid, coords):
    a = np.asarray(coords, float)
    w, s, e, n = grid.box
    return a[:, 0].max() >= w and a[:, 0].min() <= e and a[:, 1].max() >= s and a[:, 1].min() <= n


@lru_cache(maxsize=None)
def ne(name):
    return tuple(json.load(open(RAW / "ne" / f"{name}.geojson"))["features"])


def water_layers(grid, ss=3, ocean=True, river_scale=1.0):
    """Antialiased water mask, coastline and river alphas (0..1), from Natural Earth 1:10m."""
    W, H = grid.W * ss, grid.H * ss
    fill = Image.new("L", (W, H), 0)
    edge = Image.new("L", (W, H), 0)
    riv = Image.new("L", (W, H), 0)
    df, de, dr = ImageDraw.Draw(fill), ImageDraw.Draw(edge), ImageDraw.Draw(riv)
    feats = list(ne("ne_10m_ocean")) if ocean else []
    for f in ne("ne_10m_lakes"):
        p = f["properties"]
        if p.get("featurecla") != "Reservoir" and p.get("name") not in MODERN_LAKES:
            feats.append(f)
    for f in feats:
        for outer, ring in _rings(f["geometry"]):
            if len(ring) < 3 or not _inside(grid, ring):
                continue
            pts = _xy(grid, ring, ss)
            df.polygon(pts, fill=255 if outer else 0)
            de.line(pts + pts[:1], fill=255, width=max(1, round(ss * .9)))
    for f in ne("ne_10m_rivers_lake_centerlines"):
        p = f["properties"]
        if p.get("featurecla") not in ("River", "Lake Centerline") or p.get("name") in MODERN_RIVERS:
            continue                                     # drops canals and intermittent wadis
        width = ss * river_scale * (2.0 if p.get("scalerank", 9) <= 3 else 1.3 if p.get("scalerank", 9) <= 6 else .9)
        for line in _lines(f["geometry"]):
            if len(line) >= 2 and _inside(grid, line):
                dr.line(_xy(grid, line, ss), fill=255, width=max(1, round(width)), joint="curve")
    down = lambda im: np.asarray(im.resize((grid.W, grid.H), Image.LANCZOS), np.float32) / 255
    return down(fill), down(edge), down(riv)


def _big(mask, min_px):
    lab, n = ndimage.label(mask)
    sizes = ndimage.sum(mask, lab, index=np.arange(1, n + 1))
    keep = np.zeros(n + 1, bool)
    keep[1:] = sizes >= min_px
    return keep[lab], lab


def dem_water(z, min_px=1500):
    """Sea and lakes traced from the DEM. Sea: ground at or below 0 m connected to the west edge
    (the rift is below sea level too, but cut off from the sea by higher ground). Lakes: SRTM
    flattens water surfaces, so large perfectly flat areas below sea level are lakes."""
    low = z <= 0
    lab, _ = ndimage.label(low)
    west = np.unique(lab[:, 0][lab[:, 0] > 0])
    sea = np.isin(lab, west)
    gy, gx = np.gradient(z)
    lakes, _ = _big((np.abs(gx) < 1e-3) & (np.abs(gy) < 1e-3) & (z < -100), min_px)
    m = ndimage.binary_closing(sea | lakes, iterations=2)
    return ndimage.gaussian_filter(m.astype(np.float32), .7)


# ------------------------------------------------------------------ colour

def ramp(z, stops):
    zs = [s[0] for s in stops]
    return np.stack([np.interp(z, zs, [s[1][c] for s in stops]) for c in range(3)], -1).astype(np.float32)


PALETTES = {
    # muted hypsometric tints: faintly olive lowlands, cream and tan uplands, pale high peaks
    "atlas": {
        "land": [(-450, (206, 212, 174)), (0, (218, 219, 184)), (150, (229, 225, 191)), (400, (237, 229, 197)),
                 (800, (235, 219, 183)), (1400, (224, 202, 162)), (2200, (210, 186, 150)), (3200, (214, 204, 190)),
                 (4500, (240, 237, 232))],
        "water": [(-4000, (150, 185, 210)), (-1000, (165, 196, 218)), (-150, (182, 208, 226)), (0, (196, 218, 232))],
        "coast": (98, 132, 158), "river": (104, 146, 180), "shade": .62,
    },
    # one warm paper tone; relief carried by shading alone
    "parchment": {
        "land": [(-450, (236, 224, 198)), (0, (240, 229, 204)), (1500, (232, 218, 190)), (4500, (226, 212, 186))],
        "water": [(-4000, (178, 196, 200)), (0, (200, 213, 213))],
        "coast": (118, 136, 140), "river": (128, 150, 160), "shade": .75,
    },
}


def compose(grid, z_land, z_sea, pal, ve, blur=0.0, dem_water=None, ss=3, river_scale=1.0):
    P = PALETTES[pal]
    zs = ndimage.gaussian_filter(z_land, blur) if blur else z_land
    sh = hillshade(zs, grid.ground_px(), ve)
    k = P["shade"]
    f = 1 + k * (sh - 1)
    land = ramp(z_land, P["land"]) * f[..., None]
    sh_sea = hillshade(ndimage.gaussian_filter(z_sea, 2.0), grid.ground_px(), ve)   # sea shaded from ETOPO only
    water = ramp(np.minimum(z_sea, 0), P["water"]) * (1 + .12 * (sh_sea - 1))[..., None]
    wm, coast, riv = water_layers(grid, ss=ss, ocean=dem_water is None, river_scale=river_scale)
    if dem_water is not None:
        # sea and large lakes traced from the DEM itself (finer than Natural Earth's coast)
        wm = np.maximum(wm, dem_water)
        gy, gx = np.gradient(ndimage.gaussian_filter(wm, .5))
        coast = np.clip(np.hypot(gx, gy) * 1.8, 0, 1)
    img = land * (1 - wm[..., None]) + water * wm[..., None]
    for alpha, col, op in ((riv * (1 - wm), P["river"], .85), (coast, P["coast"], .55)):
        a = (alpha * op)[..., None]
        img = img * (1 - a) + np.array(col, np.float32) * a
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))


# ------------------------------------------------------------------ labels

def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


def spaced(draw, cx, cy, text, fnt, track, fill, halo, placed):
    """Letter-spaced text centred on (cx, cy); skipped if it collides with earlier labels."""
    gap = fnt.size * track
    widths = [fnt.getlength(ch) for ch in text]
    total = sum(widths) + gap * (len(text) - 1)
    asc, desc = fnt.getmetrics()
    box = (cx - total / 2 - 2, cy - asc / 2 - 2, cx + total / 2 + 2, cy + asc / 2 + 2)
    if any(box[0] < b[2] and b[0] < box[2] and box[1] < b[3] and b[1] < box[3] for b in placed):
        return False
    placed.append(box)
    x = cx - total / 2
    for ch, w in zip(text, widths):
        draw.text((x, cy), ch, font=fnt, fill=fill, anchor="lm", stroke_width=max(1, fnt.size // 9), stroke_fill=halo)
        x += w + gap
    return True


def label(img, grid, scale, period="iron2b", tiers=(1, 2, 3), cities=()):
    v = yaml.safe_load(open(OBBD / "vocab" / "map-regions.yaml"))
    per = next(p for p in v["periods"] if p["id"] == period)
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    placed: list = []
    halo = (247, 241, 228, 210)
    hit = lambda b: any(b[0] < q[2] and q[0] < b[2] and b[1] < q[3] and q[1] < b[3] for q in placed)
    # places first, most-mentioned first (they win collisions); a place whose label can't fit is dropped
    shown = 0
    for name, lat, lon, nv, conf in cities:
        x, y = (float(t) for t in grid.to_px(lon, lat))
        if not (6 < x < img.width - 6 and 6 < y < img.height - 6):
            continue
        tier = 0 if nv >= 100 else 1 if nv >= 20 else 2
        r = (4.2, 3.3, 2.5)[tier] * scale
        dot = (x - r - 1, y - r - 1, x + r + 1, y + r + 1)
        if hit(dot):
            continue
        fnt = font("EBGaramond12-Regular.otf", round((17.5, 15, 13)[tier] * scale))
        w = fnt.getlength(name)
        sides = [s_ for s_ in (1, -1) if 4 < x + s_ * (r + 3 + w / 2) - w / 2 and x + s_ * (r + 3 + w / 2) + w / 2 < img.width - 4]
        if not any(spaced(d, x + s_ * (r + 3 + w / 2), y, name, fnt, 0, (52, 34, 22, 255), halo, placed) for s_ in sides):
            continue
        d.ellipse((x - r, y - r, x + r, y + r), fill=(60, 36, 22, 255), outline=(247, 241, 228, 255), width=max(1, round(scale)))
        placed.append(dot)
        shown += 1
    print(f"  {shown} places labelled")
    # then regions, largest first
    size = {1: 25, 2: 17, 3: 14.5, 4: 12.5}
    track = {1: .42, 2: .28, 3: .22, 4: .18}
    regs = [r for r in v["regions"] if r["from"] < per["to"] and r["to"] > per["from"] and r["tier"] in tiers]
    for r in sorted(regs, key=lambda r: r["tier"]):
        x, y = grid.to_px(r["at"][1], r["at"][0])
        x, y = float(x), float(y)
        if not (0 < x < img.width and 0 < y < img.height):
            continue
        if r.get("kind") == "water":
            fnt = font("EBGaramond12-Italic.otf", round(size[r["tier"]] * scale * .95))
            spaced(d, x, y, r["label"], fnt, .06, (52, 86, 118, 235), (0, 0, 0, 0), placed)
        else:
            fnt = font("EBGaramond12-AllSC.otf", round(size[r["tier"]] * scale))
            spaced(d, x, y, r["label"].upper(), fnt, track[r["tier"]], (104, 70, 44, 215), halo, placed)
    return Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")


def openbible_places(min_conf=500, types=("settlement",)):
    """Ancient places from OpenBible.info's Bible Geocoding Data (CC BY 4.0): the best-scoring
    identification of each place, if current scholarship's confidence (time_total) >= min_conf.
    Returns (name, lat, lon, verse count, confidence), most-mentioned first, one per location."""
    best = {}
    for line in open(RAW / "openbible" / "ancient.jsonl"):
        r = json.loads(line)
        ids = r.get("identifications") or []
        if not ids or not set(ids[0].get("types") or []) & set(types):
            continue
        b = ids[0]
        ll = ((b.get("resolutions") or [{}])[0]).get("lonlat")
        conf = b.get("score", {}).get("time_total", 0)
        if not ll or conf < min_conf:
            continue
        lon, lat = (float(t) for t in ll.split(","))
        nv = len(json.loads(r.get("extra") or "{}").get("osises", []))
        name = re.sub(r"\s+\d+$", "", r["friendly_id"])
        k = (round(lat, 2), round(lon, 2))
        if k not in best or nv > best[k][3]:
            best[k] = (name, lat, lon, nv, conf)
    # same name within ~10 km (e.g. OT and Herodian Jericho): keep the more-mentioned one
    out = []
    for p in sorted(best.values(), key=lambda p: -p[3]):
        if not any(q[0] == p[0] and abs(q[1] - p[1]) < .1 and abs(q[2] - p[2]) < .1 for q in out):
            out.append(p)
    return out


def spread(places, cell=2.0, per_cell=2, limit=60):
    """Most-mentioned places, but at most per_cell in any cell-degree square, so a regional
    overview isn't all Levant: Memphis or Ur can win their area over a ninth Judean town."""
    count, out = {}, []
    for p in places:
        k = (int(p[1] // cell), int(p[2] // cell))
        if count.get(k, 0) < per_cell:
            count[k] = count.get(k, 0) + 1
            out.append(p)
            if len(out) == limit:
                break
    return out


# ------------------------------------------------------------------ main

def main():
    OUT.mkdir(exist_ok=True)
    etopo = load_etopo(2)
    places = openbible_places()

    for name, proj in (("merc", Mercator()), ("lcc", LambertConic())):
        g = Grid(proj, 22, 20, 52, 42, 2400)
        z = etopo.sample(g.lon, g.lat)
        for pal in (("atlas", "parchment") if name == "merc" else ("atlas",)):
            img = compose(g, z, z, pal, ve=10, blur=1.2)
            img.save(OUT / f"overview-{pal}-{name}.png", optimize=True)
            label(img, g, 1.3, tiers=(1, 2, 3), cities=spread(places)).save(OUT / f"overview-{pal}-{name}-labels.png", optimize=True)
            print("overview", pal, name, img.size)
        del z

    srtm = load_srtm(2)
    g = Grid(Mercator(), 34.2, 30.6, 36.0, 33.4, 2000)
    zl = srtm.sample(g.lon, g.lat)
    zs = etopo.sample(g.lon, g.lat)                      # bathymetry for the sea tint
    water = dem_water(zl)
    zs = np.where(water > .5, np.minimum(zs, -1), zs)
    for pal in ("atlas", "parchment"):
        img = compose(g, zl, zs, pal, ve=2.2, blur=.6, dem_water=water)
        img.save(OUT / f"levant-{pal}.png", optimize=True)
        label(img, g, 1.6, tiers=(3, 4), cities=places).save(OUT / f"levant-{pal}-labels.png", optimize=True)
        print("levant", pal, img.size)


if __name__ == "__main__":
    main()
