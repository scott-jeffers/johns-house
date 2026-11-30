#!/usr/bin/env python3
"""Find every property manager on AppFolio that currently lists homes in San Francisco.

1. Ask the Common Crawl index (a free, public archive of the web) for every
   *.appfolio.com URL under /listings it has seen in its recent crawls. That
   gives us a list of property-manager subdomains (thousands, nationwide).
2. Visit each one's public /listings/listings page once: check robots.txt
   first, identify ourselves, and stay under ~2 requests/second across all hosts.
3. Keep the managers with at least one San Francisco (941xx) listing, merged
   with earlier runs (a manager with no SF vacancy today may have one tomorrow).

Writes pipeline/listings/discovered.json, which fetch_listings.py reads nightly.
Meant to run in GitHub Actions (see .github/workflows/discover.yml); takes ~30-90 min.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from fetch_listings import UA, get, SF_ZIP  # noqa: E402  (shared throttle + UA)

import urllib.robotparser  # noqa: E402

OUT = Path(__file__).parent / "discovered.json"
CC = "https://index.commoncrawl.org"
N_CRAWLS = 4
HOST_RE = re.compile(r"^https?://([a-z0-9-]+)\.appfolio\.com/", re.I)
SKIP = {"www", "help", "status", "engineering", "investors", "blog", "careers", "learn", "go", "info", "app", "api", "images", "listings"}


def cc_get(url: str, tries: int = 6) -> str:
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            if "404" in str(e):
                return ""
            wait = 5 * 2 ** i
            print(f"    cc retry in {wait}s ({e})", file=sys.stderr)
            time.sleep(wait)
    return ""


def subdomains_from_common_crawl() -> set[str]:
    crawls = json.loads(cc_get(f"{CC}/collinfo.json") or "[]")[:N_CRAWLS]
    subs: set[str] = set()
    for c in crawls:
        api = c["cdx-api"]
        q = {"url": "*.appfolio.com", "output": "json", "fl": "url", "filter": "~url:.*appfolio\\.com/listings.*"}
        meta = cc_get(f"{api}?{urllib.parse.urlencode({**q, 'showNumPages': 'true'})}")
        try:
            pages = json.loads(meta.splitlines()[0])["pages"]
        except Exception:
            print(f"  {c['id']}: couldn't read page count", file=sys.stderr)
            continue
        print(f"  {c['id']}: {pages} index pages", file=sys.stderr)
        before = len(subs)
        for p in range(pages):
            body = cc_get(f"{api}?{urllib.parse.urlencode({**q, 'page': p})}")
            for line in body.splitlines():
                try:
                    m = HOST_RE.match(json.loads(line)["url"])
                except Exception:
                    continue
                if m and m.group(1).lower() not in SKIP:
                    subs.add(m.group(1).lower())
            time.sleep(1)  # be gentle with Common Crawl too
        print(f"  {c['id']}: +{len(subs) - before} subdomains (total {len(subs)})", file=sys.stderr)
    return subs


def probe(sub: str) -> dict | None:
    base = f"https://{sub}.appfolio.com"
    url = f"{base}/listings/listings"
    try:
        rp = urllib.robotparser.RobotFileParser()
        rp.parse(get(f"{base}/robots.txt", timeout=30).splitlines())
        if not rp.can_fetch(UA, url):
            return None
        time.sleep(max(10, rp.crawl_delay(UA) or 0))  # per-host Crawl-delay between robots.txt and the page
        page = get(url, timeout=45)
    except Exception:
        return None
    addrs = re.findall(r'js-listing-address">([^<]+)<', page)
    sf = sum(1 for a in addrs if SF_ZIP.search(a))
    if not sf:
        return None
    name = None
    for pat in (r'<meta property="og:site_name" content="([^"]+)"', r'<img[^>]+class="[^"]*logo[^"]*"[^>]+alt="([^"]+)"', r'<img[^>]+alt="([^"]+)"[^>]+class="[^"]*logo'):
        m = re.search(pat, page, re.I)
        if m and m.group(1).strip():
            name = m.group(1).strip()
            break
    return {"subdomain": sub, "name": name or sub, "sf_listings_when_found": sf, "listings_total": len(addrs)}


def main() -> int:
    prev = json.loads(OUT.read_text()) if OUT.exists() else {"appfolio": []}
    known = {m["subdomain"]: m for m in prev["appfolio"]}
    subs = subdomains_from_common_crawl()
    seeds = json.loads((Path(__file__).parent / "sources.json").read_text())["appfolio"]
    subs |= {s["subdomain"] for s in seeds} | set(known)
    print(f"probing {len(subs)} AppFolio subdomains…", file=sys.stderr)
    found = []
    with ThreadPoolExecutor(max_workers=20) as pool:
        for i, r in enumerate(pool.map(probe, sorted(subs)), 1):
            if r:
                found.append(r)
                print(f"  ✓ {r['subdomain']}: {r['sf_listings_when_found']} SF listings", file=sys.stderr)
            if i % 200 == 0:
                print(f"  …{i}/{len(subs)} probed, {len(found)} with SF listings", file=sys.stderr)
    for r in found:
        r["last_seen_sf"] = dt.date.today().isoformat()
        known[r["subdomain"]] = {**known.get(r["subdomain"], {}), **r}
    # drop managers with no SF listing in a year
    cutoff = (dt.date.today() - dt.timedelta(days=365)).isoformat()
    managers = sorted((m for m in known.values() if m.get("last_seen_sf", "") >= cutoff), key=lambda m: m["subdomain"])
    OUT.write_text(json.dumps({"updated": dt.date.today().isoformat(), "probed": len(subs), "appfolio": managers}, indent=1))
    print(f"wrote {OUT}: {len(managers)} SF managers ({len(found)} with SF listings today)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
