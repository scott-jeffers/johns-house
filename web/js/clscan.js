// Scan a whole Craigslist results page (user-initiated, in the user's own browser) or a
// pasted block of listings, and score every one against John's House.
// Results pages have no street address, so each listing is placed at its neighborhood's
// center ("approx."). Open a posting + use the single-listing bookmarklet for a full building grade.

// Craigslist neighborhood labels -> DataSF analysis neighborhoods (first match wins)
const HOODS = [
  [/dogpatch/i, "Potrero Hill"], [/potrero/i, "Potrero Hill"], [/mission bay/i, "Mission Bay"],
  [/soma|south of market/i, "South of Market"], [/south beach|financial|fidi|embarcadero|rincon/i, "Financial District/South Beach"],
  [/bernal/i, "Bernal Heights"], [/noe valley/i, "Noe Valley"], [/glen park/i, "Glen Park"],
  [/castro|upper market|duboce|eureka valley/i, "Castro/Upper Market"], [/cole valley|haight|ashbury/i, "Haight Ashbury"],
  [/lower haight|hayes valley/i, "Hayes Valley"], [/alamo|nopa|western addition|fillmore/i, "Western Addition"],
  [/usf|panhandle|lone mountain|anza vista/i, "Lone Mountain/USF"], [/inner richmond/i, "Inner Richmond"],
  [/outer richmond|seacliff|richmond/i, "Outer Richmond"], [/inner sunset|ucsf|cole/i, "Inner Sunset"],
  [/sunset|parkside/i, "Sunset/Parkside"], [/marina|cow hollow/i, "Marina"], [/lower pac|pacific h|pac hts/i, "Pacific Heights"],
  [/laurel|presidio h|jordan park/i, "Presidio Heights"], [/russian hill/i, "Russian Hill"], [/lower nob|nob hill/i, "Nob Hill"],
  [/north beach|telegraph/i, "North Beach"], [/chinatown/i, "Chinatown"], [/tenderloin|civic|van ness|downtown|union sq/i, "Tenderloin"],
  [/japantown/i, "Japantown"], [/twin peaks|diamond h/i, "Twin Peaks"], [/west portal|forest hill|st\.? francis wood|miraloma/i, "West of Twin Peaks"],
  [/excelsior/i, "Excelsior"], [/outer mission/i, "Outer Mission"], [/ingleside|sfsu|ccsf|oceanview|merced/i, "Oceanview/Merced/Ingleside"],
  [/lakeshore|park ?merced|stonestown/i, "Lakeshore"], [/visitacion/i, "Visitacion Valley"], [/portola/i, "Portola"],
  [/bayview|hunters point|candlestick/i, "Bayview Hunters Point"], [/treasure island/i, "Treasure Island"],
  [/mission/i, "Mission"],
];
export function hoodFrom(text) {
  for (const [re, h] of HOODS) if (re.test(text || "")) return h;
  return null;
}

/** Bookmarklet for a Craigslist search results page: grab each result's link, title and visible text. */
export function scanBookmarklet(base) {
  const js = `(()=>{const seen=new Set(),out=[];document.querySelectorAll('a[href]').forEach(a=>{const h=a.href.split('?')[0];if(!/craigslist\\.org\\/.*\\/(apa|sub|roo)\\/d\\/.+\\/\\d+\\.html$/.test(h)||seen.has(h))return;seen.add(h);const box=a.closest('li,.cl-search-result,.result-row,.gallery-card')||a.parentElement;const img=box&&box.querySelector('img');out.push({u:h,t:(a.textContent||'').trim().slice(0,100),x:((box&&box.innerText)||'').replace(/\\s+/g,' ').slice(0,180),i:img?img.src:null})});if(!out.length){alert('No Craigslist apartment listings found on this page.');return}window.open(${JSON.stringify(base)}+'#/scan/'+encodeURIComponent(JSON.stringify(out.slice(0,150))))})()`;
  return "javascript:" + encodeURIComponent(js);
}

/** Split a pasted page of listings into chunks, one per price. */
export function splitPasted(text) {
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const idx = lines.map((l, i) => (/\$\s?\d[\d,]{2,}/.test(l) ? i : -1)).filter((i) => i >= 0);
  return idx.map((i, k) => {
    const start = Math.max(k ? idx[k - 1] + 1 : 0, i - 2), end = Math.min(lines.length, (idx[k + 1] ?? lines.length), i + 3);
    const chunk = lines.slice(start, end).join(" · ");
    const url = chunk.match(/https?:\/\/[^\s"'<>]+/);
    return { u: url ? url[0] : null, t: lines[Math.max(start, i - 1)].slice(0, 100), x: chunk.slice(0, 220), i: null };
  });
}
