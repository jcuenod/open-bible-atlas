/* Open Bible Atlas: passage-driven map over self-hosted relief tiles.
 *
 * Places (OpenBible.info) mentioned in the passage are shown and sized by Dunning's
 * log-likelihood (G²): how much more often the passage mentions a place than the Bible as a
 * whole does. Other well-known places stay as faint context. Region names follow the period,
 * which can be estimated from the passage or selected manually.
 *
 * A panel over the map's left edge holds the search, the period and the passage's places; it
 * slides away to a rail. On narrow screens the search sits above the map and the places open as a
 * sheet over its lower edge. Either way framing, label layout and off-map pointers work within
 * the part of the map left uncovered (the "safe" area).
 */
(() => {
"use strict";
const D = window.ATLAS;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const plural = (n, word) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
const OBBD = "https://jcuenod.github.io/obbd/";
const qp = new URLSearchParams(location.search);
const embedded = qp.get("embed") === "1" || (qp.get("embed") !== "0" && window !== window.parent);
const controlNames = ["passage", "period", "legend", "zoom", "scale"];
const controlParam = qp.get("controls");
const controls = new Set(controlParam === null
  ? (embedded ? ["zoom", "scale"] : controlNames)
  : (controlParam === "all" ? controlNames : controlParam.split(",").map(s => s.trim())));
const has = name => controls.has(name);
const regionLinks = actionMode("regionLinks", "external", ["external", "event", "none"]);
const placeDetails = actionMode("placeDetails", embedded ? "none" : "popup", ["popup", "event", "none"]);
// Off in embeds by default so the wheel scrolls the host page.
const scrollZoom = qp.has("scrollZoom") ? qp.get("scrollZoom") !== "0" : !embedded;

function actionMode(name, fallback, supported) {
  const value = qp.get(name);
  return supported.includes(value) ? value : fallback;
}

function emitSelection(kind, item) {
  const message = { type: `open-bible-atlas:${kind}-select`, [kind]: item };
  if (window.parent !== window) {
    window.parent.postMessage(message, "*");
  } else {
    window.dispatchEvent(new CustomEvent(message.type, { detail: message }));
  }
}

const app = $("#app"), panel = $("#panel"), panelHead = $("#panel-head"), placesCard = $("#places");
const rail = panel.querySelector(".rail"), sidebarBody = $("#sidebar-body");
document.querySelectorAll("[data-chrome]").forEach(el => { el.hidden = embedded; });
document.querySelectorAll("[data-control]").forEach(el => { el.hidden = !has(el.dataset.control); });
panelHead.hidden = !has("passage") && !has("period");
placesCard.hidden = !has("passage") && !has("legend");
panel.hidden = panelHead.hidden && placesCard.hidden;
// Without the passage search there is no panel, only a small control on the map.
const compact = !has("passage");
app.classList.toggle("is-compact", compact);

// ------------------------------------------------------------------ books, references
const BK = D.books, BI = Object.fromEntries(BK.map((b, i) => [b.id, i]));
const VC = D.verses;
const N = BK.reduce((a, b) => a + VC[b.id].reduce((x, y) => x + y, 0), 0);   // verses in the Bible
const R = AtlasRefs.create(BK, VC);       // forgiving parser; R.long "1 Samuel 17", R.short "1 Sam 17"

const key = (b, c, v) => BI[b] * 1e6 + c * 1e3 + v;
const span = q => [key(q.b, q.c1, q.v1 ?? 0), key(q.b, q.c2, q.v2 ?? 999)];
function nverses(q) {
  let n = 0;
  for (let c = q.c1; c <= q.c2; c++) n += VC[q.b][c - 1];
  if (q.v1 !== null) n -= q.v1 - 1;
  if (q.v2 !== null) n -= VC[q.b][q.c2 - 1] - q.v2;
  return Math.max(n, 1);
}
function refText(k) {
  const b = BK[Math.floor(k / 1e6)], c = Math.floor(k / 1e3) % 1e3, v = k % 1e3;
  return `${b.sbl} ${c}:${v}`;
}
const verseText = k => `${Math.floor(k / 1e3) % 1e3}:${k % 1e3}`;
const lower = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; a[m] < x ? lo = m + 1 : hi = m; } return lo; };

// ------------------------------------------------------------------ places
// site: the place whose location this one shares ("another name for", "within 500 m of"), or itself.
// vague: located only "in Moab" or "within 50 km of" somewhere, so it gets no dot of its own.
// area: the key of the region's shape in D.areas. conf is the location's confidence, inherited
// from the site, since a derived identification is scored for the relation, not the location.
const P = D.places.map(([name, lat, lon, conf, k, id, slug, refs, site, flags, area]) => {
  let ot = 0;
  for (const r of refs) if (!BK[Math.floor(r / 1e6)].nt) ot++;
  return { name, lat, lon, conf, k, id, slug, refs, site, vague: !!(flags & 1), area, n: refs.length, ot, nt: refs.length - ot, s: 0, a: 0, lo: 0, hi: 0 };
});
const IDENT = D.idents;                   // id -> [name, [[identification, confidence], ...]]
const KIND = { S: "settlement", M: "mountain", W: "water", R: "region" };

function g2(a, nr, b) {                       // 2x2 log-likelihood: in passage vs rest of the Bible
  const t = (k, e) => k > 0 ? k * Math.log(k / e) : 0;
  const k = [a, nr - a, b - a, N - nr - b + a], r = [nr, N - nr], c = [b, N - b];
  return 2 * (t(k[0], r[0] * c[0] / N) + t(k[1], r[0] * c[1] / N) + t(k[2], r[1] * c[0] / N) + t(k[3], r[1] * c[1] / N));
}
function score(q) {
  const lo = key(q.b, q.c1, q.v1 ?? 0), hi = key(q.b, q.c2, q.v2 ?? 999), nr = nverses(q);
  for (const p of P) {
    p.lo = lower(p.refs, lo); p.hi = lower(p.refs, hi + 1); p.a = p.hi - p.lo;
    p.s = p.a ? Math.max(p.a / nr > p.n / N ? g2(p.a, nr, p.n) : 0, .05) : 0;   // every mention counts a little
  }
}
// Chapters read together, for books where the chapter before or after is a poor guide to what
// belongs with a passage. A book listed here is divided completely: its other chapters stand alone.
const UNITS = {
  Ps: [[1, 2], [9, 10], [42, 43], [111, 112], [113, 118], [120, 134], [146, 150]],
};
// The places named around a passage but not in it, each with how many chapters away: in the rest
// of its own chapters (0) and in the chapter either side (1), but never beyond its unit. Rev 2 gets
// Rev 3's Sardis, Philadelphia and Laodicea and Rev 1's Patmos. A passage that names no places
// looks no further than its own chapters, so Ps 28 doesn't borrow Ps 29's, unless a unit joins it
// to its neighbour: Ps 43 gets Ps 42's Mount Hermon.
function around(q) {
  const out = new Map(), units = UNITS[q.b], reach = REL.length || units ? 1 : 0;
  const unit = c => !units ? [1, Infinity] : units.find(([a, b]) => a <= c && c <= b) ?? [c, c];
  const c0 = Math.max(q.c1 - reach, unit(q.c1)[0]), c1 = Math.min(q.c2 + reach, unit(q.c2)[1]);
  const from = key(q.b, c0, 0), to = key(q.b, c1, 999), chapter = r => Math.floor(r / 1e3) % 1e3;
  for (const p of P) {
    if (p.a) continue;
    const before = p.refs[p.lo - 1], after = p.refs[p.hi];     // its mentions either side of the passage (score)
    const d = Math.min(before >= from ? q.c1 - chapter(before) : Infinity, after <= to ? chapter(after) - q.c2 : Infinity);
    if (d < Infinity) out.set(p, d);
  }
  return out;
}

// ------------------------------------------------------------------ periods
const PER = D.periods;
function estimate(q) {
  let ys = [], book = false;
  for (let c = q.c1; c <= q.c2; c++) ys.push(...(D.chapterYears[q.b + "." + c] || []));
  if (!ys.length) { ys = [...(D.chapterYears[q.b] || [])]; book = true; }
  if (!ys.length) return null;
  ys.sort((a, b) => a[0] - b[0]);
  const W = ys.reduce((a, x) => a + x[1], 0);
  let acc = 0;
  for (const [y, w] of ys) { acc += w; if (acc >= W / 2) return { y, n: ys.length, book }; }
}
const yr = y => y < 0 ? `c. ${-y} BCE` : `c. ${y} CE`;
function autoPeriod(q) {
  const def = PER.findIndex(p => p.id === (q && BK[BI[q.b]].nt ? "roman" : D.defaultPeriod));
  if (!q) return [def, ""];
  const e = estimate(q);
  if (!e) return [def, "No dated OBBD entries are tagged to this book, so a default period is shown."];
  let i = PER.findIndex(p => e.y >= p.from && e.y < p.to);
  if (i < 0) i = e.y < PER[0].from ? 0 : PER.length - 1;
  return [i, `Estimated from ${e.n} dated OBBD tag${e.n === 1 ? "" : "s"} on this ${e.book ? "book (none on the passage itself)" : "passage"}, median ${yr(e.y)}.`];
}

// ------------------------------------------------------------------ map
const COVER = L.latLngBounds([[-40, -80], [72, 140]]);   // extent of the z3-6 tiles
const map = L.map("map", { zoomControl: false, attributionControl: false, scrollWheelZoom: scrollZoom,
  minZoom: 3, maxZoom: 12, zoomSnap: 1, // fractional zoom leaves hairline gaps between tiles
  maxBounds: COVER, maxBoundsViscosity: 1 });
map.setView([33.5, 34.5], 6, { animate: false });
// never zoom out past the point where the view would show beyond the rendered tiles
const fitMin = () => map.setMinZoom(Math.max(3, map.getBoundsZoom(COVER, true)));
fitMin();
map.on("resize", fitMin);
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const DETAIL = L.latLngBounds([[30, 34], [34, 37]]);
// z3-6 everywhere (upscaled beneath the sharper layers when zoomed in), z7-8 over the atlas region
const tiles = [
  L.tileLayer("tiles/base/{z}/{x}/{y}.webp", { minZoom: 3, maxNativeZoom: 6, maxZoom: 12,
    bounds: COVER, errorTileUrl: BLANK }),
  L.tileLayer("tiles/base/{z}/{x}/{y}.webp", { minZoom: 7, maxNativeZoom: 8, maxZoom: 12,
    bounds: [[12, -10], [50, 58]], errorTileUrl: BLANK }),
  L.tileLayer("tiles/detail/{z}/{x}/{y}.webp", { minZoom: 9, maxNativeZoom: 11, maxZoom: 12,
    bounds: DETAIL, className: "detail-tiles", errorTileUrl: BLANK }),
];
const layer = L.layerGroup().addTo(map);
const mapNode = map.getContainer();
const tools = $(".map-tools"), scaleBar = $(".scale-bar"), credits = $("#credits");
const markers = new Map();
const previews = new WeakMap();
const namePreview = L.tooltip({ className: "map-name-preview", opacity: 1, offset: [0, -8] });
let previewTarget;
let openDetails = null;                           // the open details popup, with the marker it points at

// ------------------------------------------------------------------ safe area
// On wide screens the panel (or, collapsed, its rail) lies over the map's left edge; on narrow
// ones the places sheet lies over its lower edge. How far they reach in also positions the map
// controls, through --safe-left and --safe-bottom. The panel's reach is taken from its state, not
// its position, so it is already right while the panel is still sliding.
const narrow = matchMedia("(max-width: 44.99rem)");
const insets = { top: 0, right: 0, bottom: 0, left: 0 };
let collapsed = false;
const sidePanel = () => !narrow.matches && !compact && !panel.hidden;
function measureInsets() {
  const sheet = narrow.matches && !compact && !panel.hidden && placesCard.getClientRects().length > 0;
  const bottom = sheet ? Math.max(0, Math.round(mapNode.getBoundingClientRect().bottom - placesCard.getBoundingClientRect().top)) : 0;
  const left = sidePanel() ? (collapsed ? rail : sidebarBody).offsetWidth : 0;
  if (bottom === insets.bottom && left === insets.left) return false;
  insets.bottom = bottom;
  insets.left = left;
  app.style.setProperty("--safe-bottom", `${bottom}px`);
  app.style.setProperty("--safe-left", `${left}px`);
  return true;
}
// If the chrome leaves too little map to frame anything in, frame the whole map instead.
function safeRect(sz = map.getSize()) {
  const S = { x0: insets.left, y0: insets.top, x1: sz.x - insets.right, y1: sz.y - insets.bottom };
  if (S.x1 - S.x0 < 120) { S.x0 = 0; S.x1 = sz.x; }
  if (S.y1 - S.y0 < 120) { S.y0 = 0; S.y1 = sz.y; }
  return S;
}
function fitOptions({ pad, ...options } = {}) {
  const sz = map.getSize(), S = safeRect(sz);
  const px = pad ?? Math.min(56, (S.x1 - S.x0) * .13), py = pad ?? Math.min(42, (S.y1 - S.y0) * .13);
  return { paddingTopLeft: [S.x0 + px, S.y0 + py], paddingBottomRight: [sz.x - S.x1 + px, sz.y - S.y1 + py], animate: false, ...options };
}
// Centre a point in the safe area rather than in the whole map.
function safeCentreOf(latLng, zoom) {
  const sz = map.getSize(), S = safeRect(sz);
  const shift = L.point((S.x0 + S.x1 - sz.x) / 2, (S.y0 + S.y1 - sz.y) / 2);
  return map.unproject(map.project(latLng, zoom).subtract(shift), zoom);
}
function safeView(latLng, zoom) {
  map.setView(safeCentreOf(latLng, zoom), zoom, { animate: false });
}

