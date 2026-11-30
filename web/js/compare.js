// "Who has the better deal?" Compare your place and your friends' places
// (no listing needed: neighborhood + bedrooms + baths + rent) against John's
// House and against what new tenants actually pay in each neighborhood.
import { JOHN, compare, pctLabel, scoreColor, loadParks } from "./johns.js?v=baa626e7";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null || isNaN(n) ? "—" : "$" + Math.round(n).toLocaleString());
const round25 = (n) => Math.round(n / 25) * 25;
const KEY = "jh-friends";

let BENCH, SETTINGS, CENTROIDS = {}, HOODS = [];
const store = {
  get() { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; } },
  set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} },
};
const blank = (name) => ({ id: Math.random().toString(36).slice(2, 8), name, hood: "", beds: 1, baths: 1, rent: "", sqft: "", parking: "no", dogs: "unknown", outdoor: false });
let places = [];

export async function initCompare(bench, settings) {
  BENCH = bench; SETTINGS = settings;
  await loadParks();
  try {
    const geo = await (await fetch("data/neighborhoods.geojson")).json();
    for (const f of geo.features) CENTROIDS[f.properties.name] = centroid(f.geometry);
  } catch {}
  HOODS = Object.keys(CENTROIDS).sort();
  // shared link (#/compare/<data>) wins over saved places
  places = store.get() || [{ ...blank("You") }];
  render();
}

/** Called from the router for #/compare/<base64> share links: merge friends' places in. */
export function importShared(encoded) {
  try {
    const incoming = JSON.parse(decodeURIComponent(escape(atob(encoded))));
    places = places.filter((x) => x.hood || x.rent); // drop empty rows
    if (!places.length) places = [{ ...blank("You") }];
    for (const p of incoming) {
      if (places.some((x) => x.id === p.id)) continue;
      if (/^you$/i.test(p.name)) p.name = "Friend (shared link)";
      places.push(p);
    }
    store.set(places); render();
    $("#cmp-msg").innerHTML = `<span class="pill good">Added ${incoming.length} place${incoming.length === 1 ? "" : "s"} from a shared link</span>`;
  } catch { $("#cmp-msg").innerHTML = `<span class="error">That share link looks broken.</span>`; }
}

function centroid(g) {
  let sx = 0, sy = 0, n = 0;
  const walk = (c) => (typeof c[0] === "number" ? (sx += c[0], sy += c[1], n++) : c.forEach(walk));
  walk(g.coordinates);
  return { lat: sy / n, lon: sx / n };
}

function asListing(p) {
  const c = CENTROIDS[p.hood];
  return {
    rent: +p.rent || null, beds: +p.beds, baths: +p.baths || null, sqft: +p.sqft || null,
    pet_flags: p.dogs === "yes" ? { cats: true, dogs: true, large_dogs: true } : p.dogs === "small" ? { cats: true, dogs: true, large_dogs: false } : p.dogs === "no" ? { cats: null, dogs: false, large_dogs: false } : null,
    features: { parking: p.parking === "yes" ? true : p.parking === "no" ? false : null, outdoor: !!p.outdoor },
    building: c ? { lat: c.lat, lon: c.lon, nhood: p.hood } : {},
  };
}

function market(p) {
  const key = +p.beds === 0 ? "Studio" : +p.beds >= 4 ? "4BR+" : `${+p.beds}BR`;
  const b = BENCH.neighborhoods[p.hood]?.[key] || BENCH.neighborhoods["All San Francisco"]?.[key];
  if (!b || !+p.rent) return null;
  return { median: b.median, pct: Math.round(((+p.rent - b.median) / b.median) * 100), where: BENCH.neighborhoods[p.hood]?.[key] ? p.hood : "all of SF", key };
}

