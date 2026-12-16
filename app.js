// The page, design "Instrument": a full-window Google map with graphite
// panels floating over it. The tool dock says what a click on the map does:
// Patch fetches a patch, draws its raster with a circle at the patch radius
// and shows the figures in the reading card (rasters stay until Clear; where
// they overlap each pixel shows the strongest signal, see patch.js);
// Link budget asks the point endpoint (point.js) for the signal from every
// radio of the switched-on towers, draws a line to each tower and a card
// beside the point, with a path profile (profile.js) per radio in a drawer;
// Buildings sends the footprints around the towers, or inside a drawn
// window, to the building endpoint in batches and colors them as the
// replies arrive (building.js). A right click is a link budget with any
// tool. The towers are drawn by the page (an OverlayView, no Map ID), so the
// map's own style can hide shops and bus stops. The Debug button shows the
// last request and reply (debug.js).

import { PALETTES, atmosphericLoss, strengthColor, buildRequest, decodeRaster, fetchJSON, fetchPatch, flagsValid, maskUnder, mergeStrongest, rasterToDataURL, setApiKey, setSignalColorReversed, setSignalPalette, signalColor, signalPalette } from "./patch.js";
import { batches, bestRadiosPerTower, buildBuildingRequest, buildingColor, coverageColor, fetchBuildings, loadBuildings, normalizeWindow, selectInWindow, selectWithin, toFeature, windowSizeM } from "./building.js";
import { loadTowers } from "./towers.js";
import { FIELDS, convertTowers, distanceUnit, kmToDistance, lengthUnit, normalizeUnits, toMeters, unitsName } from "./units.js";
import { buildPointRequest, degrees, fetchPoint, heightText, lineStyle, rgb, towerRows } from "./point.js";
import { exchangeState, exchangeSummary, formatBytes, formatMs, highlightJSON, historyLabel, prettyJSON, remember, routeOf, savedExchange, savedExchangeName } from "./debug.js";
import { binAt, buildProfileRequest, chartLayout, chartSVG, covers as viewCovered, distanceLabel, fetchProfile, fetchWindow, fmtDistance, panRange, profileCaption, rangeLabel, unitLabel, readout, viewOf, zoomRange } from "./profile.js";
import { extentSummary, fetchExtent, maskPaths } from "./extent.js";

const config = window.RFREVEAL_CONFIG || {};
// SAMPLE_VERSION names this page in saved files; keep it with the footer and import map in index.html.
const SAMPLE_VERSION = "rfreveal-map sample 0.9.4";
const API_BASE = (config.apiBase || "http://localhost:8080").replace(/\/+$/, "");
// The access key (hosted demo): from the page address (?key=...), which is
// then removed from the address bar and kept for this browser tab only,
// else from the tab's earlier visit, else config.apiKey.
const API_KEY = (() => {
  let stored = "";
  try {
    const url = new URL(location.href);
    const fromUrl = url.searchParams.get("key");
    if (fromUrl) {
      url.searchParams.delete("key");
      history.replaceState(history.state, "", url.pathname + url.search + url.hash);
      sessionStorage.setItem("rfreveal-key", fromUrl);
      return fromUrl;
    }
    stored = sessionStorage.getItem("rfreveal-key") || "";
  } catch {
    /* storage refused: fall back to the config */
  }
  return stored || config.apiKey || "";
})();
setApiKey(API_KEY);
// unreachableText is what the page says when the service does not answer:
// the hosted demo's own text when the config gives one, else how to start
// a local service.
function unreachableText(e) {
  if (e?.status === 401) return e.detail || "this demo needs a valid access key";
  if (config.unreachableMessage && (e?.unreachable || e?.status === 503)) return config.unreachableMessage;
  return `the RF Reveal service at ${API_BASE} did not answer (${e.message}): is it running, and started with -cors-origin ${location.origin}?`;
}
// The page's length units (units.js): every request carries them, every
// figure shown is in them.
const UNITS = normalizeUnits(config.units);
// The signal color scale: "auto" (the default) follows the basemap,
// Rainbow on the satellite imagery and Viridis on the street map, until a
// palette is picked in the key; a named palette (rainbow, viridis or
// magma) is used throughout. Reversed when the config says so.
let paletteAuto = !config.signalColors || config.signalColors === "auto";
if (!paletteAuto && setSignalPalette(config.signalColors) !== config.signalColors) {
  console.warn(`config.signalColors: unknown palette "${config.signalColors}", using rainbow`);
}
setSignalColorReversed(config.reverseSignalColors);
// The strong end of every signal scale on the page (the key, the meter).
const STRONG = -45;

const $ = (id) => document.getElementById(id);
let TOWERS = []; // from towers.json, see towers.js
let MAP_CENTER = null;
const enabled = new Set();
const marks = {}; // tower id -> { pin, el }: the tower symbols on the map
let Pin = null; // the OverlayView class placing a page element at a position (initMap)
let map = null;
const patches = []; // every patch drawn so far: { decoded, overlay, weak, circle }
let reticle = null; // the Pin marking the latest patch click
let lastExchange = null; // the latest request/reply record from fetchJSON, for the debug pane
let debugOpen = false;
// Phones (narrow windows): the panels become sheets. See applyPhone.
const PHONE = window.matchMedia("(max-width: 640px)");
const isPhone = () => PHONE.matches;
const exchanges = []; // recent exchanges, newest first: { x, at }
let shownExchange = null; // the one in the debug pane; null follows the latest
let debugSide = "reply"; // the tab shown: "request" or "reply"
let inFlight = null; // AbortController of the running request
let BUILDINGS = [];
let buildingsMissing = ""; // why the footprints did not load // from buildings.json, see building.js
const buildingResults = new Map(); // building id -> { result, reply } once evaluated
let buildingRun = null; // AbortController of the running batch sequence
const BATCH = 300; // buildings per request (nlos-plan.md 7.4: a batch of 400 with NLOS ran close to the 120 s deadline)
let tool = "patch"; // the dock's tool: what a left click on the map does ("patch", "link" or "buildings")
let mode = "patch"; // "patch" or "buildings": which overlays and key show (the link tool keeps the last one)
let colorBy = "coverage"; // buildings: fill by "coverage" or by the 3rd strongest cell ("signal")
let selectedBuilding = null; // the footprint whose figures are in the reading card, outlined
let selectBy = "radius"; // buildings mode: "radius" around the ticked towers, or a "window" drawn on the map
let windowRect = null; // the google.maps.Rectangle showing the drawn window
let windowBounds = null; // the window as { south, west, north, east }, once drawn
let windowDrag = null; // the drag in progress: { start: { lat, lon }, previous: windowBounds before it }
let windowArmed = false; // the Draw window button was pressed: the next left-button drag draws
let shiftHeld = false; // Shift is down: drags draw while it is held
let windowLayer = null; // the transparent layer over the map that takes the drawing drags
let windowProjector = null; // an empty OverlayView, for its container-pixel to LatLng projection
let point = null; // the right-click query on the map: { card, dot, lines, request, reply } until hidden or replaced
let pointInFlight = null; // AbortController of the running point request
let extentMask = null; // the Polygon graying out everything outside the elevation dataset
let profile = null; // the open path profile (profile.js): { towerId, radioId, rxHeight, request, reply, view, shown, layout, halo } until closed
let profileInFlight = null; // AbortController of the running profile request
let profileWanted = false; // the view moved while a request was in flight: show it again when the reply is in

// dbm formats a signal level; null (fewer covered cells than the rank) shows as "–".
function dbm(v) {
  return v == null ? "–" : `${v} dBm`;
}

function options() {
  return {
    radius: Number($("radius").value),
    aboveGround: Number($("aboveGround").value),
    aboveSurface: Number($("aboveSurface").value),
    minSignalDbm: Number($("minSignalDbm").value),
    atmosphere: $("atmosphere").value,
    enableLOS: $("enableLOS").checked,
    enableNLOS: $("enableNLOS").checked,
    rxClearance: Number($("rxClearance").value),
    vegGrowth: Number($("vegGrowth").value),
    vegDensity: $("vegDensity").value,
    buildingRadius: Number($("buildingRadius").value),
    buildingSelect: selectBy,
    colorBy,
  };
}

// show writes a message: "status" (work in progress) and "error" (and
// "buildingError") go to the toast above the dock, any other id to that
// element of the panel. An empty text clears it; a status never clears an
// error, and the reverse.
function show(id, text) {
  if (id === "status") return text ? toast("status", esc(text), { spin: true }) : toast("status", "");
  if (id === "error" || id === "buildingError") return text ? toast("error", `<b>${esc(sentence(text))}</b>`) : toast("error", "");
  const node = $(id);
  node.textContent = text || "";
  node.hidden = !text;
}

// sentence starts a message with a capital and ends it with a full stop.
function sentence(t) {
  t = String(t).trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?…)]$/.test(t) ? t : `${t}.`;
}

function esc(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// toast shows one line above the dock: a status (with a spinner), an
// error (stays until the next action or a click on it) or a note (gone
// after ms). Clearing a kind only clears the toast if it shows that kind.
let toastKind = "";
let toastTimer = 0;
function toast(kind, html, { spin = false, ms = 0 } = {}) {
  const t = $("toast");
  if (!html) {
    if (toastKind === kind) {
      t.hidden = true;
      toastKind = "";
    }
    return;
  }
  clearTimeout(toastTimer);
  toastKind = kind;
  t.className = "glass" + (kind === "error" ? " err" : "");
  t.innerHTML = (spin ? '<svg class="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F5A524" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/></svg>' : "") + `<span>${html}</span>`;
  t.hidden = false;
  if (ms) toastTimer = setTimeout(() => toast(kind, ""), ms);
}

// checkFlags refuses a request with neither path type selected (the
// service answers 400) by writing the reason to the given error line.
function checkFlags(opts, errorId) {
  if (flagsValid(opts)) return true;
  show(errorId, "tick at least one of Line of sight and Non-line-of-sight");
  return false;
}

// --- towers ---

// The tower picker: a summary button ("4 of 34 on") opening a filterable
// list with a checkbox per tower, grouped On and Off when it opens (ticking
// while it is open does not move rows under the pointer). Towers that are
// off stay on the map, dimmed, and are left out of every request.

function fanSVG(radios, on, size = 16) {
  const c = size / 2, r = size / 2 - 1;
  const d = radios.map((rd) => wedge(c, r, rd.azimuth_deg ?? 0)).join(" ");
  const [fill, stroke] = on ? ["rgba(245,165,36,.35)", "#F5A524"] : ["rgba(163,171,181,.15)", "#7D8590"];
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="0.8"></path></svg>`;
}

// wedge is the SVG path of a 60 degree sector at an azimuth (clockwise
// from north) around c,c with radius r.
function wedge(c, r, az) {
  const a0 = ((az - 30 - 90) * Math.PI) / 180, a1 = ((az + 30 - 90) * Math.PI) / 180;
  return `M${c} ${c} L${(c + r * Math.cos(a0)).toFixed(1)} ${(c + r * Math.sin(a0)).toFixed(1)} A${r} ${r} 0 0 1 ${(c + r * Math.cos(a1)).toFixed(1)} ${(c + r * Math.sin(a1)).toFixed(1)} Z`;
}

function renderTowerSummary() {
  const on = TOWERS.filter((t) => enabled.has(t.id));
  $("tp-sum").innerHTML = `<span class="mono">${on.length}</span> of <span class="mono">${TOWERS.length}</span> on`;
  const radios = on.reduce((n, t) => n + t.radios.length, 0);
  $("tp-radios").textContent = `${radios} radio${radios === 1 ? "" : "s"}`;
}

let pickerGroups = new Set(); // the towers that were on when the picker opened

function renderTowerList() {
  const q = $("tp-filter").value.trim().toLowerCase();
  const match = TOWERS.filter((t) => !q || t.name.toLowerCase().includes(q));
  const ul = $("tp-list");
  ul.replaceChildren();
  const groups = [["On", match.filter((t) => pickerGroups.has(t.id))], ["Off", match.filter((t) => !pickerGroups.has(t.id))]];
  for (const [title, rows] of groups) {
    if (!rows.length) continue;
    ul.append(el("li", { className: "tp-grp", textContent: `${title} · ${rows.length}` }));
    for (const t of rows) {
      const on = enabled.has(t.id);
      const li = el("li");
      li.innerHTML = `<label class="tp-row${on ? "" : " off"}"><input class="tp-ck" type="checkbox"${on ? " checked" : ""}>${fanSVG(t.radios, on)}<span class="nm"></span><small>${t.radios.length} radio${t.radios.length === 1 ? "" : "s"}</small></label>`;
      li.querySelector(".nm").textContent = t.name;
      li.querySelector(".nm").title = t.name;
      const ck = li.querySelector("input");
      ck.addEventListener("change", () => {
        setTowerOn(t.id, ck.checked);
        li.querySelector(".tp-row").classList.toggle("off", !ck.checked);
        li.querySelector("svg").outerHTML = fanSVG(t.radios, ck.checked);
      });
      ul.append(li);
    }
  }
  if (!match.length) ul.replaceChildren(el("li", { className: "tp-empty", textContent: `No tower matches “${q}”.` }));
}

function setTowerOn(id, on) {
  if (on) enabled.add(id);
  else enabled.delete(id);
  styleMarker(id);
  renderTowerSummary();
  buildingPreview();
}

// openPicker opens or closes the list. It is placed under the button with
// position: fixed, so the setup panel's scrolling does not clip it.
function openPicker(open) {
  const pop = $("tp-pop");
  if (open === !pop.hidden) return;
  $("tp-trig").setAttribute("aria-expanded", String(open));
  if (!open) {
    pop.hidden = true;
    return;
  }
  pickerGroups = new Set(enabled);
  $("tp-filter").value = "";
  renderTowerList();
  const r = $("tp-trig").getBoundingClientRect();
  pop.style.left = `${r.left}px`;
  pop.style.top = `${r.bottom + 6}px`;
  pop.style.width = `${r.width}px`;
  pop.hidden = false;
  $("tp-filter").focus();
}

function wirePicker() {
  $("tp-trig").addEventListener("click", () => openPicker($("tp-pop").hidden));
  $("tp-filter").addEventListener("input", renderTowerList);
  $("tp-all").addEventListener("click", () => {
    for (const t of TOWERS) setTowerOn(t.id, true);
    renderTowerList();
  });
  $("tp-none").addEventListener("click", () => {
    for (const t of TOWERS) setTowerOn(t.id, false);
    renderTowerList();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!$("tp").contains(e.target)) openPicker(false);
  });
  $("setup").addEventListener("scroll", () => openPicker(false));
  window.addEventListener("resize", () => openPicker(false));
}

// towerSVG is the map's tower symbol: the radios' sector fans with a dark
// keyline under the edge, and a solid graphite badge with the mast in it,
// so it reads on satellite imagery (orange soil, roofs) as well as on the
// street map. Amber when the tower is on, gray when it is off.
function towerSVG(radios, on, size = 76) {
  const c = size / 2;
  const d = radios.map((rd) => wedge(c, c - 3, rd.azimuth_deg ?? 0)).join(" ");
  const [fan, edge, ring, glyph] = on ? ["rgba(245,165,36,.42)", "#FFB833", "#F5A524", "#FFC261"] : ["rgba(163,171,181,.22)", "#A3ABB5", "#7D8590", "#C9CED5"];
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <path d="${d}" fill="rgba(13,15,18,.22)" stroke="rgba(13,15,18,.85)" stroke-width="4" stroke-linejoin="round"></path>
    <path d="${d}" fill="${fan}" stroke="${edge}" stroke-width="1.75" stroke-linejoin="round"></path>
    <circle cx="${c}" cy="${c}" r="14" fill="#15181C" stroke="rgba(13,15,18,.9)" stroke-width="5"></circle>
    <circle cx="${c}" cy="${c}" r="13" fill="#15181C" stroke="${ring}" stroke-width="2.5"></circle>
    <g transform="translate(${c - 7} ${c - 8})" fill="none" stroke="${glyph}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 0 L13 16 M7 0 L1 16 M3.5 9.5 H10.5 M5 5 H9"></path></g>
  </svg>`;
}

function styleMarker(id) {
  const m = marks[id];
  if (!m) return;
  const t = TOWERS.find((x) => x.id === id);
  const on = enabled.has(id);
  m.el.classList.toggle("off", !on);
  m.el.querySelector("svg").outerHTML = towerSVG(t.radios, on);
}

// --- map ---

function loadGoogleMaps(apiKey) {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  return new Promise((resolve, reject) => {
    const cb = "__patchMapReady";
    window[cb] = () => {
      delete window[cb];
      resolve(window.google.maps);
    };
    const s = document.createElement("script");
    const params = new URLSearchParams({ key: apiKey, v: "weekly", loading: "async", callback: cb });
    s.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    s.async = true;
    s.onerror = () => reject(new Error("the Google Maps script failed to load"));
    document.head.appendChild(s);
  });
}

// The map's own style (it applies because the page uses no Map ID): shops,
// sights and transit hidden, roads muted, so the towers and the coverage
// stand out.
const MAP_STYLE = [
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "road", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ saturation: -80 }, { lightness: 15 }] },
];