// Going to a place, the map flies there: out far enough to take in where it was and where it's
// going, across, and back in, so the move shows how far the new place is and which way. then()
// runs on arrival, unless something else (a drag, another move) has taken over. With reduced
// motion it jumps.
const still = matchMedia("(prefers-reduced-motion: reduce)");
let flight = 0, flying = false;
function travel(center, zoom, then) {
  const id = ++flight;
  map.closePopup();                               // the details of the place being left
  if (still.matches) { map.setView(center, zoom, { animate: false }); then?.(); return; }
  const to = map.project(center, zoom);
  map.once("moveend", () => {
    if (id === flight && map.getZoom() === zoom && map.project(map.getCenter(), zoom).distanceTo(to) < 2) then?.();
  });
  flying = true;
  map.flyTo(center, zoom, { duration: flightTime(center, zoom) });
}
map.on("moveend", () => { flying = false; });
// Leaflet's own timing (Van Wijk and Nuij's path length), capped so a long way doesn't drag
function flightTime(center, zoom) {
  const w0 = Math.max(map.getSize().x, map.getSize().y), w1 = w0 * map.getZoomScale(map.getZoom(), zoom);
  const u1 = map.project(center).distanceTo(map.project(map.getCenter())) || 1, rho2 = 1.42 ** 2;
  const r = i => {
    const b = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho2 * rho2 * u1 * u1) / (2 * (i ? w1 : w0) * rho2 * u1);
    return Math.log(Math.max(Math.sqrt(b * b + 1) - b, 1e-9));
  };
  return Math.min(Math.max(.55 * (r(1) - r(0)) / 1.42, .25), 1.2);
}
// Where fitBounds would put the map, to fly there instead (Leaflet's own, vendored, so stable)
const boundsView = (bounds, options) => { const v = map._getBoundsCenterZoom(bounds, options); return [v.center, v.zoom]; };
const safeCentre = () => { const S = safeRect(); return L.point((S.x0 + S.x1) / 2, (S.y0 + S.y1) / 2); };
function overview() {
  const S = safeRect();
  safeView([33.5, 34.5], S.x1 - S.x0 < 620 ? 5 : 6);
}

function showNamePreview(event) {
  if (event.pointerType === "touch") return;
  openNamePreview(event.target.closest(".pm"));
}

function openNamePreview(el) {
  const item = previews.get(el);
  if (!item || el === previewTarget || (openDetails && el === markers.get(openDetails.anchor.key)?.marker.getElement())) return;
  previewTarget = el;
  namePreview.setLatLng(item.marker.getLatLng()).setContent(item.content).openOn(map);
}

function closeNamePreview() {
  if (!previewTarget) return;
  previewTarget = undefined;
  namePreview.remove();
}

function updateNamePreview(el, marker, content, title) {
  if (content) previews.set(el, { marker, content });
  else previews.delete(el);
  if (el.classList.contains("preview-only")) {
    if (content) {
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", title);
    } else if (el.hasAttribute("tabindex")) {
      el.removeAttribute("tabindex");
      el.removeAttribute("role");
      el.removeAttribute("aria-label");
    }
  }
  if (previewTarget === el) {
    if (content) namePreview.setLatLng(marker.getLatLng()).setContent(content);
    else closeNamePreview();
  }
}

mapNode.addEventListener("pointerover", showNamePreview);
mapNode.addEventListener("focusin", showNamePreview);
for (const eventName of ["pointerout", "focusout"]) {
  mapNode.addEventListener(eventName, e => {
    if (previewTarget?.contains(e.target) && !previewTarget.contains(e.relatedTarget)) closeNamePreview();
  });
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && previewTarget) closeNamePreview(); });
mapNode.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("preview-only") && previews.has(e.target)) {
    e.preventDefault();
    openNamePreview(e.target);
  }
});
mapNode.addEventListener("click", e => {
  const marker = e.target.closest(".preview-only");
  if (marker && previews.has(marker)) openNamePreview(marker);
  else closeNamePreview();
});
map.on("movestart", closeNamePreview);

function bindRegionAction(el, activate) {
  const action = el.querySelector("a, button");
  L.DomEvent.disableClickPropagation(action);
  if (activate) action.addEventListener("click", activate);
}

function mark(key, latLng, html, { title = "", activate, childControl = false, preview, radius = 0 } = {}) {
  const clickable = !!activate && !childControl;
  const interactive = clickable || preview !== undefined;
  const existing = markers.get(key);
  if (existing?.interactive === interactive) {
    const marker = existing.marker, el = marker.getElement();
    if (existing.html !== html) {
      const restoreFocus = childControl && el.contains(document.activeElement);
      el.innerHTML = html;
      if (childControl) bindRegionAction(el, activate);
      if (restoreFocus) el.querySelector("a, button")?.focus({ preventScroll: true });
      existing.html = html;
    }
    existing.radius = radius;
    if (clickable && el.getAttribute("aria-label") !== title) el.setAttribute("aria-label", title);
    if (!marker.getLatLng().equals(latLng)) marker.setLatLng(latLng);
    updateNamePreview(el, marker, preview, title);
    return;
  }
  if (existing) {
    if (existing.marker.getElement() === previewTarget) closeNamePreview();
    layer.removeLayer(existing.marker);
  }
  const marker = L.marker(latLng, {
    icon: L.divIcon({ className: !clickable && preview !== undefined ? "pm preview-only" : "pm", iconSize: [0, 0], html }),
    keyboard: clickable,
    autoPanOnFocus: false,
    interactive,
    riseOnHover: clickable,
  }).addTo(layer);
  const el = marker.getElement();
  updateNamePreview(el, marker, preview, title);
  if (childControl) {
    bindRegionAction(el, activate);
  } else if (activate) {
    el.setAttribute("aria-label", title);
    marker.on("click", () => { closeNamePreview(); activate(); });
    el.addEventListener("keydown", e => {
      if (e.target === el && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        e.stopPropagation();
        closeNamePreview();
        activate(el);
      }
    });
  }
  markers.set(key, { marker, html, interactive, radius });
}

// ------------------------------------------------------------------ region areas, river courses
// A passage region is hatched rather than pinned to a point, and a river is traced along its course.
// A region's shape comes as nested bands, from the widest extent any source gives it to the core
// most of them agree on (or, for a region known only as "about 50 km around" a place, concentric
// rings). Every band adds to the hatching, so it is densest where the region most certainly lay and
// thins toward the edge, where a faint dotted line marks the widest extent. Hatching is the atlas
// mark for "the area of": unlike a tint, it can't be read as vegetation or climate. Hovering a
// region or river (on the map or in the list), or choosing it, darkens it.
const AREA_CORE = .5, AREA_LIT = .9;       // hatching opacity where all the bands overlap
const MARK = "#963f22", WATER = "#2a6aa0";
map.createPane("areas");
document.body.insertAdjacentHTML("beforeend", `<svg class="svg-defs" aria-hidden="true" width="0" height="0"><defs>
  <pattern id="area-hatch" patternUnits="userSpaceOnUse" width="7" height="7" patternTransform="rotate(45)"><rect width="1.75" height="7" fill="${MARK}"/></pattern>
</defs></svg>`);
const overlays = new Map(), areaRenderer = L.svg({ pane: "areas", padding: .5 });
const decodeLine = flat => { const out = []; for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]); return out; };
// Round a region's corners: the shapes are simplified to a few dozen points, and their hard angles
// claim a precision no source has. Chaikin corner cutting replaces each corner with points a
// quarter of the way along its two edges; two passes give a smooth curve hugging the outline.
function smoothRing(ring, passes = 2) {
  let pts = ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1] ? ring.slice(0, -1) : ring;
  for (let n = 0; n < passes && pts.length > 2; n++) {
    const next = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      next.push([.75 * p[0] + .25 * q[0], .75 * p[1] + .25 * q[1]], [.25 * p[0] + .75 * q[0], .25 * p[1] + .75 * q[1]]);
    });
    pts = next;
  }
  return pts;
}
function overlay(key, p) {
  if (overlays.has(key)) return overlays.get(key);
  const renderer = areaRenderer, base = { renderer, interactive: false };
  let o;
  if (D.lines[key]) {
    // Rivers in the map's water blue over the river the base map draws, on a pale casing so the
    // highlight stands apart from the drawn river; valleys in the mark colour.
    // A faint stretch (the upper Jordan, above the Sea of Galilee) is drawn thinner and lighter.
    const lines = D.lines[key].map(decodeLine), faint = (D.faint[key]?.l ?? []).map(decodeLine);
    const round = { lineCap: "round", lineJoin: "round" }, color = p.k === "W" ? WATER : MARK;
    const casing = L.polyline(lines, { ...base, ...round, color: "#fbf7ee" });
    const line = L.polyline(lines, { ...base, ...round, color });
    const faintLine = faint.length ? L.polyline(faint, { ...base, ...round, color }) : null;
    o = {
      layer: L.layerGroup([casing, line, faintLine].filter(Boolean)),
      bounds: line.getBounds(),
      style(lit, unc) {
        casing.setStyle({ weight: lit ? 11 : 8, opacity: lit ? .9 : .75 });
        line.setStyle({ weight: lit ? 6 : 4, opacity: (lit ? .95 : .8) * (unc ? .7 : 1) });
        faintLine?.setStyle({ weight: lit ? 3.5 : 2.5, opacity: (lit ? .6 : .4) * (unc ? .7 : 1) });
      },
    };
  } else {
    const shape = band => band.map(poly => poly.map(ring => smoothRing(decodeLine(ring)))), bands = D.areas[key];
    const fills = bands.map(band => L.polygon(shape(band), { ...base, stroke: false, fillColor: "url(#area-hatch)" }));
    const edge = L.polygon(shape(bands[0]), { ...base, fill: false, color: MARK, lineCap: "round" });
    const outer = shape(bands[0]), b = edge.getBounds();
    o = {
      layer: L.layerGroup([...fills, edge]),
      bounds: b,
      place: p,
      shape: outer,
      size: (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest()),
      style(lit, unc) {
        const core = (lit ? AREA_LIT : AREA_CORE) * (unc ? .65 : 1), each = 1 - (1 - core) ** (1 / fills.length);
        for (const f of fills) f.setStyle({ fillOpacity: each });
        edge.setStyle(lit ? { weight: 1.75, opacity: .85, dashArray: null } : { weight: 1.25, opacity: .55, dashArray: "1 4" });
      },
    };
  }
  overlays.set(key, o);
  return o;
}
function drawAreas() {
  // A region off in the distance (Egypt, left behind in Exod 19) would cover the view without saying
  // anything about it, so a region is drawn while its label is in view, or while it is lit.
  const S = safeRect(), want = new Map();
  const inView = p => { const { x, y } = map.latLngToContainerPoint([p.lat, p.lon]); return x >= S.x0 && x <= S.x1 && y >= S.y0 && y <= S.y1; };
  const lit = new Set([hot, selected].map(p => p?.area).filter(Boolean));
  for (const p of [hot, selected, ...REL, pinned]) {
    if (p?.area && !want.has(p.area) && (lit.has(p.area) || D.lines[p.area] || inView(p))) want.set(p.area, p);
  }
  for (const [key, o] of overlays) if (!want.has(key) && map.hasLayer(o.layer)) map.removeLayer(o.layer);
  for (const [key, p] of want) {
    const o = overlay(key, p);
    if (!map.hasLayer(o.layer)) o.layer.addTo(map);
    o.style(lit.has(key), uncertain(p));
  }
}
// Every river OpenBible gives a course for can be explored where it runs, highlighted or not:
// hovering anywhere along it reveals and lights it and names it beside the cursor, and a click opens
// its details and keeps it highlighted, as finding it by name does. A wide invisible line along each
// course makes it easy to hit; the map still pans from it.
// Rivers the base map doesn't draw (most of OpenBible's are small: the Jabbok, the Kishon, the
// wadis of the Negev) are drawn here in the base map's own river style, so whatever answers to the
// pointer is something you can see. A seasonal stream (a wadi or nahal) is dashed, the atlas sign
// for an intermittent watercourse. They appear, and answer to the pointer, from zoom 7, so the
// overview isn't strewn with them.
const MINOR_ZOOM = 7, RIVER = "#6892b4";
const minorRivers = L.layerGroup(), minorHits = L.layerGroup();
function syncMinorRivers() {
  const show = map.getZoom() >= MINOR_ZOOM;
  for (const g of [minorRivers, minorHits]) if (show !== map.hasLayer(g)) show ? g.addTo(map) : map.removeLayer(g);
}
function addCourseTargets() {
  for (const [key, [seasonal, within]] of Object.entries(D.minor)) {
    if (within) continue;                     // drawn as part of the course it runs within
    minorRivers.addLayer(L.polyline(D.lines[key].map(decodeLine), { renderer: areaRenderer, interactive: false,
      color: RIVER, weight: 1.4, opacity: .9, lineCap: "round", lineJoin: "round", dashArray: seasonal ? "5 4" : null }));
  }
  map.on("zoomend", syncMinorRivers);
  syncMinorRivers();
  const lead = new Map();
  for (const p of P) if (p.k === "W" && D.lines[p.area] && !(lead.get(p.area)?.n >= p.n)) lead.set(p.area, p);
  // A course in named stretches (Lower and Upper Jordan) names the stretch under the pointer; one
  // running within another (Valley of Shittim, on the Kidron) is on top there and names both.
  const within = p => D.minor[p.area]?.[1], order = [...lead.values()].sort((a, b) => !!within(a) - !!within(b));
  for (const p of order) for (const [lines, stretch] of [[D.lines[p.area], D.faint[p.area]?.main.name], [D.faint[p.area]?.l, D.faint[p.area]?.name]]) {
    const outer = within(p) && lead.get(within(p));
    const name = stretch ?? (outer ? `${p.name} · ${outer.name}` : null);
    if (!lines?.length) continue;
    const hit = L.polyline(lines.map(decodeLine), { renderer: areaRenderer, weight: 18, opacity: 0,
      lineCap: "round", lineJoin: "round", className: "course-hit" })
      .bindTooltip(() => esc(name ? name + (uncertain(p) ? "?" : "") : placeName(p)), { sticky: true, direction: "auto", offset: [14, 0], opacity: 1, className: `course-name ${p.k}` })
      .on("mouseover", () => setHot(p, "follow"))
      .on("mouseout", () => { if (hot === p) setHot(null); })
      .on("click", () => {
        if (placeDetails === "none") return;
        hit.closeTooltip();
        if (!p.a) { pinned = p; scheduleLayout(); }
        selectPlace(p);
      })
      .addTo(D.minor[p.area] === undefined ? map : minorHits);
  }
}

