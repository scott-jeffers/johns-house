#!/usr/bin/env python3
"""RentCast API: licensed, citywide San Francisco rental listings (the bulk of the market).

Free developer tier = 50 requests/month, but each request returns up to 500 listings.
Budget plan (default 45 requests/month, never exceeded):
  - full sweep of all active SF listings every 14 days (~4-6 requests)
  - otherwise one request per day for listings posted in the last 2 days
Listings not seen in the latest full sweep are dropped; between sweeps a listing
carries 'last_verified' so the app can say how fresh it is.

Needs the RENTCAST_API_KEY secret. Without it this source is skipped.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
API = "https://api.rentcast.io/v1/listings/rental/long-term"
BUDGET_PATH = ROOT / "data" / "rentcast_budget.json"
CACHE_PATH = ROOT / "data" / "rentcast_cache.json"
MONTHLY_BUDGET = int(os.environ.get("RENTCAST_MONTHLY_BUDGET", "45"))
FULL_EVERY_DAYS = int(os.environ.get("RENTCAST_FULL_EVERY_DAYS", "14"))
TODAY = dt.date.today()


def _load(p: Path, default):
    return json.loads(p.read_text()) if p.exists() else default


def _call(params: dict, key: str, budget: dict) -> tuple[list, int | None]:
    month = TODAY.strftime("%Y-%m")
    if budget.get("month") != month:
        budget.update(month=month, used=0)
    if budget["used"] >= MONTHLY_BUDGET:
        raise RuntimeError(f"monthly budget of {MONTHLY_BUDGET} requests reached")
    req = urllib.request.Request(API + "?" + urllib.parse.urlencode(params), headers={"X-Api-Key": key, "Accept": "application/json"})
    budget["used"] += 1  # count before calling: a failed call may still be billed
    BUDGET_PATH.write_text(json.dumps(budget))
    with urllib.request.urlopen(req, timeout=120) as r:
        total = r.headers.get("X-Total-Count")
        return json.load(r), int(total) if total and total.isdigit() else None


def fetch_rentcast() -> list[dict]:
    key = os.environ.get("RENTCAST_API_KEY")
    if not key:
        print("  rentcast: no RENTCAST_API_KEY; skipping", file=sys.stderr)
        return []
    budget = _load(BUDGET_PATH, {})
    cache = _load(CACHE_PATH, {"last_full": None, "listings": {}})
    base = {"city": "San Francisco", "state": "CA", "status": "Active", "limit": 500}
    due_full = not cache["last_full"] or (TODAY - dt.date.fromisoformat(cache["last_full"])).days >= FULL_EVERY_DAYS
    try:
        if due_full:
            got, offset, total = {}, 0, None
            while True:
                page, t = _call({**base, "offset": offset, "includeTotalCount": "true"}, key, budget)
                total = total or t
                for x in page:
                    got[x["id"]] = {**x, "last_verified": TODAY.isoformat()}
                offset += len(page)
                if len(page) < 500 or (total and offset >= total):
                    break
            cache = {"last_full": TODAY.isoformat(), "listings": got}
            print(f"  rentcast: full sweep, {len(got)} active SF listings (total header {total})", file=sys.stderr)
        else:
            page, _ = _call({**base, "daysOld": 2}, key, budget)
            for x in page:
                cache["listings"][x["id"]] = {**x, "last_verified": TODAY.isoformat()}
            print(f"  rentcast: +{len(page)} new listings (incremental)", file=sys.stderr)
    except Exception as e:
        print(f"  rentcast: {e}", file=sys.stderr)
    CACHE_PATH.write_text(json.dumps(cache))
    print(f"  rentcast: {budget.get('used', 0)}/{MONTHLY_BUDGET} requests used this month", file=sys.stderr)
    return [to_listing(x) for x in cache["listings"].values()]


def to_listing(x: dict) -> dict:
    beds = x.get("bedrooms")
    addr = x.get("formattedAddress") or ", ".join(filter(None, [x.get("addressLine1"), x.get("addressLine2"), "San Francisco, CA", x.get("zipCode")]))
    ptype = x.get("propertyType") or "Rental"
    office = (x.get("listingOffice") or {}).get("name") or (x.get("listingAgent") or {}).get("name")
    return {
        "id": f"rentcast:{x['id']}",
        "source": "rentcast",
        "source_name": office or "RentCast (licensed listing data)",
        # RentCast doesn't give a listing URL; link to a web search for the address instead
        "url": "https://www.google.com/search?q=" + urllib.parse.quote(f"{addr} for rent"),
        "title": f"{'Studio' if beds == 0 else f'{beds}BR' if beds is not None else ''} {ptype.lower()} at {x.get('addressLine1') or addr}".strip(),
        "address_full": addr,
        "rent": round(x["price"]) if x.get("price") else None,
        "beds": float(beds) if beds is not None else None,
        "baths": x.get("bathrooms"),
        "sqft": x.get("squareFootage"),
        "available": None,
        "pets": None,
        "pet_flags": None,
        "features": {"parking": None, "outdoor": None, "laundry": None},
        "image": None,
        "affordable": False,
        "income_note": None,
        "listed": x.get("listedDate", "")[:10] or None,
        "last_verified": x.get("last_verified"),
        "lat": x.get("latitude"),
        "lon": x.get("longitude"),
    }
