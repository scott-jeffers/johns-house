// Builds a building report card from live DataSF data.
import { soql, lit, yearsAgo } from "./datasf.js?v=b108a17b";

// BART stations in / next to SF (lat, lon). Static: stations don't move.
export const BART = [
  ["Embarcadero", 37.79293, -122.39702],
  ["Montgomery St", 37.78937, -122.40141],
  ["Powell St", 37.78444, -122.40793],
  ["Civic Center", 37.77952, -122.41389],
  ["16th St Mission", 37.76506, -122.41969],
  ["24th St Mission", 37.75247, -122.41847],
  ["Glen Park", 37.73306, -122.43384],
  ["Balboa Park", 37.72161, -122.44741],
  ["Daly City", 37.70612, -122.46906],
];

export function metersBetween(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Street-grid walking is ~1.3x straight line; 80 m/min walking pace.
export const walkMinutes = (m) => Math.max(1, Math.round((m * 1.3) / 80));

// DBI complaint text is free-form; sort it into categories tenants care about.
export const COMPLAINT_CATEGORIES = [
  ["Admin (boiler permit renewal)", /renew boiler permit/i],
  ["Heat / hot water", /\b(no heat|heat(ing|er)?\b|hot water|boiler|radiator|furnace)/i],
  ["Pests", /(insect|rodent|roach|cockroach|bed ?bug|mice|mouse|\brats?\b|vermin|pest)/i],
  ["Leaks / mold / plumbing", /(mold|mildew|leak|water damage|sewer|sewage|plumb|toilet|drain|flood)/i],
  ["Fire safety / exits", /(smoke (detector|alarm)|fire|egress|exit|sprinkler|extinguisher|carbon monoxide)/i],
  ["Electrical", /(electric|wiring|outlet|breaker|power)/i],
  ["Structural / unsafe", /(unsafe|structural|collapse|crack|foundation|stair|railing|balcon|deck|seismic)/i],
  ["Work without permit", /(without (a )?permit|no permit|illegal (unit|work|construction)|unpermitted)/i],
  ["Garbage / sanitation", /(garbage|trash|refuse|sanitation|filth|debris)/i],
  ["Locks / doors / security", /(lock|door|security|gate|intercom|window)/i],
  ["Elevator", /elevator/i],
];
export function categorize(text) {
  for (const [name, re] of COMPLAINT_CATEGORIES) if (re.test(text || "")) return name;
  return "Other";
}
/** Strip the intake-form boilerplate ("Date last observed: ...; floor: ...;") */
export function cleanComplaint(text) {
  let t = String(text || "");
  t = t.replace(/(date last observed|time last observed|identity of person performing the work|floor|unit|exact location):[^;]*;?/gi, " ");
  t = t.replace(/building type:\s*\S+/gi, " ").replace(/\s+/g, " ").trim();
  return t || "(no description)";
}

const safe = (p) => p.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, e: e.message }));

export function normalizeBeds(raw) {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s.includes("studio") || s.startsWith("0") || s.startsWith("zero")) return "Studio";
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  for (const [w, n] of Object.entries(words)) if (s.startsWith(w)) return n < 4 ? `${n}BR` : "4BR+";
  const m = s.match(/^(\d+)/);
  if (m) { const n = +m[1]; return n === 0 ? "Studio" : n < 4 ? `${n}BR` : "4BR+"; }
  return null;
}
export function bucketMid(raw) {
  if (!raw) return null;
  const nums = (raw.replace(/,/g, "").match(/\d+/g) || []).map(Number);
  if (!nums.length || nums[0] === 0) return null;
  if (raw.includes("+")) return nums[0] + 500;
  return nums.length > 1 ? (nums[0] + nums[1]) / 2 : nums[0];
}
function weightedMedian(pairs) {
  pairs.sort((a, b) => a[0] - b[0]);
  const total = pairs.reduce((s, p) => s + p[1], 0);
  let run = 0;
  for (const [v, c] of pairs) { run += c; if (run >= total / 2) return v; }
  return null;
}

/** "1440 SACRAMENTO ST" -> "1400 BLOCK OF SACRAMENTO" (how eviction notices are geocoded) */
function evictionBlock(addr) {
  const blockNum = Math.floor(parseInt(addr.address_number, 10) / 100) * 100;
  const street = addr.street_name.replace(/^0(\d)/, "$1"); // 03RD -> 3RD
  return `${blockNum} BLOCK OF ${street}`;
}

