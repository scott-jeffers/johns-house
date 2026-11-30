// Listings tab: graded listings from the nightly pipeline + listings the user
// adds themselves (Craigslist bookmarklet or paste-any-listing).
import { findAddress, soql, lit } from "./datasf.js?v=e42bc8ea";
import { buildReport } from "./report.js?v=e42bc8ea";
import { hoodFrom, scanBookmarklet, splitPasted } from "./clscan.js?v=e42bc8ea";
import { JOHN, compare, pctLabel, scoreColor, loadSettings, saveSettings, loadParks, renderTuner } from "./johns.js?v=e42bc8ea";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null || isNaN(n) ? "—" : "$" + Math.round(n).toLocaleString());
const title = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b0(\d)(st|nd|rd|th)\b/gi, "$1$2");
const GRADE_RANK = { A: 4, B: 3, C: 2, D: 1, F: 0 };
const bedsKey = (b) => (b == null ? null : b === 0 ? "Studio" : b >= 4 ? "4BR+" : `${Math.round(b)}BR`);

const mine = {
  get() { try { return JSON.parse(localStorage.getItem("jh-mine") || "[]"); } catch { return []; } },
  set(v) { try { localStorage.setItem("jh-mine", JSON.stringify(v)); } catch {} },
};
const saved = {
  get() { try { return new Set(JSON.parse(localStorage.getItem("jh-saved-listings") || "[]")); } catch { return new Set(); } },
  toggle(id) { const s = this.get(); s.has(id) ? s.delete(id) : s.add(id); try { localStorage.setItem("jh-saved-listings", JSON.stringify([...s])); } catch {} return s.has(id); },
};

let DATA = null, BENCH = null, map = null, layer = null, shown = 60;
export const SETTINGS = loadSettings();
export const compareTo = (l) => compare(l, SETTINGS);
const tunerListeners = [];
const onSettingsChange = () => tunerListeners.forEach((f) => f());
export function onTunerChange(fn) { tunerListeners.push(fn); }

export async function initListings(bench) {
  BENCH = bench;
  try { DATA = await (await fetch("data/listings.json", { cache: "no-cache" })).json(); } catch { DATA = { listings: [], updated: "—" }; }
  await loadParks();
  const hoods = [...new Set(DATA.listings.map((l) => l.building?.nhood).filter(Boolean))].sort();
  const allHoods = Object.keys(BENCH.neighborhoods).filter((h) => h !== "All San Francisco").sort();
  renderTuner($("#tuner"), SETTINGS, allHoods, () => { renderListings(); renderJohnCard(); onSettingsChange(); }, async (addr) => {
    const hits = await findAddress(addr); const h = hits.find((x) => !x.approx) || hits[0];
    return h ? { lat: h.lat, lon: h.lon, label: title(h.address) } : null;
  });
  renderJohnCard();
  $("#f-hood").innerHTML = `<option value="">Any neighborhood</option>` + hoods.map((h) => `<option>${esc(h)}</option>`).join("");
  const ha = $("#listings-filters").hideAffordable;
  ha.checked = SETTINGS.hideAffordable;
  ha.addEventListener("change", () => { SETTINGS.hideAffordable = ha.checked; saveSettings(SETTINGS); if (ha.checked && $("#listings-filters").src.value === "affordable") $("#listings-filters").src.value = "all"; onSettingsChange(); });
  $("#listings-filters").src.addEventListener("change", (e) => { if (e.target.value === "affordable" && ha.checked) { ha.checked = false; SETTINGS.hideAffordable = false; saveSettings(SETTINGS); onSettingsChange(); } });
  $("#listings-filters").addEventListener("input", () => { shown = 60; renderListings(); });
  $("#listings-filters").addEventListener("change", () => { shown = 60; renderListings(); });
  $("#toggle-map").addEventListener("click", () => { $("#listings-map").hidden = !$("#listings-map").hidden; renderListings(); });
  setupAdd();
  renderListings();
}

export function johnBuilding() { return DATA?.john_building; }

export function allListings() {
  const L = [...mine.get(), ...DATA.listings];
  return SETTINGS.hideAffordable ? L.filter((l) => !l.affordable) : L;
}

