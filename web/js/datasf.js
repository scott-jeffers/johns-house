// Thin client for DataSF (Socrata SODA API). Every query runs live in the
// browser: no backend, no keys, CORS-enabled, free.
// Dataset IDs were checked against data.sfgov.org in Nov 2026.

export const DATASETS = {
  addresses: { id: "ramy-di5m", name: "Enterprise Addressing System (addresses + parcels)" },
  assessor: { id: "wv5m-vpq2", name: "Assessor secured property tax rolls" },
  dbiComplaints: { id: "gm2e-bten", name: "DBI complaints (all divisions)" },
  dbiViolations: { id: "nbtm-fbw5", name: "DBI notices of violation" },
  fireViolations: { id: "4zuq-2cbe", name: "Fire Department violations" },
  evictions: { id: "5cei-gny5", name: "Rent Board eviction notices" },
  permits: { id: "i98e-djp9", name: "DBI building permits" },
  softStory: { id: "beah-shgi", name: "Soft-story seismic program" },
  cases311: { id: "vw6y-z8j6", name: "311 cases" },
  rentInventory: { id: "gdc7-dmcn", name: "Rent Board housing inventory (reported rents)" },
  muniStops: { id: "i28k-bkz6", name: "Muni stops" },
  trees: { id: "tkzw-k3nq", name: "Street tree inventory" },
  affordable: { id: "pyxv-n29e", name: "MOHCD affordable housing portfolio" },
};

const BASE = "https://data.sf.gov/resource/";

export async function soql(datasetKey, query) {
  const id = DATASETS[datasetKey].id;
  const url = `${BASE}${id}.json?$query=${encodeURIComponent(query)}`;
  let res;
  // Unauthenticated Socrata requests get throttled under bursts (425/429/503): back off and retry.
  for (let attempt = 0; attempt < 5; attempt++) {
    const headers = { Accept: "application/json" };
    const tok = typeof process !== "undefined" && process.env?.SOCRATA_APP_TOKEN; // pipeline only
    if (tok) headers["X-App-Token"] = tok;
    res = await fetch(url, { headers });
    if (![425, 429, 500, 502, 503, 504].includes(res.status)) break;
    await new Promise((r) => setTimeout(r, 600 * 2 ** attempt + Math.random() * 400));
  }
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).message || ""; } catch {}
    throw new Error(`${DATASETS[datasetKey].name}: HTTP ${res.status} ${detail}`.trim());
  }
  return res.json();
}

/** Escape a value for a SoQL string literal. */
export const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function yearsAgo(n) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().slice(0, 10);
}

// ---------- Address normalization ----------
const SUFFIX = {
  STREET: "ST", AVENUE: "AVE", BOULEVARD: "BLVD", DRIVE: "DR", ROAD: "RD", PLACE: "PL",
  COURT: "CT", TERRACE: "TER", LANE: "LN", WAY: "WAY", ALLEY: "ALY", CIRCLE: "CIR",
  HIGHWAY: "HWY", PLAZA: "PLZ", SQUARE: "SQ",
};
const ORDINAL = {
  FIRST: "01ST", SECOND: "02ND", THIRD: "03RD", FOURTH: "04TH", FIFTH: "05TH", SIXTH: "06TH",
  SEVENTH: "07TH", EIGHTH: "08TH", NINTH: "09TH",
};

export function normalizeAddress(input) {
  let s = input.toUpperCase().trim();
  s = s.replace(/,?\s*(SAN FRANCISCO|SF)\b.*$/, ""); // drop city/state/zip
  s = s.replace(/,?\s*(#|APT\.?|UNIT|STE\.?|SUITE)\s*\S+$/, ""); // drop unit
  s = s.replace(/\s+-\s*\w+$/, ""); // "901 TENNESSEE STREET - 402"
  s = s.replace(/^(\d+)\s*-\s*\d+\b/, "$1"); // "3235-3237 16TH ST"
  s = s.replace(/^(\d+)[A-Z]\b/, "$1"); // "1940A JEFFERSON"
  s = s.replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  const parts = s.split(" ").map((w) => SUFFIX[w] || ORDINAL[w] || w);
  // EAS pads numbered streets: 3RD -> 03RD (for 1-9 only)
  return parts
    .map((w, i) => (i > 0 && /^[1-9](ST|ND|RD|TH)$/.test(w) ? "0" + w : w))
    .join(" ");
}

/** Find parcels matching a typed address. Returns unique buildings. */
export async function findAddress(input) {
  const norm = normalizeAddress(input);
  const m = norm.match(/^(\d+)\s+(.+)$/);
  if (!m) throw new Error("Please include a street number, e.g. 1440 Sacramento St");
  const [, num, street] = m;
  const firstWord = street.split(" ")[0];
  const cols = "address, address_number, street_name, street_type, block, lot, parcel_number, eas_baseid, nhood, zip_code, latitude, longitude";
  let rows = await soql(
    "addresses",
    `SELECT ${cols} WHERE address like ${lit(`${num} ${firstWord}%`)} AND parcel_number IS NOT NULL LIMIT 50`
  );
  // Prefer rows that match the full street text
  const exact = rows.filter((r) => r.address.startsWith(`${num} ${street}`));
  if (exact.length) rows = exact;
  let approx = false;
  if (!rows.length) {
    // No such number: suggest nearby numbers on the same street
    approx = true;
    rows = await soql(
      "addresses",
      `SELECT ${cols} WHERE street_name = ${lit(firstWord)} AND address_number::number BETWEEN ${+num - 40} AND ${+num + 40} AND parcel_number IS NOT NULL AND unit_number IS NULL LIMIT 40`
    );
  }
  const seen = new Map();
  for (const r of rows) {
    const key = r.parcel_number;
    if (!seen.has(key) || r.address.length < seen.get(key).address.length) seen.set(key, r);
  }
  return [...seen.values()]
    .map((r) => ({ ...r, approx, lat: parseFloat(r.latitude), lon: parseFloat(r.longitude) }))
    .sort((x, y) => Math.abs(x.address_number - num) - Math.abs(y.address_number - num))
    .slice(0, 8);
}
