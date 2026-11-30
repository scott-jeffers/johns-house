#!/usr/bin/env python3
"""SF Rec & Park properties (DataSF gtr9-ntp6) -> web/data/parks.json (name, lat, lon, acres).
Used for the parks & dog-walking part of the John's House comparison."""
import json, urllib.parse, urllib.request
from pathlib import Path
q = ("SELECT property_name, latitude, longitude, acres, propertytype WHERE propertytype in "
     "('Regional Park','Neighborhood Park or Playground','Mini Park','Civic Plaza or Square','Parkway') AND latitude IS NOT NULL LIMIT 1000")
url = "https://data.sf.gov/resource/gtr9-ntp6.json?" + urllib.parse.urlencode({"$query": q})
rows = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "JohnsHouseBot"}), timeout=60))
parks = [{"n": r["property_name"], "lat": round(float(r["latitude"]), 5), "lon": round(float(r["longitude"]), 5), "a": round(float(r.get("acres") or 0), 2)} for r in rows]
out = Path(__file__).resolve().parent.parent / "web" / "data" / "parks.json"
out.write_text(json.dumps(parks, separators=(",", ":")))
print(f"wrote {out} ({len(parks)} parks)")