function filtered() {
  const f = $("#listings-filters");
  const beds = f.beds.value, max = parseFloat(f.max.value) || Infinity, hood = f.hood.value;
  const minGrade = f.grade.value, src = f.src.value, rc = f.rc.checked, onlySaved = f.saved.checked, pets = f.pets.value, better = f.better.checked;
  const savedSet = saved.get();
  let L = allListings().filter((l) => {
    if (beds && l.beds_label !== beds) return false;
    if (l.rent && l.rent > max) return false;
    if (hood && l.building?.nhood !== hood) return false;
    if (minGrade && (!l.building || GRADE_RANK[l.building.grade] < GRADE_RANK[minGrade])) return false;
    if (src === "market" && (l.affordable || l.mine)) return false;
    if (src === "affordable" && !l.affordable) return false;
    if (src === "mine" && !l.mine) return false;
    if (src === "managers" && l.source !== "appfolio") return false;
    if (src === "rentcast" && l.source !== "rentcast") return false;
    if (rc && !l.building?.rentControlLikely) return false;
    if (onlySaved && !savedSet.has(l.id)) return false;
    const p = l.pet_flags;
    if (pets === "cats" && !p?.cats) return false;
    if (pets === "dogs" && !p?.dogs) return false;
    if (pets === "large" && !p?.large_dogs) return false;
    if (pets === "known" && !p) return false;
    l._c = compareTo(l);
    if (better && !(l._c && !l._c.dealbreaker && l._c.pct > 0)) return false;
    return true;
  });
  const by = {
    john: (a, b) => (b._c?.pct ?? -999) - (a._c?.pct ?? -999),
    value: (a, b) => (a.affordable ? 999 : a.vs_market ?? 998) - (b.affordable ? 999 : b.vs_market ?? 998),
    newest: (a, b) => (a.days_listed ?? 0) - (b.days_listed ?? 0),
    cheapest: (a, b) => (a.rent ?? 1e9) - (b.rent ?? 1e9),
    grade: (a, b) => (b.building?.score ?? -1) - (a.building?.score ?? -1),
  }[f.sort.value];
  return L.sort(by);
}

export function renderJohnCard() {
  const el = $("#john-card"); if (!el) return;
  const jb = DATA?.john_building;
  el.innerHTML = `<img src="img/johns-house.svg?v=3" alt="John's House"/>
    <div><div class="muted small">THE BASELINE</div><h3>John's House</h3>
    <div class="lrent">$4,500<span class="muted">/mo</span></div>
    <div class="muted">3BR · 1 ba · 1,400 sq ft · ${esc(JOHN.where)}</div>
    <div class="chips">${chip("good", "🐕 Dogs OK")} ${chip("good", "🅿️ Parking included")} ${jb ? chip("", `Building ${jb.grade}`) : ""}</div>
    <p class="small muted">Every listing is scored against this. <b>0%</b> = same deal as staying; <b>+15%</b> = like getting $675/mo more for your money after moving costs.</p></div>`;
}

function chip(cls, text) { return `<span class="pill ${cls}">${esc(text)}</span>`; }