// definePin makes the Pin class: an OverlayView that keeps a page element
// at a position in the map's float pane (above the rasters and shapes).
// With stopEvents, clicks and drags on the element do not reach the map.
function definePin(gm) {
  Pin = class extends gm.OverlayView {
    constructor(pos, element, { stopEvents = false } = {}) {
      super();
      this.pos = pos;
      this.el = element;
      if (stopEvents) gm.OverlayView.preventMapHitsAndGesturesFrom(element);
    }
    onAdd() {
      this.getPanes().floatPane.append(this.el);
    }
    draw() {
      const p = this.getProjection().fromLatLngToDivPixel(new gm.LatLng(this.pos.lat, this.pos.lng));
      if (!p) return;
      this.el.style.left = `${p.x}px`;
      this.el.style.top = `${p.y}px`;
    }
    onRemove() {
      this.el.remove();
    }
  };
}

function towerElement(t) {
  const box = el("div", { className: "box" });
  box.innerHTML = towerSVG(t.radios, true);
  box.append(el("span", { className: "name", textContent: t.name }));
  return el("div", { className: "tower-mark" }, box);
}

function reticleElement() {
  const d = el("div", { className: "reticle" });
  d.innerHTML = '<svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="12" fill="none" stroke="rgba(13,15,18,.6)" stroke-width="5"/><circle cx="24" cy="24" r="12" fill="none" stroke="#fff" stroke-width="2"/><path d="M24 4 V14 M24 34 V44 M4 24 H14 M34 24 H44" stroke="rgba(13,15,18,.6)" stroke-width="5"/><path d="M24 4 V14 M24 34 V44 M4 24 H14 M34 24 H44" stroke="#fff" stroke-width="2.5"/></svg>';
  return d;
}

async function initMap() {
  if (!config.googleMapsApiKey) {
    show("error", "no Google Maps API key: put yours in config.local.js (or config.js); see config.js");
    return;
  }
  window.gm_authFailure = () => show("error", `Google Maps refused the API key: is it allowed for this address (${location.host})?`);
  const gm = await loadGoogleMaps(config.googleMapsApiKey);
  await gm.importLibrary("maps");
  definePin(gm);
  map = new gm.Map($("map"), {
    center: MAP_CENTER,
    zoom: 14,
    mapTypeId: "hybrid",
    styles: MAP_STYLE,
    disableDefaultUI: true,
    zoomControl: !isPhone(), // phones pinch
    zoomControlOptions: { position: gm.ControlPosition.RIGHT_BOTTOM },
    clickableIcons: false,
    draggableCursor: "crosshair",
    tilt: 0,
  });
  const bounds = new gm.LatLngBounds();
  for (const t of TOWERS) {
    const element = towerElement(t);
    const pin = new Pin({ lat: t.lat, lng: t.lon }, element);
    pin.setMap(map);
    marks[t.id] = { pin, el: element };
    styleMarker(t.id);
    bounds.extend({ lat: t.lat, lng: t.lon });
  }
  // Frame the towers between the panels.
  if (TOWERS.length > 1) map.fitBounds(bounds, isPhone() ? { top: 70, bottom: 120, left: 16, right: 16 } : { top: 90, bottom: 130, left: 400, right: 350 });
  map.addListener("click", (ev) => {
    openPicker(false);
    const lat = ev.latLng.lat(), lon = ev.latLng.lng();
    if (tool === "patch") evaluate(lat, lon);
    else if (tool === "link") evaluatePoint(lat, lon);
  });
  drawExtent();
  // A right click anywhere, with any tool, is a link budget. The
  // footprints on the Data layer take the event themselves, so it is
  // listened for there too.
  map.addListener("contextmenu", (ev) => evaluatePoint(ev.latLng.lat(), ev.latLng.lng()));
  map.data.addListener("contextmenu", (ev) => evaluatePoint(ev.latLng.lat(), ev.latLng.lng()));
  // Building footprints live on the Data layer; a click on one shows its
  // figures, it is not a patch.
  map.data.setStyle(styleBuilding);
  map.data.addListener("click", (ev) => openBuildingPopup(ev.feature));
  setupWindowLayer(gm);
  applyMode();
}

// setBasemap switches between the satellite imagery and the street map;
// the automatic palette follows (Rainbow on the imagery, Viridis on the map).
function setBasemap(id) {
  if (map) map.setMapTypeId(id);
  for (const b of document.querySelectorAll("[data-basemap]")) b.setAttribute("aria-checked", String(b.dataset.basemap === id));
  if (paletteAuto) setPalette(id === "roadmap" ? "viridis" : "rainbow", { auto: true });
}

// setPalette changes the signal colors and redraws everything in them.
function setPalette(name, { auto = paletteAuto } = {}) {
  paletteAuto = auto;
  setSignalPalette(name);
  $("signalPalette").value = signalPalette();
  recolor();
}

// --- units ---

const ATM_NOTES = {
  none: "Free space: no gas or rain loss.",
  dry: "Gases plus drizzle: the rain rate exceeded 95% of rainy time at each tower. Radios at 26 GHz and up only.",
  wet: "Gases plus a heavy shower: the rain rate exceeded 5% of rainy time at each tower. Radios at 26 GHz and up only.",
};

// setAtmosphere picks the atmosphere the requests ask for.
function setAtmosphere(mode) {
  $("atmosphere").value = mode;
  for (const b of document.querySelectorAll("[data-atm]")) b.setAttribute("aria-checked", String(b.dataset.atm === mode));
  $("atmNote").textContent = ATM_NOTES[mode] || "";
}

const VEG_NOTES = {
  low: "Half the loss per meter: sparse stands, trees out of leaf.",
  medium: "Typical woodland.",
  high: "Twice the loss per meter: dense stands in full leaf.",
};

// setVegDensity picks the vegetation density the requests ask for
// (veg_density; medium is the service's default and is not sent).
function setVegDensity(mode) {
  $("vegDensity").value = mode;
  for (const b of document.querySelectorAll("[data-veg]")) b.setAttribute("aria-checked", String(b.dataset.veg === mode));
  $("vegDensityNote").textContent = VEG_NOTES[mode] || "";
}

// resetSettings puts every field, switch and the atmosphere back to the
// page's defaults; the panel, key and building count follow.
function resetSettings() {
  applyUnits();
  setAtmosphere("none");
  setVegDensity("medium");
  for (const id of ["enableLOS", "enableNLOS"]) $(id).checked = true;
  for (const id of [...Object.keys(FIELDS[UNITS]), "enableLOS", "enableNLOS"]) $(id).dispatchEvent(new Event("change", { bubbles: true }));
  toast("note", "Settings reset to the defaults.", { ms: 2500 });
}

// applyUnits labels the panel's length fields in the page's units and
// gives them their defaults, limits and step for those units (units.js).
function applyUnits() {
  $("unitsNote").textContent = unitsName(UNITS);
  for (const span of document.querySelectorAll("[data-unit=length]")) span.textContent = lengthUnit(UNITS);
  for (const [id, f] of Object.entries(FIELDS[UNITS])) {
    const input = $(id);
    input.min = f.min;
    input.max = f.max;
    input.step = f.step;
    input.value = f.value;
  }
}

// --- credits and About ---

// openAbout shows the About dialog, with the service's version and dataset
// from its health reply when it answers.
async function openAbout() {
  const dlg = $("about");
  if (!dlg.open) dlg.showModal();
  try {
    const h = await fetchJSON(API_BASE, "/api/v1/health", null, { method: "GET" });
    const e = h.elevation || {};
    $("aboutService").textContent = `Service: rfreveald ${h.version || "?"} at ${API_BASE}` + (e.name ? `, elevation dataset "${e.name}" (${e.tiles} tiles, ${e.zone}).` : ".");
  } catch (err) {
    $("aboutService").textContent = `Service at ${API_BASE} not reached: ${err.message}`;
  }
}

// --- the window selection ---
//
// The window is drawn on a transparent layer laid over the map only while
// a drag is wanted: after the Draw window button, or while Shift is held.
// The map never sees those drags, and at every other moment its own
// gestures (left-button pan, wheel zoom, right-click point query) are
// untouched. The layer's pixel positions become degrees through an empty
// OverlayView's projection. Esc cancels a drag and the arming.

function windowing() {
  return mode === "buildings" && selectBy === "window";
}

function setupWindowLayer(gm) {
  windowProjector = new gm.OverlayView();
  windowProjector.onAdd = () => {};
  windowProjector.draw = () => {};
  windowProjector.onRemove = () => {};
  windowProjector.setMap(map);
  windowLayer = document.createElement("div");
  windowLayer.id = "windowLayer";
  windowLayer.hidden = true;
  windowLayer.title = "Drag to draw the window; Esc cancels";
  $("map").appendChild(windowLayer);
  windowLayer.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const at = layerLatLng(ev);
    if (!at) return;
    windowLayer.setPointerCapture(ev.pointerId);
    windowDrag = { start: at, previous: windowBounds };
    windowDragTo(at);
  });
  windowLayer.addEventListener("pointermove", (ev) => {
    if (!windowDrag) return;
    const at = layerLatLng(ev);
    if (at) windowDragTo(at);
  });
  windowLayer.addEventListener("pointerup", (ev) => {
    if (ev.button !== 0 || !windowDrag) return;
    windowDragEnd(false);
  });
  windowLayer.addEventListener("contextmenu", (ev) => ev.preventDefault());
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Shift" && windowing() && !shiftHeld) {
      shiftHeld = true;
      showWindowLayer();
    } else if (ev.key === "Escape" && (windowDrag || windowArmed)) {
      if (windowDrag) windowDragEnd(true);
      armWindow(false);
    }
  });
  document.addEventListener("keyup", (ev) => {
    if (ev.key !== "Shift") return;
    shiftHeld = false;
    showWindowLayer();
  });
  window.addEventListener("blur", () => {
    shiftHeld = false;
    showWindowLayer();
  });
}

// layerLatLng converts a pointer event on the layer to degrees.
function layerLatLng(ev) {
  const gm = window.google.maps;
  const proj = windowProjector && windowProjector.getProjection();
  if (!proj) return null;
  const r = $("map").getBoundingClientRect();
  const ll = proj.fromContainerPixelToLatLng(new gm.Point(ev.clientX - r.left, ev.clientY - r.top));
  return ll ? { lat: ll.lat(), lon: ll.lng() } : null;
}

// armWindow is the Draw window button: the next drag on the map draws.
function armWindow(on) {
  windowArmed = on;
  $("drawWindow").textContent = on ? "Cancel drawing" : "Draw window";
  $("drawWindow").classList.toggle("primary", on);
  showWindowLayer();
}

