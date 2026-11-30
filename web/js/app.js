import { findAddress, DATASETS } from "./datasf.js?v=e42bc8ea";
import { buildReport, walkMinutes } from "./report.js?v=e42bc8ea";
import { initListings, handleAddRoute, handleScanRoute, renderListings, allListings } from "./listings.js?v=e42bc8ea";
import { initCompare, importShared, setupCompareButtons, refreshCompare } from "./compare.js?v=e42bc8ea";
import { SETTINGS, onTunerChange } from "./listings.js?v=e42bc8ea";
import { initTicker, showJHX } from "./ticker.js?v=e42bc8ea";
import { initMap, showMap } from "./map.js?v=e42bc8ea";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null || isNaN(n) ? "—" : "$" + Math.round(n).toLocaleString());
const round25 = (n) => Math.round(n / 25) * 25;
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");
const title = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b0(\d)(st|nd|rd|th)\b/gi, "$1$2");

const MUNI_PASS = 86; // Adult "M" monthly pass on Clipper; rises to $90 on Jan 4, 2027 (SFMTA)
const ENERGY_BY_BEDS = { Studio: 85, "1BR": 110, "2BR": 145, "3BR": 180, "4BR+": 220 };

let BENCH = null;
async function bench() {
  if (!BENCH) BENCH = await (await fetch("data/rent_benchmarks.json", { cache: "no-cache" })).json();
  return BENCH;
}
function benchFor(hood, beds) {
  const n = BENCH?.neighborhoods || {};
  return n[hood]?.[beds] ? { ...n[hood][beds], where: hood } : n["All San Francisco"]?.[beds] ? { ...n["All San Francisco"][beds], where: "all of SF" } : null;
}

// ---------------- tabs + routing ----------------
function showTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
}
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  showTab(t.dataset.tab);
  if (t.dataset.tab === "shortlist") renderShortlist();
  if (t.dataset.tab === "rents") renderRents();
  if (t.dataset.tab === "listings") renderListings();
  if (t.dataset.tab === "map") showMap();
  if (t.dataset.tab === "jhx") showJHX();
}));

// ---------------- shortlist (device-local) ----------------
const store = {
  get() { try { return JSON.parse(localStorage.getItem("jh-shortlist") || "[]"); } catch { return []; } },
  set(v) { try { localStorage.setItem("jh-shortlist", JSON.stringify(v)); } catch {} updateCount(); },
};
function updateCount() { const n = store.get().length; $("#shortlist-count").textContent = n ? `(${n})` : ""; }
updateCount();

