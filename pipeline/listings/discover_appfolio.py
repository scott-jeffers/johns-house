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
import os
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
N_CRAWLS = 200  # every crawl back to 2013: each one only catches ~100 AppFolio hosts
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
    crawls = [c for c in json.loads(cc_get(f"{CC}/collinfo.json") or "[]") if c["id"] >= "CC-MAIN-2013"][:N_CRAWLS]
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
            time.sleep(0.5)  # be gentle with Common Crawl too
        print(f"  {c['id']}: +{len(subs) - before} subdomains (total {len(subs)})", file=sys.stderr)
    return subs


OTHER_PLATFORMS = {  # recorded for evaluation; not crawled yet
    "buildium": ("*.managebuilding.com", "~url:.*(?i)rentals.*", re.compile(r"^https?://([a-z0-9-]+)\.managebuilding\.com/", re.I)),
    "rentvine": ("*.rentvine.com", "~url:.*(?i)listing.*", re.compile(r"^https?://([a-z0-9-]+)\.rentvine\.com/", re.I)),
}


def other_platform_hosts(n_crawls: int = 6) -> dict:
    crawls = json.loads(cc_get(f"{CC}/collinfo.json") or "[]")[:n_crawls]
    out = {}
    for name, (pattern, flt, rx) in OTHER_PLATFORMS.items():
        hosts, sample = set(), {}
        for c in crawls:
            q = {"url": pattern, "output": "json", "fl": "url", "filter": flt, "limit": "5000"}
            for line in cc_get(f"{c['cdx-api']}?{urllib.parse.urlencode(q)}").splitlines():
                try:
                    u = json.loads(line)["url"]
                except Exception:
                    continue
                m = rx.match(u)
                if m:
                    hosts.add(m.group(1).lower()); sample.setdefault(m.group(1).lower(), u)
            time.sleep(0.5)
        out[name] = {"hosts": len(hosts), "sample_urls": sorted(sample.values())[:40]}
        print(f"  {name}: {len(hosts)} hosts", file=sys.stderr)
    return out


GENERIC = {"property", "properties", "prop", "props", "management", "mgmt", "mgt", "realty", "group", "real", "estate", "services", "service",
           "investments", "investment", "rentals", "rental", "residential", "homes", "home", "housing", "partners", "associates", "company",
           "co", "inc", "llc", "lp", "llp", "ltd", "corp", "corporation", "the", "of", "and", "sf", "san", "francisco", "bay", "area", "apartments", "apts"}


def registry_candidates() -> set[str]:
    """Likely AppFolio subdomains from SF's business registry (DataSF g8m3-pdis): every active
    San Francisco business registered as a real-estate firm (NAICS 531*) whose name looks like
    a property manager, turned into the slugs managers usually pick (gordon, gordonpm, ...)."""
    q = ("SELECT dba_name, ownership_name, self_reported_naics_code WHERE self_reported_naics_code like '531%' "
         "AND location_end_date IS NULL AND upper(city) = 'SAN FRANCISCO' LIMIT 50000")
    url = "https://data.sf.gov/resource/g8m3-pdis.json?" + urllib.parse.urlencode({"$query": q})
    rows = json.loads(cc_get(url) or "[]")
    out: set[str] = set()
    for r in rows:
        for name in {r.get("dba_name") or "", r.get("ownership_name") or ""}:
            n = name.lower()
            if not n or re.match(r"^\d", n):  # "1575 Pine St Apartments" = a single building
                continue
            if r.get("self_reported_naics_code") != "531311" and not re.search(r"propert|manag|mgmt|realty|rental|leasing|housing|residential", n):
                continue
            toks = re.findall(r"[a-z0-9]+", n)
            core = [t for t in toks if t not in GENERIC]
            if not core:
                continue
            c = "".join(core)[:30]
            if len(c) < 3:
                continue
            full = "".join(t for t in toks if t not in {"inc", "llc", "lp", "llp", "ltd", "corp", "corporation", "the", "co"})[:40]
            out |= {c, c + "pm", c + "properties", c + "mgmt", c + "management", c + "realty", full}
    print(f"  registry: {len(rows)} real-estate businesses -> {len(out)} candidate subdomains", file=sys.stderr)
    return {x for x in out if re.fullmatch(r"[a-z0-9]{3,40}", x)}