/**
 * SF rent control (limits on yearly increases) generally covers rental units in buildings first
 * occupied before June 13, 1979. Costa-Hawkins (state law) exempts condos and single-family homes,
 * and newer buildings are exempt. Eviction protections can still apply; the Rent Board decides.
 */
export function rentControlStatus(a, parcelUnits, isCondo) {
  const yr = parseInt(a.year_property_built, 10) || null;
  const use = (a.use_definition || "").toLowerCase();
  const approx = yr === 1900; // the assessor often records 1900 when the real year is unknown
  if (!yr) return { status: "unknown", likely: false, label: "Rent control unknown", why: "No construction year on record." };
  if (yr >= 1979) return { status: "exempt-new", likely: false, label: "Not rent-controlled (newer building)", why: `Built ${yr}, after SF rent control's 1979 cutoff.` };
  if (isCondo || /condo/.test(use)) return { status: "exempt-condo", likely: false, label: "Condo: rent increases not capped", why: "Condos are exempt from SF rent increase limits under state law (Costa-Hawkins), though eviction protections may still apply." };
  if (parcelUnits <= 1 || /single family/.test(use)) return { status: "exempt-sfh", likely: false, label: "Single-family: rent increases not capped", why: "Single-family homes are exempt from SF rent increase limits under state law (Costa-Hawkins), though eviction protections may still apply." };
  return { status: "likely", likely: true, approx, label: approx ? "Likely rent-controlled (year approx.)" : "Likely rent-controlled", why: `${approx ? "Old building (exact year unknown)" : `Built ${yr}`}, ${parcelUnits} units, not a condo. SF rent control caps yearly increases (usually 1-3%).` };
}