// A region drawn on the map answers to the pointer anywhere over its shape: the smallest drawn
// region under the pointer (Gilead rather than the Ammon it overlaps) lights up and is named beside
// the pointer. Regions that aren't drawn stay out of the way.
function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ya, xa] = ring[i], [yb, xb] = ring[j];
    if ((ya > lat) !== (yb > lat) && lon < (xb - xa) * (lat - ya) / (yb - ya) + xa) inside = !inside;
  }
  return inside;
}
const inShape = (ll, polys) => polys.some(([outer, ...holes]) => inRing(ll.lat, ll.lng, outer) && !holes.some(h => inRing(ll.lat, ll.lng, h)));
const regionTip = L.tooltip({ direction: "auto", offset: [14, 0], opacity: 1, className: "course-name R" });
let overRegion = null;
function hoverRegion(p, latlng) {
  if (p !== overRegion) {
    if (overRegion && hot === overRegion) setHot(null);
    overRegion = p;
    if (p) { regionTip.setContent(esc(locationName(here(p)))); setHot(p, "follow"); }
  }
  if (p) regionTip.setLatLng(latlng), map.hasLayer(regionTip) || map.openTooltip(regionTip);
  else if (map.hasLayer(regionTip)) map.closeTooltip(regionTip);
}
const isRegionShape = p => p?.k === "R" && !!D.areas[p.area];
map.on("mousemove", e => {
  // over a place's marker, a river's course, or a popup, those answer instead; a region's own name
  // is part of the region
  const t = e.originalEvent.target, el = t.closest?.(".pm");
  if (t.closest?.(".leaflet-popup, .course-hit") || (el && !isRegionShape(markPlace.get(el)))) return hoverRegion(null);
  let best = null;
  for (const [key, o] of overlays) {
    if (!o.shape || !map.hasLayer(o.layer) || !o.bounds.contains(e.latlng) || !inShape(e.latlng, o.shape)) continue;
    if (!best || o.size < best.size) best = o;
  }
  hoverRegion(best?.place ?? null, e.latlng);
});
map.on("mouseout", () => hoverRegion(null));

const markPlace = new WeakMap();
// A river's or valley's label lights its course (a region's name is handled with its area, above).
mapNode.addEventListener("pointerover", e => {
  const el = e.target.closest?.(".pm"), p = markPlace.get(el);
  if (p?.area && !isRegionShape(p)) setHot(p, true);
});
mapNode.addEventListener("pointerout", e => {
  const el = e.target.closest?.(".pm"), p = markPlace.get(el);
  if (el && !el.contains(e.relatedTarget) && p === hot && !isRegionShape(p)) setHot(null);
});

// ------------------------------------------------------------------ label layout
const ctx = document.createElement("canvas").getContext("2d");
const widths = new Map();
function measure(text, font, track = 0) {
  const k = font + "|" + track + "|" + text;
  if (!widths.has(k)) { ctx.font = font; widths.set(k, ctx.measureText(text).width + track * text.length); }
  return widths.get(k);
}
const ZR = { land: { 1: [3, 7], 2: [5, 11], 3: [5, 12], 4: [7, 13] }, water: { 1: [3, 8], 2: [5, 11], 3: [6, 12], 4: [8, 13] } };
const RSIZE = { 1: [23, .16], 2: [17, .12], 3: [15, .10], 4: [13, .08] };
const REGION_OFFSETS = [[0, 0], [0, -14], [0, 14], [0, -28], [0, 28], [-20, 0], [20, 0], [-34, -12], [34, -12]];
const REGION_ACTION_SIZE = 24, REGION_ACTION_GAP = 2;
const CLUSTER_SIZE = 32;
mapNode.style.setProperty("--region-action-size", `${REGION_ACTION_SIZE}px`);
mapNode.style.setProperty("--region-action-gap", `${REGION_ACTION_GAP}px`);
const CTX_CAP = { 4: 25, 5: 45, 6: 80, 7: 140, 8: 260 };            // browsing
const QCTX_CAP = { 4: 8, 5: 10, 6: 14, 7: 18, 8: 24, 9: 30, 10: 40 };  // around a passage
const NEAR_CAP = 8;                               // of them, places named around the passage

let REL = [], CTXP = [], REGS = [], maxS = 1, querying = false, ntPeriod = false;
// AROUND: place named around the passage -> chapters away (around). NEAR: the same under the names
// they are drawn by, in the order they are placed.
let AROUND = new Map(), NEAR = new Map();
// pinned: a place found by name that the passage doesn't mention, drawn (with its river or region
// highlighted) until another place is found or a passage looked up; closing its details keeps it.
// hot: the place the list is pointing at. selected: the place whose details are open.
let pinned = null, hot = null, selected = null;
const markerOf = new Map();                       // place -> key of the marker that currently shows it
const imp = p => (ntPeriod ? p.nt : p.ot) || p.n;
const uncertain = p => p.conf < 500;
const placeName = p => p.name + (uncertain(p) ? "?" : "");
const kindLabel = kind => kind === "W" ? "water feature" : KIND[kind];
const kindSymbol = kind => `<span class="glyph kind-${kind}" aria-hidden="true"></span>`;
const glyph = p => `<span class="glyph kind-${p.k}${uncertain(p) ? " is-uncertain" : ""}" title="${uncertain(p) ? "Uncertain " : ""}${kindLabel(p.k)}" aria-hidden="true"></span>`;

function typedPlaceName(p) {
  return `<span class="typed-place-name">${kindSymbol(p.k)}<span>${esc(placeName(p))}</span></span>`;
}

function placePreviewRow(p) {
  return `<span class="place-preview-row">${typedPlaceName(p)}<small>${kindLabel(p.k)}</small></span>`;
}

// ------------------------------------------------------------------ locations
// Places at one point are one location: another name for a place, a spot "within 500 m of" it, or
// two identifications of the same modern site. They share one marker whose label carries every
// name the passage uses for it (Exod 17:7: "Massah · Meribah", at Rephidim), so a numbered cluster
// only ever means places too close to tell apart at this zoom.
const locKey = p => (p.k === "R" ? "R" : "P") + p.lat + "," + p.lon;
function locationsOf(list) {
  const by = new Map();
  for (const p of list) {
    if (p.vague) continue;
    const k = locKey(p);
    if (by.has(k)) by.get(k).push(p); else by.set(k, [p]);
  }
  return [...by.values()];
}
// The passage's names for p's location, most characteristic first (just p outside the passage).
function here(p) {
  if (!p.a || p.vague) return [p];
  const k = locKey(p);
  return REL.filter(x => !x.vague && locKey(x) === k);
}
function locationName(ps) {
  const names = [...new Set(ps.map(p => p.name))];
  return names.slice(0, 3).join(" · ") + (names.length > 3 ? ` +${names.length - 3}` : "") + (uncertain(ps[0]) ? "?" : "");
}
// A location the passage names only by derived names says which place it hangs on.
function siteNote(ps) {
  const site = ps[0].site;
  return !site || ps[0].k === "R" || ps.some(p => p.id === site) ? "" : `at ${IDENT[site]?.[0] ?? ""}`;
}
const sentence = s => s ? s[0].toUpperCase() + s.slice(1) : "";
// How a derived name relates to its site: "another name for Meribah", "within 10 km of Beersheba".
const howText = p => p.site && p.site !== p.id ? IDENT[p.id]?.[1]?.[0]?.[0] ?? "" : "";
// Where the location is, from the site's identifications: "Rephidim, along Wadi Rufaiyil. Also
// proposed: along Wadi Feiran; along Wadi el Sheikh."
function whereText(p) {
  const site = p.site ?? p.id, [name, ids = []] = IDENT[site] ?? [];
  const texts = ids.map(([t]) => t).filter(Boolean);
  if (!texts.length) return "";
  const more = texts.slice(1);
  return `${site !== p.id ? `${name}, ${texts[0]}` : sentence(texts[0])}.${more.length ? ` Also proposed: ${more.join("; ")}.` : ""}`;
}

// Keep each cluster at its most relevant location. Cluster centers stay separated even in a dense chain.
function groupPassagePlaces(covered, pointOf = p => map.latLngToContainerPoint([p.lat, p.lon])) {
  const groups = [];
  for (const members of locationsOf(REL)) {
    const point = pointOf(members[0]);
    if (covered(point)) continue;
    const group = groups.find(g => g.point.distanceTo(point) <= CLUSTER_SIZE);
    if (group) { group.locs.push(members); group.places.push(...members); }
    else groups.push({ point, locs: [members], places: [...members] });
  }
  return groups;
}

// A numbered marker whose places would still share it at the closest zoom is, for this map, one
// spot: zooming in never pulls it apart. It is drawn as a location whose label names them all
// (1 Sam 14: Michmash, and Migron and Beth-aven at Tell Maryam, about 1 km away).
function inseparable(locs) {
  if (locs.length < 2) return false;
  const z = map.getMaxZoom(), at = l => map.project([l[0].lat, l[0].lon], z), o = at(locs[0]);
  return locs.every(l => l[0].k !== "R" && at(l).distanceTo(o) <= CLUSTER_SIZE);
}
function spotName(locs) {
  const names = [...new Set(locs.flatMap(l => [...new Set(l.map(p => p.name))].map(n => n + (uncertain(l[0]) ? "?" : ""))))];
  return names.slice(0, 3).join(" · ") + (names.length > 3 ? ` +${names.length - 3}` : "");
}

