// JHX: the John's House Index ticker tape + chart page.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null ? "—" : "$" + Math.round(n).toLocaleString());
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const mLabel = (m) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

let T = null, range = "all";

export async function initTicker() {
  try { T = await (await fetch("data/ticker.json", { cache: "no-cache" })).json(); } catch { return; }
  renderTape();
  document.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => { range = b.dataset.range; document.querySelectorAll("[data-range]").forEach((x) => x.classList.toggle("on", x === b)); renderChart(); }));
}

function change(series, back) {
  if (series.length <= back) return null;
  const a = series.at(-1 - back).v, b = series.at(-1).v;
  return { abs: b - a, pct: ((b - a) / a) * 100 };
}
const arrow = (c, invert = false) => {
  if (!c || Math.abs(c.pct) < 0.05) return `<span class="flat">■ 0.0%</span>`;
  const up = c.pct > 0, good = invert ? !up : up;
  return `<span class="${good ? "up" : "down"}">${up ? "▲" : "▼"} ${Math.abs(c.pct).toFixed(1)}%</span>`;
};

function renderTape() {
  const j = T.jhx, d = T.daily.at(-1), last = j.at(-1);
  const items = [
    `<b>JHX</b> ${last.v.toFixed(1)}${last.prelim ? "*" : ""} ${arrow(change(j, 1))}`,
    ...[["SF3", "SF 3BR"], ["SF2", "SF 2BR"], ["SF1", "SF 1BR"], ["SF0", "SF Studio"]].map(([k, n]) => { const s = T.tickers[k]; return s?.length ? `<b>${n}</b> ${money(s.at(-1).v)} ${arrow(change(s, 1))}` : ""; }),
    d && `<b>Beating John's</b> ${d.beating}/${d.listings}`,
    d && d.best_pct != null && `<b>Best deal</b> ${d.best_pct > 0 ? "+" : ""}${d.best_pct}%`,
    d && d.median_3br_asking && `<b>3BR asking</b> ${money(d.median_3br_asking)}`,
    d && `<b>Dogs OK</b> ${d.dogs_ok_share}%`,
  ].filter(Boolean);
  const html = items.map((x) => `<span class="tk">${x}</span>`).join("");
  $("#tape").innerHTML = `<a href="#/jhx" class="tape-inner" aria-label="John's House Index ticker">${html}${html}</a>`;
}

