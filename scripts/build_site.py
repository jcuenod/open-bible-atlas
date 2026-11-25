"""Build the interactive atlas data and assets into site/ (tiles come from scripts/tiles.py).

  site/data.js     places and region shapes (OpenBible.info), books/verse counts, periods and regions (OBBD),
                   per-chapter period estimates (OBBD dated entries)
  site/fonts/      EB Garamond (SIL OFL) copied from the system font directory
  site/vendor/     Leaflet 1.9.4 (BSD-2)

Needs the OBBD repo at ../obbd. Uses ../obbd/.cache/bible/web.json for verse counts when
it exists (`./obbd bible-import`), otherwise assumes 25 verses per chapter.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
SITE = ROOT / "site"
OBBD = ROOT.parent / "obbd"
FONTS = Path("/usr/share/fonts/OTF")
LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/"

sys.path.insert(0, str(OBBD / "tools"))
from obbd import refs                                                    # noqa: E402
from obbd.common import ENTRIES, all_entry_ids, load_yaml               # noqa: E402
from obbd.site import DISPUTED_W, ERA_MAX_SPAN, ERA_REL_W               # noqa: E402

# OpenBible place types -> atlas kind: S settlement, M mountain, W water, R region
KINDS = {"settlement": "S", "campsite": "S", "mountain": "M", "hill": "M", "mountain range": "M",
         "body of water": "W", "river": "W", "spring": "W", "well": "W", "pool": "W", "wadi": "W",
         "island": "S", "region": "R", "natural area": "R", "valley": "R"}
MIN_CONF = 200          # below this an identification is too speculative to draw at all


def books():
    bk = [b for b in yaml.safe_load(open(OBBD / "vocab" / "books.yaml"))["books"] if b["corpus"] in ("ot", "nt")]
    aliases = {}
    for b in bk:
        for k in {b["id"], b["sbl"], b["name"], b["sbl"].replace(" ", ""), b["name"].replace(" ", "")}:
            aliases[k.lower()] = b["id"]
    aliases.update({"psalm": "Ps", "psalms": "Ps", "qoh": "Eccl", "song of solomon": "Song", "canticles": "Song"})
    return bk, aliases


def verse_counts(bk):
    web = OBBD / ".cache" / "bible" / "web.json"
    txt = json.load(open(web)) if web.exists() else {}
    out = {}
    for b in bk:
        ch = txt.get(b["id"], {})
        out[b["id"]] = [max(map(int, ch[str(c)])) if ch.get(str(c)) else 25 for c in range(1, b["chapters"] + 1)]
    return out, bool(txt)


def bare(name):
    return re.sub(r"\s+\d+$", "", name)


def clean(desc):
    """OpenBible's identification description as plain text, ancient names without their numbers."""
    s = re.sub(r'<ancient id="\w+">([^<]*)</ancient>', lambda m: bare(m.group(1)), desc or "")
    s = re.sub(r"<[^>]+>", "", s).strip()
    # a bare site name ("Tel Azekah") rather than a relation ("within 5 km of Hebron")
    if s and not RELATION.match(s) and not s.startswith(("near ", "possibly ", "between ", "south ", "north ",
                                                         "east ", "west ", "intersection ", "mouth ")):
        s = "at " + s
    # OpenBible writes "within 500 m"; spelled out, so it can't be read as miles
    return re.sub(r"\b(\d+(?:\.\d+)?) m\b", r"\1 metres", s)


RELATION = re.compile(r"^(another name for|within|in |in the region|about \d|region around|along|at )")
NEAR = re.compile(r"^(?:within|about) (\d+(?:\.\d+)?) (metres|km)")
REGIONISH = {"region", "natural area", "valley", "mountain range"}
VAGUE_KM = 5          # a settlement placed only "within N km of" somewhere vaguer than this gets no dot


def chain(rows, r):
    """The best identification's path through other ancient places: [(record, identification), ...]."""
    res = ((r["identifications"][0].get("resolutions") or [{}])[0])
    path = (res.get("paths") or [[]])[0]
    hops = []
    for step in path:
        a = rows.get(step.get("ancient_id"))
        if a:
            ids = a.get("identifications") or []
            i = step.get("identification_i", 0)
            if i < len(ids):
                hops.append((a, ids[i]))
    return hops or [(r, r["identifications"][0])]


