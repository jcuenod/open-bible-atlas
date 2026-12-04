# Open Bible Atlas

An interactive Bible atlas in the style of a printed study-Bible map: muted elevation
tints, soft shaded relief, ancient names only, with no modern roads, borders or reservoirs.
Type a passage and the map shows the places it mentions, sized by how characteristic they
are of that passage, with region names for the passage's period.

## Interactive atlas (`site/`)

Open `site/index.html` directly, or serve the folder (`python3 -m http.server -d site`).

A panel over the map's left edge holds the search, the period and the places in the passage;
the panel button (or Ctrl+B) slides it away to a rail that keeps the search, without moving the
map. On a narrow screen the search sits above the map and, once there is a passage, its places
open as a sheet from the map's lower edge.

- **Search** (`?ref=1+Sam+17`): type a passage or a place name; `/` focuses the field. The list
  under the field shows how the text is being read and how many places that passage has, and
  Enter takes the first line. References are read loosely: `1sam17`, `I Samuel 17`,
  `first samuel 17:4-11`, `John 3 16`, `Jn 3.16`, `Acts 13 to 14`, `Acts 13, 14`, `Gen 12:1ff`,
  `Phillipians 4`, `Ruth` (a whole book), `Jude 5` (a verse of a one-chapter book), and, with
  1 Samuel 17 showing, just `18` or `17:4`. A list widens to the range that covers it. A place
  name pans to that place and opens its details without changing the passage.
  The map highlights the places OpenBible.info identifies in the range.
  Dot and label size come from Dunning's log-likelihood (G²) of the place's mentions in the
  passage against the whole Bible, so Azekah outranks Jerusalem in 1 Sam 17. Identifications
  with confidence below 500/1000 are hollow and marked "?". The view frames the places,
  leaving far outliers off the map; any relevant place outside the view gets a pointer at
  the map edge (arrow, name, distance) that widens the view when clicked.
- **Places**: the panel lists the passage's places in the order they are first mentioned (or
  A–Z), with the first verse and a count of the rest. Pointing at a row rings its marker;
  choosing one brings the place into view (zooming in if it shares a numbered marker) and opens its
  details, and choosing a marker marks its row.
- **Historical period** (`?era=persia`): OBBD's ten periods drive the region labels. With the
  picker focused, ↑/↓ (and Home/End) change the period in place; Enter or Alt+↓ opens the menu. **Automatic** estimates the
  period from OBBD entries with narrow dates tagged to the passage (falling back to the book,
  then to Roman for NT books); the menu says what the estimate rests on. This reflects the
  sources' dates, so it can drift late: Josh 15
  comes out Assyrian because its towns are attested in 7th-century inscriptions.
- **Scale**: a bar in the map's lower-left corner gives kilometres and miles. Web Mercator
  stretches distances away from the equator, so the bar is measured at the latitude of the
  map's centre and updates as you pan or zoom.