export function showJHX() {
  if (!T) return;
  const j = T.jhx, last = j.at(-1), firm = [...j].reverse().find((p) => !p.prelim) || last;
  const mom = change(j, 1), yoy = change(j, 12);
  const prem = Math.round(last.v - 100);
  $("#jhx-hero").innerHTML = `
    <div class="jhx-num">${last.v.toFixed(1)}${last.prelim ? '<span class="prelim-star" title="Preliminary: few filings so far">*</span>' : ""}</div>
    <div class="jhx-sub"><b>JHX</b> · John's House Index · ${mLabel(last.m)} ${arrow(mom)} month · ${arrow(yoy)} year</div>
    <p class="jhx-read">${prem >= 0
      ? `The market would charge a new tenant <b>${money(last.rent)}</b> for a John's-House-like 3BR, <b>${prem}% more</b> than John's $4,500. <b>Verdict: stay put.</b> John's deal ${mom && mom.pct > 0 ? "got even better this month" : "is still well under market"}.`
      : `A John's-House-like 3BR now rents for <b>${money(last.rent)}</b>, <b>${-prem}% less</b> than John pays. <b>Moving is getting tempting.</b>`}</p>
    ${last.prelim ? `<p class="muted small">* Recent months are preliminary: many landlords file once a year, so these months have fewer filings (${last.n} vs ~${firm.n}) and may shift. Last firm month: ${mLabel(firm.m)}, JHX ${firm.v.toFixed(1)}.</p>` : ""}`;
  renderChart();
  renderTiles();
  renderDaily();
  $("#jhx-method").textContent = T.method;
}

function renderChart() {
  const all = T.jhx;
  const n = range === "1y" ? 12 : range === "3y" ? 36 : all.length;
  const data = all.slice(-n);
  const el = $("#jhx-chart");
  const W = el.clientWidth || 800, H = 300, P = { l: 44, r: 16, t: 16, b: 30 };
  const vals = data.map((p) => p.v).concat(100);
  let lo = Math.floor((Math.min(...vals) - 4) / 10) * 10, hi = Math.ceil((Math.max(...vals) + 4) / 10) * 10;
  const x = (i) => P.l + (i / Math.max(1, data.length - 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const ticks = []; for (let v = lo; v <= hi; v += (hi - lo) / 5 > 10 ? 20 : 10) ticks.push(v);
  // segment-by-segment: solid where both ends have enough filings, dashed where either is thin
  const segs = [];
  for (let i = 1; i < data.length; i++) {
    const thin = data[i].thin || data[i - 1].thin;
    const d = `M${x(i - 1).toFixed(1)},${y(data[i - 1].v).toFixed(1)}L${x(i).toFixed(1)},${y(data[i].v).toFixed(1)}`;
    if (segs.length && segs.at(-1).thin === thin) segs.at(-1).d += d.replace(/^M[^L]+/, ""); else segs.push({ thin, d });
  }
  const xt = data.map((p, i) => [i, p.m]).filter(([, m], i, a) => m.endsWith("-01") || (a.length <= 14 && i % 2 === 0));
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="JHX over time">
    ${ticks.map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 8}" y="${y(v) + 4}" class="ylab">${v}</text>`).join("")}
    <line x1="${P.l}" x2="${W - P.r}" y1="${y(100)}" y2="${y(100)}" class="ref"/>
    <text x="${W - P.r}" y="${y(100) - 6}" class="reflab">100 = John pays market</text>
    ${xt.map(([i, m]) => `<text x="${x(i)}" y="${H - 8}" class="xlab">${m.endsWith("-01") ? m.slice(0, 4) : MONTHS[+m.slice(5) - 1]}</text>`).join("")}
    ${segs.map((g) => `<path d="${g.d}" class="line${g.thin ? " prelim" : ""}"/>`).join("")}
    <circle cx="${x(data.length - 1)}" cy="${y(data.at(-1).v)}" r="4.5" class="dot"/>
    <text x="${x(data.length - 1) - 8}" y="${y(data.at(-1).v) - 10}" class="endlab">${data.at(-1).v.toFixed(1)}</text>
    <line class="xhair" y1="${P.t}" y2="${H - P.b}" x1="-10" x2="-10"/>
    <rect x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}" fill="transparent" class="hit"/>
  </svg><div class="jhx-tip" hidden></div>`;
  const svg = el.querySelector("svg"), tip = el.querySelector(".jhx-tip"), xh = el.querySelector(".xhair");
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), px = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left) * (W / r.width);
    const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (data.length - 1))));
    const p = data[i];
    xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i));
    tip.hidden = false;
    tip.innerHTML = `<b>${mLabel(p.m)}</b><br>JHX <b>${p.v.toFixed(1)}</b>${p.prelim ? " (preliminary)" : p.thin ? " (few filings)" : ""}<br>Market 3BR ≈ ${money(p.rent)}<br><span class="muted">${p.n} move-ins (3-mo pool)</span>`;
    const left = (x(i) / W) * r.width;
    tip.style.left = `${Math.min(r.width - 170, Math.max(0, left + 12))}px`;
    tip.style.top = `${(y(p.v) / H) * r.height - 20}px`;
  };
  svg.addEventListener("mousemove", move); svg.addEventListener("touchmove", move, { passive: true }); svg.addEventListener("touchstart", move, { passive: true });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; xh.setAttribute("x1", -10); xh.setAttribute("x2", -10); });
  $("#jhx-table").innerHTML = `<table><tr><th>Month</th><th class="num">JHX</th><th class="num">Market 3BR</th><th class="num">Move-ins</th></tr>${[...all].reverse().map((p) => `<tr><td>${mLabel(p.m)}${p.prelim ? "*" : ""}</td><td class="num">${p.v.toFixed(1)}</td><td class="num">${money(p.rent)}</td><td class="num">${p.n}</td></tr>`).join("")}</table>`;
}

function spark(series) {
  const s = series.slice(-24), W = 120, H = 32;
  const lo = Math.min(...s.map((p) => p.v)), hi = Math.max(...s.map((p) => p.v));
  const pts = s.map((p, i) => `${(i / (s.length - 1)) * W},${H - 3 - ((p.v - lo) / (hi - lo || 1)) * (H - 6)}`).join(" ");
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><polyline points="${pts}" class="spark"/></svg>`;
}

function renderTiles() {
  const names = { SF0: "SF studio", SF1: "SF 1BR", SF2: "SF 2BR", SF3: "SF 3BR" };
  $("#jhx-tiles").innerHTML = Object.entries(names).map(([k, n]) => {
    const s = T.tickers[k]; if (!s?.length) return "";
    return `<div class="card tile"><div class="muted small">${n} · new-tenant median</div><div class="tile-num">${money(s.at(-1).v)}${s.at(-1).prelim ? "*" : ""}</div><div class="small">${arrow(change(s, 1))} mo · ${arrow(change(s, 12))} yr</div>${spark(s)}</div>`;
  }).join("");
}

function renderDaily() {
  const d = T.daily;
  if (!d.length) { $("#jhx-daily").innerHTML = ""; return; }
  $("#jhx-daily").innerHTML = `<h3>Live listings vs John's House <span class="muted small">(daily, default Fine-tuner settings, market-rate only)</span></h3>
    <table><tr><th>Date</th><th class="num">Listings</th><th class="num">Beating John's</th><th class="num">Best deal</th><th class="num">Median listing</th><th class="num">Dogs OK</th><th class="num">3BR asking</th></tr>
    ${[...d].reverse().slice(0, 30).map((r) => `<tr><td>${r.date}</td><td class="num">${r.listings}</td><td class="num">${r.beating}</td><td class="num" title="${esc(r.best_title || "")}">${r.best_pct != null ? (r.best_pct > 0 ? "+" : "") + r.best_pct + "%" : "—"}</td><td class="num">${r.median_pct != null ? r.median_pct + "%" : "—"}</td><td class="num">${r.dogs_ok_share}%</td><td class="num">${money(r.median_3br_asking)}</td></tr>`).join("")}</table>
    <p class="muted small">One row per day from the nightly refresh. History builds from ${d[0].date}.</p>`;
}