// showWindowLayer lays the drawing layer over the map while a drag is
// wanted (armed, Shift held, or in progress) and the window selection is on.
function showWindowLayer() {
  if (!windowLayer) return;
  const on = windowing() && (windowArmed || shiftHeld || Boolean(windowDrag));
  windowLayer.hidden = !on;
}

// windowDragTo stretches the window from the drag's start to the position.
function windowDragTo(at) {
  const gm = window.google.maps;
  windowBounds = normalizeWindow(windowDrag.start, at);
  if (!windowRect) {
    windowRect = new gm.Rectangle({ map, clickable: false, strokeColor: "#F5A524", strokeOpacity: 1, strokeWeight: 2, fillColor: "#F5A524", fillOpacity: 0.08, zIndex: 50 });
  }
  windowRect.setBounds(windowBounds);
  windowRect.setMap(map);
  windowInfo();
}

// windowDragEnd keeps the window if it has any size and was not canceled;
// a canceled drag, or a plain click, leaves the earlier window (if any).
// The arming is used up by one drag; Shift keeps drawing while held.
function windowDragEnd(canceled) {
  const drag = windowDrag;
  windowDrag = null;
  if (canceled || windowBounds.south === windowBounds.north || windowBounds.west === windowBounds.east) {
    windowBounds = drag.previous;
    if (windowBounds) windowRect.setBounds(windowBounds);
    else windowRect.setMap(null);
    windowInfo();
  }
  armWindow(false);
}

// removeWindow takes the window off the map; the results stay.
function removeWindow() {
  if (windowDrag) windowDragEnd(true);
  windowBounds = null;
  if (windowRect) windowRect.setMap(null);
  windowInfo();
}

// windowInfo is called whenever the window changes.
function windowInfo() {
  $("removeWindow").disabled = !windowBounds;
  buildingPreview();
}

// selectedBuildings is the footprints the run would send: within the
// radius of the switched-on towers, or inside the drawn window.
function selectedBuildings() {
  if (selectBy === "window") return windowBounds ? selectInWindow(BUILDINGS, windowBounds) : [];
  const towers = TOWERS.filter((t) => enabled.has(t.id));
  const r = Number($("buildingRadius").value);
  return towers.length && r > 0 ? selectWithin(BUILDINGS, towers, toMeters(r, UNITS)) : [];
}

const count = (n) => n.toLocaleString("en-US");
const plural = (n, word) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

// buildingPreview says, while no run is going, what Evaluate would send,
// and puts the number on the button. A finished run's summary stays until
// the selection changes.
function buildingPreview() {
  if (buildingRun) return;
  setProgress(0, "");
  if (!BUILDINGS.length) {
    $("evaluateBuildings").textContent = "Evaluate";
    return show("buildingStatus", buildingsMissing || "Loading the footprints…");
  }
  const n = selectedBuildings().length;
  $("evaluateBuildings").textContent = n ? `Evaluate ${count(n)}` : "Evaluate";
  if (selectBy === "window") {
    if (!windowBounds) return show("buildingStatus", "Press Draw window, then drag on the map (or hold Shift and drag).");
    const { width, height } = windowSizeM(windowBounds);
    return show("buildingStatus", `Window ${kmToDistance(width / 1000, UNITS).toFixed(2)} × ${kmToDistance(height / 1000, UNITS).toFixed(2)} ${distanceUnit(UNITS)}: ${plural(n, "building")}`);
  }
  const on = TOWERS.filter((t) => enabled.has(t.id)).length;
  show("buildingStatus", on ? `${plural(n, "building")} within ${$("buildingRadius").value} ${lengthUnit(UNITS)} of ${plural(on, "tower")}` : "No towers are on.");
}

// setProgress fills the run's bar (0 to 1) and writes the batch count.
function setProgress(f, batch) {
  const bar = $("buildingBar");
  bar.firstElementChild.style.width = `${(f * 100).toFixed(1)}%`;
  bar.setAttribute("aria-valuenow", f.toFixed(3));
  $("buildingBatch").textContent = batch;
}

// applySelection shows the controls of the chosen selection and the drawn
// window only while the window selection is on; leaving it disarms.
function applySelection() {
  const w = windowing();
  for (const b of document.querySelectorAll("[data-select]")) b.setAttribute("aria-checked", String(b.dataset.select === selectBy));
  $("buildingRadiusField").hidden = selectBy === "window";
  $("windowControls").hidden = selectBy !== "window";
  if (!w && windowArmed) armWindow(false);
  if (!w && windowDrag) windowDragEnd(true);
  showWindowLayer();
  if (map && windowRect) windowRect.setMap(w && windowBounds ? map : null);
  buildingPreview();
}

// --- modes ---

// setTool picks what a left click on the map does. Patch and Buildings
// also switch the overlays and key to their mode (the other mode's
// overlays come off the map and come back on switching back); Link budget
// keeps whatever is shown. The panel shows the controls of the tool.
function setTool(name) {
  // A phone shows one sheet: a new tool closes the last tool's.
  if (isPhone() && name !== tool) {
    if (name !== "link") hidePoint();
    closeReading();
  }
  tool = name;
  for (const b of document.querySelectorAll(".tool")) b.setAttribute("aria-pressed", String(b.dataset.tool === name));
  if (name !== "link") mode = name;
  if (name !== "buildings" && windowArmed) armWindow(false);
  applyMode();
}

function applyMode() {
  document.body.dataset.mode = tool;
  for (const node of document.querySelectorAll("[data-mode]")) {
    if (node === document.body) continue;
    node.hidden = !node.dataset.mode.split(" ").includes(tool);
  }
  if (map) {
    for (const p of patches) {
      p.overlay.setMap(mode === "patch" ? map : null);
      p.circle.setMap(mode === "patch" ? map : null);
    }
    if (reticle) reticle.setMap(mode === "patch" ? map : null);
    map.data.setMap(mode === "buildings" ? map : null);
  }
  applySelection();
  renderLegend();
}

// --- evaluation ---

async function evaluate(lat, lon) {
  const towers = TOWERS.filter((t) => enabled.has(t.id));
  show("error", "");
  if (towers.length === 0) {
    show("error", "no towers are on: switch at least one on in Towers");
    return;
  }
  const opts = options();
  if (!checkFlags(opts, "error")) return;
  if (isPhone()) hidePoint(); // one sheet at a time on a phone
  if (inFlight) inFlight.abort();
  const ctl = new AbortController();
  inFlight = ctl;

  if (reticle) reticle.setMap(null);
  reticle = new Pin({ lat, lng: lon }, reticleElement());
  reticle.setMap(map);

  show("status", "Evaluating the patch… Esc cancels");
  try {
    const reply = await fetchPatch(API_BASE, buildRequest({ lat, lon, towers, ...opts, units: UNITS }), { signal: ctl.signal, trace });
    if (ctl.signal.aborted) return;
    showReading(reply, { lat, lon }, opts);
    if (reply.raster) {
      const decoded = await decodeRaster(reply.raster);
      // The circle marks the patch the service evaluated: its echoed
      // center and radius (in the request's units; the circle wants meters).
      const center = reply.location || { lat, lon };
      addPatch(decoded, opts.minSignalDbm, { lat: center.lat, lon: center.lon, radiusM: toMeters(reply.radius ?? opts.radius, UNITS) });
    }
  } catch (e) {
    if (e.name === "AbortError") return toast("note", "Canceled.", { ms: 1500 });
    show("error", e.message);
  } finally {
    if (inFlight === ctl) {
      inFlight = null;
      show("status", "");
    }
  }
}

// drawPatch (re)creates the GroundOverlay of a patch from its current
// merged values and mask.
function drawPatch(p, weak) {
  const gm = window.google.maps;
  const url = rasterToDataURL(p.decoded, { weak });
  const b = p.decoded.bounds;
  const bounds = new gm.LatLngBounds({ lat: b.south, lng: b.west }, { lat: b.north, lng: b.east });
  if (p.overlay) p.overlay.setMap(null);
  p.overlay = new gm.GroundOverlay(url, bounds, { map, clickable: false, opacity: 1 });
}

// addPatch draws a new patch so that every pixel on the map shows the
// strongest signal of the patches covering it: the new patch takes the
// strongest value of itself and the earlier ones, and the earlier ones
// stop drawing the pixels under it. A circle at the patch radius outlines
// it; Google Maps draws vector shapes above every GroundOverlay, so the
// circles of earlier patches stay visible under later rasters.
function addPatch(decoded, weak, { lat, lon, radiusM }) {
  const gm = window.google.maps;
  const earlier = patches.map((p) => p.decoded);
  const merged = mergeStrongest(decoded, earlier);
  decoded.merged = merged.values;
  decoded.mergedPaths = merged.paths;
  for (const p of patches) {
    const mask = maskUnder(p.decoded, decoded);
    if (!mask) continue;
    p.decoded.mask = mask;
    drawPatch(p, p.weak);
  }
  const circle = new gm.Circle({
    map,
    center: { lat, lng: lon },
    radius: radiusM,
    strokeColor: "#ffffff",
    strokeOpacity: 0.9,
    strokeWeight: 1.5,
    fillOpacity: 0,
    clickable: false, // a click inside the circle is a new patch, as anywhere else
    zIndex: patches.length + 1,
  });
  const p = { decoded, overlay: null, weak, circle };
  drawPatch(p, weak);
  patches.push(p);
  updateClear();
}

// clearMap is the dock's Clear button: every raster with its circle, the
// reticle, the link budget and the buildings come off the map.
function clearMap() {
  for (const p of patches.splice(0)) {
    p.overlay.setMap(null);
    p.circle.setMap(null);
  }
  if (reticle) reticle.setMap(null);
  reticle = null;
  hidePoint();
  if (map) clearBuildings();
  closeReading();
  updateClear();
}

// updateClear enables the Clear button while anything is drawn.
function updateClear() {
  $("clear").disabled = !(patches.length || point || buildingResults.size || mapHasBuildings());
}

// --- point query (right click) ---

// drawExtent asks the service for the area its elevation dataset covers
// (docs/extent-api.md) and grays out everything else: one Polygon whose
// first path is the whole map and whose other paths are the extent's
// rings, so the dataset's islands are cut out of the shading and any
// hole inside them shaded again. The mask takes no clicks, so a click or
// right click on it still reaches the map (and gets the service's
// outside-the-dataset answer). The panel names the dataset and its size.
async function drawExtent() {
  const gm = window.google.maps;
  try {
    const feature = await fetchExtent(API_BASE, { trace });
    extentMask = new gm.Polygon({
      map,
      paths: maskPaths(feature),
      strokeColor: "#0D0F12",
      strokeOpacity: 0.9,
      strokeWeight: 1.5,
      fillColor: "#0D0F12",
      fillOpacity: 0.45,
      clickable: false,
      zIndex: 0,
    });
    $("extent").textContent = extentSummary(feature, UNITS);
    $("extent").title = `Elevation data: ${extentSummary(feature, UNITS)}; the map is shaded outside it.`;
    $("live").className = "led on";
  } catch (e) {
    $("extent").textContent = e?.status === 401 ? "access key not valid" : "service not reached";
    $("live").className = "led off";
    show("error", unreachableText(e));
  }
}

// evaluatePoint asks the service for the link budget to a receiver at
// the right-clicked point from the radios of the ticked towers, at the
// heights of the current mode (both heights in the patches mode, above
// the surface only in the buildings mode, as the mode's own requests),
// then draws the lines and the popup. An earlier point is removed first.
async function evaluatePoint(lat, lon) {
  const towers = TOWERS.filter((t) => enabled.has(t.id));
  const errorId = "error";
  show(errorId, "");
  if (towers.length === 0) return show(errorId, "no towers are on: switch at least one on in Towers");
  const opts = options();
  if (!checkFlags(opts, errorId)) return;
  // The Buildings tool rates rooftops, so its link budget is at the rooftop
  // height only; the other tools ask at both heights.
  const heights = tool !== "buildings" ? { aboveGround: opts.aboveGround, aboveSurface: opts.aboveSurface } : { aboveSurface: opts.aboveSurface };
  if (!(heights.aboveGround > 0) && !(heights.aboveSurface > 0)) return show(errorId, "set a receiver height");
  hidePoint();
  const ctl = new AbortController();
  pointInFlight = ctl;
  const request = buildPointRequest({ lat, lon, towers, ...heights, minSignalDbm: opts.minSignalDbm, atmosphere: opts.atmosphere, enableLOS: opts.enableLOS, enableNLOS: opts.enableNLOS, rxClearance: opts.rxClearance, vegGrowth: opts.vegGrowth, vegDensity: opts.vegDensity, units: UNITS });
  show("status", "Evaluating the link budget… Esc cancels");
  try {
    const reply = await fetchPoint(API_BASE, request, { signal: ctl.signal, trace });
    if (ctl.signal.aborted) return;
    drawPoint(reply, request, { lat, lon }, opts.minSignalDbm);
  } catch (e) {
    if (e.name === "AbortError") return;
    show(errorId, e.message);
  } finally {
    if (pointInFlight === ctl) {
      pointInFlight = null;
      show("status", "");
    }
  }
}

// towerLines draws the lines from the point to the towers of the rows,
// in the signal colors.
function towerLines(rows, at, weak) {
  const gm = window.google.maps;
  return rows.map((row, i) => {
    const t = TOWERS.find((x) => x.id === row.tower.id);
    if (!t) return null;
    const st = lineStyle(row, { weak });
    const dashed = st.dash !== "solid";
    return new gm.Polyline({
      map,
      path: [{ lat: at.lat, lng: at.lon }, { lat: t.lat, lng: t.lon }],
      geodesic: true,
      strokeColor: rgb(st.color),
      strokeOpacity: dashed ? 0 : 0.95,
      strokeWeight: 3,
      // A dashed line is a repeated short stroke along an invisible one.
      icons: dashed ? [{ icon: { path: "M 0,-1 0,1", strokeOpacity: 0.95, strokeColor: rgb(st.color), strokeWeight: 3, scale: st.dash === "dotted" ? 1.5 : 4 }, offset: "0", repeat: st.dash === "dotted" ? "8px" : "16px" }] : [],
      clickable: false,
      zIndex: 2000 + i,
    });
  }).filter(Boolean);
}

