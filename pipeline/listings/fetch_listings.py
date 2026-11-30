#!/usr/bin/env python3
"""Collect current San Francisco rental listings from sources that allow it.

Sources
  1. DAHLIA, the city's official affordable-housing portal (public JSON API).
  2. Property managers' public AppFolio listing pages. Their robots.txt
     explicitly allows /listings/listings; we honor the robots rules and
     Crawl-delay on every run and identify ourselves with a descriptive User-Agent.

We store facts only (rent, beds, baths, sq ft, address, availability, title)
plus a link back to the original listing. No photos or descriptions are copied.

Every run also updates data/listings_state.json, which remembers when each
listing was first seen and every price change. That gives days on market and
price-drop history, which most listing sites hide.

Output: data/listings_raw.json (graded next by grade_listings.js).
Standard library only.
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import sys
import threading
import time
import urllib.request
import urllib.robotparser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UA = "JohnsHouseBot/0.2 (+https://github.com/scott-jeffers/johns-house; free renter tool)"
TODAY = dt.date.today().isoformat()
MIN_DELAY = 10  # Crawl-delay AppFolio asks for, per host (we make 2 requests per host per run)
GLOBAL_RPS = 2.0  # never more than ~2 requests/second across all of AppFolio
SF_ZIP = re.compile(r"\bCA\s*941\d\d\b")  # 941xx zips are the City of San Francisco only

_lock = threading.Lock()
_last = [0.0]


def throttle() -> None:
    with _lock:
        wait = _last[0] + 1 / GLOBAL_RPS - time.time()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()


def get(url: str, timeout: int = 60) -> str:
    throttle()
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def text(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def money(s: str | None) -> int | None:
    if not s:
        return None
    m = re.search(r"\$?\s*([\d,]+)", s)
    return int(m.group(1).replace(",", "")) if m else None


def parse_bed_bath(s: str) -> tuple[float | None, float | None]:
    s = s.lower()
    beds = 0.0 if "studio" in s else None
    m = re.search(r"([\d.]+)\s*bd", s)
    if m:
        beds = float(m.group(1))
    m = re.search(r"([\d.]+)\s*ba", s)
    baths = float(m.group(1)) if m else None
    return beds, baths


# ---------------- pets ----------------
def parse_pets(text: str | None) -> dict | None:
    """Turn 'Cats allowed, Small dogs allowed' / 'cats are OK - purrr' / 'No pets' into flags."""
    if not text:
        return None
    t = text.lower()
    out = {"cats": None, "dogs": None, "large_dogs": None}
    if re.search(r"\bno pets\b|pets not allowed|no animals", t):
        return {"cats": False, "dogs": False, "large_dogs": False}
    if re.search(r"cats? not allowed|no cats", t):
        out["cats"] = False
    elif re.search(r"cats? (allowed|ok|are ok|welcome)|cat[- ]friendly", t):
        out["cats"] = True
    if re.search(r"dogs? not allowed|no dogs", t):
        out["dogs"] = out["large_dogs"] = False
    elif re.search(r"small dogs? (allowed|ok|only)", t) and not re.search(r"(large|big) dogs? (allowed|ok)", t):
        out["dogs"], out["large_dogs"] = True, False
    elif re.search(r"(large |big )?dogs? (allowed|ok|are ok|welcome)|dog[- ]friendly", t):
        out["dogs"] = True
        out["large_dogs"] = True if re.search(r"(large|big) dogs?|dogs allowed", t) else None
    if re.search(r"pet[- ]friendly|pets (allowed|ok|welcome)", t):
        out["cats"] = True if out["cats"] is None else out["cats"]
        out["dogs"] = True if out["dogs"] is None else out["dogs"]
    return out if any(v is not None for v in out.values()) else None


def parse_features(text: str) -> dict:
    """Parking / outdoor space / laundry, read from a listing's title + description."""
    t = (text or "").lower()
    parking = None
    if re.search(r"no parking|street parking only", t):
        parking = False
    elif re.search(r"parking (included|space)|garage|carport|\b[12]-car\b|deeded parking|parking spot", t):
        parking = True
    outdoor = True if re.search(r"back ?yard|\byard\b|garden|patio|\bdeck\b|terrace|balcony|roof ?deck|outdoor space", t) else None
    laundry = "in-unit" if re.search(r"in[- ]unit (laundry|washer|w/?d)|washer/dryer in unit|w/d in unit", t) else ("building" if re.search(r"laundry", t) else None)
    return {"parking": parking, "outdoor": outdoor, "laundry": laundry}


