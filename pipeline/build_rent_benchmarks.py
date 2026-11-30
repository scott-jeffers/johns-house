#!/usr/bin/env python3
"""Build "what new tenants actually pay" rent benchmarks for San Francisco.

Source: SF Rent Board Housing Inventory (DataSF gdc7-dmcn). Landlords must
report each unit's rent, bedrooms and move-in date. Most listing sites only
know asking rents; this is reported rent for real tenancies.

Rent-controlled long-term tenants pay far below market, so we keep only
tenancies that started in the last LOOKBACK_MONTHS. That gives a near-market
benchmark by neighborhood and bedroom count.

Writes:
  web/data/rent_benchmarks.json            (used by the app)
  data/history/rent_benchmarks_YYYY-MM-DD.json  (a snapshot every run, so we
                                                 build our own time series)

Standard library only. Set SOCRATA_APP_TOKEN to raise the rate limits (optional).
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

DATASET = "https://data.sf.gov/resource/gdc7-dmcn.json"
LOOKBACK_MONTHS = 24
MIN_SAMPLE = 15  # below this we hide the neighborhood/bedroom cell
ROOT = Path(__file__).resolve().parent.parent

BED_LABELS = ["Studio", "1BR", "2BR", "3BR", "4BR+"]


def normalize_beds(raw: str | None) -> str | None:
    """The field is free text ("One-Bedroom", "1br", "2 bedroom", "Studio (sm)" ...)."""
    if not raw:
        return None
    s = raw.strip().lower()
    if "studio" in s or s.startswith("0") or s.startswith("zero"):
        return "Studio"
    words = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
    for w, n in words.items():
        if s.startswith(w):
            return f"{n}BR" if n < 4 else "4BR+"
    m = re.match(r"(\d+)", s)
    if m:
        n = int(m.group(1))
        if n == 0:
            return "Studio"
        return f"{n}BR" if n < 4 else "4BR+"
    return None


def bucket_mid(raw: str | None) -> float | None:
    """'$2501-$2750' -> 2625.5 ; '$7000+' -> 7500 ; '$0 (no rent...)' -> None."""
    if not raw:
        return None
    nums = [int(x) for x in re.findall(r"\d+", raw.replace(",", ""))]
    if not nums or nums[0] == 0:
        return None
    if "+" in raw:
        return nums[0] + 500.0
    if len(nums) >= 2:
        return (nums[0] + nums[1]) / 2
    return float(nums[0])


def soql(query: str) -> list[dict]:
    url = DATASET + "?" + urllib.parse.urlencode({"$query": query})
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    token = os.environ.get("SOCRATA_APP_TOKEN")
    if token:
        req.add_header("X-App-Token", token)
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def weighted_quantile(pairs: list[tuple[float, int]], q: float) -> float:
    pairs = sorted(pairs)
    total = sum(c for _, c in pairs)
    target = q * total
    run = 0
    for v, c in pairs:
        run += c
        if run >= target:
            return v
    return pairs[-1][0]


def summarize(pairs: list[tuple[float, int]]) -> dict:
    n = sum(c for _, c in pairs)
    return {
        "n": n,
        "p25": round(weighted_quantile(pairs, 0.25)),
        "median": round(weighted_quantile(pairs, 0.5)),
        "p75": round(weighted_quantile(pairs, 0.75)),
    }


def main() -> int:
    since = (dt.date.today() - dt.timedelta(days=LOOKBACK_MONTHS * 30.4)).isoformat()
    q = (
        "SELECT analysis_neighborhood, bedroom_count, monthly_rent, count(*) AS c "
        f"WHERE occupancy_type = 'Occupied by non-owner' "
        f"AND occupancy_or_vacancy_date >= '{since}' "
        "GROUP BY analysis_neighborhood, bedroom_count, monthly_rent LIMIT 50000"
    )
    rows = soql(q)
    print(f"fetched {len(rows)} grouped rows", file=sys.stderr)

    cells: dict[tuple[str, str], list[tuple[float, int]]] = defaultdict(list)
    for r in rows:
        beds = normalize_beds(r.get("bedroom_count"))
        mid = bucket_mid(r.get("monthly_rent"))
        if beds is None or mid is None:
            continue
        c = int(r["c"])
        hood = r.get("analysis_neighborhood") or "Unknown"
        cells[(hood, beds)].append((mid, c))
        cells[("All San Francisco", beds)].append((mid, c))

    out: dict[str, dict] = {}
    for (hood, beds), pairs in cells.items():
        s = summarize(pairs)
        if s["n"] < MIN_SAMPLE:
            continue
        out.setdefault(hood, {})[beds] = s

    result = {
        "generated": dt.date.today().isoformat(),
        "source": "SF Rent Board Housing Inventory (DataSF gdc7-dmcn)",
        "method": (
            f"Tenancies that began on or after {since} in units occupied by non-owners. "
            "Rents are reported in $250 buckets; we use bucket midpoints. "
            f"Cells with fewer than {MIN_SAMPLE} units are omitted."
        ),
        "bedrooms": BED_LABELS,
        # HUD FY2026 Fair Market Rents, San Francisco HMFA (40th percentile gross rent)
        "hud_fmr_fy2026": {"Studio": 2485, "1BR": 2977, "2BR": 3604, "3BR": 4604, "4BR+": 4772},
        "neighborhoods": dict(sorted(out.items())),
    }

    web_path = ROOT / "web" / "data" / "rent_benchmarks.json"
    web_path.parent.mkdir(parents=True, exist_ok=True)
    web_path.write_text(json.dumps(result, indent=1))

    hist = ROOT / "data" / "history" / f"rent_benchmarks_{result['generated']}.json"
    hist.parent.mkdir(parents=True, exist_ok=True)
    hist.write_text(json.dumps(result))

    city = out.get("All San Francisco", {})
    print("All SF:", {k: v["median"] for k, v in city.items()}, file=sys.stderr)
    print(f"wrote {web_path} ({len(out)} neighborhoods)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