function style(p, rel) {
  let size, r, cls = [p.k];
  if (rel === "pin") {
    size = 16; r = 4.5; cls.push("pin");
  } else if (rel) {
    const f = Math.sqrt(p.s / maxS);
    size = 13 + 6.5 * f; r = 3 + 5.5 * f; cls.push("rel");
  } else {
    const n = Math.max(imp(p), NEAR.has(p) ? 20 : 0);   // a place named near the passage: no smaller than mid-size
    [size, r] = n >= 100 ? [16, 4] : n >= 20 ? [14, 3.2] : [12.5, 2.5];
    if (querying) { size -= 1.5; r -= .5; cls.push("ctx"); }
  }
  if (p.k === "W") r = Math.min(r, 2.6);
  const unc = uncertain(p);
  if (unc) cls.push("unc");
  const text = placeName(p);
  const font = `${unc || p.k === "W" ? "italic " : ""}${size}px ${p.k === "R" ? '"EB Garamond SC"' : '"EB Garamond"'}, Georgia, serif`;
  return { size, r, cls: cls.join(" "), text, font, track: p.k === "R" ? size * .14 : 0 };
}

function relayout() {
  const z = map.getZoom(), sz = map.getSize(), placed = [], visible = new Set();
  if (!sz.x || !sz.y) return;
  const S = safeRect(sz), mr = mapNode.getBoundingClientRect();
  const boxOf = (el, pad) => {
    const b = el.getBoundingClientRect();
    return [b.left - mr.left - pad, b.top - mr.top - pad, b.right - mr.left + pad, b.bottom - mr.top + pad];
  };
  const free = (b, ownMark) => b[0] >= 4 && b[1] >= 4 && b[2] <= sz.x - 4 && b[3] <= sz.y - 4
    && !placed.some(q => q !== ownMark && b[0] < q[2] && q[0] < b[2] && b[1] < q[3] && q[1] < b[3]);
  const onscreen = (pt, m = 30) => pt.x > -m && pt.y > -m && pt.x < sz.x + m && pt.y < sz.y + m;
  // Whatever lies over the map (the panel, the places sheet, or the compact control) hides what is
  // under it: nothing is drawn there, and passage places there count as beyond the edge of the map.
  const cards = panel.hidden ? []
    : sidePanel() ? [[-Infinity, -Infinity, insets.left + 2, Infinity]]
    : [panelHead, placesCard].filter(el => el.getClientRects().length).map(el => boxOf(el, 2));
  const covered = pt => pt.x < 0 || pt.y < 0 || pt.x > sz.x || pt.y > sz.y
    || cards.some(b => pt.x > b[0] && pt.x < b[2] && pt.y > b[1] && pt.y < b[3]);
  if (!scaleBar.hidden) updateScale();
  placed.push(...cards);
  for (const overlay of [tools, scaleBar, credits]) {
    if (!overlay.hidden) placed.push(boxOf(overlay, 5));
  }
  markerOf.clear();
  function draw(key, latLng, html, options, owners = []) {
    visible.add(key);
    for (const p of owners) markerOf.set(p, key);
    mark(key, latLng, html, options);
    if (key?.id) markPlace.set(markers.get(key).marker.getElement(), key);   // a place's own marker
  }

  const named = new Set();                       // region names already drawn from place data
  const relevantMarks = new Map();
  const groups = groupPassagePlaces(covered);
  function markBox(pt, radius) {
    const r = radius + 6;
    return [pt.x - r, pt.y - r, pt.x + r, pt.y + r];
  }
  // Reserve the dots and their hit areas before placing any labels.
  for (const { point, locs, places } of groups) {
    const p = places[0];
    const radius = locs.length > 1 && !inseparable(locs) ? CLUSTER_SIZE / 2 : p.k === "R" ? 4 : style(p, true).r;
    const box = markBox(point, radius);
    relevantMarks.set(p, box);
    placed.push(box);
  }
  const pin = pinned && !pinned.a && !pinned.vague ? pinned : null;
  if (pin) {
    const box = markBox(map.latLngToContainerPoint([pin.lat, pin.lon]), style(pin, "pin").r);
    relevantMarks.set(pin, box);
    placed.push(box);
  }

  function cluster(places) {
    const anchor = places[0];
    const counts = new Map(), previewPlaces = new Set();
    for (const p of places) {
      if (!counts.has(p.k)) previewPlaces.add(p);
      counts.set(p.k, (counts.get(p.k) ?? 0) + 1);
    }
    for (const p of places) {
      if (previewPlaces.size >= 5) break;
      previewPlaces.add(p);
    }
    const types = [...counts.keys()].sort();
    const composition = types.map(k => `${counts.get(k)} ${kindLabel(k)}${counts.get(k) === 1 ? "" : "s"}`).join(", ");
    const title = `${places.length} nearby passage places · ${composition}`;
    const preview = places.filter(p => previewPlaces.has(p)).map(placePreviewRow).join("")
      + (places.length > previewPlaces.size ? `<small class="place-preview-more">+${places.length - previewPlaces.size} more</small>` : "");
    const key = "cluster:" + places.map(p => p.id).sort().join(",");
    draw(key, [anchor.lat, anchor.lon],
      `<span class="place-cluster" style="--cluster-size:${CLUSTER_SIZE}px"><span>${places.length}</span><span class="cluster-kinds">${types.map(kindSymbol).join("")}</span></span>`, {
        title,
        preview,
        radius: CLUSTER_SIZE / 2 + 1.5,
        activate: placeDetails === "none" ? undefined : trigger =>
          clusterPopup(places, key, trigger ?? markers.get(key)?.marker.getElement()),
      }, places);
  }

  function place(p, rel, members = [p], spot = null) {
    const pt = map.latLngToContainerPoint([p.lat, p.lon]);
    if (!onscreen(pt) || (!rel && covered(pt))) return false;
    const st = style(p, rel), hasMark = p.k !== "R";
    if (members.length > 1) st.text = spot ? spotName(spot) : locationName(members);
    // a place named around the passage, like one named in it, says where it is: Hos 5's Beth-aven, "at Bethel"
    const aside = !rel && NEAR.has(p) && IDENT[p.site]?.[0] !== p.name;
    const note = (rel === true && !spot) || aside ? siteNote(members) : "", noteSize = Math.round(st.size * .72);
    const mark = hasMark ? markBox(pt, st.r) : null;
    if (!rel && mark && !free(mark)) return false;
    const w = Math.max(measure(st.text, st.font, st.track), note ? measure(note, `italic ${noteSize}px "EB Garamond"`) : 0);
    const h = st.size + (note ? noteSize + 2 : 0), g = st.r + 4;
    const opts = hasMark ? [[g, -h / 2], [-g - w, -h / 2], [-w / 2, -g - h], [-w / 2, g]] : [[-w / 2, -h / 2]];
    if (rel && hasMark) opts.push([g, -g - h], [g, g], [-g - w, -g - h], [-g - w, g]);
    let at = null;
    const ownMark = relevantMarks.get(p), gap = rel ? 3 : 1;
    for (const [dx, dy] of opts) {
      const b = [pt.x + dx - gap, pt.y + dy - gap, pt.x + dx + w + gap, pt.y + dy + h + gap];
      if (free(b, ownMark)) { placed.push(b); at = [dx, dy]; break; }
    }
    if (!at && !rel) return false;
    if (mark && !rel) placed.push(mark);
    if (at && (p.k === "R" || p.k === "W")) named.add(p.name.toLowerCase());
    const radius = hasMark ? st.r : 4;
    let html = hasMark || !at ? `<span class="mk ${st.cls}" style="left:${-radius}px;top:${-radius}px;width:${2 * radius}px;height:${2 * radius}px"></span>` : "";
    if (at) html += `<span class="pl ${st.cls}" style="left:${at[0]}px;top:${at[1]}px;font-size:${st.size}px">${esc(st.text)}${note ? `<small style="font-size:${noteSize}px">${esc(note)}</small>` : ""}</span>`;
    draw(p, [p.lat, p.lon], html, {
      title: st.text + (note ? `, ${note}` : ""),
      activate: placeDetails === "none" ? undefined : trigger =>
        spot ? clusterPopup(members, p, trigger ?? markers.get(p)?.marker.getElement(), true) : selectPlace(p, trigger),
      preview: rel ? (at ? "" : members.map(placePreviewRow).join("")) : undefined,
      radius,
    }, members);
    return true;
  }

  function region(r) {
    const [lo, hi] = ZR[r.k][r.t];
    if (z < lo || z > hi || named.has(r.l.toLowerCase())) return;
    const pt = map.latLngToContainerPoint([r.lat, r.lon]);
    if (!onscreen(pt, 100)) return;
    const [size, tr] = RSIZE[r.t], water = r.k === "water";
    const font = `${water ? "italic " : ""}${size}px ${water ? '"EB Garamond"' : '"EB Garamond SC"'}, Georgia, serif`;
    const text = water ? r.l : r.l.toUpperCase(), track = size * (water ? .035 : tr);
    const link = regionLink(r), selectable = regionLinks === "event";
    const labelWidth = measure(text, font, track);
    const w = labelWidth + (link ? REGION_ACTION_GAP + REGION_ACTION_SIZE : 0);
    const h = Math.max(size, link || selectable ? REGION_ACTION_SIZE : 0);
    for (const [dx, dy] of REGION_OFFSETS) {
      const left = dx - w / 2, top = dy - h / 2;
      const b = [pt.x + left - 2, pt.y + top - 2, pt.x + left + w + 2, pt.y + top + h + 2];
      if (!free(b)) continue;
      placed.push(b);
      const name = selectable
        ? `<button class="rg-name region-select" type="button" aria-label="Select ${esc(r.l)}">${esc(text)}</button>`
        : `<span class="rg-name">${esc(text)}</span>`;
      const html = `<span class="rg${water ? " water" : ""}${link ? " has-action" : ""}" style="left:${left}px;top:${top}px;min-height:${h}px;font-size:${size}px;letter-spacing:${track}px">${name}${link}</span>`;
      const options = link || selectable ? { childControl: true, activate: selectable ? () => selectRegion(r) : undefined } : undefined;
      draw(r, [r.lat, r.lon], html, options);
      return;
    }
  }

  edgePointers(S, covered, free, placed, draw);
  if (pin) place(pin, "pin");
  for (const { locs, places } of groups) {
    if (inseparable(locs)) place(places[0], true, places, locs);
    else if (locs.length > 1) cluster(places);
    else if (places[0].k !== "R") place(places[0], true, places);
  }
  for (const { locs, places } of groups) {
    if (locs.length === 1 && places[0].k === "R") place(places[0], true, places);
  }
  REGS.forEach(region);
  let n = 0;
  const area = (S.x1 - S.x0) * (S.y1 - S.y0);
  const cap = querying ? Math.min(QCTX_CAP[z] ?? 50, Math.max(5, Math.floor(area / 15500)))
    : (CTX_CAP[z] ?? 400);
  // Around a passage the largest names go first, then up to NEAR_CAP of the places named around
  // it, then the rest (among them the well-known places named around it that the cap left out).
  let i = 0, near = 0;
  const tried = new Set([pin]), context = p => !tried.has(p) && tried.add(p) && place(p, false);
  for (; i < CTXP.length && n < cap && imp(CTXP[i]) >= 100; i++) if (context(CTXP[i])) n++;
  for (const p of NEAR.keys()) { if (n >= cap || near >= NEAR_CAP) break; if (context(p)) { n++; near++; } }
  for (; i < CTXP.length && n < cap; i++) if (context(CTXP[i])) n++;
  for (const [key, entry] of markers) {
    if (visible.has(key)) continue;
    if (entry.marker.getElement() === previewTarget) closeNamePreview();
    layer.removeLayer(entry.marker);
    markers.delete(key);
  }
  applyHot();
  reanchorDetails();
}

// Ring the marker (or cluster, or edge pointer) for the place the list is pointing at.
// A lit region's name sits on a plate above the hatching. When the layout found no room for it,
// the plate is drawn on its own at the region's label point.
let litName = null;
function applyHot() {
  drawAreas();
  // while its name follows the pointer (over a region or along a river), a place's fixed label
  // steps aside rather than saying it twice
  for (const el of mapNode.querySelectorAll(".pm.is-following")) el.classList.remove("is-following");
  if (hotOnMap === "follow" && markerOf.get(hot) === hot) markers.get(hot)?.marker.getElement().classList.add("is-following");
  for (const el of mapNode.querySelectorAll(".pm.is-hot")) el.classList.remove("is-hot");
  for (const p of [hot, placeDetails === "none" ? selected : null]) {
    if (p) markers.get(markerOf.get(p))?.marker.getElement().classList.add("is-hot");
  }
  // on the map the pointer is already on the name or the course, so no second plate
  const named = !hotOnMap && hot?.area && !markers.get(markerOf.get(hot))?.marker.getElement().querySelector(".pl") ? hot : null;
  if (litName && litName.place !== named) { litName.marker.remove(); litName = null; }
  if (named && !litName) {
    // a region absorbed into a numbered marker has its plate lifted above that marker, not over it
    const clustered = String(markerOf.get(named) ?? "").startsWith("cluster:");
    const cls = `pl ${named.k} rel${uncertain(named) ? " unc" : ""}`;
    litName = { place: named, marker: L.marker([named.lat, named.lon], { interactive: false, keyboard: false, zIndexOffset: 10000,
      icon: L.divIcon({ className: `pm is-hot lit-name${clustered ? " above" : ""}`, iconSize: [0, 0], html: `<span class="${cls}">${esc(placeName(named))}</span>` }) }).addTo(map) };
  }
}