def vague(hops):
    """Placed only somewhere inside a region, or within a wide radius of another place."""
    for i, (_, ident) in enumerate(hops[:-1]):
        d = clean(ident.get("description"))
        if d.startswith(("in ", "in the region")) and set(hops[i + 1][0].get("types") or []) & REGIONISH:
            return True
        m = NEAR.match(d)
        if m and float(m.group(1)) / (1000 if m.group(2) == "metres" else 1) > VAGUE_KM:
            return True
    return False


def idents(r):
    """Up to three identifications as [plain text, confidence], the best always included. The text
    is empty where a region is identified only with itself (its own shape)."""
    out, own = [], "at " + bare(r["friendly_id"])
    water = any(KINDS.get(t) == "W" for t in r.get("types") or [])
    for i, ident in enumerate(r.get("identifications") or []):
        score = ident.get("score", {}).get("time_total", 0)
        if i and (score < 100 or len(out) == 3):
            break
        text = clean(ident.get("description"))
        if water and text.startswith("at "):
            text = "the " + text[3:]                  # "the Jordan River", not "at Jordan River"
        out.append(["" if text == own else text, score])
    return out


def places(bi):
    rows = {}
    for line in open(RAW / "openbible" / "ancient.jsonl"):
        r = json.loads(line)
        rows[r["id"]] = r
    out, unknown, info, area_of, line_of, faint_of, minor_of = [], defaultdict(int), {}, {}, {}, {}, {}
    for r in rows.values():
        ids = r.get("identifications") or []
        if not ids:
            continue
        b = ids[0]
        kind = next((KINDS[t] for t in b.get("types") or [] if t in KINDS), None)
        ll = ((b.get("resolutions") or [{}])[0]).get("lonlat")
        if not kind or not ll or b.get("score", {}).get("time_total", 0) < MIN_CONF:
            continue
        hops = chain(rows, r)
        # A derived identification ("another name for X", "within 500 m of X") is scored for the
        # relation, not the location: the location is only as certain as the place it hangs on.
        conf = min(ident.get("score", {}).get("time_total", 0) for _, ident in hops)
        vs = set()
        for o in json.loads(r.get("extra") or "{}").get("osises", []):
            m = re.match(r"^(\w+)\.(\d+)\.(\d+)$", o)
            if not m or m.group(1) not in bi:
                unknown[o.split(".")[0]] += 1
                continue
            vs.add(bi[m.group(1)] * 1_000_000 + int(m.group(2)) * 1000 + int(m.group(3)))
        if not vs:
            continue
        # Regions hang their point on a capital (Judea on Jerusalem); they are their own site.
        site = r["id"] if kind == "R" else hops[-1][0]["id"]
        for a in {r["id"], site}:
            info.setdefault(a, [bare(rows[a]["friendly_id"]), idents(rows[a])])
        lon, lat = (round(float(t), 4) for t in ll.split(","))
        line = path_line(b, r["id"]) if kind in ("W", "R") else None
        area = region_area(b) if kind == "R" and not line else None
        if area:
            lat, lon = area.pop("l")
            area_of.setdefault(area.pop("key"), area)
        if line:
            line_of.setdefault(line["k"], line["l"])
            if line["f"]:
                faint_of.setdefault(line["k"], line["f"])
            if kind == "W" and not line["snapped"]:
                minor_of[line["k"]] = [int(r["id"] in SEASONAL or bool(minor_of.get(line["k"], [0])[0])), 0]
            if kind == "W":
                print(f"  river {bare(r['friendly_id'])}: {'base-map line' if line['snapped'] else 'OpenStreetMap course'}", file=sys.stderr)
        flags = 1 if kind != "R" and vague(hops) else 0
        out.append([bare(r["friendly_id"]), lat, lon, conf, kind, r["id"], r.get("url_slug", ""), sorted(vs),
                    site, flags, (area and area["k"]) or (line and line["k"])])
    if unknown:
        print("unmatched OSIS books:", dict(unknown), file=sys.stderr)
    contained_courses(minor_of, line_of)
    return out, info, {a["k"]: a["b"] for a in area_of.values()}, line_of, faint_of, minor_of


def contained_courses(minor, lines):
    """Mark each minor course that runs within another (the Valley of Shittim, Joel 3:18, is the
    Wadi en-Nar, the Kidron's lower course) with the key of the course containing it, so the shared
    stretch is drawn once and, when hovered, named for both."""
    from shapely.geometry import MultiLineString
    geo = {k: MultiLineString([[(l[i + 1], l[i]) for i in range(0, len(l), 2)] for l in lines[k]]) for k in minor}
    for a, ga in geo.items():
        for b, gb in geo.items():
            if a != b and ga.length < gb.length and ga.intersection(gb.buffer(.003)).length > .9 * ga.length:
                minor[a][1] = b


