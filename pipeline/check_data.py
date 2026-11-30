#!/usr/bin/env python3
"""Data guard + status file. Runs after every refresh, before anything is published.

1. Compare the freshly built web/data/listings.json with the last published one (git HEAD).
   If listings dropped by more than 40% (a source outage, a site redesign that broke a
   parser, a network failure) restore the previous file and exit 1 so the workflow
   opens an issue instead of publishing an empty site.
2. Sanity-check the other published files (rent benchmarks, ticker).
3. Write web/data/status.json, which the site shows in its footer.
"""
from __future__ import annotations

import datetime as dt
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web" / "data"
MAX_DROP = 0.40


def previous(path: str):
    try:
        return json.loads(subprocess.run(["git", "show", f"HEAD:{path}"], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    except Exception:
        return None


def main() -> int:
    problems, notes = [], []
    new = json.loads((WEB / "listings.json").read_text())
    old = previous("web/data/listings.json")
    n_new, n_old = len(new["listings"]), len(old["listings"]) if old else 0
    if n_old >= 30 and n_new < n_old * (1 - MAX_DROP):
        problems.append(f"listings dropped from {n_old} to {n_new} (>{int(MAX_DROP*100)}%); kept the previous data")
        (WEB / "listings.json").write_text(json.dumps(old, indent=1))
        new = old
    by_src = Counter(l["source"] for l in new["listings"])
    ungraded = sum(1 for l in new["listings"] if not l.get("building"))
    if ungraded > 0.25 * max(1, len(new["listings"])):
        problems.append(f"{ungraded} listings couldn't be matched to a city parcel (DataSF may be down)")

    bench = json.loads((WEB / "rent_benchmarks.json").read_text())
    if len(bench.get("neighborhoods", {})) < 20:
        problems.append("rent benchmarks look incomplete")
    ticker_path = WEB / "ticker.json"
    jhx = json.loads(ticker_path.read_text())["jhx"][-1] if ticker_path.exists() else None
    if not jhx:
        problems.append("JHX ticker missing")

    disc = ROOT / "pipeline" / "listings" / "discovered.json"
    managers = len(json.loads(disc.read_text())["appfolio"]) if disc.exists() else 0
    status = {
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"),
        "listings": len(new["listings"]),
        "market_rate": sum(1 for l in new["listings"] if not l.get("affordable")),
        "by_source": dict(by_src),
        "managers": managers,
        "jhx": jhx and {"m": jhx["m"], "v": jhx["v"]},
        "ok": not problems,
        "problems": problems,
    }
    (WEB / "status.json").write_text(json.dumps(status, indent=1))
    print(json.dumps(status, indent=1))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
