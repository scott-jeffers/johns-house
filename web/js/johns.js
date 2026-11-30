// "Is it worth leaving John's House?"
//
// Every listing is compared to John's House: 3BR / 1BA, 1,400 sq ft, $4,500,
// parking included, dogs allowed, 900 block of Minnesota St in Dogpatch.
//
// Method: start from what John pays ($4,500) for what John has. For each way a
// listing differs (space, bedrooms, parking, dogs, parks, commute, building
// record, outdoor space, neighborhood) add or subtract a dollar value, scaled
// by the user's fine-tuner sliders. That's what the listing is "worth" to you
// in John's-House dollars. Compare to its real cost (rent + moving costs spread
// over a year):
//
//   score % = (worth − cost) / $4,500
//
// 0% = same deal as staying. +15% = like getting $675/mo more for your money.

export const JOHN = {
  name: "John's House",
  where: "900 block of Minnesota St, Dogpatch",
  nhood: "Potrero Hill", // DataSF's analysis neighborhood that contains Dogpatch
  lat: 37.75875, lon: -122.39061,
  rent: 4500, beds: 3, baths: 1, sqft: 1400,
  parking: true, dogs: true, large_dogs: true, outdoor: false,
  buildingScore: 100,
};

export const DEFAULTS = {
  haveDogs: true, needLargeDogs: true, // John's pitbull + malamute
  hideAffordable: true, // John earns too much to qualify for income-restricted housing
  workAddress: "", work: null, // {lat, lon, label}
  w: { commute: 1, parks: 1, space: 1, quality: 1, parking: 1, outdoor: 1, hood: 1 },
  movingCost: 3000,
  hoods: [], // preferred neighborhoods
};

const KEY = "jh-tuner";
export function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s) return { ...DEFAULTS, ...s, w: { ...DEFAULTS.w, ...(s.w || {}) } }; } catch {}
  return structuredClone(DEFAULTS);
}
export function saveSettings(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} }

let PARKS = [];
export function setParks(p) { PARKS = p; } // for Node (pipeline)
export async function loadParks() {
  if (!PARKS.length) try { PARKS = await (await fetch("data/parks.json")).json(); } catch {}
  return PARKS;
}