PATH_ROLES = ("precise", "geometry", "local", "simplified_precise", "simplified_geometry", "simplified_local")
# Editorial emphasis on a river's course: (OpenBible id, lake whose southernmost shore divides it).
# The Jordan of most biblical narrative is the river between the two seas; OpenBible's course also
# runs the upper Jordan through the Hula to the meeting of its headwaters, which is drawn fainter.
# Each stretch has an id (place id + "#upper" / "#lower") and a name for when it is hovered.
COURSE_SOUTH_OF = {"ae686c9": ("Sea of Galilee", "Lower Jordan", "Upper Jordan")}
# Seasonal streams (dry for much of the year), drawn dashed: the atlas sign for an intermittent
# watercourse. An explicit list rather than a rule: the Arnon (Wadi Mujib) and Zered (Wadi al-Hasa)
# are wadis by name but carry water all year in their lower courses, as does the Nimrim below its
# springs; the Kidron is a "river" by name but runs only in winter.
SEASONAL = {
    "a7a59b4": "Brook of Egypt (Wadi al-Arish)",
    "a57df09": "Besor (Nahal HaBesor)",
    "a553110": "Kidron (Nahal Kidron)",
    "a01769f": "Valley of Shittim (Wadi en-Nar, the lower Kidron)",
    "a4446f1": "Ziz (Wadi Hasasah)",
    "ad041dd": "Azal (Nahal Azal)",
    "a373106": "Kanah (Wadi Qana)",
}
SNAP = .04             # degrees (~4 km): how far the base map's river may stray from OpenStreetMap's
_rivers = None


def drawn_rivers():
    """The Natural Earth river lines the base map draws (scripts/render.py), as one geometry."""
    global _rivers
    if _rivers is None:
        from shapely.geometry import shape
        from shapely.ops import unary_union
        sys.path.insert(0, str(ROOT / "scripts"))
        from render import MODERN_RIVERS
        feats = json.load(open(RAW / "ne" / "ne_10m_rivers_lake_centerlines.geojson"))["features"]
        _rivers = unary_union([shape(f["geometry"]) for f in feats
                               if f["properties"].get("featurecla") in ("River", "Lake Centerline")
                               and f["properties"].get("name") not in MODERN_RIVERS])
    return _rivers


def drawn_course(osm):
    """The stretch of the base map's rivers that OpenStreetMap's course `osm` follows: each drawn
    line running along it (in places 3 km off: Natural Earth is coarse), whole, cut at the points
    nearest the course's two ends. Cutting rather than clipping to a band keeps the line unbroken
    where the drawn river strays, and leaves out tributaries that merely touch it."""
    from shapely.geometry import MultiLineString, Point
    from shapely.ops import linemerge, substring

    band = osm.buffer(SNAP)
    rivers = drawn_rivers()
    lines = [g for g in (rivers.geoms if hasattr(rivers, "geoms") else [rivers]) if g.intersects(band)]
    if not lines:
        return []
    merged = linemerge(MultiLineString(lines))
    ends = [Point(c) for part in (osm.geoms if hasattr(osm, "geoms") else [osm]) for c in (part.coords[0], part.coords[-1])]
    a, z = max(((p, q) for p in ends for q in ends), key=lambda pq: pq[0].distance(pq[1]))
    out = []
    for m in (merged.geoms if hasattr(merged, "geoms") else [merged]):
        if m.intersection(band).length < 2.5 * SNAP:          # a tributary touching the course
            continue
        i, j = sorted((m.project(a), m.project(z)))
        seg = substring(m, i, j)
        if seg.geom_type == "LineString" and seg.length > 2.5 * SNAP and max(osm.distance(Point(c)) for c in seg.coords) < 4 * SNAP:
            out.append(seg)
    return out


def split_at(parts, lake):
    """`parts` split at the southernmost shore of `lake`, as the base map draws it: (south, north),
    the north part stopping at the lake's shore rather than running down its middle."""
    from shapely import clip_by_rect
    from shapely.geometry import shape
    g = next(shape(f["geometry"]) for f in json.load(open(RAW / "ne" / "ne_10m_lakes.geojson"))["features"]
             if f["properties"].get("name") == lake)
    south = g.bounds[1]
    lines = lambda cut: [q for c in cut for q in (c.geoms if hasattr(c, "geoms") else [c])
                         if q.geom_type == "LineString" and q.length > .01]          # no slivers at the shore
    return (lines(clip_by_rect(p, -180, -90, 180, south) for p in parts),
            lines(clip_by_rect(p, -180, south, 180, 90).difference(g) for p in parts))


