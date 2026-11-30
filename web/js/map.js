// Full-city map: every data source as a toggleable layer.
import { soql } from "./datasf.js?v=839b0f85";
import { BART, buildReport } from "./report.js?v=839b0f85";
import { JOHN, pctLabel, scoreColor } from "./johns.js?v=839b0f85";
import { compareTo, onTunerChange, johnBuilding } from "./listings.js?v=839b0f85";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null || isNaN(n) ? "—" : "$" + Math.round(n).toLocaleString());
const title = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b0(\d)(st|nd|rd|th)\b/gi, "$1$2");
const round25 = (n) => Math.round(n / 25) * 25;
const yearAgo = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10); };
export const GRADE_COLORS = { A: "#2f7d4f", B: "#6a9a3a", C: "#c99a1b", D: "#d06a25", F: "#b3261e" };

let map, BENCH, getListings, layers = {}, hoodsGeo = null, rentBeds = "1BR", zoomLayers = {};

const LAYERS = [
  { key: "listings", label: "Listings: % vs John's House", on: true },
  { key: "rents", label: "What new tenants pay (shading)", on: false },
  { key: "transit", label: "BART + Muni stops (zoom in for Muni)", on: false },
  { key: "affordable", label: "Affordable housing buildings", on: false },
  { key: "evictions", label: "Eviction notices, past year", on: false },
  { key: "complaints", label: "Building complaints, past year (zoom in)", on: false },
  { key: "flood", label: "FEMA flood zones (zoom in)", on: false },
];

export function initMap(bench, listingsGetter) {
  BENCH = bench; getListings = listingsGetter;
  onTunerChange(() => { if (map && layers.listings && map.hasLayer(layers.listings)) refresh("listings"); });
}

export async function showMap() {
  const Lf = window.L;
  if (!Lf) { document.getElementById("city-map").textContent = "Map library failed to load."; return; }
  if (map) { setTimeout(() => map.invalidateSize(), 50); refresh("listings"); return; }
  map = Lf.map("city-map", { preferCanvas: true, zoomControl: true }).setView([37.7599, -122.4348], 13);
  Lf.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, className: "soft-tiles",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  window.__jhMap = map; // handy for debugging in the console

  // layer panel
  const panel = document.getElementById("map-layers");
  panel.innerHTML = LAYERS.map((l) => `<label class="cb"><input type="checkbox" data-layer="${l.key}" ${l.on ? "checked" : ""}/> ${esc(l.label)}</label>`).join("") +
    `<label class="rent-beds">Rent map size <select id="rent-beds">${["Studio", "1BR", "2BR", "3BR"].map((b) => `<option ${b === rentBeds ? "selected" : ""}>${b}</option>`).join("")}</select></label>
     <button id="locate" class="btn small ghost" type="button">📍 Near me</button>
     <p class="muted small">Tap anywhere on the map to grade the nearest building.</p>`;
  panel.querySelectorAll("[data-layer]").forEach((cb) => cb.addEventListener("change", () => toggle(cb.dataset.layer, cb.checked)));
  document.getElementById("rent-beds").addEventListener("change", (e) => { rentBeds = e.target.value; refresh("rents"); });
  document.getElementById("locate").addEventListener("click", () => map.locate({ setView: true, maxZoom: 16 }));
  map.on("locationfound", (e) => Lf.circleMarker(e.latlng, { radius: 7, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 }).addTo(map).bindPopup("You are here").openPopup());
  map.on("locationerror", () => alert("Couldn't get your location."));
  // A double-tap zooms; only a single tap grades a building.
  let clickTimer = null;
  map.on("click", (e) => { clearTimeout(clickTimer); clickTimer = setTimeout(() => onMapClick(e), 300); });
  map.on("dblclick zoomstart", () => clearTimeout(clickTimer));
  map.on("moveend", () => { for (const k of Object.keys(zoomLayers)) if (layers[k] && map.hasLayer(layers[k])) refresh(k); });

  addLegend();
  for (const l of LAYERS) if (l.on) toggle(l.key, true);
}

function toggle(key, on) {
  if (on) refresh(key);
  else if (layers[key]) { map.removeLayer(layers[key]); }
}

