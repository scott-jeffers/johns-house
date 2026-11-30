# John's House

<img src="web/img/johns-house.svg" alt="John with his pitbull and malamute in front of his San Francisco Victorian" width="420" />

**Know the building before you sign.** Free report cards for San Francisco rentals, built entirely from public data.

Listing sites show you photos and an asking price. John's House shows what they leave out: how the building has been maintained, how the landlord treats tenants, what new tenants *actually* pay nearby, and what the place really costs each month.

## What it does

| Feature | What you get | Why it's different |
|---|---|---|
| **Graded listings** | Current SF rentals, each tagged with its building's grade, % above/below what new tenants actually pay nearby, likely rent control, pet policy, days listed, and price cuts. Filter by size, budget, neighborhood, grade, **animals (cats / dogs / large dogs)**; map view | No listing site shows the building's enforcement record or real market rents |
| **City map** | One map with toggleable layers: graded listings, new-tenant rents by neighborhood, BART/Muni, affordable buildings, past-year evictions, building complaints, FEMA flood zones. Tap any building to grade it | Puts every public dataset in one place |
| **Craigslist & any-site import** | Paste a listing, or use the bookmarklet on a Craigslist posting. It's graded, checked for scam signs, and added to your list | Grades the listings you're already looking at, wherever they are |
| **Building report card** (A–F) | Building-inspection complaints, sorted into heat / pests / leaks / fire safety and more; open violations; unsafe flags; fire-code violations; seismic retrofit status; evictions on the block; permits | Big listing apps don't show city enforcement records |
| **Rent-control check** | Flags likely rent-controlled units (multi-unit, built before 1979) | Huge for long-term cost, rarely shown |
| **What new tenants actually pay** | Median *reported* rent for tenancies that started in the last 2 years, within 500 m and by neighborhood | Uses landlord filings with the Rent Board, not asking prices |
| **True monthly cost** | Rent + PG&E + internet + Muni passes + parking + fees, plus move-in cash and the income you'd need | Listings show rent only |
| **Listing scam check** | Verifies the address exists, flags "too good to be true" rents against real local data, and scores common scam patterns | Catches fake listings before you send money |
| **Getting around & environment** | Muni stops within 5 minutes' walk, nearest BART, one-tap transit route to your destination, FEMA flood zone, street trees, 311 street conditions | All computed from official feeds |
| **Affordable housing nearby** | Income-restricted buildings within a 10-minute walk, linked to DAHLIA | Usually lives on a separate city site |
| **Shortlist & share links** | Save buildings on your device, and share a report as a link | |

We deliberately **don't** show crime or demographic data, to avoid steering under fair housing law.

## Where listings come from

| Source | How | Notes |
|---|---|---|
| **DAHLIA** (housing.sfgov.org) | Official public JSON API | City's affordable-housing lotteries and waitlists |
| **Property managers' AppFolio pages** | Public listing pages; their robots.txt explicitly allows `/listings/listings`. We re-check robots.txt every run, honor the 10 s per-host Crawl-delay, stay under ~2 requests/s overall, and identify ourselves | Managers are found automatically each week (`discover_appfolio.py` searches the Common Crawl index for every AppFolio site and keeps those with 941xx listings), plus hand-added ones in `sources.json` |
| **RentCast API** (licensed, **currently off**: no key configured) | Citywide active SF rental listings via `pipeline/listings/rentcast.py`. Needs the `RENTCAST_API_KEY` repo secret. Up to 500 listings per request; the free tier's 50 requests/month covers a full sweep every 14 days plus a daily new-listings pull, with a hard budget of 45/month (`RENTCAST_MONTHLY_BUDGET`) | No photos or listing URLs in the feed, so cards link to a web search for the address. Deduplicated against property-manager listings |
| **Craigslist, Facebook, Zillow…** | **User-initiated only**: paste a listing (or a whole copied results page), click "+ John's House" on a posting, or "⚡ Scan this Craigslist page" on a results page you're viewing. Results-page imports are scored at the neighborhood's center | We don't crawl these sites. Their terms prohibit automated collection, and Craigslist has sued scrapers |

**Sites we checked and skip:** Equity Residential, AvalonBay, Prometheus, RentCafe/Yardi and RentSFNow (Veritas) actively block automated visitors (403s, Cloudflare or CleanTalk challenges). We treat a block as a "no" and don't try to get around it. Zillow, Apartments.com, Redfin, Zumper and Craigslist prohibit scraping in their terms.

We store facts (rent, beds, baths, sq ft, address, availability, title, pet policy) and link back to the original. We don't copy photos or descriptions. Listings you add stay in your browser.

## How it works