function card(l, savedSet) {
  const g = l.building;
  const chips = [];
  if (l.mine) chips.push(chip("", l.source_name || "Added by you"));
  if (g?.approx) chips.push(chip("warn", "📍 Location approx. (neighborhood)"));
  if (l.mine && l.added && (Date.now() - new Date(l.added)) / 864e5 > 14) chips.push(chip("", "Added 2+ weeks ago: may be gone"));
  if (l.scanFlags?.length) chips.push(chip("bad", "⚠ Too cheap? Check for a scam"));
  if (l.affordable) chips.push(chip("warn", l.source === "dahlia" ? `Affordable lottery · income limits${l.ami_max ? ` (up to ${l.ami_max}% AMI)` : ""}` : `Income-restricted (listing says "${l.income_note}")`));
  else if (g?.affordableSite) chips.push(chip("warn", "⚠ Building has income-restricted units: ask"));
  if (l.vs_market != null && !l.affordable) chips.push(l.vs_market <= -10 ? chip("good", `${-l.vs_market}% below market`) : l.vs_market >= 15 ? chip("warn", `${l.vs_market}% above market`) : chip("", "Market rate"));
  chips.push(...petChips(l.pet_flags));
  if (g?.rentControl) chips.push(chip(g.rentControlLikely ? "good" : g.rentControl === "unknown" ? "" : "warn", g.rentControlLabel));
  else if (g?.rentControlLikely) chips.push(chip("good", "Likely rent-controlled"));
  if (l.price_drop) chips.push(chip("good", `Price cut ${money(l.price_drop)}`));
  if (l.source === "rentcast" && l.last_verified) chips.push(chip("", `Verified ${l.last_verified}`));
  if (l.days_listed != null && !l.mine) chips.push(chip("", l.days_listed <= 1 ? "New today" : `Listed ${l.days_listed} days`));
  if (g?.bart && g.bartMin <= 20) chips.push(chip("", `${g.bartMin} min walk to BART`));
  if (g?.flood && /^[AV]/.test(g.flood)) chips.push(chip("bad", `Flood zone ${g.flood}`));
  if (l.mine && l.scamFlags?.length) chips.push(chip("bad", `${l.scamFlags.length} scam flag(s)`));
  const facts = [l.beds_label, l.baths ? `${l.baths} ba` : null, l.sqft ? `${l.sqft.toLocaleString()} sq ft` : null, l.available && (/^apply/i.test(l.available) ? l.available : `Avail. ${l.available}`)].filter(Boolean).join(" · ");
  const addr = g ? title(g.address) : l.address_full;
  const c = l._c;
  const why = c ? `<details class="why"><summary>Why ${pctLabel(c)}?</summary><table>${c.parts.map((p) => `<tr><td>${esc(p.label)}</td><td class="num ${p.d > 0 ? "pos" : p.d < 0 ? "neg" : ""}">${p.d > 0 ? "+" : p.d < 0 ? "−" : ""}$${Math.abs(p.d).toLocaleString()}</td></tr>`).join("")}</table><p class="muted small">Dollar values per month, relative to John's House. Adjust them in the Fine-tuner.</p></details>` : "";
  return `<div class="card listing">
    ${l.image ? `<a class="limg" href="${esc(l.url || "#")}" target="_blank" rel="noopener nofollow"><img src="${esc(l.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('noimg');this.remove()"/>${c ? `<span class="vs-badge" style="background:${scoreColor(c)}">${pctLabel(c)} ${c.dealbreaker ? "" : "<small>vs John's</small>"}</span>` : ""}</a>` : c ? `<span class="vs-badge inline" style="background:${scoreColor(c)}">${pctLabel(c)} ${c.dealbreaker ? "" : "<small>vs John's</small>"}</span>` : ""}
    ${c ? `<div class="verdict-line ${c.cls}">${esc(c.verdict)}</div>` : ""}
    <div class="lhead">
      ${g && !g.approx ? `<a class="grade ${g.grade} sm" href="#/r/${encodeURIComponent(title(g.address))}" title="Building grade ${g.score}/100">${g.grade}</a>` : `<span class="grade sm none" title="${g?.approx ? "Exact address unknown: open the posting and use the single-listing bookmarklet for a building grade" : "Couldn't match to a city parcel"}">?</span>`}
      <div class="lmain">
        <div class="lrent">${money(l.rent)}${l.rent_max && l.rent_max !== l.rent ? `–${money(l.rent_max)}` : ""}<span class="muted">/mo</span> ${l.rent_note ? `<span class="muted" style="font-size:.8rem">or ${esc(l.rent_note)}</span>` : ""}</div>
        <div class="muted">${esc(facts)}</div>
      </div>
      <button class="star" data-star="${esc(l.id)}" title="Save">${savedSet.has(l.id) ? "★" : "☆"}</button>
    </div>
    <div class="ltitle">${esc(l.title || "")}</div>
    <div class="muted">${esc(addr)}${g?.nhood ? ` · ${esc(g.nhood)}` : ""}</div>
    <div class="chips">${chips.join(" ")}</div>
    ${g?.reasons?.length && g.grade !== "A" ? `<div class="muted small">Building: ${esc(g.reasons.join("; "))}</div>` : ""}
    ${why}
    <div class="lactions">
      ${g && !g.approx ? `<a class="btn small ghost" href="#/r/${encodeURIComponent(title(g.address))}">Building report</a>` : ""}
      ${l.url ? `<a class="btn small" href="${esc(l.url)}" target="_blank" rel="noopener nofollow">${l.source === "rentcast" ? "Find listing ↗" : "View listing ↗"}</a>` : ""}
      ${l.mine ? `<button class="btn small ghost" data-rm="${esc(l.id)}">Remove</button>` : ""}
      <span class="muted small src">${esc(l.mine ? "" : l.source_name)}</span>
    </div>
  </div>`;
}

export function renderListings() {
  if (!DATA) return;
  const list = filtered(), savedSet = saved.get();
  $("#listings-count").textContent = `${list.length} of ${allListings().length} listings · updated ${DATA.updated}`;
  const pv = $("#listings-filters").pets.value;
  $("#pets-note").hidden = !pv;
  $("#listings-out").innerHTML = list.length ? list.slice(0, shown).map((l) => card(l, savedSet)).join("") : `<p class="muted">No listings match. Try loosening the filters.</p>`;
  $("#listings-more").innerHTML = list.length > shown ? `<button type="button" class="btn ghost" id="more-btn">Show more (${(list.length - shown).toLocaleString()} left)</button>` : "";
  $("#more-btn")?.addEventListener("click", () => { shown += 60; renderListings(); });
  $("#listings-out").querySelectorAll("[data-star]").forEach((b) => b.addEventListener("click", () => { b.textContent = saved.toggle(b.dataset.star) ? "★" : "☆"; }));
  $("#listings-out").querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { mine.set(mine.get().filter((x) => x.id !== b.dataset.rm)); renderListings(); }));
  if (!$("#listings-map").hidden) drawMap(list);
}

function drawMap(list) {
  if (typeof window.L === "undefined") return;
  if (!map) {
    map = window.L.map("listings-map", { scrollWheelZoom: false }).setView([37.7599, -122.4348], 12);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  }
  if (layer) layer.remove();
  layer = window.L.layerGroup().addTo(map);
  window.L.marker([JOHN.lat, JOHN.lon], { icon: window.L.icon({ iconUrl: "img/logo.svg", iconSize: [34, 34], iconAnchor: [17, 17], className: "john-marker" }), zIndexOffset: 1000 }).addTo(layer).bindPopup("<b>John's House</b>: the baseline<br>$4,500 · 3BR · Dogpatch");
  for (const l of list) {
    const g = l.building; if (!g?.lat) continue;
    const c = l._c;
    const mk = list.length > 250
      ? window.L.circleMarker([g.lat, g.lon], { radius: 6, color: "#fff", weight: 1.5, fillColor: scoreColor(c), fillOpacity: 0.95 })
      : window.L.marker([g.lat, g.lon], { icon: window.L.divIcon({ className: "pct-marker", html: `<span style="background:${scoreColor(c)}">${c ? pctLabel(c) : "?"}</span>`, iconSize: null }) });
    mk.addTo(layer)
      .bindPopup(`${l.image ? `<img class="pop-img" src="${esc(l.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()"/>` : ""}<b>${money(l.rent)} · ${esc(l.beds_label || "")}</b>${c ? `<br><b style="color:${scoreColor(c)}">${pctLabel(c)} vs John's</b>: ${esc(c.verdict)}` : ""}<br>${esc(title(g.address))} · building ${g.grade}${l.url ? `<br><a href="${esc(l.url)}" target="_blank" rel="noopener">View listing ↗</a>` : ""}`);
  }
  setTimeout(() => map.invalidateSize(), 50);
}

// ---------------- pets ----------------
export function parsePets(text) {
  if (!text) return null;
  const t = String(text).toLowerCase();
  if (/\bno pets\b|pets not allowed|no animals/.test(t)) return { cats: false, dogs: false, large_dogs: false };
  const out = { cats: null, dogs: null, large_dogs: null };
  if (/cats? not allowed|no cats/.test(t)) out.cats = false;
  else if (/cats? (allowed|ok|are ok|welcome)|cat[- ]friendly/.test(t)) out.cats = true;
  if (/dogs? not allowed|no dogs/.test(t)) out.dogs = out.large_dogs = false;
  else if (/small dogs? (allowed|ok|only)/.test(t) && !/(large|big) dogs? (allowed|ok)/.test(t)) { out.dogs = true; out.large_dogs = false; }
  else if (/(large |big )?dogs? (allowed|ok|are ok|welcome)|dog[- ]friendly/.test(t)) { out.dogs = true; out.large_dogs = /(large|big) dogs?|dogs allowed/.test(t) ? true : null; }
  if (/pet[- ]friendly|pets (allowed|ok|welcome)/.test(t)) { if (out.cats === null) out.cats = true; if (out.dogs === null) out.dogs = true; }
  return Object.values(out).some((v) => v !== null) ? out : null;
}

function petChips(p) {
  if (!p) return [];
  if (p.cats === false && p.dogs === false) return [chip("bad", "No pets")];
  const c = [];
  if (p.cats) c.push(chip("good", "🐈 Cats OK"));
  if (p.large_dogs) c.push(chip("good", "🐕 Large dogs OK"));
  else if (p.dogs && p.large_dogs === false) c.push(chip("warn", "🐕 Small dogs only (negotiable?)"));
  else if (p.dogs) c.push(chip("good", "🐕 Dogs OK"));
  else if (p.dogs === false) c.push(chip("bad", "No dogs"));
  return c;
}

// ---------------- adding listings (Craigslist & anything else) ----------------
export function parseListingText(text) {
  const t = String(text || "");
  const rentM = [...t.matchAll(/\$\s?([\d,]{3,6})(?!\d)/g)].map((m) => +m[1].replace(/,/g, "")).find((n) => n >= 500 && n <= 30000);
  let beds = null;
  if (/\bstudio\b/i.test(t)) beds = 0;
  const bm = t.match(/(\d)\s*(?:br|bd|bed|beds|bedroom|bedrooms)\b/i);
  if (bm) beds = +bm[1];
  const ba = t.match(/([\d.]+)\s*(?:ba|bath|baths|bathroom)\b/i);
  const sq = t.match(/([\d,]{3,5})\s*(?:ft2|ft²|sq\.?\s?ft|sqft|square feet)/i);
  const ad = t.match(/\b(\d{1,5}[A-Za-z]?\s+(?:[A-Za-z0-9][\w'.]*\s){0,3}?(?:St|Street|Ave|Avenue|Blvd|Boulevard|Way|Dr|Drive|Pl|Place|Ct|Court|Ter|Terrace|Ln|Lane|Rd|Road|Alley|Aly|Hwy)\b\.?)/i);
  const url = t.match(/https?:\/\/[^\s"'<>]+/);
  return { rent: rentM ?? null, beds, baths: ba ? +ba[1] : null, sqft: sq ? +sq[1].replace(/,/g, "") : null, address: ad ? ad[1] : null, url: url ? url[0] : null };
}

/** Craigslist hides exact addresses; fall back to the nearest city address to its map pin. */
async function nearestAddress(lat, lon) {
  const rows = await soql("addresses", `SELECT address, latitude, longitude WHERE within_circle(point, ${+lat}, ${+lon}, 120) AND unit_number IS NULL AND parcel_number IS NOT NULL LIMIT 50`);
  let best = null, bestD = Infinity;
  for (const r of rows) { const d = (r.latitude - lat) ** 2 + (r.longitude - lon) ** 2; if (d < bestD) { bestD = d; best = r.address; } }
  return best;
}

export async function addListing(input) {
  // input: { src, url, title, text, address?, lat?, lon?, rent?, beds? }
  const p = parseListingText([input.title, input.price, input.housing, input.text].filter(Boolean).join("\n"));
  let address = input.address || p.address;
  let approx = false;
  if (!address && input.lat && input.lon) { address = await nearestAddress(input.lat, input.lon); approx = true; }
  if (!address) throw new Error("Couldn't find a street address in that listing. Add one (e.g. “1234 Clement St”) and try again.");
  const hits = await findAddress(address);
  const hit = hits.find((h) => !h.approx) || (approx ? hits[0] : null);
  let building = null;
  if (hit) {
    const r = await buildReport(hit);
    const yr = parseInt(r.assessor.year_property_built, 10) || null;
    building = { parcel: hit.parcel_number, address: hit.address, nhood: hit.nhood, lat: hit.lat, lon: hit.lon, grade: r.grade, score: r.score, reasons: r.reasons.slice(0, 3).map((x) => x.why), units: r.units, built: yr, rentControlLikely: r.rentControl.likely, rentControl: r.rentControl.status, rentControlLabel: r.rentControl.label, bart: r.bart.name, bartMin: Math.max(1, Math.round((r.bart.m * 1.3) / 80)), flood: r.flood?.zone ?? null };
  }
  const rent = input.rent ?? p.rent, beds = input.beds ?? p.beds, key = bedsKey(beds);
  const b = (building && BENCH?.neighborhoods?.[building.nhood]?.[key]) || BENCH?.neighborhoods?.["All San Francisco"]?.[key];
  const scamFlags = [];
  if (!hit) scamFlags.push("Address not found in the city registry");
  if (b && rent && rent < b.p25 * 0.7) scamFlags.push("Rent far below what new tenants pay nearby");
  const src = input.src === "craigslist" || /craigslist\.org/.test(input.url || p.url || "") ? "Craigslist" : "Added by you";
  const incomeM = /\bAMI\b|area median income|below[- ]market[- ]rate|\bBMR\b|income[- ](restricted|limits?)|must earn no more/i.exec([input.title, input.text].filter(Boolean).join(" "));
  const pet_flags = parsePets([input.attrs, input.title, input.housing, input.text].filter(Boolean).join(" \n "));
  const item = {
    id: "mine:" + (input.url || p.url || address) , mine: true, pet_flags, affordable: !!incomeM, income_note: incomeM?.[0] || null, source: "mine", source_name: src,
    url: input.url || p.url, title: input.title || "", image: input.image || null,
    features: { parking: /garage|parking (included|space)|off-street parking/i.test(input.attrs || input.text || "") ? true : null, outdoor: /yard|garden|patio|deck|balcony/i.test(input.text || "") ? true : null }, address_full: approx ? `Near ${title(address)} (approx.)` : title(address),
    rent, beds, beds_label: key, baths: p.baths, sqft: p.sqft,
    market_median: b?.median ?? null, vs_market: b && rent ? Math.round(((rent - b.median) / b.median) * 100) : null,
    building, scamFlags, added: new Date().toISOString().slice(0, 10),
  };
  mine.set([item, ...mine.get().filter((x) => x.id !== item.id)]);
  return item;
}

function bookmarkletCode() {
  const base = location.href.split("#")[0];
  const js = `(()=>{const q=s=>document.querySelector(s),t=s=>((q(s)||{}).textContent||'').trim(),m=q('#map');const d={src:'craigslist',url:location.href.split('?')[0],title:t('#titletextonly')||document.title,price:t('.price'),housing:t('.housing'),address:t('.mapaddress'),lat:m&&m.dataset.latitude,lon:m&&m.dataset.longitude,text:t('#postingbody').slice(0,800),image:(q('meta[property="og:image"]')||{}).content||((q('.gallery img,.swipe img,#thumbs img')||{}).src)||null,attrs:[...document.querySelectorAll('.attrgroup span,.attrgroup .attr,.attrgroup .valu')].map(e=>e.textContent.trim()).join(' | ').slice(0,400)};window.open(${JSON.stringify(base)}+'#/add/'+encodeURIComponent(JSON.stringify(d)))})()`;
  return "javascript:" + encodeURIComponent(js);
}

/** Import many listings at once (Craigslist results page or pasted text), placed at neighborhood centers. */
let CENTERS = null;
async function centers() {
  if (!CENTERS) {
    CENTERS = {};
    try {
      const geo = await (await fetch("data/neighborhoods.geojson")).json();
      for (const f of geo.features) { let sx = 0, sy = 0, n = 0; const w = (c) => (typeof c[0] === "number" ? (sx += c[0], sy += c[1], n++) : c.forEach(w)); w(f.geometry.coordinates); CENTERS[f.properties.name] = { lat: sy / n, lon: sx / n }; }
    } catch {}
  }
  return CENTERS;
}
export async function importMany(items, sourceName = "Craigslist") {
  const C = await centers();
  let added = 0, skipped = 0, beating = 0;
  const mineNow = mine.get();
  for (const it of items) {
    const text = `${it.t || ""} ${it.x || ""}`;
    const p = parseListingText(text);
    const hood = hoodFrom(text);
    if (!p.rent || !hood || !C[hood]) { skipped++; continue; }
    const beds = p.beds ?? 1, key = bedsKey(beds);
    const b = BENCH?.neighborhoods?.[hood]?.[key] || BENCH?.neighborhoods?.["All San Francisco"]?.[key];
    const incomeM = /\bAMI\b|below[- ]market[- ]rate|\bBMR\b|income[- ](restricted|limits?)/i.exec(text);
    const item = {
      id: "mine:" + (it.u || `${hood}-${p.rent}-${(it.t || "").slice(0, 30)}`), mine: true, source: "mine", source_name: sourceName,
      url: it.u, title: (it.t || "").replace(/\$[\d,]+/, "").trim() || `${key} in ${hood}`, image: it.i, address_full: `${hood} (exact address not shown)`,
      rent: p.rent, beds, beds_label: key, baths: p.baths, sqft: p.sqft, approx: true,
      pet_flags: parsePets(text), features: { parking: /garage|parking/i.test(text) ? true : null, outdoor: /yard|deck|patio|balcony|garden/i.test(text) ? true : null },
      affordable: !!incomeM, income_note: incomeM?.[0] || null,
      market_median: b?.median ?? null, vs_market: b ? Math.round(((p.rent - b.median) / b.median) * 100) : null,
      building: { lat: C[hood].lat, lon: C[hood].lon, nhood: hood, approx: true, address: `${hood} (approx.)`, grade: "?" },
      added: new Date().toISOString().slice(0, 10), scanFlags: b && p.rent < b.p25 * 0.7 ? ["Rent far below what new tenants pay nearby"] : [],
    };
    const c = compareTo(item); if (c && !c.dealbreaker && c.pct > 0) beating++;
    const i = mineNow.findIndex((x) => x.id === item.id);
    if (i >= 0) { if (!mineNow[i].building?.approx) continue; mineNow[i] = item; } else mineNow.unshift(item); // never overwrite a fully graded one
    added++;
  }
  mine.set(mineNow.slice(0, 600));
  return { added, skipped, beating };
}

function setupAdd() {
  $("#bookmarklet").setAttribute("href", bookmarkletCode());
  $("#scan-bookmarklet").setAttribute("href", scanBookmarklet(location.href.split("#")[0]));
  $("#scan-bookmarklet").addEventListener("click", (e) => { e.preventDefault(); alert("Drag this button to your bookmarks bar, then click it on a Craigslist apartments search results page to import every listing on the page."); });
  $("#bookmarklet").addEventListener("click", (e) => { e.preventDefault(); alert("Drag this button to your bookmarks bar, then click it while viewing a Craigslist listing."); });
  $("#add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#add-text").value.trim(), out = $("#add-out");
    if (!text) return;
    out.innerHTML = `<span class="muted">Checking that listing against city records…</span>`;
    const many = splitPasted(text);
    if (many.length >= 3) {
      const r = await importMany(many, "Pasted listing");
      out.innerHTML = `<span class="pill good">Imported ${r.added} listings</span> ${r.beating} beat John's House. ${r.skipped ? `${r.skipped} skipped (no price or neighborhood found).` : ""} Locations are approximate (neighborhood).`;
      $("#add-text").value = ""; $("#listings-filters").src.value = "mine"; renderListings();
      return;
    }
    try {
      const item = await addListing({ text, title: text.split("\n")[0].slice(0, 120) });
      out.innerHTML = `<span class="pill good">Added</span> ${esc(item.address_full)}${item.building ? ` · building grade ${item.building.grade}` : ""}`;
      $("#add-text").value = "";
      $("#listings-filters").src.value = "all";
      renderListings();
    } catch (err) { out.innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  });
}