// recolor redraws everything drawn in the signal colors after the palette
// changes: the patches (kept off the map in buildings mode), the point's
// lines, the buildings and the key.
function recolor() {
  for (const p of patches) {
    drawPatch(p, p.weak);
    if (mode !== "patch") p.overlay.setMap(null);
  }
  if (point && point.lines) {
    for (const l of point.lines) l.setMap(null);
    point.lines = towerLines(towerRows(point.reply), point.at, point.weak);
    for (const i of point.card.el.querySelectorAll(".lk-bar i[data-signal]")) i.style.background = rgb(signalColor(Number(i.dataset.signal), { weak: point.weak }));
  }
  restyleBuildings();
  if (lastReading) showReading(...lastReading);
}

// drawPoint draws a line from the point to each tower of the reply,
// colored by the tower's best signal (solid for line of sight, dashed
// for NLOS, gray dotted when nothing reaches the point), marks the point
// with a dot, opens a card beside it with one row per tower and puts the
// full radio table in the panel. The card is a draggable advanced marker
// (an InfoWindow cannot be moved), so it can be pulled off the lines.
function drawPoint(reply, request, at, weak) {
  const rows = towerRows(reply);
  const lines = towerLines(rows, at, weak);
  const rowEls = new Map(); // tower id -> the card's row, to mark the one whose profile is open
  const content = linkContent(reply, request, at, rows, weak, rowEls);
  const hide = el("button", { type: "button", className: "xbtn", title: "Hide this link budget", ariaLabel: "Hide this link budget" });
  hide.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  hide.addEventListener("click", (ev) => {
    ev.stopPropagation();
    hidePoint();
  });
  const grip = el("div", { className: "grip", title: "Drag to move" }, el("h2", { className: "lbl" }, "Link budget · ", el("span", { className: "mono" }, `${at.lat.toFixed(5)} ${minus(at.lon.toFixed(5))}`)), hide);
  const card = el("div", { className: "point-card" }, grip, content);
  // The wheel scrolls the card, not the map under it.
  card.addEventListener("wheel", (ev) => ev.stopPropagation());
  // The card hangs off a zero-size anchor at the point and keeps its
  // offset in pixels as the map zooms; dragging its head changes the offset.
  const position = { lat: at.lat, lng: at.lon };
  const anchor = el("div", { className: "point-anchor" }, card);
  const offset = { x: 16, y: 16 };
  const place = () => {
    card.style.left = `${Math.round(offset.x)}px`;
    card.style.top = `${Math.round(offset.y)}px`;
  };
  place();
  grip.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest("button") || isPhone()) return;
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    let last = { x: ev.clientX, y: ev.clientY };
    const move = (e) => {
      offset.x += e.clientX - last.x;
      offset.y += e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      place();
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });
  const dot = new Pin(position, el("div", { className: "point-anchor" }, el("div", { className: "point-dot" })));
  dot.setMap(map);
  if (isPhone()) {
    // A sheet above the dock instead of a card on the map; it replaces a
    // patch reading.
    closeReading();
    anchor.className = "sheet-wrap";
    card.style.left = card.style.top = "";
    document.body.append(anchor);
    const sheet = { el: anchor, setMap: (m) => m || anchor.remove() };
    point = { card: sheet, dot, lines, request, reply, at, weak, rowEls };
    updateClear();
    return;
  }
  const cardPin = new Pin(position, anchor, { stopEvents: true });
  cardPin.setMap(map);
  // Open the card toward the side of the point with room for it: above
  // the point in the lower half of the window, left of it in the right half.
  requestAnimationFrame(() => {
    const at = anchor.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    if (at.top > window.innerHeight / 2) offset.y = -16 - box.height;
    if (at.left > window.innerWidth / 2) offset.x = -16 - box.width;
    place();
    requestAnimationFrame(keepCardInView);
  });
  point = { card: cardPin, dot, lines, request, reply, at, weak, rowEls };
  updateClear();
}

// The signal bars of the link budget card run from LINK_LO to LINK_HI dBm,
// with a white tick at the threshold.
const LINK_LO = -110;
const LINK_HI = -40;
const linkFrac = (v) => Math.min(1, Math.max(0, (v - LINK_LO) / (LINK_HI - LINK_LO)));

// linkContent builds the link budget card's body: the point's ground and
// surface, the receiver and threshold, then one row per tower, strongest
// first: the tower and its best radio with the distance and the bearing
// to the tower, a signal bar in the signal colors (gray below the
// threshold), the level, the path type and a Profile link. Every radio of
// every tower is folded under the rows.
function linkContent(reply, request, at, rows, weak, rowEls) {
  const box = el("div", { className: "link" });
  const cell = reply.cell || {};
  const u = lengthUnit(reply.units || request.units);
  const du = distanceUnit(reply.units || request.units);
  const where = [];
  if (cell.ground != null) where.push(`Ground ${cell.ground} ${u}`);
  if (cell.surface != null) where.push(`${cell.vegetation ? "tree top" : "surface"} ${cell.surface} ${u}`);
  where.push(`receiver ${heightText(request)}`);
  const sub = el("p", { className: "link-sub" }, where.join(" · "), " · threshold ", el("span", { className: "mono" }, minus(reply.min_signal_dbm ?? weak)));
  box.append(sub);
  if (reply.message) box.append(el("p", { className: "link-sub warn" }, sentence(reply.message)));
  const order = rows.slice().sort((a, b) => Boolean(a.skipped) - Boolean(b.skipped) || (b.signal ?? -999) - (a.signal ?? -999));
  const thrDbm = reply.min_signal_dbm ?? weak;
  const thrFrac = linkFrac(thrDbm);
  const tick = `${(thrFrac * 100).toFixed(1)}%`;
  // The bars' scale above the rows: both ends and the threshold, which sits
  // over the white tick. An end label too close to the threshold is left out.
  const scale = el("div", { className: "lk-scale mono", ariaHidden: "true" });
  const thrLbl = el("span", { className: "thr-lbl" }, minus(thrDbm));
  thrLbl.style.left = tick;
  if (thrFrac > 0.2) scale.append(el("span", { className: "lo" }, minus(LINK_LO)));
  scale.append(thrLbl);
  if (thrFrac < 0.8) scale.append(el("span", { className: "hi" }, minus(LINK_HI)));
  box.append(el("div", { className: "lk lk-head" }, el("span", { className: "lk-unit" }, "Signal, dBm · ", el("span", { className: "thr-key" }), " threshold"), scale, el("span"), el("span"), el("span")));
  for (const row of order) {
    const r = row.radio;
    const name = el("span", { className: "lk-name" }, el("span", { className: "nm" }, `${row.tower.name || row.tower.id}${r ? ` · ${shortRadio(r.name || r.id)}` : ""}`), el("small", { className: "mono" }, `${row.distance} ${du} · ${degrees(row.azimuthToTower)}`));
    name.title = "Distance to the tower, and the bearing from the point to it (clockwise from true north)";
    const line = el("div", { className: `lk${row.covered ? "" : " below"}` }, name);
    if (row.skipped || !r || row.signal == null) {
      const why = row.skipped ? `skipped · ${row.skipped.replace(/_/g, " ")}` : "no path";
      line.append(el("span", { className: "lk-why" }, why), el("span", { className: "mono lk-dbm" }, "–"), el("span"), el("span"));
    } else {
      const fill = el("i");
      fill.style.width = `${(linkFrac(row.signal) * 100).toFixed(1)}%`;
      if (row.covered) fill.dataset.signal = row.signal;
      fill.style.background = row.covered ? rgb(signalColor(row.signal, { weak })) : "#4A525C";
      const thr = el("span", { className: "thr" });
      thr.style.left = tick;
      const bar = el("div", { className: "lk-bar", title: row.covered ? "" : "below the threshold" }, fill, thr);
      const dbmCell = el("span", { className: "mono lk-dbm", title: candidateTitle(r) }, minus(row.signal));
      const tag = el("span", { className: `tag ${row.path === "los" ? "los" : "nlos"}` }, (row.path || "").toUpperCase());
      const prof = el("button", { type: "button", className: "link lk-prof", title: "Draw the path profile from this radio to the point" }, "Profile ▸");
      prof.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openProfile(row.tower.id, r);
      });
      line.append(bar, dbmCell, tag, prof);
    }
    rowEls.set(row.tower.id, line);
    box.append(line);
  }
  const counts = { los: 0, nlos: 0, none: 0 };
  for (const row of rows) counts[row.signal == null ? "none" : row.path === "los" ? "los" : "nlos"]++;
  const said = [];
  if (counts.los) said.push(`${counts.los} line of sight (solid)`);
  if (counts.nlos) said.push(`${counts.nlos} NLOS (dashed)`);
  if (counts.none) said.push(`${counts.none} without a path (dotted)`);
  box.append(el("p", { className: "link-foot" }, `Lines: ${said.join(", ")}. A bar is gray when the signal is below the threshold.`));
  const every = el("details", { className: "every" }, el("summary", {}, "Every radio"));
  every.addEventListener("toggle", () => {
    if (every.open && every.children.length === 1) every.append(pointContent(reply, request, at, rows, { towersOnly: false }).querySelector("table"));
  });
  box.append(every);
  return box;
}

// pixelDelta is the screen displacement, in pixels at the map's current
// zoom, from one position to another (the map is neither tilted nor
// rotated).
function pixelDelta(from, to) {
  const gm = window.google.maps;
  const proj = map.getProjection();
  const scale = 2 ** map.getZoom();
  const a = proj.fromLatLngToPoint(new gm.LatLng(from));
  const b = proj.fromLatLngToPoint(new gm.LatLng(to));
  return { x: (b.x - a.x) * scale, y: (b.y - a.y) * scale };
}

// hidePoint removes the point's card, dot and lines (the Hide button and
// the next right click).
function hidePoint() {
  if (pointInFlight) pointInFlight.abort();
  closeProfile();
  if (!point) return;
  point.card.setMap(null);
  point.dot.setMap(null);
  for (const l of point.lines) l.setMap(null);
  point = null;
  updateClear();
}

// pointContent builds the point's figures: with towersOnly one row per
// tower (its best radio) for the card, otherwise one row per radio for
// the panel, each with the level, the path, the distance and the bearing
// to the tower; a note explains the lines.
function pointContent(reply, request, at, rows, { towersOnly }) {
  const box = el("div");
  const cell = reply.cell || {};
  const elev = [];
  const u = lengthUnit(reply.units || request.units);
  if (cell.ground != null) elev.push(`ground ${cell.ground} ${u}`);
  if (cell.surface != null) elev.push(`surface ${cell.surface} ${u}`);
  if (cell.vegetation) elev.push("tree");
  const head = el("p", {}, el("b", {}, `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`), ` · ${elev.join(", ")} · receiver ${heightText(request)} · status ${reply.status}`);
  if (reply.message) head.append(el("span", { className: "warn" }, ` (${reply.message})`));
  box.append(head);
  if (reply.strongest) {
    const s = reply.strongest;
    box.append(el("p", {}, "Strongest: ", el("b", {}, `${s.tower_name || s.tower} / ${s.radio_name || s.radio}`), ` at ${s.signal_dbm} dBm (${s.path.toUpperCase()})`));
  } else {
    box.append(el("p", {}, `No radio reaches this point at ${reply.min_signal_dbm} dBm or better.`));
  }
  const headRow = el("tr", {}, el("th", {}, "Tower"), el("th", {}, "Radio"), el("th", {}, "dBm"), el("th", {}, "Path"), el("th", {}, ""), el("th", {}, distanceUnit(reply.units || request.units)), el("th", { title: "bearing from the point to the tower, clockwise from true north" }, "To tower"));
  if (!towersOnly) headRow.append(el("th", { title: "the point's bearing from the tower minus the radio's azimuth" }, "Off axis"), el("th", { title: "angle from the receiver up to the AP antenna" }, "Elev."));
  const table = el("table", {}, el("thead", {}, headRow));
  const tbody = el("tbody");
  const radioRow = (row, r) => {
    const tr = el("tr", {}, el("td", {}, row.tower.name || row.tower.id));
    if (!r) {
      tr.className = "skipped";
      tr.append(el("td", { colSpan: 4 }, row.skipped ? `skipped (${row.skipped})` : "no path"));
    } else {
      const title = candidateTitle(r);
      tr.append(el("td", {}, r.name || r.id));
      tr.append(el("td", { title, className: r.covered ? "" : "na" }, r.signal_dbm == null ? "–" : String(r.signal_dbm)));
      // Below the minimum: a small second line, so the column stays as
      // narrow as the path names.
      const path = el("td", { title }, r.path ? r.path.toUpperCase() : r.skipped ? `skipped (${r.skipped})` : "no path");
      if (r.path && !r.covered) path.append(el("small", { className: "below" }, "below min."));
      tr.append(path);
      // The path profile of this radio to the point, in the drawer.
      const cell = el("td");
      if (!r.skipped) {
        const link = el("button", { type: "button", className: "link", title: "Draw the path profile from this radio to the point" }, "Profile");
        link.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openProfile(row.tower.id, r);
        });
        cell.append(link);
      }
      tr.append(cell);
    }
    tr.append(el("td", {}, String(row.distance)), el("td", {}, degrees(row.azimuthToTower)));
    if (!towersOnly) tr.append(el("td", {}, r && !r.skipped ? degrees(r.off_axis_deg) : "–"), el("td", {}, r && r.elevation_deg != null ? `${r.elevation_deg}°` : "–"));
    tbody.append(tr);
  };
  for (const row of rows) {
    if (towersOnly) radioRow(row, row.radio);
    else for (const r of row.tower.radios) radioRow(row, r);
  }
  table.append(tbody);
  box.append(table);
  box.append(el("p", { className: "muted" }, "Lines: solid for line of sight, dashed for a non-line-of-sight path, gray dotted when nothing reaches the point. To tower is the bearing from the point, clockwise from true north."));
  return box;
}