def path_line(ident, ident_place=None):
    """A river's (or valley's) course as lines of [lat, lon, lat, lon, ...].

    OpenBible.info's course comes from OpenStreetMap, which doesn't quite match the Natural Earth
    river drawn on the base map, so a highlight along it wanders off the blue line. Where the base
    map draws the river, the highlight is that drawn line, cut to the stretch near OpenStreetMap's
    course (so the extent is OpenBible's: the Jordan from its headwaters' confluence to the Salt
    Sea). Small rivers and wadis the base map doesn't draw keep OpenStreetMap's course.
    """
    from shapely.geometry import shape
    from shapely.ops import unary_union

    res = (ident.get("resolutions") or [{}])[0]
    roles = res.get("geojson_roles") or {}
    if res.get("ancient_geometry") != "path":
        return None
    for role in PATH_ROLES:
        fid = (roles.get(role) or {}).get("id")
        feature = next((f for f in _features(fid) if (f.get("id") or (f.get("properties") or {}).get("id")) == fid), None) if fid else None
        if not feature:
            continue
        osm = shape(feature["geometry"])
        if osm.geom_type not in ("LineString", "MultiLineString"):
            continue
        # the drawn line where the base map has the river; OpenStreetMap's course where it doesn't
        # (the Nile above Khartoum, small wadis)
        drawn = drawn_course(osm)
        # (well clear of the drawn line, so a stretch where the two disagree isn't drawn twice)
        rest = osm.difference(unary_union(drawn).buffer(3 * SNAP)) if drawn else osm
        rest = [p for p in (rest.geoms if hasattr(rest, "geoms") else [rest]) if p.geom_type == "LineString" and p.length > 2.5 * SNAP]
        snapped = bool(drawn)
        minx, miny, maxx, maxy = osm.bounds
        tol = max(.0006, .0008 * ((maxx - minx) ** 2 + (maxy - miny) ** 2) ** .5)
        parts = [p.simplify(.002) for p in drawn] + [p.simplify(tol) for p in (rest if drawn else [osm])]
        parts = [q for p in parts for q in (p.geoms if hasattr(p, "geoms") else [p])]
        faint, names = [], None
        if ident_place in COURSE_SOUTH_OF:
            lake, *names = COURSE_SOUTH_OF[ident_place]
            parts, faint = split_at(parts, lake)
        flat = lambda ps: [[c for x, y in p.coords for c in (round(y, 4), round(x, 4))] for p in ps if len(p.coords) > 1]
        lines = flat(parts)
        if lines:
            f = {"id": f"{ident_place}#upper", "name": names[1], "main": {"id": f"{ident_place}#lower", "name": names[0]},
                 "l": flat(faint)} if faint else None
            return {"k": fid.split(".")[0], "l": lines, "f": f, "snapped": snapped}
    return None


# ------------------------------------------------------------------ region shapes
GEOMETRY = RAW / "openbible" / "geometry"
_suggested = None


def suggested(gid):
    global _suggested
    if _suggested is None:
        _suggested = {}
        for line in open(RAW / "openbible" / "geometry.jsonl"):
            g = json.loads(line)
            _suggested[g["id"]] = g.get("suggested") or {}
    return _suggested.get(gid, {})