/** Handle #/scan/<json> from the Craigslist results-page bookmarklet. */
export async function handleScanRoute(json) {
  const out = $("#add-out");
  $("#add-panel").open = true;
  out.innerHTML = `<span class="muted">Scoring every listing on that page against John's House…</span>`;
  try {
    const r = await importMany(JSON.parse(json), "Craigslist");
    out.innerHTML = `<span class="pill good">Imported ${r.added} Craigslist listings</span> ${r.beating} beat John's House. ${r.skipped ? `${r.skipped} skipped (no price or SF neighborhood).` : ""} Open any posting and use the single-listing bookmarklet for a full building grade.`;
    $("#listings-filters").src.value = "mine";
  } catch (err) { out.innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  renderListings();
}

/** Handle #/add/<json> from the bookmarklet. */
export async function handleAddRoute(json) {
  const out = $("#add-out");
  $("#add-panel").open = true;
  out.innerHTML = `<span class="muted">Importing from Craigslist and checking city records…</span>`;
  try {
    const item = await addListing(JSON.parse(json));
    out.innerHTML = `<span class="pill good">Added</span> ${esc(item.address_full)}${item.building ? ` · building grade ${item.building.grade}` : ""}`;
    $("#listings-filters").src.value = "mine";
  } catch (err) { out.innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  renderListings();
}