// --- the path profile ---

// openProfile asks the service for the profile from one radio to the
// point of the open card, at the height of the radio's best candidate
// (or the request's one height), and shows it in the drawer with a halo
// on that tower's line on the map.
function openProfile(towerId, radio) {
  if (!point) return;
  closeProfile();
  const rxHeight = radio.rx_height || Object.keys(point.request.rx_height)[0];
  profile = { towerId, radioId: radio.id, rxHeight, request: null, reply: null, view: null, shown: null, layout: null, halo: null };
  const gm = window.google.maps;
  const t = TOWERS.find((x) => x.id === towerId);
  if (t) {
    profile.halo = new gm.Polyline({ map, path: [{ lat: point.at.lat, lng: point.at.lon }, { lat: t.lat, lng: t.lon }], geodesic: true, strokeColor: "#F5A524", strokeOpacity: 0.85, strokeWeight: 9, clickable: false, zIndex: 1999 });
  }
  const drawer = $("profile");
  const wasHidden = drawer.hidden;
  drawer.hidden = false;
  $("profileTitle").textContent = `Profile · ${t ? t.name : towerId} ${shortRadio(radio.name || radio.id)} → point`;
  for (const id of ["profileSignal", "profileFacts", "profileLoss", "profileReadout"]) $(id).textContent = "";
  $("profileTag").hidden = true;
  $("profileTightest").hidden = true;
  for (const [id, row] of point.rowEls) row.classList.toggle("on", id === towerId);
  $("profileChart").replaceChildren();
  profileTools();
  if (wasHidden) setDrawerHeight();
  requestAnimationFrame(keepCardInView);
  showView();
}

// showView draws the profile's view (null for the whole path) from the
// reply the page holds when that covers it at the step the chart needs,
// else asks the service for the window around the view (profile.js
// fetchWindow). A view that moves while a request is in flight is shown
// when the reply is in. The window the service last gave is drawn as it
// is when asking again would repeat the same request.
function showView() {
  if (!profile) return;
  const p = profile;
  const plotW = Math.max(100, $("profileChart").clientWidth - 60);
  if (p.reply && viewCovered(p.reply, p.view, plotW)) {
    renderProfile();
    return;
  }
  if (profileInFlight) {
    profileWanted = true;
    return;
  }
  const win = fetchWindow(p.view, p.reply ? p.reply.distance : 0, plotW);
  if (p.request && p.request.samples === win.samples && String(p.request.range) === String(win.range)) {
    renderProfile();
    return;
  }
  requestProfile(win);
}

// requestProfile fetches a window of the profile ({ range, samples },
// no range for the whole path) and shows the view from it.
async function requestProfile(win) {
  if (!profile || profileInFlight) return;
  const p = profile;
  const request = buildProfileRequest({ request: point.request, towerId: p.towerId, radioId: p.radioId, rxHeight: p.rxHeight, samples: win.samples, range: win.range });
  const ctl = new AbortController();
  profileInFlight = ctl;
  profileWanted = false;
  $("profileStatus").textContent = "loading…";
  try {
    const reply = await fetchProfile(API_BASE, request, { signal: ctl.signal, trace });
    if (ctl.signal.aborted || profile !== p) return;
    p.request = request;
    p.reply = reply;
    $("profileStatus").textContent = "";
    profileInFlight = null;
    showView();
  } catch (e) {
    if (e.name === "AbortError") return;
    $("profileStatus").textContent = e.message;
  } finally {
    if (profileInFlight === ctl) profileInFlight = null;
    if (profile === p && profileWanted) {
      profileWanted = false;
      showView();
    }
  }
}

// renderProfile draws the reply in the drawer at the chart's current size.
function renderProfile() {
  if (!profile || !profile.reply) return;
  const reply = viewOf(profile.reply, profile.view);
  profile.shown = reply;
  const chart = $("profileChart");
  profileHead(reply);
  const width = Math.max(200, chart.clientWidth);
  const height = Math.max(80, chart.clientHeight);
  const L = chartLayout(reply, { width, height });
  if (!L) {
    chart.replaceChildren(el("p", { className: "muted" }, reply.skipped ? `The radio was skipped (${reply.skipped}).` : "No profile."));
    profile.layout = null;
    profileTools();
    return;
  }
  profile.layout = L;
  chart.innerHTML = chartSVG(reply, L);
  profileTools();
}

// profileHead fills the drawer's header and legend from the reply: the
// radio, the level, the path type with its excess loss, the length,
// frequency and k-factor, the tightest clearance and the losses. The full
// caption (profile.js) is the losses' tooltip.
function profileHead(reply) {
  const t = reply.tower || {};
  const u = unitLabel(reply);
  const du = distanceLabel(reply);
  const l = reply.link || {};
  $("profileTitle").textContent = `Profile · ${t.name || t.id} ${shortRadio(t.radio_name || t.radio)} → point`;
  const sig = $("profileSignal");
  sig.textContent = l.signal_dbm != null ? `${minus(l.signal_dbm)} dBm` : "–";
  sig.classList.toggle("dim", !l.covered);
  sig.title = l.covered ? "" : "below the threshold";
  const tag = $("profileTag");
  tag.hidden = false;
  if (reply.skipped) {
    tag.className = "tag none";
    tag.textContent = `SKIPPED · ${reply.skipped.replace(/_/g, " ")}`;
  } else if (!l.path) {
    tag.className = "tag none";
    tag.textContent = "NO PATH";
  } else if (l.path === "los") {
    tag.className = "tag los";
    tag.textContent = "LOS";
  } else {
    tag.className = "tag nlos";
    tag.textContent = l.excess_loss_db != null ? `NLOS · ${l.excess_loss_db} dB excess loss` : "NLOS";
  }
  const k = reply.k_factor === 1.3333 ? "4/3" : reply.k_factor;
  const rx = reply.rx ? ` · receiver ${reply.rx.height} ${u} ${reply.rx.rx_height === "above_surface" ? "above the surface" : "above ground"}` : "";
  $("profileFacts").textContent = reply.distance != null ? `${fmtDistance(reply, reply.distance, 2)} ${du} · ${reply.frequency_mhz} MHz · k ${k}${rx}` : "";
  const tight = $("profileTightest");
  tight.hidden = !reply.tightest;
  if (reply.tightest) {
    tight.lastChild.textContent = `Tightest: ${reply.tightest.fresnel} F1 at ${fmtDistance(reply, reply.tightest.distance)} ${du} (${reply.fresnel_clearance || 0.6} needed)`;
  }
  const loss = [];
  if (l.free_space_dbm != null) loss.push(`free space ${minus(l.free_space_dbm)} dBm`);
  if (l.diffraction_db) loss.push(`diffraction ${l.diffraction_db} dB`);
  if (l.vegetation_db) loss.push(`trees ${l.vegetation_db} dB`);
  if (reply.nlos_skipped) loss.push("line of sight only at this frequency");
  $("profileLoss").textContent = loss.join(" · ");
  $("profileLoss").title = profileCaption(reply);
}

// profileTools shows the range on view and enables the toolbar's buttons
// for the moves that would change it.
function profileTools() {
  const has = profile && profile.reply && profile.layout;
  const whole = !has || profile.layout.x1 - profile.layout.x0 >= profile.reply.distance;
  $("profileRange").textContent = has ? rangeLabel(profile.reply, profile.layout.x0, profile.layout.x1) : "";
  $("profilePanLeft").disabled = !has || profile.layout.x0 <= 0;
  $("profilePanRight").disabled = !has || profile.layout.x1 >= profile.reply.distance;
  $("profileZoomIn").disabled = !has || profile.layout.x1 - profile.layout.x0 <= 20;
  $("profileZoomOut").disabled = whole;
  $("profileFull").disabled = whole;
}

// profileMove moves the view by a zoom or pan step and shows it. The step
// is computed on the view itself (not the chart, which may lag behind a
// request in flight), so a burst of steps compounds.
function profileMove(step) {
  if (!profile || !profile.reply || !profile.layout) return;
  const d = profile.reply.distance;
  const next = step(profile.view || [0, d], d);
  if (next) {
    profile.view = next[1] - next[0] >= d ? null : next;
    showView();
  }
}

// profileFull shows the whole path again.
function profileFull() {
  if (!profile || !profile.reply) return;
  profile.view = null;
  showView();
}

// closeProfile empties and hides the drawer and removes the halo.
function closeProfile() {
  if (profileInFlight) profileInFlight.abort();
  profileInFlight = null;
  profileWanted = false;
  if (profile && profile.halo) profile.halo.setMap(null);
  if (point) for (const row of point.rowEls.values()) row.classList.remove("on");
  profile = null;
  const drawer = $("profile");
  if (!drawer.hidden) {
    drawer.hidden = true;
    setDrawerHeight();
  }
}

// applyPhone moves the basemap switch, the Debug button and the key into
// the setup sheet on a phone, and back into place on a wider window.
const homes = new Map(); // element -> [parent, next sibling] on a wide window
function applyPhone() {
  const phone = isPhone();
  document.body.classList.toggle("phone", phone);
  if (map) map.setOptions({ zoomControl: !phone });
  const moving = [$("basemapSeg"), $("debugToggle"), $("key")];
  for (const e of moving) if (!homes.has(e)) homes.set(e, [e.parentNode, e.nextSibling]);
  if (phone) {
    $("phoneViewRow").append($("basemapSeg"), $("debugToggle"));
    $("phoneView").append($("key"));
  } else {
    for (const e of moving.slice().reverse()) {
      const [parent, next] = homes.get(e);
      parent.insertBefore(e, next);
    }
    setSetupOpen(false);
  }
}

// setSetupOpen shows or hides the setup sheet (phones).
function setSetupOpen(open) {
  document.body.classList.toggle("setup-open", open);
  $("setupToggle").setAttribute("aria-expanded", String(open));
}

// keepCardInView pans the map, if needed, so the link budget card is clear
// of the drawer and dock below it and of the panels at the sides.
function keepCardInView() {
  if (!point || !map || isPhone()) return;
  const r = point.card.el.querySelector(".point-card").getBoundingClientRect();
  const drawer = $("profile").hidden ? 0 : $("profile").getBoundingClientRect().height;
  const bottom = window.innerHeight - drawer - 96; // above the dock
  const top = 68; // below the brand bar
  let dy = 0;
  if (r.bottom > bottom) dy = Math.min(r.bottom - bottom, r.top - top);
  const left = Math.max($("key").getBoundingClientRect().right, $("debug").hidden ? 0 : $("debug").getBoundingClientRect().right) + 12;
  const right = $("setup").getBoundingClientRect().left - 12;
  let dx = 0;
  if (r.left < left) dx = r.left - left;
  else if (r.right > right) dx = Math.min(r.right - right, r.left - left);
  if (dx || dy) map.panBy(dx, dy);
}

// setDrawerHeight tells the floating panels how tall the profile drawer
// is, so the key, the dock and the toast sit above it.
function setDrawerHeight() {
  const drawer = $("profile");
  const h = drawer.hidden ? 0 : drawer.getBoundingClientRect().height;
  document.documentElement.style.setProperty("--drawer-h", `${Math.round(h)}px`);
}