INCOME_RX = re.compile(r"\bAMI\b|area median income|below[- ]market[- ]rate|\bBMR\b|income[- ](restricted|limits?|qualif)|maximum income|must earn no more|affordable housing (program|lottery)|housing lottery|\bDAHLIA\b|section 8 only|tax credit", re.I)


def income_restricted(text: str) -> str | None:
    """Return the phrase that shows a listing has income limits (BMR / AMI / lottery), else None."""
    m = INCOME_RX.search(text or "")
    return m.group(0) if m else None


# ---------------- AppFolio ----------------
def parse_appfolio(page: str, sub: str, name: str) -> list[dict]:
    out = []
    chunks = page.split('class="listing-item result js-listing-item"')[1:]
    for c in chunks:
        href = re.search(r'href="(/listings/detail/([0-9a-f-]{36}))"', c)
        addr = re.search(r'js-listing-address">([^<]+)<', c)
        if not href or not addr:
            continue
        facts = dict(
            (text(k).lower(), text(v))
            for k, v in re.findall(r'detail-box__label">(.*?)</dt>\s*<dd class="detail-box__value[^"]*">(.*?)</dd>', c, re.S)
        )
        title = re.search(r'js-listing-title">\s*<a[^>]*>(.*?)</a>', c, re.S)
        beds, baths = parse_bed_bath(facts.get("bed / bath", ""))
        sqft = re.sub(r"[^\d.]", "", facts.get("square feet", "")) or None
        pets = re.search(r'js-listing-pet-policy">.*?Pet Policy:\s*</span>\s*([^<]+)', c, re.S)
        desc = re.search(r'js-listing-description">(.*?)</p>', c, re.S)
        pet_text = text(pets.group(1)) if pets else None
        img = re.search(r'data-original="(https://images\.cdn\.appfolio\.com/[^"]+)"', c)
        blob = (text(title.group(1)) if title else "") + " " + (text(desc.group(1)) if desc else "")
        full_addr = text(addr.group(1))
        # City of SF only (941xx zip), residential only (has a bed/bath line)
        if not SF_ZIP.search(full_addr) or beds is None:
            continue
        ttl = text(title.group(1)) if title else ""
        if re.search(r"\b(retail|office (space|suite)|commercial|storefront|warehouse|industrial|parking space|storage unit|restaurant space)\b", ttl, re.I):
            continue  # not a home
        out.append({
            "id": f"appfolio:{sub}:{href.group(2)}",
            "source": "appfolio",
            "source_name": name,
            "url": f"https://{sub}.appfolio.com{href.group(1)}",
            "title": text(title.group(1))[:140] if title else "",
            "address_full": full_addr,
            "rent": money(facts.get("rent")),
            "beds": beds,
            "baths": baths,
            "sqft": round(float(sqft)) if sqft else None,
            "available": facts.get("available"),
            "pets": pet_text,
            # pet flags: from the structured policy if present, else from the title/description
            "pet_flags": parse_pets(pet_text) or parse_pets(blob),
            "features": parse_features(blob),
            "image": img.group(1) if img else None,
            # BMR / AMI wording means income limits even though it's on a regular manager's page
            "affordable": bool(income_restricted(blob)),
            "income_note": income_restricted(blob),
        })
    return out


def fetch_one_appfolio(s: dict) -> list[dict]:
    sub, name = s["subdomain"], s.get("name") or s["subdomain"]
    base = f"https://{sub}.appfolio.com"
    url = f"{base}/listings/listings"
    rp = urllib.robotparser.RobotFileParser()
    try:
        rp.parse(get(f"{base}/robots.txt").splitlines())
    except Exception as e:  # can't read robots -> don't crawl
        print(f"  {sub}: robots.txt unreadable ({e}); skipping", file=sys.stderr)
        return []
    if not rp.can_fetch(UA, url):
        print(f"  {sub}: disallowed by robots.txt; skipping", file=sys.stderr)
        return []
    time.sleep(max(MIN_DELAY, rp.crawl_delay(UA) or 0))  # honor per-host Crawl-delay
    try:
        got = parse_appfolio(get(url), sub, name)
        print(f"  {sub}: {len(got)} SF listings", file=sys.stderr)
        return got
    except Exception as e:
        print(f"  {sub}: failed ({e})", file=sys.stderr)
        return []


def fetch_appfolio(sources: list[dict]) -> list[dict]:
    seen, uniq = set(), []
    for s in sources:
        if s["subdomain"] not in seen:
            seen.add(s["subdomain"]); uniq.append(s)
    with ThreadPoolExecutor(max_workers=12) as pool:  # parallel across hosts; global throttle keeps it gentle
        results = list(pool.map(fetch_one_appfolio, uniq))
    return [l for r in results for l in r]


