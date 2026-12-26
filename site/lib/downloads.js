// Download total across our npm and PyPI packages, for the line under the install tabs.
// COUNTED is a real count up to and including `through`. The build prints it, so the page has a true number even when
// a registry is down, and /api/downloads adds the days since. PyPI keeps 180 days: move COUNTED forward before June 2027.
export const COUNTED = { through: "2026-12-23", npm: 8847, pypi: 1608 };
export const NPM = ["create-vernot-app", ...["sdk", "mcp", "voice", "twilio", "chat", "email", "browser", "pi", "actions", "flowise", "piece-vernot", "gateway"].map(p => `@vernotprotocol/${p}`)];
export const PYPI = ["vernot", "vernot-evidence", "langchain-vernot", "vernot-mavlink"];
export const STEP = 500;

/** Always rounds down, so the page never says more than the registries do. */
export const rounded = n => Math.floor(n / STEP) * STEP;

const day = d => d.toISOString().slice(0, 10);
const sumAfter = (rows, key) => rows.reduce((t, r) => {
  if (!Number.isInteger(r.downloads) || r.downloads < 0) throw new Error("bad count");
  return r[key] > COUNTED.through ? t + r.downloads : t;
}, 0);

async function read(fetcher, url) {
  const r = await fetcher(url, { headers: { accept: "application/json", "user-agent": "download-count" }, signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null; // not published yet: no downloads
  if (!r.ok) throw Object.assign(new Error(url), { status: r.status });
  return r.json();
}

/** { total, missing }. A package that can't be read adds nothing past COUNTED, so the total can run low, never high. */
export async function countDownloads(fetcher = fetch, now = new Date()) {
  const from = day(new Date(Date.parse(COUNTED.through) + 864e5)), to = day(now) > from ? day(now) : from, missing = [];
  const since = async (name, url, sum) => {
    try {
      const d = await read(fetcher, url);
      return d ? sum(d) : 0;
    } catch (e) {
      missing.push(`${name}: ${e.status ?? e.name}`);
      return 0;
    }
  };
  const added = await Promise.all([
    ...NPM.map(p => since(`npm ${p}`, `https://api.npmjs.org/downloads/range/${from}:${to}/${p.replace("/", "%2F")}`, d => sumAfter(d.downloads, "day"))),
    ...PYPI.map(p => since(`PyPI ${p}`, `https://pypistats.org/api/packages/${p}/overall?mirrors=false`, d => sumAfter(d.data.filter(r => r.category === "without_mirrors"), "date"))),
  ]);
  return { total: added.reduce((a, b) => a + b, COUNTED.npm + COUNTED.pypi), missing };
}