// wireProfile connects the drawer's controls: the toolbar (pan, zoom,
// whole path, close), hover readout, wheel zoom about the pointer, drag
// to pan, double click for the whole path, the resize handle and the
// window's resize. Every zoom or pan re-requests the range.
function wireProfile() {
  const chart = $("profileChart");
  const ZOOM = 1.5;
  $("profileClose").addEventListener("click", closeProfile);
  $("profileZoomIn").addEventListener("click", () => profileMove((r, d) => zoomRange(r, d, 0.5, ZOOM)));
  $("profileZoomOut").addEventListener("click", () => profileMove((r, d) => zoomRange(r, d, 0.5, 1 / ZOOM)));
  $("profilePanLeft").addEventListener("click", () => profileMove((r, d) => panRange(r, d, -(r[1] - r[0]) / 4)));
  $("profilePanRight").addEventListener("click", () => profileMove((r, d) => panRange(r, d, (r[1] - r[0]) / 4)));
  $("profileFull").addEventListener("click", profileFull);
  // The readout follows the mouse, or a finger on the chart; it stays
  // after the finger lifts.
  const showReadout = (ev) => {
    if (!profile || !profile.reply || !profile.layout || chart.classList.contains("dragging")) return;
    const x = ev.clientX - chart.getBoundingClientRect().left;
    const i = binAt(profile.reply, profile.layout, x);
    $("profileReadout").textContent = i < 0 ? "" : readout(profile.reply, i);
  };
  chart.addEventListener("pointermove", showReadout);
  chart.addEventListener("pointerdown", (ev) => ev.pointerType !== "mouse" && showReadout(ev));
  chart.addEventListener("pointerleave", (ev) => {
    if (ev.pointerType === "mouse") $("profileReadout").textContent = "";
  });
  chart.addEventListener("wheel", (ev) => {
    if (!profile || !profile.layout) return;
    ev.preventDefault();
    const L = profile.layout;
    const f = Math.min(1, Math.max(0, (ev.offsetX - L.pad.left) / L.plotW));
    profileMove((r, d) => zoomRange(r, d, f, ev.deltaY < 0 ? ZOOM : 1 / ZOOM));
  }, { passive: false });
  chart.addEventListener("dblclick", profileFull);
  // Drag the chart to pan a zoomed range: each move asks for the range
  // shifted by the pointer's travel in path units since the last request.
  chart.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || !profile || !profile.layout) return;
    const L = profile.layout;
    if (L.x1 - L.x0 >= profile.reply.distance) return;
    ev.preventDefault();
    const perPx = (L.x1 - L.x0) / L.plotW; // the view's scale: the chart always shows the view
    let lastX = ev.clientX;
    let moved = false;
    const move = (e) => {
      const dx = e.clientX - lastX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      chart.classList.add("dragging");
      lastX = e.clientX;
      profileMove((r, d) => panRange(r, d, -dx * perPx));
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      chart.classList.remove("dragging");
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
  // Drag the handle to change the drawer's height; the map takes the rest.
  const drawer = $("profile");
  $("profileHandle").addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    const startY = ev.clientY;
    const startH = drawer.getBoundingClientRect().height;
    const move = (e) => {
      drawer.style.height = `${Math.round(startH + (startY - e.clientY))}px`;
      setDrawerHeight();
      renderProfile();
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      setDrawerHeight();
      renderProfile();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
  window.addEventListener("resize", renderProfile);
}

// candidateTitle is the tooltip of a radio's figures: each requested
// height's link budget.
function candidateTitle(r) {
  if (r.skipped) return "";
  const parts = [];
  for (const [name, c] of Object.entries(r.candidates || {})) {
    if (!c) continue;
    let s = `${name.replace("_", " ")} (${c.rx_elevation} ${lengthUnit(UNITS)})`;
    if (c.signal_dbm != null) s += `: ${c.signal_dbm} dBm ${c.path.toUpperCase()}`;
    if (c.free_space_dbm != null) s += `, free space ${c.free_space_dbm} dBm`;
    if (c.excess_loss_db != null) s += `, excess loss ${c.excess_loss_db} dB`;
    if (c.ap_gain_dbi != null) s += `, AP gain ${c.ap_gain_dbi} dBi`;
    if (c.reason) s += ` [${c.reason.replace("_", " ")}]`;
    parts.push(s);
  }
  return parts.join("\n");
}

// --- result panel ---

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function radioLabel(r) {
  return `${r.tower_name || r.tower} / ${r.radio_name || r.radio}`;
}

// --- the reading card ---

let lastReading = null; // [reply, point, opts] of the patch on show, redrawn on a palette change

const minus = (v) => String(v).replace("-", "−");

function shortRadio(name) {
  return String(name || "").replace(/ sector$/, "");
}

// showReading fills the reading card with a patch: the best coverage and
// the strongest signal as headline figures, a meter on the signal scale,
// which path types reached it, and the full reply under Details.
function showReading(reply, pt, opts) {
  lastReading = [reply, pt, opts];
  const s = reply.summary || {};
  const best = s.coverage?.nlos || s.coverage?.los;
  const strong = s.strongest?.nlos || s.strongest?.los;
  const los = s.coverage?.los;
  const radius = reply.radius ?? opts.radius;
  $("r-title").textContent = `Patch · r ${radius} ${lengthUnit(reply.units || UNITS)}`;
  $("r-cov").innerHTML = `${best ? best.coverage_pct : 0}<small>%</small>`;
  $("r-cov-by").textContent = best ? `covered · ${best.tower_name || best.tower} ${shortRadio(best.radio_name || best.radio)}` : "no radio reaches it";
  $("r-sig").innerHTML = strong?.signal_dbm != null ? `${minus(strong.signal_dbm)}<small> dBm</small>` : "–";
  $("r-sig-by").textContent = strong ? `strongest · ${strong.tower_name || strong.tower}` : "strongest";
  const w = reply.min_signal_dbm ?? opts.minSignalDbm;
  $("r-bar").style.background = rampCSS();
  $("r-weak").textContent = minus(w);
  const f = strong?.signal_dbm != null ? Math.min(1, Math.max(0, (strong.signal_dbm - w) / (STRONG - w))) : 0;
  $("r-tick").style.left = `${f * 100}%`;
  $("r-tick").hidden = strong?.signal_dbm == null;
  const paths = $("r-paths");
  paths.replaceChildren();
  if (reply.enable_los) {
    if (los) paths.append(el("span", { className: "tag los" }, "LOS"), el("span", {}, `best ${los.coverage_pct}% · ${los.tower_name || los.tower} ${shortRadio(los.radio_name || los.radio)}`));
    else paths.append(el("span", { className: "tag none" }, "NO LOS"));
  }
  if (reply.enable_nlos && best && (!los || best.coverage_pct > los.coverage_pct)) paths.append(el("span", { className: "tag nlos" }, "NLOS"), el("span", {}, "hatched on the map"));
  $("r-meta").textContent = `${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)} · ${reply.cells} cells${reply.cells_vegetation ? `, ${reply.cells_vegetation} under trees` : ""}`;
  $("r-summary").hidden = false;
  $("result").replaceChildren(resultContent(reply, pt));
  $("r-details").open = false;
  $("reading").hidden = false;
}

// showDetails shows a result without headline figures (a link budget, a
// building): the title and the full figures, open.
function showDetails(title, content) {
  lastReading = null;
  $("r-title").textContent = title;
  $("r-summary").hidden = true;
  $("result").replaceChildren(content);
  $("r-details").open = true;
  $("reading").hidden = false;
}

function closeReading() {
  lastReading = null;
  $("reading").hidden = true;
}

// atmosphereText describes the atmosphere the reply was computed for and
// the rain rates it used (they can differ between towers).
function atmosphereText(reply) {
  const a = reply.atmosphere || { mode: "none" };
  if (a.mode === "none") return "Atmosphere: none (free-space loss only)";
  const rates = new Set();
  for (const t of reply.towers) for (const r of t.radios) { const l = atmosphericLoss(r); if (l) rates.add(l.rain_rate_mm_h.toFixed(2)); }
  const basis = a.rain_rate_mm_h != null ? "given" : `exceeded ${a.rain_percentile_pct}% of rainy time`;
  const rate = rates.size ? `${[...rates].join(" / ")} mm/h` : "n/a";
  return `Atmosphere: ${a.mode}, rain ${rate} (${basis}), gas and rain loss included for radios at 26 GHz and up`;
}


// figure is a radio's counted result: the nlos block (every counted
// cell, LOS and NLOS) when the reply has one for the radio, else the los
// block (NLOS off, or the radio above the NLOS frequency ceiling);
// docs/patch-api.md 4.10. null for a skipped radio.
function figure(r) {
  if (r.skipped) return null;
  return r.nlos || r.los || null;
}

// covers is true for an evaluated radio with some coverage of the patch.
function covers(r) {
  const f = figure(r);
  return Boolean(f && f.coverage_pct > 0);
}

// bestRadioRows reduces each tower to its best covering radio (most
// coverage, then strongest signal); towers without coverage are left out.
function bestRadioRows(reply) {
  const rows = [];
  for (const t of reply.towers) {
    let best = null;
    for (const r of t.radios) {
      if (!covers(r)) continue;
      const f = figure(r);
      const b = best && figure(best);
      if (!best || f.coverage_pct > b.coverage_pct ||
        (f.coverage_pct === b.coverage_pct && (f.signal_dbm ?? -Infinity) > (b.signal_dbm ?? -Infinity))) {
        best = r;
      }
    }
    if (best) rows.push({ tower: t, radio: best });
  }
  return rows;
}

// pathsText says which path types a reply counted, the receiver
// clearance it used, any vegetation growth and a density other than
// medium (both echoed by the service).
function pathsText(reply) {
  const kinds = [];
  if (reply.enable_los) kinds.push("line of sight");
  if (reply.enable_nlos) kinds.push("non-line-of-sight (diffraction, vegetation)");
  const clearance = reply.enable_nlos && reply.rxclearance != null ? `, receiver clearance ${reply.rxclearance} ${lengthUnit(reply.units || UNITS)}` : "";
  const g = reply.veg_growth;
  const growth = g ? `; vegetation ${g > 0 ? "grown" : "cut"} by ${Math.abs(g)} ${lengthUnit(reply.units || UNITS)} since the survey` : "";
  const density = reply.veg_density ? `; ${reply.veg_density} vegetation density` : "";
  return `Paths: ${kinds.join(" and ")}${clearance}${growth}${density}`;
}

// summaryLines appends the best-coverage and strongest radios of one
// summary block (los or nlos) with a label for the block.
function summaryLines(box, block, label, none) {
  const best = block?.coverage;
  const strongest = block?.strongest;
  if (best) {
    box.append(el("p", {}, `Best coverage${label}: `, el("b", {}, radioLabel(best)), ` at ${best.coverage_pct}% (${dbm(best.signal_dbm)})`));
  } else {
    box.append(el("p", {}, none));
  }
  if (strongest && (strongest.radio !== best?.radio || strongest.tower !== best?.tower)) {
    box.append(el("p", {}, `Strongest${label}: `, el("b", {}, radioLabel(strongest)), ` at ${strongest.signal_dbm} dBm (${strongest.coverage_pct}%)`));
  }
}

// figureCells appends the coverage and signal cells of a figure, or two
// "–" cells (with a title saying why) when there is none.
function figureCells(tr, f, why) {
  if (!f) {
    tr.append(el("td", { className: "na", title: why || "" }, "–"), el("td", { className: "na", title: why || "" }, "–"));
    return;
  }
  tr.append(el("td", {}, String(f.coverage_pct)), el("td", {}, f.signal_dbm == null ? "–" : String(f.signal_dbm)));
}

// resultContent builds the reply's summary and a table with one row per
// radio, or, with bestOnly, one row per tower showing its best radio.
function resultContent(reply, point, { bestOnly = false } = {}) {
  const box = el("div");
  const head = el("p", {}, el("b", {}, `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`), ` · ${reply.cells} cells${reply.cells_vegetation ? ` (${reply.cells_vegetation} trees)` : ""} · status ${reply.status}`);
  if (reply.message) head.append(el("span", { className: "warn" }, ` (${reply.message})`));
  box.append(head);
  box.append(el("p", {}, atmosphereText(reply)));
  box.append(el("p", {}, pathsText(reply)));

  // One summary per counted path type: the los block names the best
  // line-of-sight radios, the nlos block the best over every counted
  // cell (LOS and NLOS together, docs/patch-api.md 4.7 and 4.10).
  const withNLOS = Boolean(reply.enable_nlos);
  const withLOS = Boolean(reply.enable_los);
  const sum = reply.summary || {};
  if (withLOS) {
    summaryLines(box, { coverage: sum.coverage?.los, strongest: sum.strongest?.los }, withNLOS ? " (LOS)" : "", "No radio has line of sight to this patch.");
  }
  if (withNLOS) {
    summaryLines(box, { coverage: sum.coverage?.nlos, strongest: sum.strongest?.nlos }, withLOS ? " (LOS + NLOS)" : " (NLOS)", withLOS ? "No radio reaches this patch by a non-line-of-sight path either." : "No radio reaches this patch by a non-line-of-sight path.");
  }

  // Only radios that cover some of the patch are listed; skipped radios
  // and radios with no line of sight are counted in a line below.
  const rows = bestOnly ? bestRadioRows(reply) : reply.towers.flatMap((t) => t.radios.filter(covers).map((r) => ({ tower: t, radio: r })));
  const all = reply.towers.flatMap((t) => t.radios);
  const skipped = all.filter((r) => r.skipped).length;
  const blind = all.filter((r) => !r.skipped && !covers(r)).length;
  const withLoss = reply.atmosphere && reply.atmosphere.mode !== "none";
  // With both path types the table has a LOS pair and a LOS + NLOS pair
  // of columns; with one, a single pair. A radio above the NLOS frequency
  // ceiling (nlos_skipped) has no nlos figures: its cells show "–" with
  // the reason as a title, and it is counted in the note below.
  const both = withLOS && withNLOS;
  const headRow = el("tr", {}, el("th", {}, "Tower"), el("th", {}, bestOnly ? "Best radio" : "Radio"));
  if (withLOS) headRow.append(el("th", {}, both ? "LOS %" : "Cover %"), el("th", {}, "dBm"));
  if (withNLOS) headRow.append(el("th", {}, both ? "LOS+NLOS %" : "NLOS %"), el("th", {}, "dBm"));
  if (withLoss) headRow.append(el("th", {}, "dB/km"));
  const table = el("table", {}, el("thead", {}, headRow));
  const tbody = el("tbody");
  for (const { tower: t, radio: r } of rows) {
    const tr = el("tr", {}, el("td", {}, t.name || t.id), el("td", {}, r.name || r.id));
    if (withLOS) figureCells(tr, r.los, "line of sight not counted");
    if (withNLOS) figureCells(tr, r.nlos, r.nlos_skipped === "above_nlos_frequency" ? "above the NLOS frequency ceiling: line of sight only" : "not counted");
    if (withLoss) {
      // Gas plus rain specific attenuation, before the P.530 distance factor.
      const l = atmosphericLoss(r);
      tr.append(el("td", { title: l ? `gas ${l.gas_db_per_km} + rain ${l.rain_db_per_km} dB/km at ${l.rain_rate_mm_h} mm/h` : "" }, l ? (l.gas_db_per_km + l.rain_db_per_km).toFixed(2) : "–"));
    }
    tbody.append(tr);
  }
  table.append(tbody);
  if (rows.length > 0) box.append(table);
  const notes = [];
  if (blind > 0) notes.push(`${blind} radio${blind === 1 ? "" : "s"} with no coverage`);
  if (skipped > 0) notes.push(`${skipped} skipped (${[...new Set(all.filter((r) => r.skipped).map((r) => r.skipped))].join(", ")})`);
  if (notes.length > 0) box.append(el("p", { className: "muted" }, `Not listed: ${notes.join("; ")}.`));
  const losOnly = all.filter((r) => !r.skipped && r.nlos_skipped === "above_nlos_frequency").length;
  if (withNLOS && losOnly > 0) box.append(el("p", { className: "muted" }, `${losOnly} radio${losOnly === 1 ? " is" : "s are"} above the NLOS frequency ceiling (28 and 60 GHz): line of sight only.`));
  return box;
}

// rampCSS is the signal palette as a CSS gradient, weak to strong.
function rampCSS() {
  const stops = [];
  for (let i = 0; i <= 10; i++) stops.push(`rgb(${strengthColor(i / 10).join(",")})`);
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

// renderLegend draws the one key for the current mode: the signal ramp
// from the threshold to -45 dBm for patches (with the NLOS hatching), and
// for buildings either the coverage ramp or the signal ramp.
function renderLegend() {
  const box = $("legend");
  box.replaceChildren();
  const sw = (color, label, cls) => {
    const i = el("i");
    if (cls) i.className = cls;
    if (color) i.style.background = `rgb(${color.join(",")})`;
    box.append(el("span", { className: "swatch" }, i, label));
    return i;
  };
  const weak = Number($("minSignalDbm").value);
  const signalRamp = () => {
    $("ramp").style.background = rampCSS();
    const ticks = [weak, Math.round(weak + (STRONG - weak) / 3), Math.round(weak + (2 * (STRONG - weak)) / 3), STRONG];
    $("ticks").replaceChildren(...ticks.map((t) => el("span", {}, minus(t))));
  };
  $("palette-note").textContent = paletteAuto ? "Auto: Rainbow on satellite, Viridis on the map" : "";
  $("signalPalette").disabled = false;
  if (mode === "patch") {
    $("legendTitle").textContent = "Signal dBm";
    signalRamp();
    if ($("enableNLOS").checked) {
      // The hatching as the raster draws it: a mid-scale color with every
      // fourth diagonal darkened (patch.js rasterToRGBA).
      const c = signalColor((STRONG + weak) / 2, { weak });
      const d = c.map((v) => (v * 0.45) | 0);
      sw(null, "hatched: non-line-of-sight path").style.background = `repeating-linear-gradient(45deg, rgb(${d.join(",")}) 0 1px, rgb(${c.join(",")}) 1px 4px)`;
    }
    sw(null, "clear: no path, below threshold, water or trees", "nodata");
    return;
  }
  if (colorBy === "coverage") {
    $("legendTitle").textContent = "Roof coverage";
    $("legendTitle").title = `Share of the roof's cells at or above ${minus(weak)} dBm`;
    const stops = [0, 5, 25, 50, 75, 100];
    $("ramp").style.background = `linear-gradient(90deg, ${stops.map((p) => `rgb(${coverageColor(p).join(",")}) ${p}%`).join(", ")})`;
    $("ticks").replaceChildren(...["0%", "25%", "50%", "75%", "100%"].map((t) => el("span", {}, t)));
  } else {
    $("legendTitle").textContent = "Roof dBm";
    $("legendTitle").title = "The 3rd strongest cell of each roof";
    signalRamp();
    sw(coverageColor(0), "fewer than 3 cells covered");
  }
  if (colorBy === "coverage") sw(coverageColor(0), "0%: no roof cell covered");
  sw(null, "queued: waiting for the service", "pending");
  sw(null, "skipped by the service (hosts an AP, or no data)", "skipped");
}

// --- buildings ---

// styleBuilding is the Data layer's style function: an outline while a
// building waits for its reply, a fill by coverage or signal once it has
// one, dark gray when the service skipped it.
function styleBuilding(feature) {
  const entry = buildingResults.get(feature.getProperty("id"));
  if (!entry) {
    return { strokeColor: "#F5A524", strokeWeight: 1, fillOpacity: 0, clickable: true };
  }
  const { minSignalDbm, colorBy } = options();
  const [r, g, b] = buildingColor(entry.result, { by: colorBy, weak: minSignalDbm });
  return { strokeColor: "#333", strokeWeight: 0.5, fillColor: `rgb(${r},${g},${b})`, fillOpacity: 0.65, clickable: true };
}

function restyleBuildings() {
  if (map) map.data.setStyle(styleBuilding);
  renderLegend();
}

function buildingButtons(running) {
  $("evaluateBuildings").disabled = running || BUILDINGS.length === 0;
  $("runbar").classList.toggle("running", running);
  $("stopBuildings").disabled = !running;
  updateClear();
}

function mapHasBuildings() {
  let any = false;
  if (map) map.data.forEach(() => (any = true));
  return any;
}

// evaluateBuildings selects the footprints within the radius of the
// ticked towers, or inside the drawn window, draws them as outlines and
// sends them to the service in batches of neighbors, one request at a
// time, filling each building as its reply arrives.
async function evaluateBuildings() {
  const towers = TOWERS.filter((t) => enabled.has(t.id));
  const opts = options();
  show("buildingError", "");
  if (towers.length === 0) return show("buildingError", "no towers are on: switch at least one on in Towers");
  if (!(opts.aboveSurface > 0)) return show("buildingError", "set the receiver height above the rooftop: buildings are evaluated at that height");
  const byWindow = opts.buildingSelect === "window";
  if (!byWindow && !(opts.buildingRadius > 0)) return show("buildingError", "the radius must be positive");
  if (byWindow && !windowBounds) return show("buildingError", "draw a window first: press Draw window (or hold Shift) and drag on the map");
  closeReading();
  if (!checkFlags(opts, "buildingError")) return;
  const selected = byWindow ? selectInWindow(BUILDINGS, windowBounds) : selectWithin(BUILDINGS, towers, toMeters(opts.buildingRadius, UNITS));
  if (selected.length === 0) return show("buildingError", byWindow ? "no buildings in the window" : `no buildings within ${opts.buildingRadius} ${lengthUnit(UNITS)} of the switched-on towers`);
  const maxBuildings = Number(config.maxBuildings) || 0;
  if (maxBuildings > 0 && selected.length > maxBuildings) {
    return show("buildingError", `${selected.length} buildings selected: this demo evaluates at most ${maxBuildings} in one run, so draw a smaller window or reduce the radius`);
  }
  clearBuildings();
  const ctl = new AbortController();
  buildingRun = ctl;
  buildingButtons(true);
  map.data.addGeoJson({ type: "FeatureCollection", features: selected.map(toFeature) });
  const groups = batches(selected, { max: BATCH });
  let drawn = 0;
  let covered = 0;
  let skipped = 0;
  const started = performance.now();
  const total = selected.length;
  const progress = (k) => {
    setProgress(drawn / total, k < groups.length ? `batch ${k + 1} of ${groups.length}` : "");
    show("buildingStatus", `${count(drawn)} / ${count(total)} buildings`);
  };
  try {
    for (let k = 0; k < groups.length; k++) {
      progress(k);
      const req = buildBuildingRequest({ buildings: groups[k], towers, aboveSurface: opts.aboveSurface, minSignalDbm: opts.minSignalDbm, atmosphere: opts.atmosphere, enableLOS: opts.enableLOS, enableNLOS: opts.enableNLOS, rxClearance: opts.rxClearance, vegGrowth: opts.vegGrowth, vegDensity: opts.vegDensity, units: UNITS });
      const reply = await fetchBuildings(API_BASE, req, { signal: ctl.signal, trace });
      if (ctl.signal.aborted) return;
      for (const b of reply.buildings) {
        buildingResults.set(b.id, { result: b, reply });
        const f = map.data.getFeatureById(b.id);
        if (f) f.setProperty("result", true); // triggers a restyle of this feature
        drawn++;
        if (b.skipped) skipped++;
        else if (b.combined.coverage_pct > 0) covered++;
      }
    }
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    setProgress(1, `${secs} s`);
    show("buildingStatus", `${count(drawn)} buildings: ${count(covered)} covered, ${count(drawn - covered - skipped)} not, ${count(skipped)} skipped`);
    toast("note", "Click a building for its figures.", { ms: 4000 });
  } catch (e) {
    if (e.name === "AbortError") {
      show("buildingStatus", `Stopped at ${count(drawn)} / ${count(total)} buildings`);
      $("buildingBatch").textContent = "";
      return;
    }
    show("buildingError", e.message);
    show("buildingStatus", `${count(drawn)} / ${count(total)} buildings before the error`);
  } finally {
    if (buildingRun === ctl) {
      buildingRun = null;
      buildingButtons(false);
    }
  }
}

function stopBuildings() {
  if (buildingRun) buildingRun.abort();
}

// clearBuildings removes every footprint and result from the map.
function clearBuildings() {
  if (buildingRun) buildingRun.abort();
  buildingRun = null;
  map.data.forEach((f) => map.data.remove(f));
  buildingResults.clear();
  selectedBuilding = null;
  buildingButtons(false);
  buildingPreview();
}

// openBuildingPopup shows a building's figures in the reading card and
// outlines it on the map.
function openBuildingPopup(feature) {
  const id = feature.getProperty("id");
  const building = BUILDINGS.find((b) => b.id === id);
  if (!building) return;
  if (selectedBuilding) map.data.revertStyle(selectedBuilding);
  selectedBuilding = feature;
  map.data.overrideStyle(feature, { strokeColor: "#FFFFFF", strokeWeight: 3, zIndex: 10 });
  showBuildingReading(building, buildingResults.get(id));
}

// showBuildingReading fills the reading card with a building: the share
// of its roof cells at or above the threshold and the 3rd strongest cell
// as headline figures, the meter, the best radio, and the full figures
// under Details. A building the service skipped, or not evaluated yet,
// shows its details only.
function showBuildingReading(b, entry) {
  const content = buildingContent(b, entry);
  content.className = "result";
  const title = `Building · ${b.name || b.id}`;
  if (!entry || entry.result.skipped) {
    showDetails(title, content);
    return;
  }
  const { result: r, reply } = entry;
  const c = r.combined || {};
  const w = reply.min_signal_dbm;
  lastReading = null;
  $("r-title").textContent = title;
  $("r-cov").innerHTML = `${c.coverage_pct}<small>%</small>`;
  $("r-cov-by").textContent = `of roof cells ≥ ${minus(w)} dBm`;
  $("r-sig").innerHTML = c.signal_dbm != null ? `${minus(c.signal_dbm)}<small> dBm</small>` : "–";
  $("r-sig-by").textContent = `${rankLabel(reply.signal_rank)} strongest cell`;
  $("r-bar").style.background = rampCSS();
  $("r-weak").textContent = minus(w);
  const f = c.signal_dbm != null ? Math.min(1, Math.max(0, (c.signal_dbm - w) / (STRONG - w))) : 0;
  $("r-tick").style.left = `${f * 100}%`;
  $("r-tick").hidden = c.signal_dbm == null;
  const paths = $("r-paths");
  paths.replaceChildren();
  if (r.best) paths.append(el("span", {}, "Best: ", el("b", {}, `${r.best.tower_name || r.best.tower} · ${shortRadio(r.best.radio_name || r.best.radio)}`), " ", el("span", { className: "mono" }, `${r.best.coverage_pct}% · ${minus(r.best.signal_dbm ?? "–")}`)));
  else paths.append(el("span", { className: "tag none" }, "NO COVERAGE"));
  const veg = r.cells_vegetation ? `, ${count(r.cells_vegetation)} under trees` : "";
  $("r-meta").textContent = `${count(r.cells)} cells${veg} · ${b.centroid.lat.toFixed(5)} ${minus(b.centroid.lon.toFixed(5))}`;
  $("r-summary").hidden = false;
  $("result").replaceChildren(content);
  $("r-details").open = false;
  $("reading").hidden = false;
}

function buildingTitle(b) {
  const parts = [b.name || b.id];
  if (b.name) parts.push(`(${b.id})`);
  const kind = b.building && b.building !== "yes" ? b.building : "";
  const levels = b.levels ? `${b.levels} levels` : "";
  const extra = [kind, levels].filter(Boolean).join(", ");
  return extra ? `${parts.join(" ")} · ${extra}` : parts.join(" ");
}

// buildingContent builds a building's result: counts, the combined
// figures, the best and strongest radio, and a table of radios (one per
// tower with bestOnly, else every radio with coverage).
function buildingContent(b, entry, { bestOnly = false } = {}) {
  const box = el("div");
  box.append(el("p", {}, el("b", {}, buildingTitle(b)), ` · ${b.centroid.lat.toFixed(5)}, ${b.centroid.lon.toFixed(5)}`));
  if (!entry) {
    box.append(el("p", { className: "muted" }, "Not evaluated yet."));
    return box;
  }
  const { result: r, reply } = entry;
  const veg = r.cells_vegetation ? `, ${r.cells_vegetation} under vegetation` : "";
  const nodata = r.cells - r.cells_with_data ? `, ${r.cells - r.cells_with_data} without data` : "";
  box.append(el("p", {}, `${r.cells} cells${veg}${nodata}`));
  if (r.skipped) {
    const why = r.skipped === "ap_building" ? "hosts an access point, excluded from the search" : r.skipped;
    box.append(el("p", { className: "warn" }, `Skipped: ${why}`));
    return box;
  }
  const c = r.combined;
  box.append(el("p", {}, "Any radio: ", el("b", {}, `${c.coverage_pct}%`), ` of the cells at or above ${reply.min_signal_dbm} dBm; ${rankLabel(reply.signal_rank)} strongest cell `, el("b", {}, c.signal_dbm == null ? "–" : `${c.signal_dbm} dBm`)));
  box.append(el("p", { className: "muted" }, pathsText(reply)));
  if (r.best) {
    box.append(el("p", {}, "Best coverage: ", el("b", {}, radioLabel(r.best)), ` at ${r.best.coverage_pct}% (${dbm(r.best.signal_dbm)})`));
  } else {
    box.append(el("p", {}, reply.enable_nlos ? "No radio reaches this building." : "No radio has line of sight to this building."));
  }
  if (r.strongest && (r.strongest.radio !== r.best?.radio || r.strongest.tower !== r.best?.tower)) {
    box.append(el("p", {}, "Strongest: ", el("b", {}, radioLabel(r.strongest)), ` at ${r.strongest.signal_dbm} dBm (${r.strongest.coverage_pct}%)`));
  }
  const rows = bestOnly
    ? bestRadiosPerTower(r, reply)
    : (r.radios || []).filter((x) => !x.skipped && x.coverage_pct > 0).map((x) => {
        const tower = reply.towers.find((t) => t.id === x.tower);
        const radio = tower?.radios.find((y) => y.id === x.radio);
        return { tower, radio: { ...x, name: radio?.name || x.radio } };
      });
  if (rows.length > 0) {
    const table = el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Tower"), el("th", {}, bestOnly ? "Best radio" : "Radio"), el("th", {}, "Cover %"), el("th", {}, "dBm"))));
    const tbody = el("tbody");
    for (const { tower, radio } of rows) {
      tbody.append(el("tr", {}, el("td", {}, tower?.name || tower?.id || radio.tower), el("td", {}, radio.name), el("td", {}, String(radio.coverage_pct)), el("td", {}, radio.signal_dbm == null ? "–" : String(radio.signal_dbm))));
    }
    table.append(tbody);
    box.append(table);
  }
  const all = r.radios || [];
  const skipped = all.filter((x) => x.skipped).length;
  const blind = all.filter((x) => !x.skipped && !(x.coverage_pct > 0)).length;
  const notes = [];
  if (blind > 0) notes.push(`${blind} radio${blind === 1 ? "" : "s"} with no coverage`);
  if (skipped > 0) notes.push(`${skipped} skipped (${[...new Set(all.filter((x) => x.skipped).map((x) => x.skipped))].join(", ")})`);
  if (notes.length > 0) box.append(el("p", { className: "muted" }, `Not listed: ${notes.join("; ")}.`));
  return box;
}

function rankLabel(k) {
  if (k === 1) return "the";
  const suffix = k % 10 === 1 && k !== 11 ? "st" : k % 10 === 2 && k !== 12 ? "nd" : k % 10 === 3 && k !== 13 ? "rd" : "th";
  return `${k}${suffix}`;
}

// --- debug pane ---

// trace is fetchJSON's callback: it keeps the latest exchange (the same
// record is reported again when the reply arrives) and redraws the pane.
function trace(exchange) {
  lastExchange = exchange;
  remember(exchanges, exchange);
  renderDebug();
}

function setDebug(open) {
  debugOpen = open;
  $("debug").hidden = !open;
  $("debugToggle").setAttribute("aria-pressed", String(open));
  renderDebug();
}

// renderDebug fills the pane: the list of recent exchanges, the chosen
// one's status, time, sizes and request id, and its request or reply,
// pretty printed and colored, with long strings (the base64 raster)
// shortened unless the switch is off. Nothing is formatted while the pane
// is closed.
function renderDebug() {
  if (!debugOpen) return;
  const x = shownExchange || lastExchange;
  const sel = $("debugHistory");
  sel.replaceChildren(...(exchanges.length ? exchanges.map((e, i) => el("option", { value: String(i), selected: e.x === x }, historyLabel(e.x, e.at))) : [el("option", {}, "No request sent yet.")]));
  sel.disabled = !exchanges.length;
  $("debugSummary").textContent = exchangeSummary(x);
  const state = exchangeState(x);
  const tag = $("debugState");
  tag.hidden = !x;
  tag.className = `tag ${state === "ok" ? "los" : state === "waiting" ? "nlos" : "fault"}`;
  tag.textContent = state === "waiting" ? "WAITING" : x?.error ? "FAILED" : `HTTP ${x?.status}`;
  $("debugTime").textContent = x && state !== "waiting" && !x.error ? formatMs(x.ms) : "";
  $("debugSize").textContent = x ? `${formatBytes(x.requestBytes)} sent${x.bytes != null ? ` · ${formatBytes(x.bytes)} received` : ""}` : "";
  $("debugIdRow").hidden = !x?.requestId;
  $("debugId").textContent = x?.requestId || "";
  $("debugError").hidden = !x?.error;
  $("debugError").textContent = x?.error ? `No reply: ${x.error}` : "";
  for (const [side, tab, pre] of [["request", "tabRequest", "debugRequest"], ["reply", "tabReply", "debugReply"]]) {
    $(tab).setAttribute("aria-selected", String(side === debugSide));
    $(pre).hidden = side !== debugSide;
  }
  const maxString = $("debugShorten").checked ? 96 : 0;
  let text = "";
  if (debugSide === "request") text = !x ? "" : x.request == null ? `(${x.method}: no body)` : prettyJSON(x.request, { maxString });
  else if (x?.reply != null) text = prettyJSON(x.reply, { maxString });
  else if (x?.error) text = `(no reply: ${x.error})`;
  else if (x && x.status != null) text = `(HTTP ${x.status}, body not JSON)`;
  else if (x) text = "(waiting…)";
  $(debugSide === "request" ? "debugRequest" : "debugReply").innerHTML = highlightJSON(text);
  $("copyJSON").disabled = !x || (debugSide === "request" ? x.request == null : x.reply == null);
  $("saveExchange").disabled = !x;
}

// copyJSON puts the full (unshortened) JSON of one side of the exchange
// on the clipboard.
async function copyJSON(side, button) {
  const x = shownExchange || lastExchange;
  const value = side === "request" ? x?.request : x?.reply;
  if (value === undefined || value === null) return;
  try {
    await navigator.clipboard.writeText(prettyJSON(value));
    const label = button.textContent;
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = label), 1200);
  } catch (e) {
    button.textContent = "Copy failed";
  }
}

