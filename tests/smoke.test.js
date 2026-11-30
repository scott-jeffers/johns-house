// Live smoke test: resolves real SF addresses and builds full report cards.
// Run: npm test   (needs internet; hits DataSF + FEMA)
import { findAddress, normalizeAddress } from "../web/js/datasf.js";
import { buildReport } from "../web/js/report.js";
import assert from "node:assert/strict";

assert.equal(normalizeAddress("1440 Sacramento Street, San Francisco, CA 94109"), "1440 SACRAMENTO ST");
assert.equal(normalizeAddress("500 3rd St Apt 4"), "500 03RD ST");

for (const q of ["1440 Sacramento St", "2001 Mission Street", "1000 3rd St", "2000 Mission St"]) {
  const hits = await findAddress(q);
  assert.ok(hits.length > 0, `no parcel for ${q}`);
  const r = await buildReport(hits[0]);
  console.log(`${hits[0].address} [${hits[0].block}/${hits[0].lot}] grade ${r.grade} (${r.score}) units=${r.units}`,
    `complaints3=${r.complaints3.length} openNOV=${r.openNovs} evict3=${r.evict3.length} stops=${r.stops.length}`,
    `bart=${r.bart.name} trees=${r.trees} flood=${r.flood?.zone} rents=${JSON.stringify(Object.fromEntries(Object.entries(r.nearbyRents).map(([k,v])=>[k,v.median])))}`);
  if (r.errors.length) console.log("  errors:", r.errors);
  assert.equal(r.errors.length, 0);
}
console.log("ok");