- **Places at one location** share one marker. Another name for a place ("Massah", "another name
  for Meribah"), a spot "within 500 m of" it, or two identifications of the same modern site are
  labelled together, so Exod 17:7 shows *Meribah · Massah?* with "at Rephidim" beneath. The
  popup gives each name's relation, verses and where the site is thought to be, in OpenBible.info's
  words. A derived name takes the confidence of the place it hangs on: OpenBible scores the
  relation ("surely within 500 m of Rephidim"), not the location. Places known only roughly
  ("in Moab", "within 50 km of Beersheba") get no dot; the list marks them "not marked".
- **Regions and rivers**: a passage region is hatched over its shape, densest where most sources
  agree (OpenBible's isobands, or bands shrunk from its outline or circle) and thinning toward a
  dotted line at its widest extent. Shapes are clipped to land (the sea and lakes the base map
  draws) and their corners rounded, and the label sits inside the region, not on its capital. A
  river is traced in blue along the river the base map draws, over the stretch OpenBible's
  (OpenStreetMap) course covers. The Jordan is drawn in two named stretches (`COURSE_SOUTH_OF` in
  `build_site.py`): the Lower Jordan, between the two seas, where most of its biblical mentions
  fall, and the Upper Jordan, above the Sea of Galilee, fainter. Each has an id in `data.js`
  (`ae686c9#lower`, `ae686c9#upper`); OpenBible's verses aren't split between them. Rivers the
  base map doesn't draw (the Jabbok, the Kishon, the wadis) are drawn by the site from zoom 7 in
  the base map's river style, from OpenStreetMap's course. Seasonal streams are dashed, the atlas
  sign for an intermittent watercourse, from an explicit list (`SEASONAL` in `build_site.py`: the
  Brook of Egypt, Besor, Kidron, Ziz, Azal, Kanah; not the Arnon or Zered, which run all year in
  their lower courses). A course that runs within another, as OpenBible's Valley of Shittim
  (Joel 3:18, the Wadi en-Nar) runs along the lower Kidron, is drawn once and named for both when
  hovered. So any river that answers to the pointer is one you can see.
- **Exploring them**: hovering any river OpenBible gives a course for, highlighted or not, reveals
  it and names it (or the stretch) beside the pointer; clicking it opens its details. Hovering
  over a drawn region lights it and names it beside the pointer (the smallest, where drawn regions
  overlap), its fixed label stepping aside meanwhile. Hovering a region or river in the list darkens it and sets its name on a plate.
  Details open beside the shape, not over it, where the map has room.
  A river or region found by name stays highlighted after its details close, until another place
  or a passage is chosen. A region is drawn while its label is in view, so a distant one (Egypt,
  in Exod 19) doesn't cover the map.
- **Context**: without a passage, confident settlements and mountains are labelled by
  importance as space allows; with one, only a few well-known places remain, for orientation,
  along with up to eight places named around the passage: in the rest of its chapters and in the
  chapter either side, nearest first, however rarely the Bible mentions them and even where
  uncertain (Mark 7 shows Mark 6's *Bethsaida?*). So Rev 2 shows Rev 3's Sardis, Philadelphia and
  Laodicea. They keep the text's name, with the better-known site beneath (Hos 6 shows Hos 5's
  Beth-aven, *at Bethel*). The very best-known places (Jerusalem, Samaria) keep their labels ahead
  of these, and a passage that names no places gets none from the next chapter. Where the chapter
  either side is the wrong company, `UNITS` in `site/app.js` lists the chapters read together: a
  unit's chapters reach each other (Ps 43 shows Ps 42's Mount Hermon) but not beyond it, and the
  book's other chapters stand alone. So far it lists psalms.
- Passage labels appear where they fit, followed by region and context labels. Nearby passage
  places share a numbered marker until there is room to separate them. The shapes below the
  number indicate which kinds of places the marker contains. Hover or focus a marker to preview
  names and types, then select a numbered marker to choose a place from the ones it holds.
  Places that would still share a marker at the closest zoom (1 Sam 14's Michmash, and Migron
  and Beth-aven about 1 km away) aren't numbered: they get one dot labelled with all their names,
  *Michmash · Migron? · Beth-aven?*, and choosing it lists them.
- Details open above their marker, or below or beside it where there isn't room above, and
  always point at the marker drawn, even for a place that shares one.
- Clicking a place in the standalone atlas lists its verses in the passage and links to its
  OpenBible.info page. Where a region has an OBBD entry, hover its name or tab to its link icon
  to reveal the link. Touch screens show the icon alongside the name.
- **Credits**: **Sources** in the map's lower-right corner lists the data and its licences,
  including the OpenBible.info credit.

`site/refs.js` is the reference parser; `node scripts/test_refs.mjs` checks it.

### Embed

The panel's share button copies a link to the current passage and historical period (or hands it
to the device's share sheet) and offers **Embed on a website…**, which builds an iframe for them
beside a live preview. The iframe
uses the same `index.html` as the standalone atlas. Set `embed=1` for the embed defaults in
any context. An iframe uses them automatically unless its URL specifies `embed=0`.

```html
<iframe
  id="bible-atlas"
  src="https://example.com/atlas/?embed=1&amp;ref=Acts+13%E2%80%9314&amp;controls=zoom,legend"
  title="Open Bible Atlas"
  loading="lazy"
  style="width:100%;height:520px;border:0"
></iframe>
```

| `controls` value | What it shows |
| --- | --- |
| `passage` | The panel: search and the list of places |
| `period` | Historical period picker (in the panel, or a small control on the map without `passage`) |
| `legend` | Map key for passage places, other places, and uncertain locations (likewise) |
| `zoom` | Zoom and reset buttons |
| `scale` | Distance scale in kilometres and miles |
| `all` | All five groups |
| `none` | Map and sources |

Combine groups with commas. By default, the standalone atlas shows all groups and an embed
shows zoom, reset, and the scale. Credits, touch gestures, and keyboard map navigation work with any set
of controls. Mouse-wheel zoom is off in embeds so visitors can scroll the host page; set
`scrollZoom=1` (or tick **Scroll wheel zooms the map** in the embed dialog) to turn it on, or
`scrollZoom=0` to turn it off in the standalone atlas. `ref`
and `era` apply even when their controls are hidden. Serve the atlas at a URL your readers can reach.

#### Map interactions

In the embed dialog, under **Clicks**, use **Region names** to choose how region names behave. Choose
**Send a message to the page** for clickable names with no icon, or **Do nothing** for plain
labels. **Places** sets what choosing a place marker does in the same way.

| Parameter | Behavior |
| --- | --- |
| `regionLinks=external` | Region icons open OBBD entries in a new tab. This is the default. |
| `regionLinks=event` | Select a region name to send an event to the host. Names with no OBBD entry work too. |
| `regionLinks=none` | Show region names as plain labels. |
| `placeDetails=popup` | Place markers open a map popup. This is the standalone default. |
| `placeDetails=event` | Place markers send a selection event to the host. |
| `placeDetails=none` | Markers show name previews where needed. This is the embed default. |

Set `regionLinks=event&placeDetails=event` to handle both selections on the host page.
Events arrive through `postMessage`. Check the sender's window and origin before using the data.

```js
const atlas = document.getElementById("bible-atlas");
const atlasOrigin = new URL(atlas.src).origin;

window.addEventListener("message", ({ source, origin, data }) => {
  if (source !== atlas.contentWindow || origin !== atlasOrigin) return;

  if (data?.type === "open-bible-atlas:region-select") {
    // data.region has name, kind (land or water), lat, lon, id, and url.
    // id and url are null for regions without an OBBD entry.
    console.log(data.region);
  } else if (data?.type === "open-bible-atlas:place-select") {
    // data.place has id, name, kind, lat, lon, url, confidence, passage, and verses, plus
    // relation (e.g. "another name for Meribah", or null), approximate (true when the place has
    // no dot), site ({ id, name } of the place whose location it shares), and names: every name
    // the passage uses for this location, each with id, name, relation, and verses.
    console.log(data.place);
  }
});
```

For a place selection, `passage` is the active reference or `null`, and `verses` contains
the matching references within that passage. In a top-level atlas, event mode dispatches a
`CustomEvent` on `window` with the same message in `event.detail`.

### Build

```sh
uv venv .venv && uv pip install --python .venv/bin/python numpy pillow tifffile imagecodecs scipy pyyaml shapely
.venv/bin/python scripts/fetch.py        # ~1.2 GB of source data into data/raw/, OpenBible.info region and river shapes included
.venv/bin/python scripts/tiles.py        # site/tiles/: ~4,100 WebP tiles, ~27 MB, about 4 minutes
.venv/bin/python scripts/build_site.py   # site/data.js, site/fonts/, site/vendor/
```

`build_site.py` needs the OBBD repo at `../obbd` (periods, regions, books, dated entries)
and uses its local Bible text for verse counts when present. The site uses compressed WOFF2
fonts. The build refreshes them if `woff2_compress` is installed and includes the OpenType fallback.

Tiles, in three layers:

| Layer | Zooms | Source | Extent |
|---|---|---|---|
| `base/` (wide) | z3–6 | ETOPO 2022 60″ (global file, only the needed part decoded) | 80°W–140°E, 40°S–72°N |
| `base/` | z7–8 | ETOPO 2022 15″ | 10°W–58°E, 12–50°N (Tarshish/Tartessos to Persis, the Danube to Sheba) |
| `detail/` | z9–11 | SRTM 1″ | the Levant, 34–37°E, 30–34°N |

The wide layer is drawn under the others at every zoom, so zooming in outside the atlas
region gets blurry rather than blank. The minimum zoom follows the window size so the view
never reaches past the wide extent. Zoom snaps to whole levels: fractional zoom leaves
hairline gaps between tiles in Chromium. Outside the Levant the map stops being sharp past
zoom 8, so passages there are framed no closer than that.

If the z6 pass runs out of memory, render it in smaller blocks:
`scripts/tiles.py --zooms 6 --meta 4`.

### Deploy

`site/` is committed as built, tiles included, and `.github/workflows/pages.yml` publishes it
to GitHub Pages unchanged (Settings → Pages → Source: GitHub Actions). Nothing is rendered in CI.

`site/tiles/manifest.json` records, per zoom, a hash of `tiles.py` and `render.py`, the names
and sizes of the input files, and the palette. `scripts/tiles_stamp.py` compares it with the
current state and prints the `--zooms` range to re-render. The deploy runs it (code only, since
CI has no `data/`), and so does a pre-commit hook, which also refuses tiles rendered but not
staged. Enable the hook once per clone with `git config core.hooksPath .githooks`. Any edit to
`render.py` counts as a tile change. When one only affects the static samples, re-stamp instead
of re-rendering: `python3 scripts/tiles_stamp.py --update`.

## Static samples (`out/`)

`scripts/render.py` renders the poster-style comparisons in `out/` (open `out/index.html`):
atlas vs. parchment tints, Web Mercator vs. Lambert conic, overview vs. Levant close-up.

### Samples

| File | Data | Projection |
|---|---|---|
| `overview-atlas-merc` | ETOPO 2022 15″, 20–42°N 22–52°E | Web Mercator (what Leaflet/MapLibre tiles use) |
| `overview-parchment-merc` | same, single paper tone | Web Mercator |
| `overview-atlas-lcc` | same | Lambert conformal conic (26°/40°N), a print-atlas projection |
| `levant-{atlas,parchment}` | SRTM 1″, 30.6–33.4°N 34.2–36.0°E | Web Mercator |
| `*-labels` | + OBBD Iron IIB region names and OpenBible.info places | |

Overview places are the most-mentioned confident identifications, at most two per 2° cell,
so Egypt and Mesopotamia get labels instead of a ninth Judean town. Close-up places are
every confident identification whose label fits, most-mentioned first.

## Sources and licences

| Data | Use | Licence |
|---|---|---|
| [ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model) (NOAA NCEI) | land and sea-floor elevation | public domain |
| SRTM 1″ (NASA/USGS) via the [Tilezen skadi](https://github.com/tilezen/joerd) mirror on AWS | close-up land elevation | public domain (the mirror merges ETOPO bathymetry into the sea) |
| [Natural Earth](https://www.naturalearthdata.com/) 1:10m | coast, lakes, rivers | public domain |
| [OpenBible.info Bible Geocoding Data](https://github.com/openbibleinfo/Bible-Geocoding-Data) | place names, locations, confidence, verse references, identification chains, region shapes, river courses | **CC BY 4.0: needs a credit line**; shapes from OpenStreetMap are ODbL |
| OBBD `vocab/map-regions.yaml`, dated entries | periods, region labels, period estimates | (OBBD) |
| [EB Garamond](https://github.com/georgd/EB-Garamond) | label typeface (bundled in `site/fonts/`) | SIL OFL 1.1 |
| [Leaflet](https://leafletjs.com/) 1.9.4 | map library (bundled in `site/vendor/`) | BSD-2 |
| [Lucide](https://lucide.dev/) | interface icons (inlined in `site/index.html`) | ISC |

The base map alone (relief, water) needs no credit. Labels from OpenBible.info need
"Places: OpenBible.info (CC BY 4.0)". STEPBible's TIPNR (also CC BY 4.0) is not used
yet; it would mainly help link places to Hebrew/Greek names and verses.

## Known limitations

- **Modern water, partly fixed.** Natural Earth "Reservoir" features (Lake Assad, Lake
  Nasser, the Atatürk dam…), Lake Razazah and the Suez and Ismailiya canals are dropped,
  and the Dead Sea's southern basin is kept. Still modern: Persian Gulf coastline (Ur and Eridu were near the coast),
  Nile Delta branches, Dead Sea level; Lake Huleh (drained in the 1950s) is missing.
- **Elevation-only tints.** Lowland deserts and the Nile valley get the same tint; there
  is no aridity or vegetation layer.
- **Places aren't dated.** OpenBible.info has no dates; the atlas ranks context places by
  OT or NT mentions depending on the period, but doesn't hide places that didn't exist yet.
- **One identification per place.** Only the best-scoring identification is drawn; the
  alternatives appear only as text in the popup ("Also proposed: …").
- **OpenBible's chains are taken as given.** Dimonah (Josh 15:22) resolves through "Dibon 2" to
  Dibon in Moab, so a Judahite town is drawn east of the Dead Sea; the popup's "at Dibon" at least
  shows why.