// saveFile hands the browser a file to download.
function saveFile(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// saveExchange writes the last request and reply to a file, with the
// service's request id, to attach to a support report (service 0.12.0).
function saveExchange(button) {
  const x = shownExchange || lastExchange;
  if (!x) return;
  const now = new Date();
  saveFile(savedExchangeName(x, now), new Blob([JSON.stringify(savedExchange(x, { page: SAMPLE_VERSION, now }), null, 2)], { type: "application/json" }));
  flash(button, "Saved");
}

// downloadDiagnostics fetches the service's diagnostics report, a zip of
// its health, configuration, counters and recent log lines, and saves it
// (service 0.12.0, GET /api/v1/diagnostics). The service names the file.
async function downloadDiagnostics(button) {
  const label = button.textContent;
  button.textContent = "Fetching…";
  button.disabled = true;
  try {
    const res = await fetch(`${API_BASE}/api/v1/diagnostics`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const name = /filename="?([^";]+)"?/.exec(res.headers.get("Content-Disposition") || "")?.[1] || "rfreveal-diagnostics.zip";
    saveFile(name, await res.blob());
    button.textContent = "Saved";
  } catch (e) {
    button.textContent = "Failed";
    show("error", `diagnostics: ${e.message} (is the service running, and started with -cors-origin for this page?)`);
  } finally {
    button.disabled = false;
    setTimeout(() => (button.textContent = label), 1500);
  }
}

