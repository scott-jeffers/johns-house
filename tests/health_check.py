#!/usr/bin/env python3
"""Site-check bot: open the LIVE site in headless Chrome like a visitor would.
Exit 1 (and print what's wrong) if anything a user would notice is broken.
Usage: python tests/health_check.py [https://scott-jeffers.github.io/johns-house/]"""
import asyncio, datetime as dt, json, sys, urllib.request
from playwright.async_api import async_playwright

BASE = (sys.argv[1] if len(sys.argv) > 1 else "https://scott-jeffers.github.io/johns-house/").rstrip("/") + "/"
APP = BASE + "web/"
MIN_LISTINGS = 25
MAX_AGE_HOURS = 30


async def main() -> int:
    fails = []
    try:
        status = json.load(urllib.request.urlopen(APP + "data/status.json?t=" + str(dt.datetime.now().timestamp()), timeout=30))
        age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(status["updated_at"])).total_seconds() / 3600
        if age > MAX_AGE_HOURS: fails.append(f"data is {age:.0f}h old (refresh job may be failing)")
        if not status.get("ok"): fails.append("last refresh reported problems: " + "; ".join(status.get("problems", [])))
    except Exception as e:
        fails.append(f"status.json unreadable: {e}")
    async with async_playwright() as p:
        import os
        b = await p.chromium.launch(**({"executable_path": os.environ["CHROME_PATH"]} if os.environ.get("CHROME_PATH") else {}),
                                    **({"proxy": {"server": os.environ["HTTPS_PROXY"]}} if os.environ.get("CHECK_VIA_PROXY") else {}))
        for name, vp in (("desktop", {"width": 1280, "height": 900}), ("phone", {"width": 390, "height": 844})):
            pg = await b.new_page(viewport=vp)
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            try:
                await pg.goto(BASE, wait_until="networkidle", timeout=60000)  # root redirects to web/
                await pg.wait_for_selector(".listing", timeout=45000)
                count = await pg.inner_text("#listings-count")
                n = int(count.split(" of ")[1].split()[0].replace(",", ""))
                if n < MIN_LISTINGS: fails.append(f"[{name}] only {n} listings showing")
                await pg.click("button[data-tab=map]")
                await pg.wait_for_timeout(4000)
                tiles = await pg.evaluate("document.querySelectorAll('#city-map .leaflet-tile-loaded').length")
                marks = await pg.evaluate("document.querySelectorAll('#city-map .pct-marker, #city-map .leaflet-interactive, #city-map canvas').length")
                if tiles == 0: fails.append(f"[{name}] map tiles didn't load")
                if marks == 0: fails.append(f"[{name}] no listing markers on the map")
                await pg.click("button[data-tab=jhx]")
                await pg.wait_for_selector(".jhx-num", timeout=15000)
                print(f"[{name}] ok: {count}; map tiles {tiles}; JHX {await pg.inner_text('.jhx-num')}")
            except Exception as e:
                fails.append(f"[{name}] {type(e).__name__}: {str(e)[:200]}")
            if errs: fails.append(f"[{name}] JavaScript errors: {errs[:3]}")
        await b.close()
    for f in fails: print("FAIL:", f)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