```
web/                     Static site: no backend, no API keys, free to host
  index.html, styles.css
  js/datasf.js           DataSF (Socrata) client + address normalization
  js/report.js           Report card: ~14 live queries + grading
  js/app.js              UI: report, true cost, listing check, rents, shortlist
  data/rent_benchmarks.json   Built nightly by the pipeline
pipeline/
  build_rent_benchmarks.py    Rent Board inventory → neighborhood × bedroom rents
  listings/fetch_listings.py  DAHLIA + property-manager listings, price history
  listings/grade_listings.js  Grades every listing with the same code as the site
  listings/discover_appfolio.py  Weekly: finds every AppFolio manager with SF listings
data/history/            Daily snapshots: our own rent time series grows every day
.github/workflows/
  pages.yml              Deploys web/ to GitHub Pages
  data.yml               Every 6 h: rents, listings, grading, JHX, data guard; opens an issue on failure
  health.yml             Bot visitor checks the live site (desktop + phone) after every refresh; opens/closes issues
  discover.yml           Weekly: finds new SF property managers (Common Crawl + SF business registry)
tests/smoke.test.js      Live end-to-end test against real addresses
```

The browser queries the city's open-data API directly (it allows cross-site requests), so every report is live. Each address is resolved to a **parcel (block/lot)** through the city's address registry, and that parcel is the key that joins every dataset together. Condo buildings have a separate parcel per unit, so building records are also matched by street address.

### Grading

Start at 100 and subtract points for each of these (the reasons are shown in the app):

- Building complaints in 3 years per 10 units × 4 (max −30). Routine boiler-permit renewals are excluded.
- Open notices of violation: −5 each (max −25)
- Other violation notices in 3 years: −2 each (max −10)
- Unsafe-building flag: −15
- Unresolved fire violations: −3 each (max −15)
- Incomplete soft-story seismic retrofit: −10
- Eviction notices on the block in 3 years: −1 each (max −10)

A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, otherwise F.

## Data sources (all free)

| Source | Dataset |
|---|---|
| Address registry (EAS) | [`ramy-di5m`](https://data.sf.gov/d/ramy-di5m) |
| Assessor tax rolls (year built, units, use) | [`wv5m-vpq2`](https://data.sf.gov/d/wv5m-vpq2) |
| DBI complaints | [`gm2e-bten`](https://data.sf.gov/d/gm2e-bten) |
| DBI notices of violation | [`nbtm-fbw5`](https://data.sf.gov/d/nbtm-fbw5) |
| Fire violations | [`4zuq-2cbe`](https://data.sf.gov/d/4zuq-2cbe) |
| Eviction notices (block-level) | [`5cei-gny5`](https://data.sf.gov/d/5cei-gny5) |
| Building permits | [`i98e-djp9`](https://data.sf.gov/d/i98e-djp9) |
| Soft-story program | [`beah-shgi`](https://data.sf.gov/d/beah-shgi) |
| 311 cases | [`vw6y-z8j6`](https://data.sf.gov/d/vw6y-z8j6) |
| Rent Board housing inventory (reported rents) | [`gdc7-dmcn`](https://data.sf.gov/d/gdc7-dmcn) |
| Muni stops | [`i28k-bkz6`](https://data.sf.gov/d/i28k-bkz6) |
| Street trees | [`tkzw-k3nq`](https://data.sf.gov/d/tkzw-k3nq) |
| Affordable housing portfolio | [`pyxv-n29e`](https://data.sf.gov/d/pyxv-n29e) |
| FEMA National Flood Hazard Layer | hazards.fema.gov ArcGIS REST |
| HUD FY2026 Fair Market Rents (SF HMFA) | Hard-coded in the pipeline |
| Neighborhood boundaries | [`j2bu-swwd`](https://data.sf.gov/d/j2bu-swwd) (simplified into `web/data/neighborhoods.geojson`) |
| Map tiles | OpenStreetMap |

## Run it

```bash
npm run serve        # serves web/ at http://localhost:8080 (any static server works)
npm test             # live smoke test: resolves real addresses, builds full reports
python3 pipeline/build_rent_benchmarks.py   # refresh rent benchmarks (stdlib only)
```

Optional: add a free [Socrata app token](https://data.sf.gov/profile/edit/developer_settings) as the `SOCRATA_APP_TOKEN` repo secret to raise rate limits for the nightly job. The site retries automatically when throttled.

## Known limits

- Evictions are published by **block**, not building, to protect tenants' privacy.
- Rent Board rents come in $250 buckets, so medians are bucket midpoints.
- SF's open data has **no owner names**, so landlord portfolios ("who owns what") need recorder data. See the roadmap.
- Walking times are straight-line estimates. The transit button opens Google Maps for real routing.
- Energy, internet and mover costs are editable estimates.

## Roadmap

1. **Landlord portfolios**: link buildings by owner (recorder documents or Secretary of State LLC filings) so you can see a landlord's record across every building they own.
2. **More listing sources**: discover more SF property managers (AppFolio, Buildium, RentCafe pages that allow crawling) and get listing feeds through partnerships.
3. **Asking vs. actual**: compare snapshot asking rents to the Rent Board's reported rents to spot overpriced units.
4. **Real commute times**: run OpenTripPlanner on the Muni/BART schedule feeds for door-to-door times.
5. **Alerts**: notify you when a shortlisted building gets a new complaint or violation.
6. **More cities**: NYC (HPD/DOB), Chicago, LA and Boston publish similar data.
