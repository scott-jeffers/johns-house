// Grade every listing's building with the same report-card code the website uses,
// and compare its rent to what new tenants actually pay nearby.
//
// In:  data/listings_raw.json, web/data/rent_benchmarks.json
// Out: web/data/listings.json (what the Listings tab shows)
// Cache: data/grade_cache.json (per parcel, refreshed after 7 days)
//
// Run: node pipeline/listings/grade_listings.js
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { findAddress, soql } from "../../web/js/datasf.js";
import { buildReport } from "../../web/js/report.js";
import { compare, DEFAULTS, setParks } from "../../web/js/johns.js";

const ROOT = new URL("../../", import.meta.url).pathname;
const raw = JSON.parse(readFileSync(ROOT + "data/listings_raw.json", "utf8"));
const bench = JSON.parse(readFileSync(ROOT + "web/data/rent_benchmarks.json", "utf8"));
const cachePath = ROOT + "data/grade_cache.json";
const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
const addrCache = {};
const today = new Date().toISOString().slice(0, 10);
const CACHE_V = 2; // bump when the graded fields change
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);

const bedsKey = (b) => (b == null ? null : b === 0 ? "Studio" : b >= 4 ? "4BR+" : `${Math.round(b)}BR`);

async function gradeAddress(full) {
  const street = full.split(/,\s*San Francisco/i)[0];
  if (addrCache[street] !== undefined) return addrCache[street];
  return (addrCache[street] = gradeAddressInner(street));
}

async function gradeAddressInner(street) {
  let result = null;
  try {
    const hits = await findAddress(street);
    const hit = hits.find((h) => !h.approx);
    if (hit) {
      const c = cache[hit.parcel_number];
      if (c && c.v === CACHE_V && daysBetween(c.graded, today) < 14) result = c;
      else {
        const r = await buildReport(hit);
        const yr = parseInt(r.assessor.year_property_built, 10) || null;
        result = {
          v: CACHE_V, graded: today, parcel: hit.parcel_number, address: hit.address, nhood: hit.nhood,
          lat: hit.lat, lon: hit.lon, grade: r.grade, score: r.score,
          reasons: r.reasons.slice(0, 3).map((x) => x.why),
          units: r.units, built: yr,
          rentControlLikely: r.rentControl.likely, rentControl: r.rentControl.status, rentControlLabel: r.rentControl.label,
          complaints3: r.complaints3.length, openNovs: r.openNovs,
          bart: r.bart.name, bartMin: Math.max(1, Math.round((r.bart.m * 1.3) / 80)),
          muniStops: r.stops.length, flood: r.flood?.zone ?? null,
        };
        cache[hit.parcel_number] = result;
      }
    }
  } catch (e) {
    console.error(`  ! ${street}: ${e.message}`);
  }
  return result;
}

// Buildings with income-restricted units (MOHCD portfolio + current DAHLIA lotteries), to flag
// market-looking listings that may actually be BMR units.
const affordableSites = [];
try {
  const rows = await soql("affordable", "SELECT development_name, latitude, longitude WHERE tenure != 'Ownership' AND latitude IS NOT NULL LIMIT 3000");
  for (const r of rows) affordableSites.push({ name: r.development_name, lat: +r.latitude, lon: +r.longitude });
} catch (e) { console.error("  ! affordable portfolio:", e.message); }
const near = (a, b) => Math.abs(a.lat - b.lat) < 0.00025 && Math.abs(a.lon - b.lon) < 0.0003; // ~25 m

// grade unique addresses 4 at a time (Socrata throttles bursts; datasf.js retries)
const uniq = [...new Set(raw.listings.map((l) => l.address_full))];
let done = 0;
async function worker() { while (uniq.length) { const a = uniq.shift(); await gradeAddress(a); if (++done % 50 === 0) console.error(`  graded ${done} addresses`); } }
await Promise.all([worker(), worker(), worker(), worker()]);

const out = [];
let i = 0;
for (const l of raw.listings) {
  i++;
  const g = await gradeAddress(l.address_full);
  const key = bedsKey(l.beds);
  const hood = g?.nhood;
  const b = (hood && bench.neighborhoods[hood]?.[key]) || bench.neighborhoods["All San Francisco"]?.[key];
  const prices = l.price_history || [];
  if (g) for (const x of raw.listings) if (x.affordable && x.source === "dahlia" && x.address_full.split(",")[0].toUpperCase().replace(/\.$/, "").startsWith(g.address.split(" ").slice(0, 2).join(" "))) { g.affordableSite = g.affordableSite || "City affordable-housing lottery building"; }
  if (g && !g.affordableSite) { const site = affordableSites.find((s) => near(s, g)); if (site) g.affordableSite = site.name; }
  out.push({
    ...l,
    price_history: undefined,
    beds_label: key,
    days_listed: l.first_seen ? daysBetween(l.first_seen, today) : 0,
    price_drop: prices.length > 1 && prices.at(-1)[1] < prices[0][1] ? prices[0][1] - prices.at(-1)[1] : 0,
    market_median: b?.median ?? null,
    vs_market: b && l.rent ? Math.round(((l.rent - b.median) / b.median) * 100) : null,
    building: g,
  });
}

// John's House: the baseline everything is compared against (900 block of Minnesota St, Dogpatch).
const john = await gradeAddress("932 Minnesota St, San Francisco, CA") // stand-in address for the 900 block;

writeFileSync(cachePath, JSON.stringify(cache));
writeFileSync(ROOT + "web/data/listings.json", JSON.stringify({ updated: today, count: out.length, john_building: john, listings: out }, null, 1));
// ---- live daily ticker readings (default Fine-tuner settings, market-rate homes only) ----
setParks(JSON.parse(readFileSync(ROOT + "web/data/parks.json", "utf8")));
const market = out.filter((l) => !l.affordable && l.building && l.rent);
const scored = market.map((l) => ({ l, c: compare(l, DEFAULTS) })).filter((x) => x.c);
const ok = scored.filter((x) => !x.c.dealbreaker);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const best = ok.sort((a, b) => b.c.pct - a.c.pct)[0];
const reading = {
  date: today,
  listings: market.length,
  beating: ok.filter((x) => x.c.pct > 0).length,
  best_pct: best ? best.c.pct : null,
  best_title: best ? `${best.l.beds_label} · ${best.l.building.nhood} · $${best.l.rent}` : null,
  median_pct: med(ok.map((x) => x.c.pct)),
  dogs_ok_share: market.length ? Math.round((100 * market.filter((l) => l.pet_flags?.dogs).length) / market.length) : null,
  median_3br_asking: med(market.filter((l) => l.beds === 3).map((l) => l.rent)),
};
const dailyPath = ROOT + "data/ticker_daily.json";
const daily = (existsSync(dailyPath) ? JSON.parse(readFileSync(dailyPath, "utf8")) : []).filter((d) => d.date !== today);
daily.push(reading);
writeFileSync(dailyPath, JSON.stringify(daily, null, 0));
console.error("ticker reading:", JSON.stringify(reading));

const graded = out.filter((x) => x.building).length;
console.error(`wrote web/data/listings.json: ${out.length} listings, ${graded} matched to a city parcel`);