function flash(button, text) {
  const label = button.textContent;
  button.textContent = text;
  setTimeout(() => (button.textContent = label), 1200);
}

// --- keyboard ---

// onKey: Esc closes the tower list or cancels the running request; P, L
// and B pick a tool (not while typing in a field).
function onKey(e) {
  if (e.key === "Escape") {
    if (!$("tp-pop").hidden) {
      openPicker(false);
      $("tp-trig").focus();
      return;
    }
    if (inFlight) inFlight.abort();
    if (pointInFlight) pointInFlight.abort();
    return;
  }
  if (e.target.closest("input, select, textarea, dialog") || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = { p: "patch", l: "link", b: "buildings" }[e.key.toLowerCase()];
  if (k) setTool(k);
}

// --- number fields ---

// addSteppers gives every number field the page's own stepper, spaced
// from the digits; holding a button repeats.
const CHEV_UP = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';
const CHEV_DN = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function addSteppers() {
  for (const box of document.querySelectorAll(".num-in")) {
    const input = box.querySelector("input");
    const name = box.parentElement.querySelector("label")?.firstChild?.textContent.trim().toLowerCase() || "value";
    const st = el("span", { className: "stepper" });
    for (const [dir, icon] of [[1, CHEV_UP], [-1, CHEV_DN]]) {
      const b = el("button", { type: "button", tabIndex: -1 }); // the field itself takes the arrow keys
      b.setAttribute("aria-label", `${dir > 0 ? "Increase" : "Decrease"} ${name}`);
      b.innerHTML = icon;
      let hold = 0;
      const step = () => {
        if (dir > 0) input.stepUp();
        else input.stepDown();
        input.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const stop = () => {
        clearTimeout(hold);
        clearInterval(hold);
      };
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        step();
        hold = setTimeout(() => (hold = setInterval(step, 70)), 400);
      });
      b.addEventListener("pointerup", stop);
      b.addEventListener("pointerleave", stop);
      st.append(b);
    }
    box.append(st);
  }
}

// --- start ---

async function start() {
  addSteppers();
  wirePicker();
  for (const b of document.querySelectorAll(".tool")) b.addEventListener("click", () => setTool(b.dataset.tool));
  for (const b of document.querySelectorAll("[data-basemap]")) b.addEventListener("click", () => setBasemap(b.dataset.basemap));
  for (const b of document.querySelectorAll("[data-select]")) {
    b.addEventListener("click", () => {
      selectBy = b.dataset.select;
      applySelection();
    });
  }
  $("r-close").addEventListener("click", closeReading);
  // The reading card stops above the key, whatever the key's height.
  new ResizeObserver(([e]) => document.documentElement.style.setProperty("--key-h", `${Math.round(e.target.getBoundingClientRect().height)}px`)).observe($("key"));
  $("toast").addEventListener("click", () => toast("error", ""));
  document.addEventListener("keydown", onKey);
  applyMode();
  $("debugToggle").addEventListener("click", () => setDebug(!debugOpen));
  $("debugShorten").addEventListener("change", renderDebug);
  $("debugClose").addEventListener("click", () => setDebug(false));
  $("copyJSON").addEventListener("click", (ev) => copyJSON(debugSide, ev.currentTarget));
  $("copyId").addEventListener("click", async (ev) => {
    try {
      await navigator.clipboard.writeText($("debugId").textContent);
      flash(ev.currentTarget, "Copied");
    } catch {
      flash(ev.currentTarget, "Copy failed");
    }
  });
  // Choosing an older exchange holds it; choosing the newest follows again.
  $("debugHistory").addEventListener("change", (ev) => {
    const i = Number(ev.target.value);
    shownExchange = i > 0 ? exchanges[i]?.x || null : null;
    renderDebug();
  });
  for (const [side, tab] of [["request", "tabRequest"], ["reply", "tabReply"]]) {
    $(tab).addEventListener("click", () => {
      debugSide = side;
      renderDebug();
    });
  }
  for (const b of document.querySelectorAll("[data-atm]")) b.addEventListener("click", () => setAtmosphere(b.dataset.atm));
  for (const b of document.querySelectorAll("[data-veg]")) b.addEventListener("click", () => setVegDensity(b.dataset.veg));
  $("resetSettings").addEventListener("click", resetSettings);
  $("saveExchange").addEventListener("click", (ev) => saveExchange(ev.currentTarget));
  $("diagnostics").addEventListener("click", (ev) => downloadDiagnostics(ev.currentTarget));
  if (config.showDiagnostics === false) $("diagnostics").hidden = true;
  $("minSignalDbm").addEventListener("change", () => {
    renderLegend();
    restyleBuildings();
  });
  for (const b of document.querySelectorAll("[data-colorby]")) {
    b.addEventListener("click", () => {
      colorBy = b.dataset.colorby;
      for (const x of document.querySelectorAll("[data-colorby]")) x.setAttribute("aria-checked", String(x === b));
      restyleBuildings();
    });
  }
  $("buildingRadius").addEventListener("change", buildingPreview);
  $("buildingRadius").addEventListener("input", buildingPreview);
  const pal = $("signalPalette");
  pal.replaceChildren(...Object.entries(PALETTES).map(([v, label]) => el("option", { value: v }, label)));
  pal.addEventListener("change", () => setPalette(pal.value, { auto: false }));
  if (paletteAuto) setSignalPalette("rainbow"); // the satellite imagery is the first basemap
  pal.value = signalPalette();
  for (const id of ["enableLOS", "enableNLOS"]) {
    $(id).addEventListener("change", () => {
      renderLegend();
      show("error", "");
      checkFlags(options(), "error");
    });
  }
  $("clear").addEventListener("click", clearMap);
  wireProfile();
  $("evaluateBuildings").addEventListener("click", evaluateBuildings);
  $("drawWindow").addEventListener("click", () => armWindow(!windowArmed));
  $("aboutOpen").addEventListener("click", openAbout);
  for (const b of document.querySelectorAll("[data-about]")) b.addEventListener("click", openAbout);
  $("setupToggle").addEventListener("click", () => setSetupOpen(!document.body.classList.contains("setup-open")));
  $("setupClose").addEventListener("click", () => setSetupOpen(false));
  // The debug pane covers a phone's screen: opening it closes the sheet.
  $("debugToggle").addEventListener("click", () => isPhone() && setSetupOpen(false));
  applyPhone();
  PHONE.addEventListener("change", applyPhone);
  new ResizeObserver(([e]) => document.documentElement.style.setProperty("--dock-h", `${Math.round(e.target.getBoundingClientRect().height)}px`)).observe($("dock"));
  $("aboutClose").addEventListener("click", () => $("about").close());
  $("removeWindow").addEventListener("click", removeWindow);
  $("stopBuildings").addEventListener("click", stopBuildings);
  applyUnits();
  const loaded = await loadTowers(config.towersUrl || "towers.json");
  TOWERS = convertTowers(loaded.towers, loaded.units, UNITS);
  MAP_CENTER = loaded.center;
  for (const t of TOWERS) enabled.add(t.id);
  renderTowerSummary();
  $("tp-foot").textContent = `${TOWERS.length} tower${TOWERS.length === 1 ? "" : "s"} from ${config.towersUrl || "towers.json"} · Esc closes`;
  await initMap();
  // The footprints are optional: without the file the buildings mode is
  // simply disabled, with the reason shown.
  try {
    BUILDINGS = await loadBuildings(config.buildingsUrl || "buildings.json");
    $("runbar").title = `${count(BUILDINGS.length)} footprints from ${config.buildingsUrl || "buildings.json"}`;
    windowInfo();
  } catch (e) {
    // Not an error for the other tools: the run bar says it.
    buildingsMissing = `No footprints: ${e.message}. Make them with tools/fetch-buildings.py (see README).`;
  }
  buildingButtons(false);
  buildingPreview();
}

start().catch((e) => show("error", `the page failed to start: ${e.message}`));