// Scale bar in kilometres and miles, true at the latitude of the map's centre (Mercator
// stretches distances away from the equator, so the bar changes length as the map pans).
function updateScale() {
  const { x, y } = safeCentre();
  const mpp = map.distance(map.containerPointToLatLng([x - 50, y]), map.containerPointToLatLng([x + 50, y])) / 100;
  const S = safeRect(), maxPx = S.x1 - S.x0 < 500 ? 80 : 110;
  const labels = [["km", 1000], ["mi", 1609.344]].map(([unit, metres], i) => {
    const max = maxPx * mpp / metres, p = 10 ** Math.floor(Math.log10(max));
    const lead = max / p >= 5 ? 5 : max / p >= 2 ? 2 : 1;
    const value = lead * p, segments = { 1: 2, 2: 4, 5: 5 }[lead];
    const row = scaleBar.children[i], line = row.firstElementChild;
    line.style.width = `${(value * metres / mpp).toFixed(1)}px`;
    if (line.childElementCount !== segments) {
      line.replaceChildren(...Array.from({ length: segments }, () => document.createElement("i")));
    }
    const label = `${value.toLocaleString("en")} ${unit}`;
    row.lastElementChild.textContent = label;
    return label;
  });
  scaleBar.setAttribute("aria-label", `Scale: ${labels.join(" or ")}`);
}

function distanceText(metres) {
  const km = metres / 1000;
  const shown = km >= 1000 ? Math.round(km / 100) * 100 : km >= 100 ? Math.round(km / 10) * 10 : Math.max(1, Math.round(km));
  return shown.toLocaleString("en") + " km";
}

// Passage places that can't be seen (beyond the view, or under the sheet) get a pointer at the edge
// of the safe area: arrow, name, distance. Choosing one widens the view to take it in.
function edgePointers(S, covered, free, placed, draw) {
  const C = L.point((S.x0 + S.x1) / 2, (S.y0 + S.y1) / 2), inset = 23;
  if (S.x1 - S.x0 < 100 || S.y1 - S.y0 < 54) return;
  const centre = map.containerPointToLatLng(C);
  for (const members of locationsOf(REL)) {
    const p = members[0], pt = map.latLngToContainerPoint([p.lat, p.lon]);
    if (!covered(pt)) continue;
    const dx = pt.x - C.x, dy = pt.y - C.y;
    const tx = dx ? ((dx > 0 ? S.x1 - inset : S.x0 + inset) - C.x) / dx : Infinity;
    const ty = dy ? ((dy > 0 ? S.y1 - inset : S.y0 + inset) - C.y) / dy : Infinity;
    const t = Math.min(tx, ty, 1), side = tx < ty;        // side: on the left/right edge
    const ang = Math.atan2(dy, dx) * 180 / Math.PI;
    const label = locationName(members), dist = distanceText(map.distance(centre, [p.lat, p.lon]));
    // keep the whole chip inside the safe area
    const hw = Math.min(95, (S.x1 - S.x0 - 16) / 2, (measure(label, "500 12.5px system-ui") + measure(dist, "11.5px system-ui") + 44) / 2);
    const x = Math.min(Math.max(C.x + dx * t, S.x0 + hw + 8), S.x1 - hw - 8);
    const y = Math.min(Math.max(C.y + dy * t, S.y0 + inset), S.y1 - inset);
    for (const shift of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      const ex = x + (side ? 0 : shift * (hw + 28));
      const ey = y + (side ? shift * 31 : 0);
      const box = [ex - hw, ey - 14, ex + hw, ey + 14];
      if (ex - hw < S.x0 || ex + hw > S.x1 || ey - 14 < S.y0 || ey + 14 > S.y1 || !free(box)) continue;
      const html = `<span class="edge" style="width:${2 * hw}px"><i style="transform:rotate(${ang.toFixed(0)}deg)" aria-hidden="true">▸</i><span>${esc(label)}</span><small>${dist}</small></span>`;
      draw("edge:" + p.id, map.containerPointToLatLng([ex, ey]), html, {
        title: `Show ${label}, ${dist} away`,
        activate: () => {
          const view = L.latLngBounds(map.containerPointToLatLng([S.x0, S.y1]), map.containerPointToLatLng([S.x1, S.y0]));
          travel(...boundsView(view.extend([p.lat, p.lon]), fitOptions({ pad: 28 })));
        },
      }, members);
      placed.push(box);
      break;
    }
  }
}

function regionUrl(r) {
  return r.e ? `${OBBD}entry/${encodeURIComponent(r.e)}.html` : null;
}

function regionLink(r) {
  if (!r.e || regionLinks !== "external") return "";
  const label = esc(`Open ${r.l} in OBBD (new tab)`);
  return `<a class="region-action" href="${regionUrl(r)}" target="_blank" rel="noopener" aria-label="${label}" title="${label}"><span class="region-link-icon" aria-hidden="true"></span></a>`;
}

function selectRegion(r) {
  emitSelection("region", { id: r.e ?? null, name: r.l, kind: r.k, lat: r.lat, lon: r.lon, url: regionUrl(r) });
}

// ------------------------------------------------------------------ place details
const placeUrl = p => `https://www.openbible.info/geo/ancient/${encodeURIComponent(p.id)}/${encodeURIComponent(p.slug)}`;
const hitsOf = p => p.a ? p.refs.slice(p.lo, p.hi) : [];
function selectPlace(p, trigger) {
  const members = here(p);
  if (placeDetails === "event") {
    map.closePopup();
    const site = p.site ?? p.id;
    emitSelection("place", { id: p.id, name: p.name, kind: KIND[p.k], lat: p.lat, lon: p.lon,
      url: placeUrl(p), confidence: p.conf, passage: q ? R.short(q) : null, verses: hitsOf(p).map(refText),
      relation: howText(p) || null, approximate: p.vague, site: { id: site, name: IDENT[site]?.[0] ?? p.name },
      names: members.map(m => ({ id: m.id, name: m.name, relation: howText(m) || null, verses: hitsOf(m).map(refText) })) });
  } else {
    popup(p, members, trigger);
  }
}

// A river's or region's details open beside its shape, on the side with more room, not over the
// thing they describe. Without room on either side (a phone), they stay at its label.
function besideShape(details, bounds) {
  const el = details.getElement(), S = safeRect(), gap = 14;
  const nw = map.latLngToContainerPoint(bounds.getNorthWest()), se = map.latLngToContainerPoint(bounds.getSouthEast());
  const box = { x0: Math.max(nw.x, S.x0), x1: Math.min(se.x, S.x1), y0: Math.max(nw.y, S.y0), y1: Math.min(se.y, S.y1) };
  if (box.x0 >= box.x1 || box.y0 >= box.y1) return false;
  const right = S.x1 - box.x1, left = box.x0 - S.x0, w = el.offsetWidth;
  if (Math.max(left, right) < w + gap + 10) return false;
  const toRight = right >= left;
  el.classList.add("is-beside");
  details.placement = "beside";
  details.options.offset = L.point((toRight ? 1 : -1) * (w / 2 + gap), el.offsetHeight / 2);
  details.setLatLng(map.containerPointToLatLng([toRight ? box.x1 : box.x0, (box.y0 + box.y1) / 2]));
  return true;
}

// Details point at the marker that shows the place, which isn't always at the place itself: places
// sharing a marker are drawn at the most relevant of them.
function anchorOf(p) {
  const key = markerOf.get(p), entry = markers.get(key);
  return entry && !String(key).startsWith("edge:")
    ? { latLng: entry.marker.getLatLng(), r: entry.radius, key }
    : { latLng: L.latLng(p.lat, p.lon), r: 4, key: null };
}

// Details open above their marker, with the tip just clear of it. Where there isn't room above,
// they open below it, or beside it, rather than moving the map; only if nothing fits does the map
// pan to make room.
const TIP = 13, PAD = 10;               // how far the tip reaches out; margin kept inside the safe area
function choosePlacement(details) {
  const el = details.getElement(), h = el.offsetHeight, w = el.offsetWidth, S = safeRect();
  const pt = map.latLngToContainerPoint(details.getLatLng()), reach = details.anchor.r + 3 + TIP;
  const room = { above: pt.y - reach - S.y0 - PAD, below: S.y1 - PAD - pt.y - reach,
    left: pt.x - reach - S.x0 - PAD, right: S.x1 - PAD - pt.x - reach };
  if (room.above >= h) return "above";
  if (room.below >= h) return "below";
  const side = room.right >= room.left ? "right" : "left";
  if (room[side] >= w && S.y1 - S.y0 - 2 * PAD >= h) return side;
  return room.below > room.above ? "below" : "above";
}
function positionDetails(details, placement) {
  const el = details.getElement(), h = el.offsetHeight, w = el.offsetWidth, reach = details.anchor.r + 3 + TIP;
  details.placement = placement;
  el.dataset.placement = placement;
  if (placement === "above") details.options.offset = L.point(0, 7 - reach);  // Leaflet's tip ends 7px above the offset
  else if (placement === "below") details.options.offset = L.point(0, h + reach);
  else {
    // beside the marker: centred on it, but slid along to stay in the safe area, the tip following
    const S = safeRect(), y = map.latLngToContainerPoint(details.getLatLng()).y;
    const lo = S.y0 + PAD - (y - h / 2), hi = S.y1 - PAD - (y + h / 2);
    const shift = lo > hi ? 0 : Math.min(Math.max(0, lo), hi);
    const tipY = Math.min(Math.max(h / 2 - shift, 18), h - 18);
    el.style.setProperty("--tip-y", `${tipY}px`);
    details.options.offset = L.point((placement === "right" ? 1 : -1) * (w / 2 + reach), h / 2 + shift);
  }
  details.update();
}

// After a layout, details still point at the place's marker, even if that has moved (a numbered
// marker split apart as the map zoomed in). Leaflet itself doesn't pan for a zoom, so neither do they.
function reanchorDetails() {
  const details = openDetails;
  if (!details?.place || details.placement === "beside") return;
  const anchor = anchorOf(details.place), was = details.anchor;
  if (anchor.key === was.key && anchor.r === was.r && anchor.latLng.equals(was.latLng)) return;
  details.anchor = anchor;
  details.options.autoPan = false;
  details.setLatLng(anchor.latLng);
  positionDetails(details, details.placement ?? "above");
  details.options.autoPan = true;
}

function openPopup(anchor, html, trigger, onClose, beside = null, place = null) {
  const sz = map.getSize(), S = safeRect(sz);
  const details = L.popup({
    maxWidth: Math.max(150, Math.min(280, S.x1 - S.x0 - 40)),
    minWidth: Math.min(200, S.x1 - S.x0 - 60),
    autoPan: false,                     // until it knows which side of the marker it goes
    autoPanPaddingTopLeft: [S.x0 + PAD, S.y0 + PAD],
    autoPanPaddingBottomRight: [sz.x - S.x1 + PAD, sz.y - S.y1 + PAD],
  });
  Object.assign(details, { anchor, place });
  details.setLatLng(anchor.latLng).setContent(html).openOn(map);
  const el = details.getElement();
  openDetails = details;
  details.once("remove", () => { if (openDetails === details) openDetails = null; });
  closeNamePreview();
  details.options.autoPan = true;
  if (!(beside && besideShape(details, beside))) positionDetails(details, choosePlacement(details));
  else details.update();
  if (onClose) details.once("remove", onClose);
  if (trigger) {
    const heading = el.querySelector("h3");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    el.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.stopPropagation();
        details.remove();
      }
    });
    details.once("remove", () => {
      const focused = document.activeElement;
      if ((el.contains(focused) || focused === document.body) && trigger.isConnected) trigger.focus({ preventScroll: true });
    });
  }
  return el;
}