function render() {
  const el = $("#cmp-places");
  el.innerHTML = places.map((p, i) => `
    <div class="card cmp-row" data-i="${i}">
      <input class="cmp-name" data-f="name" value="${esc(p.name)}" aria-label="Name" />
      <label>Neighborhood<select data-f="hood"><option value="">Choose…</option>${HOODS.map((h) => `<option ${h === p.hood ? "selected" : ""}>${esc(h)}</option>`).join("")}</select></label>
      <label>Bedrooms<select data-f="beds">${[0, 1, 2, 3, 4].map((b) => `<option value="${b}" ${+p.beds === b ? "selected" : ""}>${b === 0 ? "Studio" : b === 4 ? "4+" : b}</option>`).join("")}</select></label>
      <label>Baths<select data-f="baths">${[1, 1.5, 2, 2.5, 3].map((b) => `<option ${+p.baths === b ? "selected" : ""}>${b}</option>`).join("")}</select></label>
      <label>Rent / mo<input type="number" step="25" min="0" data-f="rent" value="${esc(p.rent)}" placeholder="$" /></label>
      <label>Sq ft <span class="muted">(optional)</span><input type="number" step="25" min="0" data-f="sqft" value="${esc(p.sqft)}" /></label>
      <label>Parking<select data-f="parking"><option value="no" ${p.parking === "no" ? "selected" : ""}>No</option><option value="yes" ${p.parking === "yes" ? "selected" : ""}>Included</option></select></label>
      <label>Dogs<select data-f="dogs">${[["unknown", "Not sure"], ["yes", "Allowed"], ["small", "Small only"], ["no", "Not allowed"]].map(([v, t]) => `<option value="${v}" ${p.dogs === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="cb"><input type="checkbox" data-f="outdoor" ${p.outdoor ? "checked" : ""}/> Yard / deck</label>
      ${places.length > 1 ? `<button type="button" class="btn small ghost cmp-rm" data-rm="${i}" aria-label="Remove">✕</button>` : ""}
    </div>`).join("");
  el.querySelectorAll("[data-f]").forEach((inp) => inp.addEventListener(inp.tagName === "INPUT" && inp.type !== "checkbox" ? "input" : "change", () => {
    const i = +inp.closest("[data-i]").dataset.i, f = inp.dataset.f;
    places[i][f] = inp.type === "checkbox" ? inp.checked : inp.value;
    store.set(places); renderResults();
  }));
  el.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { places.splice(+b.dataset.rm, 1); store.set(places); render(); }));
  renderResults();
}

export function refreshCompare() { if (BENCH) renderResults(); }

function renderResults() {
  const s = { ...SETTINGS, movingCost: 0 }; // nobody is moving here; we're comparing where people already live
  const rows = places.map((p) => ({ p, c: p.hood && +p.rent ? compare(asListing(p), s) : null, m: market(p) }));
  const done = rows.filter((r) => r.c);
  const ranked = [{ p: { name: "John's House", hood: "Dogpatch", beds: 3, baths: 1, rent: 4500, john: true }, c: { pct: 0, cls: "ok", parts: [] }, m: { pct: Math.round(((4500 - (BENCH.neighborhoods["Potrero Hill"]?.["3BR"]?.median || 4500)) / (BENCH.neighborhoods["Potrero Hill"]?.["3BR"]?.median || 4500)) * 100), where: "Potrero Hill/Dogpatch" } }, ...done]
    .sort((a, b) => (b.c.dealbreaker ? -999 : b.c.pct) - (a.c.dealbreaker ? -999 : a.c.pct));
  const out = $("#cmp-results");
  if (!done.length) { out.innerHTML = `<p class="muted">Fill in a neighborhood and rent to see who has the better deal.</p>`; return; }
  const best = ranked[0];
  const you = rows[0];
  const headline = you.c
    ? (best.p === you.p ? `🏆 <b>${esc(you.p.name)}</b> ${you.p.name === "You" ? "have" : "has"} the best deal${ranked.length > 1 ? `, beating ${esc(ranked[1].p.name)}` : ""}.`
      : `🏆 <b>${esc(best.p.name)}</b> has the best deal. ${esc(you.p.name)} ${you.p.name === "You" ? "are" : "is"} ${Math.abs(best.c.pct - you.c.pct)} points behind.`)
    : `🏆 <b>${esc(best.p.name)}</b> has the best deal.`;
  out.innerHTML = `<div class="card"><p class="cmp-headline">${headline}</p>
    <table class="cmp-table"><tr><th>#</th><th>Place</th><th class="num">Rent</th><th class="num">vs John's House</th><th class="num">vs new tenants nearby</th></tr>
    ${ranked.map((r, i) => `<tr class="${r.p.john ? "john-row" : ""}"><td>${i === 0 ? "🏆" : i + 1}</td>
      <td><b>${esc(r.p.name)}</b><div class="muted small">${esc(r.p.hood || "")} · ${+r.p.beds === 0 ? "Studio" : r.p.beds + "BR"}/${esc(r.p.baths)}BA</div></td>
      <td class="num">${money(+r.p.rent)}</td>
      <td class="num"><span class="vs-badge inline sm" style="background:${r.p.john ? "#888" : scoreColor(r.c)}">${r.p.john ? "baseline" : pctLabel(r.c)}</span></td>
      <td class="num">${r.m ? (r.m.pct <= 0 ? `<span class="pos">${-r.m.pct}% below</span>` : `<span class="neg">${r.m.pct}% above</span>`) : "—"}</td></tr>
      ${!r.p.john && r.c.parts?.length ? `<tr class="why-row"><td></td><td colspan="4"><details class="why"><summary>Why?</summary><table>${r.c.parts.map((x) => `<tr><td>${esc(x.label)}</td><td class="num ${x.d > 0 ? "pos" : x.d < 0 ? "neg" : ""}">${x.d > 0 ? "+" : x.d < 0 ? "−" : ""}$${Math.abs(x.d).toLocaleString()}</td></tr>`).join("")}</table></details></td></tr>` : ""}`).join("")}
    </table>
    <p class="muted small">"vs John's House" uses the same scoring as listings (space, bedrooms, parking, dogs, parks, commute and neighborhoods from your Fine-tuner), with no moving costs since nobody's moving. Location is the neighborhood's center, so park access is approximate. "vs new tenants nearby" compares the rent to the median for that size in that neighborhood.</p></div>`;
}

export function setupCompareButtons() {
  $("#cmp-add").addEventListener("click", () => { places.push(blank(`Friend ${places.length}`)); store.set(places); render(); });
  $("#cmp-share").addEventListener("click", async () => {
    const data = btoa(unescape(encodeURIComponent(JSON.stringify(places.filter((p) => p.hood && p.rent)))));
    const url = location.href.split("#")[0] + "#/compare/" + data;
    try { await navigator.clipboard.writeText(url); $("#cmp-msg").innerHTML = `<span class="pill good">Link copied</span> Send it to friends so they can add their places.`; }
    catch { prompt("Copy this link and send it to your friends", url); }
  });
  $("#cmp-reset").addEventListener("click", () => { places = [{ ...blank("You") }]; store.set(places); render(); });
}