const km = (a, b) => {
  const R = 6371, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const walkMin = (d) => Math.round((d * 1.3 * 1000) / 80);
/** Rough door-to-door transit time (one way): 10 min walking/waiting + ~4.5 min per km. */
export const commuteMin = (from, to) => Math.round(10 + km(from, to) * 1.25 * 4.5);

/** Walk minutes to the nearest park of at least 2 acres, and whether a big (20+ acre) park is within 15 min. */
export function parkAccess(pt) {
  let near = Infinity, big = false, nearName = "";
  for (const p of PARKS) {
    const m = walkMin(km(pt, p));
    if (p.a >= 2 && m < near) { near = m; nearName = p.n; }
    if (p.a >= 20 && m <= 15) big = true;
  }
  return { near: near === Infinity ? 30 : near, big, nearName };
}

const SQFT_BY_BEDS = { 0: 480, 1: 680, 2: 950, 3: 1250, 4: 1600 };

/** Score one listing against John's House. Returns {pct, verdict, cls, dealbreaker, parts:[{label, $}]} */
export function compare(l, s) {
  const b = l.building || {};
  if (!l.rent || !b.lat) return null;
  // Affordable lotteries list a rent range by income tier; score the top of the range (conservative).
  const rent = l.affordable && l.rent_max ? l.rent_max : l.rent;
  const parts = [];
  const add = (label, dollars) => { if (Math.abs(dollars) >= 5) parts.push({ label, d: Math.round(dollars) }); };
  const pf = l.pet_flags, f = l.features || {};
  const beds = l.beds ?? 1;
  const sqft = l.sqft || SQFT_BY_BEDS[Math.min(4, Math.round(beds))];

  // pets: John's dogs come too
  let dealbreaker = null;
  if (s.haveDogs) {
    if (pf?.dogs === false) dealbreaker = "No dogs allowed";
    else if (s.needLargeDogs && pf?.large_dogs === false) add("Small dogs only: negotiate for the malamute", -350);
    else if (!pf || pf.dogs == null) add("Dog policy unknown (ask first)", -250);
    else if (pf.large_dogs) add("Large dogs OK", 0);
  }

  add(`Space: ${sqft.toLocaleString()} vs 1,400 sq ft${l.sqft ? "" : " (est.)"}`, (sqft - JOHN.sqft) * 1.6 * s.w.space);
  add(`${beds === 0 ? "Studio" : beds + " BR"} vs 3 BR`, (beds - JOHN.beds) * 300 * s.w.space);
  if (l.baths) add(`${l.baths} vs 1 bath`, (l.baths - JOHN.baths) * 200 * s.w.space);

  const park = f.parking;
  add(park ? "Parking included" : park === false ? "No parking (John's has it)" : "Parking not mentioned", (park ? 0 : park === false ? -300 : -220) * s.w.parking);
  if (f.outdoor) add("Yard / deck / outdoor space", 200 * s.w.outdoor);

  const here = { lat: b.lat, lon: b.lon };
  const pa = parkAccess(here), pj = parkAccess(JOHN);
  add(`Park ${pa.near} min walk (John's: ${pj.near})`, Math.max(-300, Math.min(300, (pj.near - pa.near) * 15)) * s.w.parks);
  if (pa.big !== pj.big) add(pa.big ? "Big park within 15 min" : "No big park nearby", (pa.big ? 120 : -120) * s.w.parks);

  if (s.work) {
    const cl = commuteMin(here, s.work), cj = commuteMin(JOHN, s.work);
    // 2 trips/day, 21 days/month, your time at ~$25/hr
    add(`Commute ~${cl} min vs ~${cj} min`, (cj - cl) * 2 * 21 * (25 / 60) * s.w.commute);
  }

  if (b.score != null) add(`Building record ${b.grade} (John's: A)`, (b.score - JOHN.buildingScore) * 8 * s.w.quality);

  if (s.hoods?.length) {
    const inPref = s.hoods.includes(b.nhood);
    add(inPref ? `In a preferred neighborhood (${b.nhood})` : `Not a preferred neighborhood`, (inPref ? 250 : -250) * s.w.hood);
  }

  const worth = JOHN.rent + parts.reduce((t, p) => t + p.d, 0);
  const moving = s.movingCost / 12;
  const cost = rent + moving;
  const pct = Math.round(((worth - cost) / JOHN.rent) * 100);
  parts.push({ label: `Rent $${rent.toLocaleString()}${l.affordable && l.rent_max ? " (top of range; income limits apply)" : ""} vs $4,500`, d: JOHN.rent - rent });
  if (moving) parts.push({ label: `Moving costs ($${s.movingCost.toLocaleString()} over 12 mo)`, d: -Math.round(moving) });
  parts.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));

  let verdict, cls;
  if (dealbreaker) { verdict = `Dealbreaker: ${dealbreaker.toLowerCase()}`; cls = "bad"; }
  else if (pct >= 10) { verdict = "Worth moving"; cls = "good"; }
  else if (pct >= 0) { verdict = "Slightly better than John's"; cls = "ok"; }
  else if (pct >= -10) { verdict = "Stay at John's"; cls = "warn"; }
  else { verdict = "John's is much better"; cls = "bad"; }
  return { pct: dealbreaker ? Math.min(pct, -50) : pct, rawPct: pct, verdict, cls, dealbreaker, parts };
}

export function pctLabel(c) {
  if (!c) return "—";
  if (c.dealbreaker) return "✕ No dogs";
  const p = Math.max(-99, c.pct);
  return p > 0 ? `+${p}%` : `${p}%`;
}
export function scoreColor(c) {
  if (!c) return "#999";
  if (c.dealbreaker) return "#7a1d16";
  const t = Math.max(-1, Math.min(1, c.pct / 30));
  return t >= 0 ? `hsl(145, ${40 + t * 25}%, ${48 - t * 14}%)` : `hsl(8, ${45 - t * 25}%, ${52 + t * 8}%)`;
}