// ---------------- search ----------------
$("#search").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  if (q) { location.hash = "#/r/" + encodeURIComponent(q); }
});
window.addEventListener("hashchange", route);
function route() {
  const m = location.hash.match(/^#\/r\/(.+)$/);
  if (m) { showTab("report"); const q = decodeURIComponent(m[1]); $("#q").value = q; search(q); return; }
  const cmp = location.hash.match(/^#\/compare\/(.+)$/);
  if (cmp) { showTab("compare"); importShared(cmp[1]); history.replaceState(null, "", location.pathname); return; }
  if (location.hash === "#/compare") { showTab("compare"); return; }
  if (location.hash === "#/jhx") { showTab("jhx"); showJHX(); return; }
  const scan = location.hash.match(/^#\/scan\/(.+)$/);
  if (scan) { showTab("listings"); handleScanRoute(decodeURIComponent(scan[1])); history.replaceState(null, "", location.pathname); return; }
  const add = location.hash.match(/^#\/add\/(.+)$/);
  if (add) { showTab("listings"); handleAddRoute(decodeURIComponent(add[1])); history.replaceState(null, "", location.pathname); }
}

async function search(q) {
  const out = $("#report"), cands = $("#candidates");
  cands.innerHTML = ""; out.innerHTML = `<div class="loading">Finding that address in the city's address registry…</div>`;
  try {
    const hits = await findAddress(q);
    if (!hits.length) { out.innerHTML = `<p class="error">We couldn't find that address in San Francisco's address registry. Check the spelling, or try the building's main street number.</p>`; return; }
    if (hits[0].approx || hits.length > 1) {
      cands.innerHTML = `<p class="muted">${hits[0].approx ? "That exact number isn't in the city's registry. Did you mean:" : "Several buildings match. Pick one:"}</p><div class="cands">${hits.map((h, i) => `<button data-i="${i}">${esc(title(h.address))} · ${esc(h.nhood || "")}</button>`).join("")}</div>`;
      cands.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { cands.innerHTML = ""; loadReport(hits[+b.dataset.i]); }));
      if (hits[0].approx) { out.innerHTML = ""; return; }
    }
    loadReport(hits[0]);
  } catch (err) { out.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
}

// ---------------- report rendering ----------------
let map;
async function loadReport(addr) {
  const out = $("#report");
  out.innerHTML = `<div class="loading">Pulling city records for ${esc(title(addr.address))}: building inspections, fire, evictions, permits, 311, rents, transit, flood maps…</div>`;
  await bench();
  const r = await buildReport(addr);
  out.innerHTML = renderReport(r);
  wireReport(r);
}

function rentControlNote(r) {
  const rc = r.rentControl;
  if (!rc) return "";
  const cls = rc.likely ? "good" : rc.status === "unknown" ? "" : "warn";
  const extra = rc.status === "exempt-new" ? " State law (AB 1482) may still cap increases on buildings over 15 years old." : "";
  return `<p><span class="pill ${cls}">${rc.label}</span> ${rc.why}${extra} Confirm with the <a href="https://www.sf.gov/departments/rent-board">Rent Board</a>.</p>`;
}

function renderReport(r) {
  const a = r.addr, s = r.assessor;
  const hood = a.nhood || "San Francisco";
  const facts = [
    s.year_property_built && `Built ${parseInt(s.year_property_built)}`,
    `${r.units} unit${r.units === 1 ? "" : "s"}${r.isCondo ? " (condo building)" : ""}`,
    s.number_of_stories && `${parseInt(s.number_of_stories)} stories`,
    s.use_definition,
    s.current_sales_date && `Last sold ${new Date(s.current_sales_date).getFullYear()}`,
    `Parcel ${a.block}/${a.lot}`,
  ].filter(Boolean);

  const topics = Object.entries(r.topics).sort((x, y) => y[1] - x[1]).slice(0, 6);
  const recent = r.complaints.filter((c) => !c.category.startsWith("Admin")).slice(0, 10);
  const max311 = Math.max(1, ...r.near311.map((x) => +x.c));

  const rentRows = ["Studio", "1BR", "2BR", "3BR", "4BR+"].map((b) => {
    const near = r.nearbyRents[b], hb = benchFor(hood, b);
    if (!near && !hb) return "";
    return `<tr><td>${b}</td><td class="num">${near && near.n >= 5 ? money(round25(near.median)) + ` <span class="muted">(${near.n})</span>` : "—"}</td><td class="num">${hb ? money(round25(hb.median)) : "—"}</td><td class="num">${money(BENCH?.hud_fmr_fy2026?.[b])}</td></tr>`;
  }).join("");

  const evTypes = Object.entries(r.evictTypes).sort((x, y) => y[1] - x[1]);
  const nearestStop = r.stops[0];

  return `
  <div class="card headline" style="margin-top:8px">
    <div class="grade ${r.grade}" title="Score ${r.score}/100">${r.grade}</div>
    <div>
      <h2>${esc(title(a.address))}</h2>
      <div class="facts">${esc(hood)} · ${facts.map(esc).join(" · ")}</div>
      <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn small" id="save">☆ Save to shortlist</button>
        <button class="btn small ghost" id="share">Copy link</button>
        <button class="btn small ghost" id="to-cost">Estimate true cost</button>
      </div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <h3>Why ${r.grade}? <span class="muted">(${r.score}/100)</span></h3>
      ${r.reasons.length ? `<ul class="reasons">${r.reasons.map((x) => `<li><b>−${x.pts}</b> ${esc(x.why)}</li>`).join("")}</ul>` : `<p>No complaints, violations or evictions on record in the last 3 years. 🎉</p>`}
      <details><summary>How grades work</summary><p class="muted">We start at 100 and subtract for building complaints per unit, open and recent violations, unsafe-building flags, unresolved fire violations, an incomplete seismic retrofit, and eviction notices on the block. It's a starting point, not a verdict: a responsive landlord can still get complaints.</p></details>
    </div>

    <div class="card">
      <h3>Building inspections</h3>
      <div class="stat">${r.complaints3.length}</div><div class="muted">complaints to the Dept. of Building Inspection in 3 years (${Object.values(r.topics).reduce((a, b) => a + b, 0)} in 5)</div>
      <p>${r.openComplaints.length ? `<span class="pill bad">${r.openComplaints.length} open</span>` : `<span class="pill good">None open</span>`} ${r.openNovs ? `<span class="pill bad">${r.openNovs} open violation notice(s)</span>` : ""} ${r.unsafe ? `<span class="pill bad">Unsafe building flag</span>` : ""}</p>
      ${topics.length ? `<ul>${topics.map(([t, n]) => `<li>${esc(t)} <span class="muted">×${n}</span></li>`).join("")}</ul>` : ""}
      ${recent.length ? `<details><summary>Recent complaints</summary><table>${recent.map((c) => `<tr><td>${fmtDate(c.date_filed)}</td><td><b>${esc(c.category)}</b>: ${esc(c.clean.slice(0, 160))}${c.unit ? ` <span class="muted">(unit ${esc(c.unit)})</span>` : ""}</td><td>${esc(c.status || "")}</td></tr>`).join("")}</table></details>` : ""}
    </div>

    <div class="card">
      <h3>Rent control &amp; safety</h3>
      ${rentControlNote(r)}
      <p>${r.soft ? (r.softDone ? `<span class="pill good">Seismic retrofit done</span>` : `<span class="pill bad">Seismic retrofit incomplete</span>`) + ` Soft-story program: ${esc(r.soft.status)}` : `<span class="pill">Not in soft-story program</span> <span class="muted">Only certain older wood-frame buildings are.</span>`}</p>
      <p>${r.openFire.length ? `<span class="pill bad">${r.openFire.length} unresolved fire violation(s)</span>` : `<span class="pill good">No unresolved fire violations</span>`} <span class="muted">${r.fire.length} fire violation(s) in 5 years</span></p>
      ${r.openFire.length ? `<ul>${r.openFire.slice(0, 5).map((f) => `<li>${esc(f.violation_item_description)} <span class="muted">${fmtDate(f.violation_date)}</span></li>`).join("")}</ul>` : ""}
    </div>

    <div class="card">
      <h3>Evictions on this block</h3>
      <div class="stat">${r.evict3.length}</div><div class="muted">eviction notices filed on the ${esc(title(r.evictionBlock))} in 3 years (${r.evictions.length} in 5)</div>
      ${evTypes.length ? `<ul>${evTypes.slice(0, 6).map(([t, n]) => `<li>${esc(t)} <span class="muted">×${n}</span></li>`).join("")}</ul>` : ""}
      ${r.noFault ? `<p class="muted">${r.noFault} were "no-fault" (owner move-in, Ellis Act, renovation…), which can signal an owner clearing a building.</p>` : ""}
      <p class="muted">The city publishes evictions by block, not building, to protect tenants.</p>
    </div>

    <div class="card">
      <h3>What new tenants actually pay</h3>
      <p class="muted">Median reported rent for tenancies that started in the last 2 years, from landlord filings with the Rent Board. Not asking prices.</p>
      <table><tr><th>Size</th><th class="num">Within 500 m</th><th class="num">${esc(hood)}</th><th class="num">HUD FMR</th></tr>${rentRows}</table>
    </div>

    <div class="card">
      <h3>Getting around</h3>
      <p><b>${r.stops.length}</b> Muni stops within a 5-minute walk${nearestStop ? `; nearest is <b>${esc(nearestStop.name.replace(/\s[NSEW]{1,2}-.*$/, ""))}</b> (~${walkMinutes(nearestStop.m)} min)` : ""}.</p>
      <p>Nearest BART: <b>${esc(r.bart.name)}</b>, ~${walkMinutes(r.bart.m)} min walk (${(r.bart.m / 1609).toFixed(1)} mi straight-line).</p>
      <form id="commute" class="search" style="margin:8px 0 0"><input id="dest" placeholder="Your work, school, partner's place…" /><button type="submit">Transit route</button></form>
    </div>

    <div class="card">
      <h3>Street life (311, past year, within 150 m)</h3>
      ${r.near311.length ? `<table>${r.near311.slice(0, 8).map((x) => `<tr><td style="width:55%">${esc(x.service_name)}</td><td style="width:35%"><div class="bar" style="width:${(100 * x.c) / max311}%"></div></td><td class="num">${(+x.c).toLocaleString()}</td></tr>`).join("")}</table><p class="muted">Many requests (cleaning, noise, encampments) hint at daily street conditions. Busy commercial blocks always score higher.</p>` : `<p class="muted">No 311 data nearby.</p>`}
    </div>

    <div class="card">
      <h3>Environment</h3>
      <p>FEMA flood zone: ${r.flood ? (r.flood.risky ? `<span class="pill bad">${esc(r.flood.zone)} (high risk)</span>` : `<span class="pill good">${esc(r.flood.zone)}</span> <span class="muted">${r.flood.zone === "X" ? "minimal/moderate risk" : ""}</span>`) : "—"}</p>
      <p>Street trees within ~100 m: <b>${r.trees ?? "—"}</b></p>
      <p class="muted">Low-lying bayside areas (Mission Bay, Bayview, Treasure Island) also face sea-level-rise risk that FEMA maps don't capture.</p>
    </div>

    ${r.affordable.length ? `<div class="card"><h3>Affordable housing nearby</h3><p class="muted">Income-restricted rental buildings within ~10 min walk (MOHCD). Apply through <a href="https://housing.sfgov.org/">DAHLIA</a>.</p><ul>${r.affordable.slice(0, 8).map((x) => `<li>${esc(x.development_name)} <span class="muted">${esc(x.total_project_units || "")} units</span></li>`).join("")}</ul></div>` : ""}

    ${r.permits.length ? `<div class="card"><h3>Permits (10 years)</h3><p class="muted">${r.permits.length} building permits. Recent big work can explain a rent jump, or a pending one can mean construction noise.</p><ul>${r.permits.slice(0, 6).map((p) => `<li>${fmtDate(p.filed_date)}: ${esc((p.description || "").slice(0, 110))}${p.estimated_cost && +p.estimated_cost >= 100 ? ` <span class="muted">${money(+p.estimated_cost)}</span>` : ""}</li>`).join("")}</ul></div>` : ""}
  </div>

  <div id="map"></div>
  <p class="muted" style="font-size:.85rem">Live from ${Object.values(DATASETS).length} DataSF datasets + FEMA. ${r.errors.length ? `<span class="error">Some sources didn't respond: ${esc(r.errors.join("; "))}</span>` : ""}</p>`;
}

function wireReport(r) {
  const a = r.addr;
  $("#save").addEventListener("click", () => {
    const list = store.get().filter((x) => x.parcel !== a.parcel_number);
    list.unshift({ parcel: a.parcel_number, address: a.address, hood: a.nhood, grade: r.grade, score: r.score, units: r.units, built: r.assessor.year_property_built, savedAt: new Date().toISOString() });
    store.set(list); $("#save").textContent = "★ Saved";
  });
  $("#share").addEventListener("click", async () => {
    const url = location.href.split("#")[0] + "#/r/" + encodeURIComponent(title(a.address));
    try { await navigator.clipboard.writeText(url); $("#share").textContent = "Copied!"; } catch { prompt("Copy this link", url); }
  });
  $("#to-cost").addEventListener("click", () => {
    const f = $("#cost"); if (a.nhood && [...f.hood.options].some((o) => o.value === a.nhood)) f.hood.value = a.nhood;
    showTab("cost"); renderCost();
  });
  $("#commute").addEventListener("submit", (e) => {
    e.preventDefault();
    const dest = $("#dest").value.trim(); if (!dest) return;
    const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a.address + ", San Francisco, CA")}&destination=${encodeURIComponent(dest + (/san francisco|, ca\b/i.test(dest) ? "" : ", San Francisco, CA"))}&travelmode=transit`;
    window.open(url, "_blank", "noopener");
  });

  if (typeof L === "undefined") return;
  if (map) map.remove();
  map = L.map("map", { scrollWheelZoom: false }).setView([a.lat, a.lon], 16);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  L.circle([a.lat, a.lon], { radius: 400, color: "#b5462b", weight: 1, fillOpacity: 0.04 }).addTo(map);
  L.marker([a.lat, a.lon]).addTo(map).bindPopup(`<b>${esc(title(a.address))}</b><br>Grade ${r.grade}`).openPopup();
  for (const s of r.stops) L.circleMarker([s.lat, s.lon], { radius: 4, color: "#1d1b18", weight: 1, fillColor: "#e8b04a", fillOpacity: 0.9 }).addTo(map).bindPopup(esc(s.name));
  for (const x of r.affordable) if (x.latitude) L.circleMarker([+x.latitude, +x.longitude], { radius: 6, color: "#2f7d4f", weight: 2, fillOpacity: 0.3 }).addTo(map).bindPopup(`Affordable: ${esc(x.development_name)}`);
}

// ---------------- true cost ----------------
let energyTouched = false;
async function initCost() {
  await bench();
  const sel = $("#cost-hood");
  sel.innerHTML = Object.keys(BENCH.neighborhoods).map((h) => `<option>${esc(h)}</option>`).join("");
  const f = $("#cost");
  f.energy.addEventListener("input", () => (energyTouched = true));
  f.beds.addEventListener("change", () => { if (!energyTouched) f.energy.value = ENERGY_BY_BEDS[f.beds.value]; });
  f.addEventListener("input", renderCost);
  f.addEventListener("change", renderCost);
  renderCost();
}
function renderCost() {
  const f = $("#cost"); if (!BENCH) return;
  const v = (n) => Math.max(0, parseFloat(f[n].value) || 0);
  const transit = v("riders") * MUNI_PASS;
  const lines = [["Rent", v("rent")], ["Energy (PG&E)", v("energy")], ["Water / trash", v("water")], ["Internet", v("internet")], [`Muni passes (${v("riders")} × $${MUNI_PASS})`, transit], ["Parking", v("parking")], ["Renter's insurance", v("insurance")], ["Fees", v("fees")]];
  const total = lines.reduce((s, l) => s + l[1], 0);
  const b = benchFor(f.hood.value, f.beds.value);
  let compare = "";
  if (b && v("rent")) {
    const diff = (v("rent") - b.median) / b.median;
    const tag = diff < -0.15 ? `<span class="pill good">${Math.round(-diff * 100)}% below</span>` : diff > 0.15 ? `<span class="pill bad">${Math.round(diff * 100)}% above</span>` : `<span class="pill">about typical</span>`;
    compare = `<p>${tag} the median new-tenancy rent for a ${esc(f.beds.value)} in ${esc(b.where === "All San Francisco" ? "all of SF" : b.where)} (${money(round25(b.median))}; middle half ${money(round25(b.p25))}–${money(round25(b.p75))}, ${b.n.toLocaleString()} units).</p>`;
  }
  $("#cost-out").innerHTML = `<div class="grid"><div class="card"><div class="muted">True monthly cost</div><div class="total">${money(total)}</div><div class="muted">${money(total * 12)} per year · rent is ${Math.round((100 * v("rent")) / (total || 1))}% of it</div>${compare}
    <p class="muted">To afford this at the common 30%-of-income guideline you'd need about <b>${money((total * 12) / 0.3)}</b>/yr gross household income.</p></div>
    <div class="card"><table>${lines.map(([k, n]) => `<tr><td>${esc(k)}</td><td class="num">${money(n)}</td></tr>`).join("")}</table></div>
    <div class="card"><h3>Move-in cash</h3><table><tr><td>First month</td><td class="num">${money(v("rent"))}</td></tr><tr><td>Security deposit (max ~1 month for most landlords under CA AB 12)</td><td class="num">${money(v("rent"))}</td></tr><tr><td>Movers (rough)</td><td class="num">${money(400 + 300 * ["Studio", "1BR", "2BR", "3BR", "4BR+"].indexOf(f.beds.value))}</td></tr></table><p class="muted">Muni's adult monthly pass goes from $86 to $90 on Jan 4, 2027.</p></div></div>`;
}

// ---------------- listing check ----------------
$("#check").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, out = $("#check-out");
  out.innerHTML = `<div class="loading">Checking city records…</div>`;
  await bench();
  const flags = [], ok = [];
  const rent = parseFloat(f.rent.value), beds = f.beds.value;
  let hit = null;
  try {
    const hits = await findAddress(f.address.value);
    hit = hits.find((h) => !h.approx) || null;
    if (!hit) flags.push({ w: 3, t: "This address isn't in San Francisco's official address registry. Fake listings often use made-up or slightly wrong addresses." });
    else ok.push(`Address exists: ${title(hit.address)} (${hit.nhood}).`);
  } catch (err) { flags.push({ w: 1, t: `Couldn't verify the address: ${err.message}` }); }

  const b = benchFor(hit?.nhood, beds);
  if (b && rent) {
    const ratio = rent / b.median;
    if (rent < b.p25 * 0.7) flags.push({ w: 3, t: `${money(rent)} is far below what new tenants pay for a ${beds} in ${b.where} (typical ${money(round25(b.p25))}–${money(round25(b.p75))}). "Too good to be true" pricing is the #1 scam signal.` });
    else if (rent < b.p25) flags.push({ w: 1, t: `${money(rent)} is below the typical range for a ${beds} in ${b.where} (${money(round25(b.p25))}–${money(round25(b.p75))}). Possible, but ask why.` });
    else ok.push(`Rent is ${ratio > 1.15 ? "above" : "in line with"} what new tenants pay nearby (median ${money(round25(b.median))}).`);
  }
  const boxes = { noshow: [3, "Can't see it in person: classic scam. Never rent sight-unseen from someone you can't meet."], wire: [3, "Wire, Zelle, crypto and gift cards can't be reversed. Legit landlords take checks or a payment portal after a signed lease."], early: [2, "Money before a viewing or lease is a major red flag."], rush: [1, "High-pressure urgency is a common manipulation tactic."], offsite: [1, "Moving you off-platform immediately avoids the site's scam filters."], bigdeposit: [2, "Since July 2024, California (AB 12) generally caps security deposits at one month's rent, with a small-landlord exception."] };
  for (const [k, [w, t]] of Object.entries(boxes)) if (f[k].checked) flags.push({ w, t });

  const risk = flags.reduce((s, x) => s + x.w, 0);
  const verdict = risk >= 4 ? ["bad", "High scam risk"] : risk >= 2 ? ["warn", "Proceed carefully"] : ["good", "No obvious red flags"];
  out.innerHTML = `<div class="card" style="margin-top:14px"><div class="verdict"><span class="pill ${verdict[0]}" style="font-size:1rem">${verdict[1]}</span></div>
    ${flags.length ? `<h3 style="margin-top:12px">Red flags</h3><ul>${flags.sort((a, b) => b.w - a.w).map((x) => `<li>${esc(x.t)}</li>`).join("")}</ul>` : ""}
    ${ok.length ? `<h3>Checks passed</h3><ul>${ok.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    <h3>Before you pay anything</h3><ul><li>Tour in person (or have a friend go) and confirm the person showing it can open the door.</li><li>Ask for the owner's name and check it with the <a href="https://www.sf.gov/departments/assessor-recorder">Assessor-Recorder</a>, or ask the property manager for their license.</li><li>Reverse-image-search the listing photos. Scammers copy them from real listings.</li><li>Report scams to the FTC at <a href="https://reportfraud.ftc.gov/">reportfraud.ftc.gov</a>.</li></ul>
    ${hit ? `<p><a class="btn small" href="#/r/${encodeURIComponent(title(hit.address))}">See the full building report →</a></p>` : ""}</div>`;
});

// ---------------- rents table ----------------
async function renderRents() {
  await bench();
  $("#rents-method").textContent = `${BENCH.method} Source: ${BENCH.source}, updated ${BENCH.generated}.`;
  const beds = $("#rents-beds").value;
  const rows = Object.entries(BENCH.neighborhoods).filter(([h, v]) => v[beds] && h !== "All San Francisco").sort((a, b) => a[1][beds].median - b[1][beds].median);
  const max = Math.max(...rows.map(([, v]) => v[beds].p75));
  const city = BENCH.neighborhoods["All San Francisco"]?.[beds];
  $("#rents-out").innerHTML = `<div class="card"><p>All of SF: <b>${money(round25(city?.median))}</b> median for a ${beds} · HUD Fair Market Rent ${money(BENCH.hud_fmr_fy2026[beds])}</p>
    <table><tr><th>Neighborhood</th><th class="num">Median</th><th style="width:35%">Middle half</th><th class="num">Units</th></tr>
    ${rows.map(([h, v]) => { const c = v[beds]; return `<tr><td>${esc(h)}</td><td class="num">${money(round25(c.median))}</td><td><div class="bar" style="display:block;margin-bottom:3px;margin-left:${(100 * c.p25) / max}%;width:${Math.max(2, (100 * (c.p75 - c.p25)) / max)}%"></div><span class="muted" style="font-size:.8rem">${money(round25(c.p25))}–${money(round25(c.p75))}</span></td><td class="num">${c.n.toLocaleString()}</td></tr>`; }).join("")}</table></div>`;
}
$("#rents-beds").addEventListener("change", renderRents);

// ---------------- shortlist ----------------
function renderShortlist() {
  const list = store.get(), out = $("#shortlist-out");
  if (!list.length) { out.innerHTML = `<p class="muted">Nothing saved yet. Open a building report and tap “Save to shortlist”.</p>`; return; }
  out.innerHTML = `<div class="card"><table><tr><th>Grade</th><th>Address</th><th>Neighborhood</th><th class="num">Units</th><th class="num">Built</th><th></th></tr>
    ${list.map((x, i) => `<tr><td><span class="grade ${x.grade}" style="width:36px;height:36px;font-size:1.2rem;border-radius:8px">${x.grade}</span></td><td><a href="#/r/${encodeURIComponent(title(x.address))}">${esc(title(x.address))}</a></td><td>${esc(x.hood || "")}</td><td class="num">${x.units ?? ""}</td><td class="num">${x.built ? parseInt(x.built) : ""}</td><td><button class="btn small ghost" data-rm="${i}">Remove</button></td></tr>`).join("")}</table></div>`;
  out.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { const l = store.get(); l.splice(+b.dataset.rm, 1); store.set(l); renderShortlist(); }));
}

initCost();
setupCompareButtons();
(async () => {
  try {
    const st = await (await fetch("data/status.json", { cache: "no-cache" })).json();
    const hrs = Math.max(0, (Date.now() - new Date(st.updated_at)) / 36e5);
    const ago = hrs < 1 ? "under an hour ago" : hrs < 48 ? `${Math.round(hrs)} hours ago` : `${Math.round(hrs / 24)} days ago`;
    const ok = st.ok && hrs < 30;
    document.getElementById("data-status").innerHTML = `<span class="dot ${ok ? "ok" : "bad"}"></span> Listings refreshed ${ago} · ${st.listings} listings from ${st.managers} SF property managers + city lotteries · ${ok ? "all checks passing" : "a data source is having problems; showing the last good data"}. Updated every 6 hours; a bot checks the site after each update.`;
  } catch {}
})();
const tickerReady = initTicker();
bench().then(async (b) => { await initListings(b); initMap(b, allListings); await initCompare(b, SETTINGS); onTunerChange(refreshCompare); await tickerReady; }).then(route);
if (window.innerWidth < 560) { const box = document.getElementById("map-layers-box"); if (box) box.open = false; }