async function refresh(key) {
  const Lf = window.L;
  const old = layers[key];
  let layer;
  try {
    layer = await BUILDERS[key](Lf);
  } catch (e) { console.error(key, e); return; }
  const cb = document.querySelector(`[data-layer="${key}"]`);
  if (cb && !cb.checked) return;
  if (old) map.removeLayer(old);
  layers[key] = layer.addTo(map);
  if (key === "rents") layer.bringToBack();
}

// ---------- layer builders ----------
const BUILDERS = {
  listings(Lf) {
    const g = Lf.layerGroup();
    // John's House: the baseline
    const jIcon = Lf.icon({ iconUrl: "img/logo.svg", iconSize: [38, 38], iconAnchor: [19, 19], className: "john-marker" });
    Lf.marker([JOHN.lat, JOHN.lon], { icon: jIcon, zIndexOffset: 1000 })
      .bindTooltip("John's House (baseline)", { direction: "top", permanent: false })
      .bindPopup(`<div class="pop"><img class="pop-img" src="img/johns-house.svg?v=3" alt=""/><b>John's House</b>: the baseline<br>$4,500 · 3BR/1BA · 1,400 sq ft<br>Parking included · dogs OK<br><span class="muted">${esc(JOHN.where)}${johnBuilding() ? ` · building ${johnBuilding().grade}` : ""}</span></div>`)
      .addTo(g);
    const all = getListings(), many = all.length > 250 && map.getZoom() < 16;
    zoomLayers.listings = all.length > 250; // switch dots <-> % labels as you zoom
    for (const l of all) {
      const b = l.building; if (!b?.lat) continue;
      const c = compareTo(l);
      const mk = many
        ? Lf.circleMarker([b.lat, b.lon], { radius: 6, color: "#fff", weight: 1.5, fillColor: scoreColor(c), fillOpacity: 0.95 })
        : Lf.marker([b.lat, b.lon], { icon: Lf.divIcon({ className: "pct-marker", html: `<span style="background:${scoreColor(c)}">${c ? pctLabel(c) : "?"}</span>`, iconSize: null }), zIndexOffset: c ? c.pct * 10 : 0 });
      mk
        .bindTooltip(`${money(l.rent)} · ${esc(l.beds_label || "")}${c ? ` · ${esc(c.verdict)}` : ""}`, { direction: "top" })
        .bindPopup(`<div class="pop">${l.image ? `<img class="pop-img" src="${esc(l.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()"/>` : ""}${c ? `<div class="pop-score" style="color:${scoreColor(c)}">${c.dealbreaker ? esc(c.verdict) : `${pctLabel(c)} vs John's House: ${esc(c.verdict)}`}</div>` : ""}<span class="grade ${b.grade} xs">${b.grade}</span> <b>${money(l.rent)}</b> · ${esc(l.beds_label || "")}${l.affordable ? " · affordable lottery" : ""}${l.pet_flags?.large_dogs ? " · 🐕 large dogs OK" : l.pet_flags?.dogs ? " · 🐕 dogs OK" : l.pet_flags?.cats ? " · 🐈 cats OK" : ""}<br>${esc(l.title || "")}<br><span class="muted">${esc(title(b.address))} · ${esc(b.nhood || "")}</span>${l.vs_market != null && !l.affordable ? `<br>${l.vs_market <= 0 ? `${-l.vs_market}% below` : `${l.vs_market}% above`} what new tenants pay nearby` : ""}<br><a href="#/r/${encodeURIComponent(title(b.address))}">Building report</a>${l.url ? ` · <a href="${esc(l.url)}" target="_blank" rel="noopener nofollow">Listing ↗</a>` : ""}</div>`)
        .addTo(g);
    }
    return g;
  },

  async rents(Lf) {
    if (!hoodsGeo) hoodsGeo = await (await fetch("data/neighborhoods.geojson")).json();
    const vals = Object.values(BENCH.neighborhoods).map((n) => n[rentBeds]?.median).filter(Boolean);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const color = (v) => { if (!v) return "#e5e5e5"; const t = (v - lo) / (hi - lo || 1); return `hsl(${140 - t * 140}, 55%, ${72 - t * 22}%)`; };
    document.getElementById("rent-legend").innerHTML = `<b>${rentBeds}: new-tenant median</b><div class="ramp"></div><div class="row-between small"><span>${money(round25(lo))}</span><span>${money(round25(hi))}</span></div><div class="small muted">Grey: not enough data</div>`;
    return Lf.geoJSON(hoodsGeo, {
      style: (f) => ({ color: "#fff", weight: 1, fillColor: color(BENCH.neighborhoods[f.properties.name]?.[rentBeds]?.median), fillOpacity: 0.45 }),
      onEachFeature: (f, lyr) => {
        const c = BENCH.neighborhoods[f.properties.name]?.[rentBeds];
        lyr.bindTooltip(`<b>${esc(f.properties.name)}</b><br>${c ? `${rentBeds}: ${money(round25(c.median))} median (${money(round25(c.p25))}–${money(round25(c.p75))})` : "Not enough data"}`, { sticky: true });
      },
    });
  },

  async transit(Lf) {
    const g = Lf.layerGroup();
    for (const [name, la, lo] of BART)
      Lf.circleMarker([la, lo], { radius: 8, color: "#fff", weight: 2, fillColor: "#0a5eb0", fillOpacity: 1 }).bindTooltip(`BART: ${esc(name)}`).addTo(g);
    zoomLayers.transit = true;
    if (map.getZoom() >= 15) {
      const b = map.getBounds();
      const rows = await soql("muniStops", `SELECT stopname, latitude, longitude WHERE within_box(shape, ${b.getNorth()}, ${b.getWest()}, ${b.getSouth()}, ${b.getEast()}) LIMIT 2000`);
      for (const s of rows) Lf.circleMarker([+s.latitude, +s.longitude], { radius: 4, color: "#1d1b18", weight: 1, fillColor: "#e8b04a", fillOpacity: 0.9 }).bindTooltip(esc(s.stopname)).addTo(g);
    }
    return g;
  },

  async affordable(Lf) {
    const rows = await soql("affordable", `SELECT development_name, marketing_address, total_project_units, housing_program_program_name, latitude, longitude WHERE tenure != 'Ownership' AND latitude IS NOT NULL LIMIT 2000`);
    const g = Lf.layerGroup();
    for (const x of rows)
      Lf.circleMarker([+x.latitude, +x.longitude], { radius: 5, color: "#2f7d4f", weight: 2, fillColor: "#bfe3cb", fillOpacity: 0.9 })
        .bindPopup(`<b>${esc(x.development_name)}</b><br>${esc(x.marketing_address || "")}<br>${esc(x.total_project_units || "?")} units · ${esc(x.housing_program_program_name || "")}<br><a href="https://housing.sfgov.org/" target="_blank" rel="noopener">Apply via DAHLIA ↗</a>`).addTo(g);
    return g;
  },

  async evictions(Lf) {
    const rows = await soql("evictions", `SELECT address, file_date, owner_move_in, ellis_act_withdrawal, non_payment, nuisance, breach, shape WHERE file_date >= '${yearAgo()}' AND shape IS NOT NULL LIMIT 5000`);
    const g = Lf.layerGroup();
    for (const e of rows) {
      const [lo, la] = e.shape.coordinates;
      const noFault = e.owner_move_in || e.ellis_act_withdrawal;
      Lf.circleMarker([la, lo], { radius: 4, stroke: false, fillColor: noFault ? "#7c3aed" : "#b3261e", fillOpacity: 0.55 })
        .bindTooltip(`${esc(title(e.address))} · ${e.file_date.slice(0, 10)}${noFault ? " · no-fault" : ""}`).addTo(g);
    }
    return g;
  },

  async complaints(Lf) {
    zoomLayers.complaints = true;
    const g = Lf.layerGroup();
    if (map.getZoom() < 15) return g;
    const b = map.getBounds();
    const rows = await soql("dbiComplaints", `SELECT street_number, street_name, street_suffix, point, count(*) AS c WHERE within_box(point, ${b.getNorth()}, ${b.getWest()}, ${b.getSouth()}, ${b.getEast()}) AND date_filed >= '${yearAgo()}' AND complaint_description not like '%renew boiler permit%' GROUP BY street_number, street_name, street_suffix, point LIMIT 3000`);
    for (const r of rows) {
      if (!r.point?.coordinates) continue;
      const [lo, la] = r.point.coordinates, c = +r.c;
      Lf.circleMarker([la, lo], { radius: Math.min(16, 4 + c * 1.5), color: "#b3261e", weight: 1, fillColor: "#ef8a7f", fillOpacity: 0.5 })
        .bindTooltip(`${esc(r.street_number)} ${esc(r.street_name)} ${esc(r.street_suffix || "")}: ${c} complaint${c > 1 ? "s" : ""}`)
        .on("click", () => (location.hash = "#/r/" + encodeURIComponent(`${r.street_number} ${r.street_name} ${r.street_suffix || ""}`.trim())))
        .addTo(g);
    }
    return g;
  },

  flood(Lf) {
    // FEMA NFHL rendered by FEMA's own map server, re-requested for the current view.
    const FloodLayer = Lf.Layer.extend({
      onAdd(m) { this._m = m; this._img = null; m.on("moveend", this._update, this); this._update(); },
      onRemove(m) { m.off("moveend", this._update, this); if (this._img) m.removeLayer(this._img); },
      _update() {
        const m = this._m, b = m.getBounds(), s = m.getSize();
        if (m.getZoom() < 15) { if (this._img) { m.removeLayer(this._img); this._img = null; } return; } // FEMA only renders up close
        const url = `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/export?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}&bboxSR=4326&imageSR=3857&size=${s.x},${s.y}&format=png32&transparent=true&layers=show:28&f=image`;
        const img = Lf.imageOverlay(url, b, { opacity: 0.6 }).addTo(m);
        img.once("load", () => { if (this._img) m.removeLayer(this._img); this._img = img; });
      },
    });
    return new FloodLayer();
  },
};