// ---------------- fine-tuner UI ----------------
const SLIDERS = [
  ["commute", "Commute to work"], ["parks", "Parks & dog walking"], ["space", "Space (sq ft, bedrooms)"],
  ["quality", "Building record"], ["parking", "Parking"], ["outdoor", "Yard / outdoor space"], ["hood", "Preferred neighborhoods"],
];

export function renderTuner(el, s, hoods, onChange, geocode) {
  const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  el.innerHTML = `
    <div class="tuner-grid">
      <div>
        <h4>How much does each thing matter to you?</h4>
        ${SLIDERS.map(([k, label]) => `<label class="slider"><span>${label}</span><input type="range" min="0" max="2" step="0.25" data-w="${k}" value="${s.w[k]}"/><b data-wv="${k}">${weightWord(s.w[k])}</b></label>`).join("")}
      </div>
      <div>
        <h4>Your situation</h4>
        <label class="cb"><input type="checkbox" data-t="haveDogs" ${s.haveDogs ? "checked" : ""}/> I'm bringing dogs (John's pitbull &amp; malamute)</label>
        <label class="cb"><input type="checkbox" data-t="needLargeDogs" ${s.needLargeDogs ? "checked" : ""}/> Need large dogs allowed</label>
        <label class="stack">Work / school address (SF)
          <span class="row"><input id="work-addr" placeholder="e.g. 1 Market St" value="${esc(s.workAddress)}"/><button type="button" class="btn small" id="work-set">Set</button></span>
          <span class="muted small" id="work-msg">${s.work ? `Commute measured to ${esc(s.work.label)}` : "Optional: adds commute to the score"}</span>
        </label>
        <label class="stack">Moving costs (one-time) <span class="row"><input type="number" step="250" min="0" data-t="movingCost" value="${s.movingCost}"/></span><span class="muted small">Spread over a year and counted against every move.</span></label>
        <h4>Preferred neighborhoods</h4>
        <div class="hood-checks">${hoods.map((h) => `<label class="cb"><input type="checkbox" data-hood="${esc(h)}" ${s.hoods.includes(h) ? "checked" : ""}/> ${esc(h)}</label>`).join("")}</div>
        <button type="button" class="btn small ghost" id="tuner-reset">Reset to defaults</button>
      </div>
    </div>`;
  const fire = () => { saveSettings(s); onChange(s); };
  el.querySelectorAll("[data-w]").forEach((r) => r.addEventListener("input", () => { s.w[r.dataset.w] = +r.value; el.querySelector(`[data-wv="${r.dataset.w}"]`).textContent = weightWord(+r.value); fire(); }));
  el.querySelectorAll("[data-t]").forEach((i) => i.addEventListener("change", () => { s[i.dataset.t] = i.type === "checkbox" ? i.checked : +i.value; fire(); }));
  el.querySelectorAll("[data-hood]").forEach((i) => i.addEventListener("change", () => { s.hoods = [...el.querySelectorAll("[data-hood]:checked")].map((x) => x.dataset.hood); fire(); }));
  el.querySelector("#tuner-reset").addEventListener("click", () => { Object.assign(s, structuredClone(DEFAULTS)); renderTuner(el, s, hoods, onChange, geocode); fire(); });
  el.querySelector("#work-set").addEventListener("click", async () => {
    const v = el.querySelector("#work-addr").value.trim(), msg = el.querySelector("#work-msg");
    if (!v) { s.work = null; s.workAddress = ""; msg.textContent = "Commute off"; fire(); return; }
    msg.textContent = "Finding that address…";
    try {
      const hit = await geocode(v);
      if (!hit) { msg.textContent = "Couldn't find that SF address."; return; }
      s.work = { lat: hit.lat, lon: hit.lon, label: hit.label }; s.workAddress = v;
      msg.textContent = `Commute measured to ${hit.label}`; fire();
    } catch (e) { msg.textContent = e.message; }
  });
}
function weightWord(v) { return v === 0 ? "ignore" : v < 0.75 ? "a little" : v <= 1.25 ? "normal" : v < 1.75 ? "a lot" : "most"; }
