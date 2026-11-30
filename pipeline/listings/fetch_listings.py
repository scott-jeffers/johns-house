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
import time
import urllib.request
import urllib.robotparser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UA = "JohnsHouseBot/0.2 (+https://github.com/scott-jeffers/johns-house; free renter tool)"
TODAY = dt.date.today().isoformat()
MIN_DELAY = 10  # seconds between requests to AppFolio, per their Crawl-delay


def get(url: str, timeout: int = 60) -> str:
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
        pets = re.search(r'js-listing-pet-policy">(.*?)<', c, re.S)
        full_addr = text(addr.group(1))
        # City of SF only (not South San Francisco), residential only (has a bed/bath line)
        if not re.search(r"(^|,)\s*San Francisco,\s*CA", full_addr, re.I) or beds is None:
            continue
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
            "pets": text(pets.group(1)).replace("Pet Policy:", "").strip() if pets else None,
            "affordable": False,
        })
    return out


def fetch_appfolio(sources: list[dict]) -> list[dict]:
    listings = []
    for i, s in enumerate(sources):
        sub, name = s["subdomain"], s["name"]
        base = f"https://{sub}.appfolio.com"
        url = f"{base}/listings/listings"
        rp = urllib.robotparser.RobotFileParser()
        try:
            rp.parse(get(f"{base}/robots.txt").splitlines())
        except Exception as e:  # can't read robots -> don't crawl
            print(f"  {sub}: robots.txt unreadable ({e}); skipping", file=sys.stderr)
            continue
        if not rp.can_fetch(UA, url):
            print(f"  {sub}: disallowed by robots.txt; skipping", file=sys.stderr)
            continue
        delay = max(MIN_DELAY, rp.crawl_delay(UA) or 0)
        if i:
            time.sleep(delay)
        try:
            got = parse_appfolio(get(url), sub, name)
            print(f"  {sub}: {len(got)} SF listings", file=sys.stderr)
            listings += got
        except Exception as e:
            print(f"  {sub}: failed ({e})", file=sys.stderr)
    return listings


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
    sources = json.loads((Path(__file__).parent / "sources.json").read_text())
    listings: list[dict] = []
    print("DAHLIA…", file=sys.stderr)
    try:
        listings += fetch_dahlia()
    except Exception as e:
        print(f"  dahlia failed: {e}", file=sys.stderr)
    print("AppFolio property managers…", file=sys.stderr)
    listings += fetch_appfolio(sources["appfolio"])
    update_state(listings)
    out = ROOT / "data" / "listings_raw.json"
    out.write_text(json.dumps({"fetched": TODAY, "listings": listings}, indent=1))
    print(f"wrote {out} ({len(listings)} listings)", file=sys.stderr)
    return 0 if listings else 1


if __name__ == "__main__":
    raise SystemExit(main())