def region_area(ident):
    """A region's shape as nested confidence bands, outermost first, and a point to label it at.

    OpenBible gives some regions isobands: up to nine nested polygons, from the area 10% of its
    sources include to the core 90% agree on. Other regions have one polygon, or a circle ("about
    50 km around Mount Sinai"); those are shrunk inward into bands, so either way the map can shade
    a region more strongly where it is more certainly the region.
    """
    from shapely.geometry import shape, MultiPolygon, Point, Polygon
    from shapely.ops import polylabel

    res = (ident.get("resolutions") or [{}])[0]
    role = (res.get("geojson_roles") or {}).get("geometry")
    if not role:
        return None
    fid = role["id"]
    feature = None
    for f in _features(fid):
        if f.get("id") == fid or (f.get("properties") or {}).get("id") == fid:
            feature = f
            break
    if not feature:
        return None
    fixed = lambda g: g if g.is_valid else g.buffer(0)
    geom = feature["geometry"]
    if (feature.get("properties") or {}).get("format") == "isobands" and geom["type"] == "MultiPolygon":
        # the members overlap by design (each encloses the next), so they are bands, not one shape
        bands = [off_water(fixed(Polygon(p[0], p[1:]))) for p in geom["coordinates"]]
        bands = [b for b in bands if not b.is_empty]
        if not bands:
            return None
    else:
        g = off_water(fixed(shape(geom)))
        if g.is_empty:
            return None
        polys = list(g.geoms) if isinstance(g, MultiPolygon) else [g]
        main = max(polys, key=lambda p: p.area)
        r_in = polylabel(main, tolerance=main.length / 500).distance(main.exterior)
        bands = [b for b in (g.buffer(-r_in * f) if f else g for f in (0, .3, .55, .8)) if not b.is_empty]
    minx, miny, maxx, maxy = bands[0].bounds
    tol = max(.004, .006 * ((maxx - minx) ** 2 + (maxy - miny) ** 2) ** .5)

    def rings(poly):
        out = []
        for ring in [poly.exterior, *poly.interiors]:
            pts = [c for xy in ring.coords for c in (round(xy[1], 3), round(xy[0], 3))]
            if len(pts) >= 8:
                out.append(pts)
        return out

    encoded = []
    for band in bands:
        band = band.simplify(tol, preserve_topology=True)
        polys = list(band.geoms) if hasattr(band, "geoms") else [band]
        enc = [rs for p in polys if isinstance(p, Polygon) and (rs := rings(p))]
        if enc:
            encoded.append(enc)
    if not encoded:
        return None
    gid = fid.split(".")[0]
    line = suggested(gid).get("label_line_horizontal")
    if line:
        (x1, y1), (x2, y2) = ([float(t) for t in p.split(",")] for p in line)
        label = ((y1 + y2) / 2, (x1 + x2) / 2)
    else:
        core = bands[-1]
        core = max(core.geoms, key=lambda p: p.area) if hasattr(core, "geoms") else core
        pt = polylabel(core, tolerance=max(core.length / 500, 1e-4))
        label = (pt.y, pt.x)
        # A region drawn around a place ("about 50 km around Mount Sinai") would be labelled on
        # top of that place: lift the label toward the top of the area instead.
        ll = res.get("lonlat")
        reach = pt.distance(core.exterior)
        if ll and reach:
            x, y = (float(t) for t in ll.split(","))
            if pt.distance(Point(x, y)) < reach * .4:
                outer = bands[0]
                top = outer.bounds[3]
                label = (pt.y + (top - pt.y) * .55, pt.x)
    return {"key": fid, "k": gid, "b": encoded, "l": (round(label[0], 4), round(label[1], 4))}


_water = None


def off_water(g):
    """`g` less the sea and lakes the base map draws (Natural Earth, as scripts/render.py): a
    region is land, and hatching over the Gulf of Suez or the Mediterranean claims nothing."""
    global _water
    from shapely import clip_by_rect
    from shapely.geometry import shape
    if _water is None:
        sys.path.insert(0, str(ROOT / "scripts"))
        from render import MODERN_LAKES
        feats = json.load(open(RAW / "ne" / "ne_10m_ocean.geojson"))["features"]
        feats += [f for f in json.load(open(RAW / "ne" / "ne_10m_lakes.geojson"))["features"]
                  if f["properties"].get("featurecla") != "Reservoir" and f["properties"].get("name") not in MODERN_LAKES]
        # at ~500 m the coast is as exact as the bands' own outlines, and far cheaper to cut along
        _water = [w for f in feats if not (w := shape(f["geometry"]).buffer(0).simplify(.005)).is_empty]
    from shapely.geometry import MultiPolygon
    minx, miny, maxx, maxy = g.bounds
    for w in _water:
        wx0, wy0, wx1, wy1 = w.bounds
        if wx0 < maxx and minx < wx1 and wy0 < maxy and miny < wy1:
            g = g.difference(clip_by_rect(w, minx - .01, miny - .01, maxx + .01, maxy + .01))
    # drop the crumbs a coast leaves (islets, spits): pieces under 1% of the largest, if small outright
    parts = list(g.geoms) if hasattr(g, "geoms") else [g]
    parts = [p for p in parts if p.geom_type == "Polygon"]
    if not parts:
        return MultiPolygon()
    big = max(p.area for p in parts)
    keep = [p for p in parts if p.area >= .01 * big or p.area >= .05]
    return keep[0] if len(keep) == 1 else MultiPolygon(keep)


_files = {}


