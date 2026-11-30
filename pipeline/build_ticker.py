#!/usr/bin/env python3
"""JHX: the John's House Index, plus companion tickers.

JHX = 100 x (what the market charges a NEW tenant for a John's-House-like home) / $4,500.

  "John's-House-like" = a 3-bedroom in the Potrero Hill / Dogpatch area. Monthly values
  come from the SF Rent Board Housing Inventory (landlord-reported rents by move-in
  month), pooled over a rolling 3 months for stability. Potrero Hill alone has too
  few 3BR move-ins per month, so we use the citywide 3BR median times Potrero Hill's
  long-run 3BR premium (its 3BR median / the city's over the whole period).

  JHX > 100: the market would charge more than John pays. His deal is getting better; stay.
  JHX < 100: the market is cheaper than John's rent. Moving gets more tempting.

Companion tickers (same method, citywide): SF studio / 1BR / 2BR / 3BR new-tenant medians.
Live daily tickers (listings beating John's, best deal, dog-friendly share) are appended
by grade_listings.js to data/ticker_daily.json and merged here.

Out: web/data/ticker.json. Standard library only.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATASET = "https://data.sf.gov/resource/gdc7-dmcn.json"
START = "2021-07-01"
JOHN_RENT = 4500
sys.path.insert(0, str(ROOT / "pipeline"))
from build_rent_benchmarks import normalize_beds  # noqa: E402


def soql(q: str) -> list[dict]:
    req = urllib.request.Request(DATASET + "?" + urllib.parse.urlencode({"$query": q}), headers={"Accept": "application/json"})
    if os.environ.get("SOCRATA_APP_TOKEN"):
        req.add_header("X-App-Token", os.environ["SOCRATA_APP_TOKEN"])
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.load(r)


def bucket(raw: str | None) -> tuple[float, float] | None:
    """'$2501-$2750' -> (2500.5, 2750.5) as a continuous interval; '$7000+' -> (7000, 8000)."""
    if not raw:
        return None
    nums = [int(x) for x in re.findall(r"\d+", raw.replace(",", ""))]
    if not nums or nums[0] == 0:
        return None
    if "+" in raw:
        return (nums[0], nums[0] + 1000)
    return (nums[0] - 0.5, nums[1] + 0.5) if len(nums) > 1 else None


def grouped_median(cells: list[tuple[tuple[float, float], int]]) -> float | None:
    """Median of grouped (bucketed) data, interpolated inside the median bucket."""
    n = sum(c for _, c in cells)
    if not n:
        return None
    cells = sorted(cells)
    cum = 0
    for (lo, hi), c in cells:
        if cum + c >= n / 2:
            return lo + (n / 2 - cum) / c * (hi - lo)
        cum += c
    return cells[-1][0][1]


def months(start: str, end: str) -> list[str]:
    y, m = int(start[:4]), int(start[5:7])
    out = []
    while f"{y:04d}-{m:02d}" <= end:
        out.append(f"{y:04d}-{m:02d}")
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def main() -> int:
    today = dt.date.today()
    last_full = (today.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    rows = []
    for hood_clause, tag in (("", "city"), (" AND analysis_neighborhood = 'Potrero Hill'", "ph")):
        q = ("SELECT date_trunc_ym(occupancy_or_vacancy_date) AS m, submission_year AS y, bedroom_count AS b, monthly_rent AS r, count(*) AS c "
             f"WHERE occupancy_type = 'Occupied by non-owner' AND occupancy_or_vacancy_date >= '{START}'{hood_clause} "
             "GROUP BY m, y, b, r LIMIT 100000")
        got = soql(q)
        print(f"{tag}: {len(got)} grouped rows", file=sys.stderr)
        rows += [{**r, "tag": tag} for r in got]

    # cells[tag][beds][month] -> list of (bucket, count); first filing after move-in only
    cells: dict = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    for r in rows:
        m = r["m"][:7]
        yr = int(r["y"])
        if not (int(m[:4]) <= yr <= int(m[:4]) + 1):
            continue
        b, bk = normalize_beds(r.get("b")), bucket(r.get("r"))
        if not b or not bk:
            continue
        cells[r["tag"]][b][m].append((bk, int(r["c"])))

    ms = months(START[:7], last_full)

    def series(tag: str, beds: str, window: int = 3, min_n: int = 15) -> list[dict]:
        out = []
        for i, m in enumerate(ms):
            pooled = [x for mm in ms[max(0, i - window + 1): i + 1] for x in cells[tag][beds].get(mm, [])]
            n = sum(c for _, c in pooled)
            if n >= min_n:
                out.append({"m": m, "v": round(grouped_median(pooled)), "n": n})
        return out

    tickers = {k: series("city", b) for k, b in (("SF0", "Studio"), ("SF1", "1BR"), ("SF2", "2BR"), ("SF3", "3BR"))}

    # Potrero Hill 3BR premium over the city, pooled over the whole period
    ph_all = [x for mm in ms for x in cells["ph"]["3BR"].get(mm, [])]
    city_all = [x for mm in ms for x in cells["city"]["3BR"].get(mm, [])]
    premium = (grouped_median(ph_all) / grouped_median(city_all)) if ph_all and city_all else 1.0
    ph_n = sum(c for _, c in ph_all)
    jhx = [{"m": p["m"], "v": round(100 * p["v"] * premium / JOHN_RENT, 1), "rent": round(p["v"] * premium), "n": p["n"]} for p in tickers["SF3"]]
    # Recent months are thin until landlords' annual filings arrive: flag them preliminary.
    for series_ in [jhx, *tickers.values()]:
        typical = sorted(p["n"] for p in series_)[len(series_) // 2] if series_ else 0
        for p in series_:
            p["thin"] = p["n"] < 0.5 * typical
        # "preliminary" = the trailing run of thin months (filings still arriving)
        for p in reversed(series_):
            if not p["thin"]:
                break
            p["prelim"] = True
        for p in series_:
            p.setdefault("prelim", False)

    daily_path = ROOT / "data" / "ticker_daily.json"
    daily = json.loads(daily_path.read_text()) if daily_path.exists() else []

    out = {
        "generated": today.isoformat(),
        "john_rent": JOHN_RENT,
        "method": (f"JHX = 100 × (median new-tenant rent for a 3BR in Potrero Hill/Dogpatch) ÷ $4,500. Monthly, from SF Rent Board "
                   f"Housing Inventory move-ins, pooled over a rolling 3 months; citywide 3BR median × Potrero Hill's 3BR premium "
                   f"({premium:.3f}, from {ph_n} Potrero Hill 3BR move-ins since {START[:7]}). Rents are reported in $250 buckets; "
                   f"medians are interpolated within the bucket. Recent months fill in as landlords file."),
        "premium": round(premium, 4),
        "jhx": jhx,
        "tickers": tickers,
        "daily": daily[-400:],
    }
    path = ROOT / "web" / "data" / "ticker.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    last = jhx[-1] if jhx else None
    print(f"wrote {path}: JHX {last}, premium {premium:.3f}, {len(daily)} daily points", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