export async function buildReport(addr) {
  const { block, lot, lat, lon } = addr;
  const where = `block = ${lit(block)} AND lot = ${lit(lot)}`;
  // Condo buildings have one parcel per unit, so also match the street address.
  const bldg = `((${where}) OR (street_number = ${lit(addr.address_number)} AND upper(street_name) = ${lit(addr.street_name)}))`;
  const since5 = yearsAgo(5), since3 = yearsAgo(3), since1 = yearsAgo(1), since2 = yearsAgo(2);
  const lotNoZeros = String(parseInt(lot, 10));
  const dLat = 100 / 111000, dLon = 100 / 88000; // ~100 m box for trees

  const [easUnits, assessor, complaints, novs, fire, evictions, permits, soft, near311, rentNear, muni, trees, affordable] =
    await Promise.all([
      safe(soql("addresses", `SELECT count(*) AS c WHERE eas_baseid = ${lit(addr.eas_baseid)} AND unit_number IS NOT NULL`)),
      safe(soql("assessor", `SELECT closed_roll_year, use_definition, year_property_built, number_of_units, number_of_stories, number_of_bedrooms, construction_type, current_sales_date, property_area WHERE ${where} ORDER BY closed_roll_year DESC LIMIT 1`)),
      safe(soql("dbiComplaints", `SELECT complaint_number, date_filed, complaint_description, status, nov_type, assigned_division, unit WHERE ${bldg} AND date_filed >= ${lit(since5)} ORDER BY date_filed DESC LIMIT 300`)),
      safe(soql("dbiViolations", `SELECT complaint_number, date_filed, nov_category_description, item, status, unsafe_building, work_without_permit WHERE ${bldg} AND date_filed >= ${lit(since5)} ORDER BY date_filed DESC LIMIT 500`)),
      safe(soql("fireViolations", `SELECT violation_date, violation_item_description, status, address WHERE within_circle(location, ${lat}, ${lon}, 20) AND violation_date >= ${lit(since5)} ORDER BY violation_date DESC LIMIT 200`)),
      safe(soql("evictions", `SELECT eviction_id, file_date, non_payment, breach, nuisance, owner_move_in, ellis_act_withdrawal, demolition, capital_improvement, substantial_rehab, condo_conversion, other_cause WHERE upper(address) like ${lit(evictionBlock(addr) + " %")} AND file_date >= ${lit(since5)} ORDER BY file_date DESC LIMIT 500`)),
      safe(soql("permits", `SELECT permit_number, filed_date, description, status, estimated_cost, permit_type_definition WHERE ${bldg} AND filed_date >= ${lit(yearsAgo(10))} ORDER BY filed_date DESC LIMIT 100`)),
      safe(soql("softStory", `SELECT status, tier WHERE block = ${lit(block)} AND (lot = ${lit(lot)} OR lot = ${lit(lotNoZeros)}) LIMIT 1`)),
      safe(soql("cases311", `SELECT service_name, count(*) AS c WHERE within_circle(point, ${lat}, ${lon}, 150) AND requested_datetime >= ${lit(since1)} GROUP BY service_name ORDER BY c DESC LIMIT 12`)),
      safe(soql("rentInventory", `SELECT bedroom_count, monthly_rent, count(*) AS c WHERE within_circle(point, ${lat}, ${lon}, 500) AND occupancy_type = 'Occupied by non-owner' AND occupancy_or_vacancy_date >= ${lit(since2)} GROUP BY bedroom_count, monthly_rent LIMIT 2000`)),
      safe(soql("muniStops", `SELECT stopname, latitude, longitude WHERE within_circle(shape, ${lat}, ${lon}, 400) LIMIT 200`)),
      safe(soql("trees", `SELECT count(*) AS c WHERE latitude::number BETWEEN ${lat - dLat} AND ${lat + dLat} AND longitude::number BETWEEN ${lon - dLon} AND ${lon + dLon}`)),
      safe(soql("affordable", `SELECT development_name, marketing_address, total_project_units, housing_program_program_name, latitude, longitude WHERE within_circle(location, ${lat}, ${lon}, 800) AND tenure != 'Ownership' LIMIT 50`)),
    ]);

  const flood = await safe(floodZone(lat, lon));

  // ----- derive -----
  const a = assessor.ok ? assessor.v[0] || {} : {};
  const assessorUnits = Math.round(parseFloat(a.number_of_units || "0"));
  const addressUnits = easUnits.ok ? +(easUnits.v[0]?.c || 0) : 0;
  const units = Math.max(1, assessorUnits, addressUnits);
  const isCondo = addressUnits > 1 && assessorUnits <= 1;
  const unitsUnknown = assessorUnits === 0 && addressUnits === 0; // e.g. brand-new buildings
  const rentControl = rentControlStatus(a, assessorUnits, isCondo);
  const C = complaints.ok ? complaints.v : [];
  const N = novs.ok ? novs.v : [];
  const F = fire.ok ? fire.v : [];
  const E = evictions.ok ? evictions.v : [];

  for (const c of C) { c.category = categorize(c.complaint_description); c.clean = cleanComplaint(c.complaint_description); }
  const isAdmin = (c) => c.category.startsWith("Admin");
  const complaints3 = C.filter((c) => c.date_filed >= since3 && !isAdmin(c));
  const openComplaints = C.filter((c) => !isAdmin(c) && c.status && c.status.toLowerCase() === "active");
  const novIds3 = new Set(N.filter((n) => n.date_filed >= since3).map((n) => n.complaint_number));
  const openNovs = new Set(N.filter((n) => n.status === "active").map((n) => n.complaint_number));
  const unsafe = N.some((n) => n.unsafe_building === true || n.unsafe_building === "true");
  const openFire = F.filter((f) => f.status && !/abated|closed|complied/i.test(f.status));
  const evict3 = E.filter((e) => e.file_date >= since3);

  const evictTypes = {};
  const label = { non_payment: "Non-payment", breach: "Breach of lease", nuisance: "Nuisance", owner_move_in: "Owner move-in", ellis_act_withdrawal: "Ellis Act (leaving rental market)", demolition: "Demolition", capital_improvement: "Capital improvement", substantial_rehab: "Substantial rehab", condo_conversion: "Condo conversion", other_cause: "Other" };
  for (const e of E) for (const k of Object.keys(label)) if (e[k] === true) evictTypes[label[k]] = (evictTypes[label[k]] || 0) + 1;
  const noFault = E.filter((e) => e.owner_move_in || e.ellis_act_withdrawal || e.demolition || e.capital_improvement || e.substantial_rehab || e.condo_conversion).length;

  const softRow = soft.ok ? soft.v[0] : null;
  const softDone = softRow ? /complete|cfc/i.test(softRow.status) : null;

  // complaint topics
  const topics = {};
  for (const c of C) if (!isAdmin(c)) topics[c.category] = (topics[c.category] || 0) + 1;

  // ----- grade (transparent, documented in README) -----
  const reasons = [];
  let score = 100;
  const pen = (pts, why) => { if (pts > 0) { score -= pts; reasons.push({ pts, why }); } };
  const per10 = (complaints3.length / units) * 10;
  if (unitsUnknown) pen(Math.min(10, complaints3.length * 2), `${complaints3.length} building complaints in 3 years (unit count unknown)`);
  else pen(Math.min(30, Math.round(per10 * 4)), `${complaints3.length} building complaints in 3 years (${per10.toFixed(1)} per 10 units)`);
  pen(Math.min(25, openNovs.size * 5), `${openNovs.size} open notice(s) of violation`);
  pen(Math.min(10, Math.max(0, novIds3.size - openNovs.size) * 2), `${novIds3.size} notice(s) of violation issued in 3 years`);
  if (unsafe) pen(15, "A violation flagged the building as unsafe");
  pen(Math.min(15, openFire.length * 3), `${openFire.length} unresolved fire code violation(s)`);
  if (softRow && !softDone) pen(10, `Soft-story seismic retrofit not complete (${softRow.status})`);
  pen(Math.min(10, evict3.length), `${evict3.length} eviction notice(s) filed on this block in 3 years`);
  score = Math.max(0, score);
  const grade = score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "F";

  // ----- nearby rents -----
  const rentByBeds = {};
  if (rentNear.ok) for (const r of rentNear.v) {
    const b = normalizeBeds(r.bedroom_count), mid = bucketMid(r.monthly_rent);
    if (!b || !mid) continue;
    (rentByBeds[b] ||= []).push([mid, +r.c]);
  }
  const nearbyRents = Object.fromEntries(
    Object.entries(rentByBeds).map(([b, pairs]) => [b, { n: pairs.reduce((s, p) => s + p[1], 0), median: weightedMedian(pairs) }])
  );

  // ----- transit -----
  const here = [lat, lon];
  const stops = (muni.ok ? muni.v : []).map((s) => ({ name: s.stopname, lat: +s.latitude, lon: +s.longitude, m: metersBetween(here, [+s.latitude, +s.longitude]) })).sort((x, y) => x.m - y.m);
  const stopNames = [...new Set(stops.map((s) => s.name.split(/\s[NSEW]{1,2}-/)[0]))];
  const bart = BART.map(([name, la, lo]) => ({ name, m: metersBetween(here, [la, lo]) })).sort((x, y) => x.m - y.m)[0];

  return {
    addr, units, isCondo, unitsUnknown, rentControl, assessor: a, grade, score, reasons,
    complaints: C, complaints3, openComplaints, topics,
    novs: N, openNovs: openNovs.size, novs3: novIds3.size, unsafe,
    fire: F, openFire,
    evictions: E, evict3, evictTypes, noFault, evictionBlock: evictionBlock(addr),
    permits: permits.ok ? permits.v : [],
    soft: softRow, softDone,
    near311: near311.ok ? near311.v : [],
    nearbyRents,
    stops, stopNames, bart,
    trees: trees.ok ? +(trees.v[0]?.c || 0) : null,
    affordable: affordable.ok ? affordable.v : [],
    flood: flood.ok ? flood.v : null,
    errors: [easUnits, assessor, complaints, novs, fire, evictions, permits, soft, near311, rentNear, muni, trees, affordable, flood].filter((x) => !x.ok).map((x) => x.e),
  };
}

/** FEMA National Flood Hazard Layer (free ArcGIS REST, CORS-enabled). */
async function floodZone(lat, lon) {
  const url = `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=FLD_ZONE,ZONE_SUBTY&returnGeometry=false&f=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`FEMA flood map: HTTP ${res.status}`);
  const j = await res.json();
  const f = j.features?.[0]?.attributes;
  if (!f) return { zone: "Not mapped", risky: false };
  const risky = /^(A|V)/.test(f.FLD_ZONE);
  return { zone: f.FLD_ZONE, subtype: f.ZONE_SUBTY, risky };
}