def exists(sub: str) -> bool:
    """Unknown AppFolio subdomains redirect to appfolio.com/page-not-found; one cheap request tells us."""
    try:
        req = urllib.request.Request(f"https://{sub}.appfolio.com/robots.txt", headers={"User-Agent": UA})
        from fetch_listings import throttle
        throttle()
        with urllib.request.urlopen(req, timeout=30) as r:
            return "page-not-found" not in r.geturl() and "www.appfolio.com" not in r.geturl()
    except Exception:
        return False


def probe(sub: str) -> dict | None:
    base = f"https://{sub}.appfolio.com"
    url = f"{base}/listings/listings"
    if not exists(sub):
        return None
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


CANDIDATES = Path(__file__).parent / "appfolio_candidates.json"


def save(known: dict, probed: int) -> None:
    cutoff = (dt.date.today() - dt.timedelta(days=365)).isoformat()
    managers = sorted((m for m in known.values() if m.get("last_seen_sf", "") >= cutoff), key=lambda m: m["subdomain"])
    OUT.write_text(json.dumps({"updated": dt.date.today().isoformat(), "probed": probed, "appfolio": managers}, indent=1))


def main() -> int:
    prev = json.loads(OUT.read_text()) if OUT.exists() else {"appfolio": []}
    known = {m["subdomain"]: m for m in prev["appfolio"]}
    # Common Crawl is slow: reuse the candidate list for 30 days instead of re-querying every crawl.
    cached = json.loads(CANDIDATES.read_text()) if CANDIDATES.exists() else {}
    fresh = cached.get("date", "") >= (dt.date.today() - dt.timedelta(days=30)).isoformat()
    if os.environ.get("SKIP_COMMON_CRAWL") == "1":
        subs = set(cached.get("subdomains", []))
        print("skipping Common Crawl (SKIP_COMMON_CRAWL=1)", file=sys.stderr)
    elif fresh:
        subs = set(cached["subdomains"])
        print(f"using cached candidate list ({len(subs)} subdomains from {cached['date']})", file=sys.stderr)
    else:
        subs = subdomains_from_common_crawl()
        CANDIDATES.write_text(json.dumps({"date": dt.date.today().isoformat(), "subdomains": sorted(subs)}))
    try:
        subs |= registry_candidates()
    except Exception as e:
        print(f"  registry candidates failed: {e}", file=sys.stderr)
    seeds = json.loads((Path(__file__).parent / "sources.json").read_text())["appfolio"]
    subs |= {s["subdomain"] for s in seeds} | set(known)
    print(f"probing {len(subs)} AppFolio subdomains…", file=sys.stderr)
    found = []
    with ThreadPoolExecutor(max_workers=20) as pool:
        for i, r in enumerate(pool.map(probe, sorted(subs)), 1):
            if r:
                found.append(r)
                r["last_seen_sf"] = dt.date.today().isoformat()
                known[r["subdomain"]] = {**known.get(r["subdomain"], {}), **r}
                print(f"  ✓ {r['subdomain']}: {r['sf_listings_when_found']} SF listings", file=sys.stderr)
            if i % 200 == 0:
                save(known, i)  # checkpoint: a timeout never loses what we found
                print(f"  …{i}/{len(subs)} probed, {len(found)} with SF listings (saved)", file=sys.stderr)
    save(known, len(subs))
    managers = json.loads(OUT.read_text())["appfolio"]
    try:
        (Path(__file__).parent / "other_platforms.json").write_text(json.dumps(other_platform_hosts(), indent=1))
    except Exception as e:
        print(f"other platforms survey failed: {e}", file=sys.stderr)
    print(f"wrote {OUT}: {len(managers)} SF managers ({len(found)} with SF listings today)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