def _features(fid):
    """Every downloaded feature whose id shares `fid`'s geometry id."""
    gid = fid.split(".")[0]
    if not _files:
        for f in GEOMETRY.glob("*.geojson"):
            for feat in json.load(open(f)).get("features", []):
                k = feat.get("id") or (feat.get("properties") or {}).get("id") or ""
                _files.setdefault(k.split(".")[0], []).append(feat)
    return _files.get(gid, [])


def chapter_years():
    """Same estimate as the OBBD map: dates of narrowly dated entries tagged to each chapter."""
    cy = defaultdict(list)
    for i in all_entry_ids():
        e = load_yaml(ENTRIES / f"{i}.yaml")
        dt = e.get("date")
        if not dt or (dt.get("to") or dt["from"]) - dt["from"] > ERA_MAX_SPAN:
            continue
        y = round((dt["from"] + (dt.get("to") or dt["from"])) / 2)
        for p in e.get("passages") or []:
            w = ERA_REL_W.get(p["rel"], 0) * (DISPUTED_W if p.get("disputed") else 1)
            if not w:
                continue
            try:
                rs = refs.parse(p["ref"])
            except refs.RefError:
                continue
            for r in rs:
                n = r.c2 - r.c1 + 1
                if n <= 5:
                    for c in range(r.c1, r.c2 + 1):
                        cy[f"{r.book}.{c}"].append([y, round(w / n ** .5, 2)])
                cy[r.book].append([y, round(w / n ** .5, 2)])
    return cy


def assets():
    (SITE / "fonts").mkdir(parents=True, exist_ok=True)
    compressor = shutil.which("woff2_compress")
    for f in ("EBGaramond12-Regular.otf", "EBGaramond12-Italic.otf", "EBGaramond12-AllSC.otf"):
        source = FONTS / f
        dest = SITE / "fonts" / f
        compressed = dest.with_suffix(".woff2")
        shutil.copy(source, dest)
        if compressor and (not compressed.exists() or compressed.stat().st_mtime < source.stat().st_mtime):
            subprocess.run([compressor, str(dest)], check=True)
    (SITE / "vendor").mkdir(exist_ok=True)
    for f in ("leaflet.js", "leaflet.css"):
        dest = SITE / "vendor" / f
        if not dest.exists():
            req = urllib.request.Request(LEAFLET + f, headers={"User-Agent": "open-bible-atlas/0.1"})
            dest.write_bytes(urllib.request.urlopen(req, timeout=60).read())


def main():
    bk, aliases = books()
    bi = {b["id"]: i for i, b in enumerate(bk)}
    vc, real = verse_counts(bk)
    reg = yaml.safe_load(open(OBBD / "vocab" / "map-regions.yaml"))
    pl, info, areas, lines, faint, minor = places(bi)
    data = {
        "books": [{"id": b["id"], "sbl": b["sbl"], "nt": b["corpus"] == "nt"} for b in bk],
        "aliases": aliases,
        "verses": vc,
        # [name, lat, lon, confidence, kind, id, slug, verses, site, flags (1: vague), area or line]
        "places": pl,
        "idents": info,      # id -> [name, [[identification, confidence], ...]]
        "areas": areas,      # area -> confidence bands, outermost first: [[[lat, lon, ...ring], ...polygon], ...]
        "lines": lines,      # area -> a river's course: [[lat, lon, lat, lon, ...], ...]
        # area -> a further stretch of the course, drawn fainter, with its own id and name and those of
        # the main stretch: {"id": "ae686c9#upper", "name": "Upper Jordan", "main": {...}, "l": [...]}
        "faint": faint,
        # rivers the base map doesn't draw, drawn by the site in the base map's style:
        # [1 if seasonal, key of the course it runs within (drawn once, named for both) or 0]
        "minor": minor,
        "periods": reg["periods"],
        "defaultPeriod": reg["default_period"],
        "regions": [{"l": r["label"], "lat": r["at"][0], "lon": r["at"][1], "t": r["tier"], "k": r.get("kind", "land"),
                     "f": r["from"], "to": r["to"], "e": r.get("entry")} for r in reg["regions"]],
        "chapterYears": chapter_years(),
    }
    SITE.mkdir(exist_ok=True)
    (SITE / "data.js").write_text("window.ATLAS=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    assets()
    nrefs = sum(len(p[7]) for p in pl)
    print(f"data.js: {len(pl)} places, {nrefs} verse mentions, {(SITE / 'data.js').stat().st_size // 1024} KB"
          f"{'' if real else ' (verse counts approximated)'}")


if __name__ == "__main__":
    main()