// The details of a location: every name the passage uses for it, how each relates to the place it
// hangs on, and where that place is thought to be, all in OpenBible.info's own words.
function popup(p, members, trigger) {
  const verseList = hits => {
    const shown = hits.slice(0, 18);
    return `<ul class="pop-verses">${shown.map(k => `<li>${verseText(k)}</li>`).join("")}${hits.length > shown.length ? `<li class="more">+${hits.length - shown.length} more</li>` : ""}</ul>`;
  };
  const lead = members[0], multi = members.length > 1, kind = kindLabel(lead.k), where = whereText(lead);
  const ext = icon("external");
  const names = multi
    ? `<ul class="pop-names">${members.map(m => `<li><a href="${placeUrl(m)}" target="_blank" rel="noopener">${esc(m.name)}${ext}</a>${howText(m) ? `<span>${esc(howText(m))}</span>` : ""}${m.a ? verseList(hitsOf(m)) : ""}</li>`).join("")}</ul>`
    : howText(p) ? `<p class="pop-how">${esc(sentence(howText(p)))}.</p>` : "";
  const hits = hitsOf(p);
  flushLayout();
  openPopup(anchorOf(p),
    `<div class="pop">
       <h3>${esc(multi ? locationName(members).replace(/\?$/, "") : p.name)}</h3>
       <div class="pop-badges">
         <span class="badge badge-outline">${glyph(lead)}${kind[0].toUpperCase() + kind.slice(1)}</span>
         ${p.vague ? `<span class="badge badge-uncertain">Approximate, not marked</span>` : uncertain(lead) ? `<span class="badge badge-uncertain">Uncertain location</span>` : ""}
       </div>
       ${names}
       ${where ? `<p class="pop-where"><span>Location</span> ${esc(where)}</p>` : ""}
       <p class="pop-meta">${multi ? "" : `${plural(p.n, "verse")} in the Bible · `}location confidence ${lead.conf}/1000</p>
       ${!multi && hits.length ? `<h4>In ${esc(R.long(q))}</h4>${verseList(hits)}` : ""}
       ${multi ? "" : `<a class="btn btn-outline btn-sm" href="${placeUrl(p)}" target="_blank" rel="noopener">View on OpenBible.info ${ext}</a>`}
     </div>`, trigger, () => {
      if (selected === p) { selected = null; syncSelection(); }
    }, p.area ? overlay(p.area, p).bounds : null, p);
  selected = p;
  syncSelection();
}

// Places too close together to tell apart share one numbered marker; choosing it lists them. So
// does choosing a spot, whose places zooming in won't separate.
function clusterPopup(places, key, trigger, spot = false) {
  const sorted = sortPlaces(places), entry = markers.get(key);
  const far = spot ? Math.max(...places.map(p => map.distance([places[0].lat, places[0].lon], [p.lat, p.lon]))) : 0;
  const el = openPopup({ latLng: entry ? entry.marker.getLatLng() : L.latLng(places[0].lat, places[0].lon), r: entry?.radius ?? 0, key },
    `<div class="pop"><h3>${places.length} places here</h3>${spot ? `<p class="pop-meta">Within ${distanceText(far)} of each other: too close to show apart on this map.</p>` : ""}<ul class="pop-list">${sorted.map((p, i) => `<li>${placeRow(p, `data-i="${i}"`)}</li>`).join("")}</ul></div>`, trigger);
  el.addEventListener("click", e => {
    const row = e.target.closest("[data-i]");
    if (row) selectPlace(sorted[row.dataset.i], trigger);
  });
  for (const type of ["pointerover", "focusin"]) el.addEventListener(type, e => {
    const row = e.target.closest("[data-i]");
    if (row) setHot(sorted[row.dataset.i]);
  });
}

// ------------------------------------------------------------------ framing
function frame(H) {
  measureInsets();
  if (!H.length) { overview(); return; }
  const W = H.reduce((a, p) => a + Math.sqrt(p.s), 0);
  const clat = H.reduce((a, p) => a + Math.sqrt(p.s) * p.lat, 0) / W, clon = H.reduce((a, p) => a + Math.sqrt(p.s) * p.lon, 0) / W;
  const k = Math.cos(clat * Math.PI / 180), d = H.map(p => Math.hypot(p.lat - clat, (p.lon - clon) * k));
  const ds = [...d].sort((a, b) => a - b), lim = Math.max(1.2, 3 * ds[Math.floor(ds.length / 2)]);
  const keep = H.filter((p, i) => d[i] <= lim);
  // detailed relief only exists for the Levant; elsewhere don't zoom past the base tiles' resolution
  const detailed = keep.every(p => DETAIL.contains([p.lat, p.lon])), zmax = detailed ? 10 : 8;
  map.fitBounds(L.latLngBounds(keep.map(p => [p.lat, p.lon])), fitOptions({ maxZoom: keep.length === 1 ? Math.min(9, zmax) : zmax }));
}

// The least zoom (from the current one) at which a passage place has a marker of its own rather
// than a share of a numbered one, so choosing it from the list shows the place itself.
function ownMarkerZoom(p) {
  const from = keptZoom(p), cap = Math.max(from, DETAIL.contains([p.lat, p.lon]) ? 12 : 10);
  if (!p.a || p.vague) return from;
  for (let z = from; z < cap; z++) {
    const groups = groupPassagePlaces(() => false, x => map.project([x.lat, x.lon], z));
    if (groups.some(g => g.places.includes(p) && (g.locs.length === 1 || inseparable(g.locs)))) return z;
  }
  return cap;
}

// The zoom kept going to a place: the current one, except that away from the Levant's detailed
// relief it comes out to the base tiles' finest (rather than show them upscaled).
const keptZoom = p => Math.min(map.getZoom(), DETAIL.contains([p.lat, p.lon]) ? Infinity : 8);

// Bring a place into the safe area if it isn't comfortably inside it already; then() once it is.
function reveal(p, minZoom = 0, then) {
  measureInsets();
  const S = safeRect(), pt = map.latLngToContainerPoint([p.lat, p.lon]), m = 40, zoom = Math.max(keptZoom(p), minZoom);
  if (flying || zoom !== map.getZoom() || pt.x < S.x0 + m || pt.x > S.x1 - m || pt.y < S.y0 + m || pt.y > S.y1 - m) {
    travel(safeCentreOf([p.lat, p.lon], zoom), zoom, then);
  } else { flight++; then?.(); }
}

// ------------------------------------------------------------------ state
let q = null, raw = "", eraId = "", pendingLayout, listed = [];
const ref = $("#ref"), status = $("#status");
const placesHead = $("#places-head"), placesList = $("#places-list"), placesEmpty = $("#places-empty"), placesBody = $("#places-body");
const periodParts = p => p.label.match(/^(.*) \((.*)\)$/)?.slice(1) ?? [p.label, ""];
const store = {
  get(name, fallback) { try { return JSON.parse(localStorage.getItem("open-bible-atlas:" + name)) ?? fallback; } catch { return fallback; } },
  set(name, value) { try { localStorage.setItem("open-bible-atlas:" + name, JSON.stringify(value)); } catch { /* private mode */ } },
};
let sortMode = store.get("sort", "order") === "name" ? "name" : "order";

// Lay out now rather than on the next frame, for details that point at a marker just after the
// map has moved.
function flushLayout() {
  if (!pendingLayout) return;
  cancelAnimationFrame(pendingLayout);
  pendingLayout = undefined;
  relayout();
}
function scheduleLayout() {
  if (pendingLayout) return;
  pendingLayout = requestAnimationFrame(() => {
    pendingLayout = undefined;
    relayout();
  });
}

function viewUrl() {
  const url = new URL(location.href), text = q ? R.short(q) : raw;
  text ? url.searchParams.set("ref", text) : url.searchParams.delete("ref");
  eraId ? url.searchParams.set("era", eraId) : url.searchParams.delete("era");
  return url;
}

// ------------------------------------------------------------------ period
const eraTrigger = $("#era-trigger"), eraMenu = $("#era-menu");
function setPeriod() {
  const [index, note] = autoPeriod(q), automatic = PER[index];
  const p = PER.find(p => p.id === eraId) ?? automatic;
  const [name, dates] = periodParts(p);
  $("#era-value").textContent = name;
  $("#era-dates").textContent = dates;
  $("#era-auto").hidden = !!eraId;
  eraTrigger.setAttribute("aria-label", `Historical period: ${name}, ${dates}${eraId ? "" : " (automatic)"}`);
  eraTrigger.title = eraId ? "" : note;
  const item = (id, label, detail = "", badge = "") =>
    `<button class="menu-item" type="button" role="option" data-era="${id}" aria-selected="${eraId === id}">${icon("check")}<span class="menu-name">${esc(label)}${badge}</span><span class="menu-dates">${esc(detail)}</span></button>`;
  const autoBadge = ' <span class="badge">Auto</span>';
  eraMenu.innerHTML = item("", "Automatic")
    + `<div class="menu-separator" role="presentation"></div>`
    + PER.map(x => item(x.id, ...periodParts(x), !eraId && x === automatic ? autoBadge : "")).join("");
  REGS = D.regions.filter(r => r.f < p.to && r.to > p.from).sort((a, b) => a.t - b.t);
  fitPeriod();
  return p;
}

// The dates give way before the period's name is cut short.
function fitPeriod() {
  const name = $("#era-value"), dates = $("#era-dates");
  dates.hidden = false;
  dates.hidden = name.scrollWidth > name.clientWidth;
}

function updatePeriod() {
  const p = setPeriod();
  ntPeriod = p.id === "roman";
  // Context is ranked for the period's testament; alongside a passage only prominent, confidently
  // located places remain. The places named around the passage are ranked apart: nearest in the
  // text first, then best known, uncertain ones too (marked "?", as Mark 6's Bethsaida is for
  // Mark 7). Each keeps the text's name, its better-known site noted beneath (place), except that
  // a namesake on a known place's spot is left to the known place.
  const context = x => !x.a && !x.vague && (x.k === "S" || x.k === "M");
  CTXP = P.filter(x => context(x) && x.conf >= 500 && (!q || imp(x) >= 8)).sort((a, b) => imp(b) - imp(a));
  const known = new Map(), near = new Map();
  for (const x of CTXP) if (!known.has(locKey(x))) known.set(locKey(x), x);
  for (const [x, d] of AROUND) {
    if (!context(x)) continue;
    const k = known.get(locKey(x)), y = k?.name === x.name ? k : x;
    near.set(y, Math.min(d, near.get(y) ?? d));
  }
  NEAR = new Map([...near].sort(([a, d], [b, e]) => d - e || imp(b) - imp(a)));
  const url = viewUrl();
  if (location.protocol !== "file:" && url.href !== location.href) history.replaceState(null, "", url);
  scheduleLayout();
}

// A small popover: opens under its trigger, closes on Escape, an outside press, or focus moving on.
function popover(trigger, body, onOpen) {
  const close = refocus => {
    if (body.hidden) return;
    body.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (refocus) trigger.focus();
  };
  trigger.addEventListener("click", () => {
    if (!body.hidden) return close();
    body.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    onOpen?.();
  });
  document.addEventListener("pointerdown", e => { if (!body.contains(e.target) && !trigger.contains(e.target)) close(); });
  for (const el of [trigger, body]) {
    el.addEventListener("keydown", e => { if (e.key === "Escape" && !body.hidden) { e.stopPropagation(); close(true); } });
    el.addEventListener("focusout", e => { if (e.relatedTarget && !body.contains(e.relatedTarget) && e.relatedTarget !== trigger) close(); });
  }
  return close;
}

const closeEra = popover(eraTrigger, eraMenu, () => eraMenu.querySelector('[aria-selected="true"]')?.focus());
eraMenu.addEventListener("click", e => {
  const item = e.target.closest("[data-era]");
  if (!item) return;
  eraId = item.dataset.era;
  closeEra(true);
  updatePeriod();
});
// Arrow keys (and Home, End) move between a menu's items.
function menuKeys(menu) {
  menu.addEventListener("keydown", e => {
    const items = [...menu.querySelectorAll(".menu-item:not([hidden])")], i = items.indexOf(document.activeElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    items[(to + items.length) % items.length].focus();
  });
}
menuKeys(eraMenu);
// Like a closed select: the arrows (and Home, End) change the period in place; Alt+Down opens the menu.
const ERAS = ["", ...PER.map(p => p.id)];
eraTrigger.addEventListener("keydown", e => {
  if (!eraMenu.hidden) return;
  if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); eraTrigger.click(); return; }
  const i = ERAS.indexOf(eraId), to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: ERAS.length - 1 }[e.key];
  if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const next = ERAS[Math.min(Math.max(to, 0), ERAS.length - 1)];
  if (next === eraId) return;
  eraId = next;
  updatePeriod();
  status.textContent = eraTrigger.getAttribute("aria-label");
});
popover($("#open-sources"), $("#sources"));

// ------------------------------------------------------------------ places list
const firstHit = p => p.refs[p.lo];
function sortPlaces(places) {
  return [...places].sort(sortMode === "name"
    ? (a, b) => a.name.localeCompare(b.name)
    : (a, b) => firstHit(a) - firstHit(b) || b.s - a.s);
}