# ---------------- DAHLIA (affordable) ----------------
BEDS = {"SRO": 0, "Studio": 0, "1 BR": 1, "2 BR": 2, "3 BR": 3, "4 BR": 4}


def fetch_dahlia() -> list[dict]:
    data = json.loads(get("https://housing.sfgov.org/api/v1/listings.json"))["listings"]
    out = []
    for x in data:
        if "rental" not in (x.get("Tenure") or "").lower() or x.get("Status") != "Active":
            continue
        for u in (x.get("unitSummaries") or {}).get("general") or []:
            rent = u.get("minMonthlyRent")
            if rent is None and not u.get("minPercentIncome"):
                continue
            beds = BEDS.get(u.get("unitType"), None)
            out.append({
                "id": f"dahlia:{x['Id']}:{u.get('unitType')}",
                "source": "dahlia",
                "source_name": "DAHLIA (SF affordable housing lottery)",
                "url": f"https://housing.sfgov.org/listings/{x['Id']}",
                "title": f"{x.get('Name')}: {u.get('unitType')} · {x.get('Listing_Type')}",
                "address_full": f"{x.get('Building_Street_Address')}, San Francisco, CA {x.get('Building_Zip_Code') or ''}".strip(),
                "rent": round(rent) if rent else None,
                "rent_max": round(u["maxMonthlyRent"]) if u.get("maxMonthlyRent") else None,
                "rent_note": f"{u['minPercentIncome']:.0f}% of income" if u.get("minPercentIncome") else None,
                "beds": beds,
                "baths": None,
                "sqft": u.get("minSquareFt"),
                "available": f"Apply by {x['Application_Due_Date'][:10]}" if x.get("Application_Due_Date") else None,
                "pets": None,
                "pet_flags": None,
                "features": {"parking": None, "outdoor": None, "laundry": None},
                "image": x.get("imageURL"),
                "affordable": True,
                "ami_max": u.get("maxQualifyingAMI"),
                "units_available": u.get("availability"),
            })
    print(f"  dahlia: {len(out)} unit types in active rental listings", file=sys.stderr)
    return out


# ---------------- state: first seen + price history ----------------
def update_state(listings: list[dict]) -> None:
    path = ROOT / "data" / "listings_state.json"
    state = json.loads(path.read_text()) if path.exists() else {}
    for l in listings:
        s = state.setdefault(l["id"], {"first_seen": TODAY, "prices": []})
        if l["rent"] and (not s["prices"] or s["prices"][-1][1] != l["rent"]):
            s["prices"].append([TODAY, l["rent"]])
        s["last_seen"] = TODAY
        l["first_seen"] = s["first_seen"]
        l["price_history"] = s["prices"]
    # forget listings gone for 60+ days
    cutoff = (dt.date.today() - dt.timedelta(days=60)).isoformat()
    state = {k: v for k, v in state.items() if v.get("last_seen", TODAY) >= cutoff}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=0, sort_keys=True))


def main() -> int:
    here = Path(__file__).parent
    sources = json.loads((here / "sources.json").read_text())["appfolio"]
    disc = here / "discovered.json"
    if disc.exists():  # managers found by discover_appfolio.py
        sources += json.loads(disc.read_text())["appfolio"]
    listings: list[dict] = []
    print("DAHLIA…", file=sys.stderr)
    try:
        listings += fetch_dahlia()
    except Exception as e:
        print(f"  dahlia failed: {e}", file=sys.stderr)
    print(f"AppFolio property managers ({len(sources)})…", file=sys.stderr)
    listings += fetch_appfolio(sources)
    print("RentCast (licensed citywide listings)…", file=sys.stderr)
    from rentcast import fetch_rentcast
    rc = fetch_rentcast()
    # de-duplicate: prefer the manager's own listing (it has photos, pet policy and a real link)
    def key(l):
        a = re.sub(r"[^a-z0-9]", "", (l.get("address_full") or "").lower().split("san francisco")[0])
        return (a, l.get("beds"), round((l.get("rent") or 0) / 50))
    have = {key(l) for l in listings}
    listings += [l for l in rc if l.get("rent") and l.get("beds") is not None and key(l) not in have]
    update_state(listings)
    out = ROOT / "data" / "listings_raw.json"
    out.write_text(json.dumps({"fetched": TODAY, "listings": listings}, indent=1))
    print(f"wrote {out} ({len(listings)} listings)", file=sys.stderr)
    return 0 if listings else 1  # noqa


if __name__ == "__main__":
    raise SystemExit(main())
