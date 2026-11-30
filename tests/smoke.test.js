// Live smoke test: resolves real SF addresses and builds full report cards.
// Run: npm test   (needs internet; hits DataSF + FEMA)
import { findAddress, normalizeAddress } from "../web/js/datasf.js";
import { buildReport } from "../web/js/report.js";
import assert from "node:assert/strict";
import { parseListingText, parsePets } from "../web/js/listings.js";
assert.deepEqual(parsePets("Cats allowed, Small dogs allowed"), { cats: true, dogs: true, large_dogs: false });
assert.deepEqual(parsePets("cats are OK - purrr | dogs are OK - wooof"), { cats: true, dogs: true, large_dogs: null });
assert.equal(parsePets("Sunny 1BR"), null);

const pl = parseListingText("$3,100 / 2br - 900ft2 - Bright flat\nAddress: 1340 9th Ave\nhttps://sfbay.craigslist.org/sfc/apa/d/x/1.html");
assert.deepEqual([pl.rent, pl.beds, pl.sqft, pl.address, pl.url], [3100, 2, 900, "1340 9th Ave", "https://sfbay.craigslist.org/sfc/apa/d/x/1.html"]);
assert.equal(parseListingText("Charming studio, $2,195/mo at 345 6th St").beds, 0);
assert.equal(normalizeAddress("901 Tennessee Street - 402, San Francisco, CA 94107"), "901 TENNESSEE ST");
assert.equal(normalizeAddress("3235-3237 16th Street"), "3235 16TH ST");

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