function placeRow(p, attributes) {
  const unc = uncertain(p);
  const label = `${p.name}, ${unc ? "uncertain " : ""}${kindLabel(p.k)}, ${plural(p.a, "verse")} from ${verseText(firstHit(p))}`;
  const note = p.vague ? `${howText(p)}, not marked` : howText(p);
  return `<button class="place-row" type="button" ${attributes} aria-label="${esc(label + (note ? `, ${note}` : ""))}">${glyph(p)}<span class="place-name">${esc(p.name)}${unc ? `<span class="place-q" title="Uncertain location">?</span>` : ""}${note ? `<small class="place-note">${esc(note)}</small>` : ""}</span><span class="place-ref">${verseText(firstHit(p))}${p.a > 1 ? `<span class="place-more">+${p.a - 1}</span>` : ""}</span></button>`;
}

function renderPlaces() {
  const n = REL.length, unc = REL.filter(uncertain).length, invalid = !!raw && !q;
  listed = sortPlaces(REL);
  placesList.innerHTML = listed.map((p, i) => `<li>${placeRow(p, `data-place="${i}"`)}</li>`).join("");
  placesList.hidden = !has("passage") || !n;
  placesHead.hidden = !has("passage") || !n;
  placesEmpty.hidden = !has("passage") || n > 0;
  placesEmpty.classList.toggle("is-error", invalid);
  placesCard.classList.toggle("is-idle", !q && !raw);
  $("#places-count").textContent = `${n}${unc ? ` · ${unc} uncertain` : ""}`;
  $("#sort").hidden = n < 3;
  $("#empty-text").innerHTML = invalid ? `Couldn’t read <strong>“${esc(raw)}”</strong> as a Bible reference.`
    : q ? `No identifiable places in <strong>${esc(R.long(q))}</strong>.`
    : "Look up a passage to see its places on the map.";
  $("#examples").innerHTML = q ? "" : EXAMPLES.map(x => `<button class="chip" type="button" data-ref="${esc(R.short(x))}">${esc(R.long(x))}</button>`).join("");
  status.textContent = invalid ? `Couldn’t read “${raw}” as a Bible reference.`
    : !q ? ""
    : !n ? `No identifiable places in ${R.long(q)}.`
    : `${R.long(q)}: ${plural(n, "place")}${unc ? `, ${unc} uncertain` : ""}.`;
  syncSelection();
}

function syncSelection() {
  listed.forEach((p, i) => {
    const row = placesList.children[i]?.firstElementChild;
    if (!row) return;
    if (p === selected) { row.setAttribute("aria-current", "true"); row.scrollIntoView({ block: "nearest" }); }
    else row.removeAttribute("aria-current");
  });
  applyHot();
}

// lit by the pointer on the map (true), or with its name following the pointer ("follow"), not
// from the list (false)
let hotOnMap = false;
function setHot(p, onMap = false) {
  if (hot === p) return;
  hot = p;
  hotOnMap = onMap;
  applyHot();
}

function goToPlace(p, trigger) {
  if (narrow.matches) { setSheet(false, true); hot = null; }
  const open = () => {
    if (placeDetails !== "none") selectPlace(p, trigger);
    else { selected = p; syncSelection(); }
  };
  // a river or region is framed whole, zooming out if need be, not just brought into view
  if (p.area) frameShape(p, open);
  else reveal(p, ownMarkerZoom(p), open);
}

placesList.addEventListener("click", e => {
  const row = e.target.closest("[data-place]");
  if (row) goToPlace(listed[row.dataset.place], row);
});
for (const type of ["pointerover", "focusin"]) placesList.addEventListener(type, e => {
  const row = e.target.closest("[data-place]");
  if (row) setHot(listed[row.dataset.place]);
});
placesList.addEventListener("pointerleave", () => setHot(null));
placesList.addEventListener("focusout", () => setHot(null));
map.on("popupclose", () => setHot(null));

$("#sort").addEventListener("click", e => {
  const button = e.target.closest("[data-sort]");
  if (!button) return;
  sortMode = button.dataset.sort;
  store.set("sort", sortMode);
  syncSort();
  renderPlaces();
});
function syncSort() {
  for (const b of $("#sort").children) b.setAttribute("aria-pressed", String(b.dataset.sort === sortMode));
}

// On narrow screens the places card is a sheet: a strip with the count, opened to show the list.
const sheetToggle = $("#sheet-toggle");
let sheetOpen = true;
function setSheet(open, instant) {
  sheetOpen = open;
  if (instant) placesBody.style.transition = "none";
  placesCard.classList.toggle("is-open", open);
  sheetToggle.setAttribute("aria-expanded", String(open));
  sheetToggle.setAttribute("aria-label", open ? "Hide the list" : "Show the list");
  placesBody.inert = narrow.matches && !compact && !open;
  if (instant) { measureInsets(); requestAnimationFrame(() => { placesBody.style.transition = ""; }); }
}
let dragFrom = null, dragged = false;
for (const el of [sheetToggle, placesHead]) {
  el.addEventListener("pointerdown", e => {
    if (!narrow.matches || e.target.closest(".segmented")) return;
    dragFrom = e.clientY; dragged = false;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointerup", e => {
    if (dragFrom === null) return;
    const dy = e.clientY - dragFrom;
    dragFrom = null;
    if (Math.abs(dy) > 14) { dragged = true; setSheet(dy < 0); }
  });
  el.addEventListener("pointercancel", () => { dragFrom = null; });
  el.addEventListener("click", e => {
    if (dragged) { dragged = false; return; }
    if (narrow.matches && !e.target.closest(".segmented")) setSheet(!sheetOpen);
  });
}
narrow.addEventListener("change", () => { setSheet(sheetOpen, true); scheduleLayout(); });

// ------------------------------------------------------------------ passage
const EXAMPLES = ["1 Sam 17", "Acts 9", "Josh 3", "Mark 7", "Rev 2–3"].map(text => R.parse(text));
const sameRef = (a, b) => !!a && !!b && R.short(a) === R.short(b);
const recents = () => store.get("recent", []).map(text => R.parse(String(text))).filter(Boolean);

function placeCount(x) {
  const [lo, hi] = span(x);
  let n = 0;
  for (const p of P) if (lower(p.refs, lo) < lower(p.refs, hi + 1)) n++;
  return n;
}

// Show a passage (or none). `typed` is kept only when it couldn't be read, to say so.
function setPassage(next, typed = "") {
  const had = !!q;
  q = next;
  raw = q ? R.short(q) : typed.trim();
  querying = !!q;
  pinned = hot = selected = null;
  if (q) {
    score(q);
    REL = P.filter(x => x.a).sort((a, b) => b.s - a.s);
    maxS = REL.length ? REL[0].s : 1;
    AROUND = around(q);
  } else { P.forEach(x => { x.a = 0; x.s = 0; }); REL = []; AROUND = new Map(); }
  map.closePopup();
  renderPlaces();
  if (!REL.length || !had) setSheet(!REL.length, true);
  ref.value = q ? R.long(q) : raw;
  ref.setAttribute("aria-invalid", String(!!raw && !q));
  $("#clear-ref").hidden = !ref.value;
  $("#rail-title").textContent = q ? R.long(q) : "";
  updatePeriod();
  const marked = REL.filter(x => !x.vague);
  if (!raw || REL.length) frame(marked.length ? marked : REL);
}

function remember(x) {
  const text = R.short(x);
  store.set("recent", [text, ...store.get("recent", []).filter(t => t !== text)].slice(0, 5));
}

// ------------------------------------------------------------------ search
// One field for passages and place names. The list under it shows how the text is being read,
// so a loosely typed reference can be checked before it is shown.
const suggestions = $("#suggestions"), clearRef = $("#clear-ref");
const combo = { items: [], mode: "idle", active: -1, open: false, dirty: false };
const plain = s => s.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
const NAMES = P.map(p => ({ p, name: plain(p.name), words: p.name.toLowerCase().split(/[^a-z]+/).filter(Boolean) }));

function findPlaces(text, limit = 5) {
  const needle = plain(text);
  if (needle.length < 2 || /\d/.test(text)) return [];
  const found = [];
  for (const { p, name, words } of NAMES) {
    const rank = name === needle ? 0 : name.startsWith(needle) ? 1 : words.some(w => w.startsWith(needle)) ? 2 : -1;
    if (rank >= 0) found.push({ p, rank });
  }
  return found.sort((a, b) => a.rank - b.rank || b.p.n - a.p.n).slice(0, limit);
}

function buildItems() {
  const text = ref.value.trim(), items = [];
  if (combo.dirty && text) {
    const passages = R.suggest(text, { context: q?.b, limit: 6 }).map(s => {
      const n = placeCount(s.q);
      const note = s.clamped ? `${R.book(s.q.b).name} has ${plural(s.chapters, "chapter")}` : s.whole && s.chapters > 1 ? "whole book" : "";
      return { group: "Passages", icon: "book", q: s.q, label: s.label, note, meta: n ? plural(n, "place") : "no places", rank: s.rank };
    });
    const found = findPlaces(text);
    const places = found.map(({ p }) => ({ group: "Places", p, label: placeName(p), meta: `${kindLabel(p.k)} · ${plural(p.n, "verse")}` }));
    // "Rome" is a place before it is a misspelling of Romans, and "Corinth" before it is half of
    // 1 Corinthians; otherwise a book that fits comes first.
    const quality = passages.length ? passages[0].rank % 4 : 9;
    const placesFirst = found.length && (quality >= 3 || (found[0].rank === 0 && quality > 0));
    items.push(...(placesFirst ? [...places, ...passages] : [...passages, ...places]));
    if (items.length || plain(text).length >= 2 || /\d.*\d|\d\s*$/.test(text)) return [items, items.length ? "results" : "none"];
  }
  const recent = recents().filter(x => !sameRef(x, q));
  for (const x of recent) items.push({ group: "Recent", icon: "history", q: x, label: R.long(x) });
  for (const x of EXAMPLES) {
    if (!sameRef(x, q) && !recent.some(y => sameRef(x, y))) items.push({ group: "Try", icon: "book", q: x, label: R.long(x) });
  }
  return [items, "idle"];
}

function renderCombo() {
  let html = "", group = null;
  combo.items.forEach((item, i) => {
    if (item.group !== group) {
      html += `${group === null ? "" : "</div>"}<div class="option-group" role="group" aria-label="${item.group}"><div class="option-heading" aria-hidden="true">${item.group}</div>`;
      group = item.group;
    }
    html += `<div class="option" role="option" id="option-${i}" data-option="${i}" aria-selected="${i === combo.active}">${item.p ? glyph(item.p) : icon(item.icon)}<span class="option-label">${esc(item.label)}${item.note ? ` <span class="option-note">· ${esc(item.note)}</span>` : ""}</span>${item.meta ? `<span class="option-meta">${esc(item.meta)}</span>` : ""}</div>`;
  });
  if (group !== null) html += "</div>";
  if (combo.mode === "none") {
    html = `<div class="no-match" role="status">Nothing matches <strong>“${esc(ref.value.trim())}”</strong>. Try a reference like <strong>1 Sam 17</strong> or <strong>Rev 2–3</strong>, or a place name.</div>`;
  } else {
    html += `<div class="option-keys" aria-hidden="true"><span><kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> choose</span><span><kbd class="kbd">↵</kbd> show</span><span><kbd class="kbd">esc</kbd> close</span></div>`;
  }
  suggestions.innerHTML = html;
  syncActive();
}

function syncActive() {
  for (const el of suggestions.querySelectorAll(".option")) el.setAttribute("aria-selected", String(+el.dataset.option === combo.active));
  if (combo.active >= 0) {
    ref.setAttribute("aria-activedescendant", `option-${combo.active}`);
    suggestions.querySelector(`#option-${combo.active}`)?.scrollIntoView({ block: "nearest" });
  } else ref.removeAttribute("aria-activedescendant");
}

function openCombo() {
  [combo.items, combo.mode] = buildItems();
  combo.active = combo.mode === "results" ? 0 : -1;
  combo.open = true;
  suggestions.hidden = false;
  ref.setAttribute("aria-expanded", "true");
  renderCombo();
}

function closeCombo() {
  combo.open = false;
  suggestions.hidden = true;
  ref.setAttribute("aria-expanded", "false");
  ref.removeAttribute("aria-activedescendant");
}

function resetField() {
  combo.dirty = false;
  ref.value = q ? R.long(q) : raw;
  ref.setAttribute("aria-invalid", String(!!raw && !q));
  clearRef.hidden = !ref.value;
}

