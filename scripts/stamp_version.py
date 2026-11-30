#!/usr/bin/env python3
"""Cache-bust: stamp every JS/CSS reference with a content hash (?v=...).
Phones and GitHub Pages cache aggressively; without this a phone can run an old
app.js against a new index.html. Run before committing changes under web/."""
import hashlib, re
from pathlib import Path
WEB = Path(__file__).resolve().parent.parent / "web"
files = sorted([*WEB.glob("js/*.js"), WEB / "styles.css"])
strip = lambda t: re.sub(r"\?v=[0-9a-f]{8}", "", t)
h = hashlib.sha1(b"".join(strip(f.read_text()).encode() for f in files)).hexdigest()[:8]
for f in WEB.glob("js/*.js"):
    t = re.sub(r'(from\s+"\./[a-z]+\.js)(\?v=[0-9a-f]{8})?"', rf'\1?v={h}"', f.read_text())
    f.write_text(t)
idx = WEB / "index.html"
t = re.sub(r'(src="js/app\.js|href="styles\.css)(\?v=[0-9a-f]{8})?"', rf'\1?v={h}"', idx.read_text())
idx.write_text(t)
print("stamped", h)