function addLegend() {
  const Lf = window.L;
  const legend = Lf.control({ position: "bottomleft" });
  legend.onAdd = () => {
    const d = Lf.DomUtil.create("div", "map-legend");
    d.innerHTML = `<div><b>Listings vs John's House</b></div><div class="ramp vs"></div><div class="row-between small"><span>worse</span><span>0%</span><span>better</span></div><div class="small muted">🏠 = John's House (baseline)</div><div id="rent-legend"></div>`;
    Lf.DomEvent.disableClickPropagation(d);
    return d;
  };
  legend.addTo(map);
}

async function onMapClick(e) {
  const Lf = window.L;
  const { lat, lng } = e.latlng;
  const pop = Lf.popup().setLatLng(e.latlng).setContent(`<span class="muted">Finding the nearest building…</span>`).openOn(map);
  try {
    const rows = await soql("addresses", `SELECT address, address_number, street_name, street_type, block, lot, parcel_number, eas_baseid, nhood, zip_code, latitude, longitude WHERE within_circle(point, ${lat}, ${lng}, 80) AND unit_number IS NULL AND parcel_number IS NOT NULL LIMIT 60`);
    if (!rows.length) { pop.setContent("No addressed building here. Try tapping closer to a street."); return; }
    rows.sort((a, b) => (a.latitude - lat) ** 2 + (a.longitude - lng) ** 2 - ((b.latitude - lat) ** 2 + (b.longitude - lng) ** 2));
    const a = { ...rows[0], lat: +rows[0].latitude, lon: +rows[0].longitude };
    pop.setLatLng([a.lat, a.lon]).setContent(`<b>${esc(title(a.address))}</b><br><span class="muted">Grading from city records…</span>`);
    const r = await buildReport(a);
    const yr = parseInt(r.assessor.year_property_built, 10);
    pop.setContent(`<div class="pop"><span class="grade ${r.grade} xs">${r.grade}</span> <b>${esc(title(a.address))}</b><br><span class="muted">${esc(a.nhood || "")}${yr ? ` · built ${yr}` : ""} · ${r.units} unit${r.units === 1 ? "" : "s"}</span><br>${r.complaints3.length} complaints in 3 yrs · ${r.evict3.length} evictions on block${yr && yr < 1979 && r.units >= 2 ? "<br>Likely rent-controlled" : ""}<br><a href="#/r/${encodeURIComponent(title(a.address))}">Full building report →</a></div>`);
  } catch (err) { pop.setContent(`<span class="error">${esc(err.message)}</span>`); }
}