// Frame a river's or region's whole shape, leaving room beside it for its details on a wide map.
// A shape already wholly in view, and not much smaller than framing it would make it, stays put.
function frameShape(p, then) {
  measureInsets();
  const bounds = overlay(p.area, p).bounds, S = safeRect();
  const options = fitOptions({ maxZoom: DETAIL.contains(bounds.getCenter()) ? 10 : 8 });
  if (S.x1 - S.x0 > 720) options.paddingBottomRight = [options.paddingBottomRight[0] + 300, options.paddingBottomRight[1]];
  const [center, zoom] = boundsView(bounds, options);
  const nw = map.latLngToContainerPoint(bounds.getNorthWest()), se = map.latLngToContainerPoint(bounds.getSouthEast());
  const inView = nw.x >= S.x0 && nw.y >= S.y0 && se.x <= S.x1 && se.y <= S.y1;
  if (!flying && inView && map.getZoom() >= zoom - 1) { flight++; then?.(); }
  else travel(center, zoom, then);
}

function choosePlace(p) {
  pinned = p.a ? null : p;
  selected = null;
  const open = () => {
    if (placeDetails !== "none") selectPlace(p, ref);
    else { selected = p; syncSelection(); }
  };
  scheduleLayout();
  if (p.area) frameShape(p, open);
  else reveal(p, Math.max(DETAIL.contains([p.lat, p.lon]) ? 9 : 7, ownMarkerZoom(p)), open);
}

function choose(item) {
  closeCombo();
  if (item.q) {
    remember(item.q);
    setPassage(item.q);
    combo.dirty = false;
    if (matchMedia("(pointer: coarse)").matches) ref.blur(); else ref.select();
  } else {
    resetField();
    if (narrow.matches) { ref.blur(); if (REL.length) setSheet(false, true); }
    choosePlace(item.p);
  }
}

// Focusing the field selects what is in it, so typing replaces the current passage. A click
// puts its caret down after the focus event, so the selection is made again when it ends.
let clickedIn = false;
ref.addEventListener("focus", () => {
  combo.dirty = false;
  ref.select();
  openCombo();
});
ref.addEventListener("pointerdown", () => { clickedIn = document.activeElement !== ref; });
ref.addEventListener("click", () => {
  if (clickedIn && !combo.dirty) ref.select();
  clickedIn = false;
  if (!combo.open) openCombo();
});
ref.addEventListener("input", () => {
  combo.dirty = true;
  ref.setAttribute("aria-invalid", "false");
  clearRef.hidden = !ref.value;
  openCombo();
});
ref.addEventListener("blur", () => { closeCombo(); resetField(); });
ref.addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!combo.open) return openCombo();
    const n = combo.items.length;
    if (!n) return;
    combo.active = e.key === "ArrowDown" ? (combo.active + 1) % n : (combo.active <= 0 ? n : combo.active) - 1;
    syncActive();
  } else if (e.key === "Escape") {
    e.stopPropagation();
    if (combo.open) { closeCombo(); resetField(); ref.select(); }
    else ref.blur();
  }
});
$("#passage-form").addEventListener("submit", e => {
  e.preventDefault();
  const item = combo.items[combo.active] ?? (combo.mode === "results" ? combo.items[0] : null);
  if (item) return choose(item);
  if (combo.dirty && !ref.value.trim()) { closeCombo(); setPassage(null); combo.dirty = false; }
  else if (combo.mode === "none") ref.setAttribute("aria-invalid", "true");
  else if (!combo.open) openCombo();
});
suggestions.addEventListener("pointerdown", e => e.preventDefault());       // keep focus in the field
suggestions.addEventListener("click", e => {
  const option = e.target.closest("[data-option]");
  if (option) choose(combo.items[option.dataset.option]);
});
suggestions.addEventListener("pointermove", e => {
  const option = e.target.closest("[data-option]");
  if (option && +option.dataset.option !== combo.active) { combo.active = +option.dataset.option; syncActive(); }
});
clearRef.addEventListener("pointerdown", e => e.preventDefault());
clearRef.addEventListener("click", () => {
  ref.value = "";
  if (q || raw) setPassage(null);
  clearRef.hidden = true;
  combo.dirty = false;
  ref.focus();
  openCombo();
});
$("#examples").addEventListener("click", e => {
  const example = e.target.closest("[data-ref]");
  if (!example) return;
  const x = R.parse(example.dataset.ref);
  remember(x);
  setPassage(x);
});

// The panel slides away to a rail that keeps search within reach. The map stays where it is:
// labels spread into the uncovered edge as the panel leaves, and give way once it has returned.
function setCollapsed(value, focus, instant) {
  collapsed = value;
  if (instant) {
    app.classList.add("is-instant");
    requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove("is-instant")));
  }
  app.classList.toggle("is-collapsed", value);
  for (const id of ["#collapse", "#expand"]) $(id).setAttribute("aria-expanded", String(!value));
  if (!embedded) store.set("collapsed", value);
  if (measureInsets()) {
    const slide = instant ? 0 : parseFloat(getComputedStyle(sidebarBody).transitionDuration) * 1000 || 0;
    value || !slide ? scheduleLayout() : setTimeout(scheduleLayout, slide);
  }
  if (focus) (value ? $("#expand") : focus === "search" ? ref : $("#collapse")).focus({ preventScroll: true });
}
$("#collapse").addEventListener("click", () => setCollapsed(true, true));
$("#expand").addEventListener("click", () => setCollapsed(false, true));
$("#rail-search").addEventListener("click", () => setCollapsed(false, "search"));

map.on("moveend", scheduleLayout);
document.addEventListener("keydown", e => {
  const field = e.target.closest("input, textarea, select, dialog, [role=listbox]");
  if (e.key === "/" && !field && !e.ctrlKey && !e.metaKey && !e.altKey && has("passage")) {
    e.preventDefault();
    if (collapsed && !narrow.matches) setCollapsed(false);
    ref.focus({ preventScroll: true });
    return;
  }
  if (e.key.toLowerCase() === "b" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !compact && !narrow.matches && !e.target.closest("dialog")) {
    e.preventDefault();
    setCollapsed(!collapsed, true);
  }
});

const zoomIn = $("#zoom-in"), zoomOut = $("#zoom-out");
function syncZoom() {
  zoomIn.disabled = map.getZoom() >= map.getMaxZoom();
  zoomOut.disabled = map.getZoom() <= map.getMinZoom();
}
// Zoom about the middle of the uncovered map, not of the whole map under the panel.
zoomIn.addEventListener("click", () => map.setZoomAround(safeCentre(), map.getZoom() + 1));
zoomOut.addEventListener("click", () => map.setZoomAround(safeCentre(), map.getZoom() - 1));
$("#reset-view").addEventListener("click", () => { map.closePopup(); frame(REL); });
map.on("zoomend zoomlevelschange", syncZoom);
new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true })).observe(mapNode);
// The sheet changes height with its content and as it opens; the map controls follow.
const chrome = new ResizeObserver(() => { fitPeriod(); if (measureInsets()) scheduleLayout(); });
for (const el of [app, panelHead, placesCard]) chrome.observe(el);

// ------------------------------------------------------------------ share
// The share button opens a menu: copy the link, hand it to the device's share sheet, or embed.
const shareMenu = $("#share-menu"), copyLink = $("#copy-link"), nativeShare = $("#native-share");
const closeShare = popover($("#open-share"), shareMenu, () => {
  copyLink.classList.remove("is-done");
  copyLink.querySelector(".menu-name").textContent = "Copy link";
  shareMenu.querySelector(".menu-item")?.focus();
});
menuKeys(shareMenu);
nativeShare.hidden = !navigator.share;

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    area.style.cssText = "position:fixed;opacity:0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}
const subject = () => {
  const p = PER.find(x => x.id === eraId) ?? PER[autoPeriod(q)[0]];
  return `${q ? R.long(q) : "No passage"} · ${periodParts(p)[0]} period`;
};

let shareTimer;
copyLink.addEventListener("click", async () => {
  const ok = await copyText(viewUrl().href);
  status.textContent = ok ? "Link copied." : "Couldn’t copy the link; copy it from the address bar.";
  if (!ok) return;
  copyLink.classList.add("is-done");
  copyLink.querySelector("use").setAttribute("href", "#i-check");
  copyLink.querySelector(".menu-name").textContent = "Link copied";
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    closeShare(shareMenu.contains(document.activeElement));
    copyLink.querySelector("use").setAttribute("href", "#i-link");
  }, 900);
});
nativeShare.addEventListener("click", () => {
  closeShare();
  navigator.share({ title: `Open Bible Atlas: ${subject()}`, url: viewUrl().href }).catch(() => {});
});

// The embed dialog: settings beside a live preview of the iframe they make.
const dialog = $("#embed-dialog"), code = $("#embed-code"), previewFrame = $("#embed-frame"), preview = $("#embed-preview");
const embedHeight = () => +dialog.querySelector("input[name=embed-height]:checked").value;
function embedUrl() {
  const url = viewUrl();
  const included = [...dialog.querySelectorAll(".embed-options input:checked")].map(el => el.value);
  url.searchParams.set("embed", "1");
  url.searchParams.set("controls", included.join(",") || "none");
  url.searchParams.set("regionLinks", $("#embed-region-links").value);
  url.searchParams.set("placeDetails", $("#embed-place-details").value);
  $("#embed-scroll-zoom").checked ? url.searchParams.set("scrollZoom", "1") : url.searchParams.delete("scrollZoom");
  url.hash = "";
  return url.href;
}
let previewTimer;
function updateEmbed() {
  const src = embedUrl();
  code.value = `<iframe src="${esc(src)}" title="Open Bible Atlas" loading="lazy" style="width:100%;height:${embedHeight()}px;border:0"></iframe>`;
  const events = ["region", "place"].filter((kind, i) => [$("#embed-region-links"), $("#embed-place-details")][i].value === "event");
  $("#embed-note").hidden = !events.length;
  $("#embed-note").innerHTML = events.length ? `The page receives a <code>message</code> event whose data has type ${events.map(k => `<code>open-bible-atlas:${k}-select</code>`).join(" or ")}.` : "";
  sizePreview();
  clearTimeout(previewTimer);
  if (previewFrame.src !== src) previewTimer = setTimeout(() => { previewFrame.src = src; }, previewFrame.src ? 250 : 0);
}
// The preview is as wide as its box and as tall as the embed, scaled down if that won't fit.
function sizePreview() {
  const w = preview.clientWidth, h = embedHeight();
  if (!w) return;
  const room = Math.max(220, innerHeight - (narrow.matches ? 420 : 250)), k = Math.min(1, room / h);
  Object.assign(previewFrame.style, { width: `${w / k}px`, height: `${h}px`, transform: `scale(${k})` });
  preview.style.height = `${Math.round(h * k)}px`;
}
new ResizeObserver(sizePreview).observe(preview);
$("#open-embed").addEventListener("click", () => {
  closeShare();
  $("#embed-subject").textContent = subject();
  dialog.showModal();
  updateEmbed();
});
dialog.addEventListener("change", updateEmbed);
dialog.addEventListener("close", () => { clearTimeout(previewTimer); previewFrame.removeAttribute("src"); });
// Close on a press that starts and ends on the backdrop (the dialog's own box can be the target
// of a click on its padding, so the target alone doesn't tell).
let downOutside = false;
const outside = e => {
  const r = dialog.getBoundingClientRect();
  return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
};
dialog.addEventListener("pointerdown", e => { downOutside = outside(e); });
dialog.addEventListener("click", e => { if (downOutside && outside(e)) dialog.close(); downOutside = false; });
code.addEventListener("focus", () => code.select());
let codeTimer;
$("#copy-embed").addEventListener("click", async () => {
  const label = $("#copy-embed span"), ok = await copyText(code.value);
  status.textContent = ok ? "Embed code copied." : "Couldn’t copy; the code is selected for you to copy.";
  if (!ok) { code.focus(); return; }
  label.textContent = "Copied";
  clearTimeout(codeTimer);
  codeTimer = setTimeout(() => { label.textContent = "Copy code"; }, 1600);
});

// ------------------------------------------------------------------ start
const startRef = (qp.get("ref") || "").trim();
eraId = PER.some(p => p.id === qp.get("era")) ? qp.get("era") : "";
syncSort();
addCourseTargets();
if (!compact && !embedded && store.get("collapsed", false) === true) setCollapsed(true, false, true);
setPassage(startRef ? R.parse(startRef) : null, startRef);
tiles.forEach(tile => tile.addTo(map));
syncZoom();
Promise.allSettled(['15px "EB Garamond"', 'italic 15px "EB Garamond"', '15px "EB Garamond SC"'].map(f => document.fonts.load(f)))
  .then(() => { widths.clear(); scheduleLayout(); });
})();
