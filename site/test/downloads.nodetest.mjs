// node --test test/downloads.nodetest.mjs: the download line only ever says a number the registries back up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTED, NPM, PYPI, countDownloads, rounded } from "../lib/downloads.js";
import { onRequestGet } from "../functions/api/downloads.js";
import { home } from "../content/pages.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const NOW = new Date("2026-12-26T12:00:00Z");
const registry = (over = () => null) => async url => over(url) ?? (url.includes("npmjs")
  ? json({ downloads: [{ day: "2026-12-24", downloads: 10 }, { day: "2026-12-25", downloads: 5 }] })
  : json({ data: [{ category: "without_mirrors", date: COUNTED.through, downloads: 900 }, { category: "without_mirrors", date: "2026-12-24", downloads: 2 }, { category: "with_mirrors", date: "2026-12-24", downloads: 5000 }] }));

test("rounds down to the last 500, never up", () => {
  assert.deepEqual([499, 500, 10455, 10499, 10500].map(rounded), [0, 500, 10000, 10000, 10500]);
});

test("adds only the days after the saved count, and leaves PyPI mirrors out", async () => {
  assert.deepEqual(await countDownloads(registry(), NOW), { total: COUNTED.npm + COUNTED.pypi + NPM.length * 15 + PYPI.length * 2, missing: [] });
});

test("a package that is not published yet counts as none", async () => {
  const { total, missing } = await countDownloads(registry(u => u.includes("gateway") ? json({}, 404) : null), NOW);
  assert.equal(total, COUNTED.npm + COUNTED.pypi + (NPM.length - 1) * 15 + PYPI.length * 2);
  assert.deepEqual(missing, []);
});

const refuse = part => registry(u => u.includes(part) ? json({}, 429) : null);

test("a registry that refuses us adds nothing, is named, and the other still counts", async () => {
  const noPypi = await countDownloads(refuse("pypistats"), NOW);
  assert.equal(noPypi.total, COUNTED.npm + COUNTED.pypi + NPM.length * 15);
  assert.deepEqual(noPypi.missing.sort(), PYPI.map(p => `PyPI ${p}: 429`).sort());
  const noNpm = await countDownloads(refuse("npmjs"), NOW);
  assert.equal(noNpm.total, COUNTED.npm + COUNTED.pypi + PYPI.length * 2);
  assert.equal(noNpm.missing.length, NPM.length);
});

test("a count that is not a whole number is never added", async () => {
  const { total, missing } = await countDownloads(registry(u => u.includes("npmjs") ? json({ downloads: [{ day: "2026-12-24", downloads: "9" }] }) : null), NOW);
  assert.equal(total, COUNTED.npm + COUNTED.pypi + PYPI.length * 2);
  assert.equal(missing.length, NPM.length);
});

test("/api/downloads: a part answer is kept 30 minutes, a full one a day, none is a 503 that is never kept", async () => {
  const real = { fetch: globalThis.fetch, caches: globalThis.caches };
  let kept;
  globalThis.caches = { default: { match: async () => undefined, put: async (_, r) => { kept = r; } } };
  const ask = async fetcher => {
    kept = undefined;
    globalThis.fetch = fetcher;
    const r = await onRequestGet({ request: new Request("https://vernot.dev/api/downloads"), waitUntil: () => {} });
    return { status: r.status, cache: r.headers.get("cache-control"), kept: !!kept, body: await r.json() };
  };
  try {
    const full = await ask(registry()), part = await ask(refuse("npmjs")), none = await ask(async () => json({}, 403));
    assert.deepEqual([full.status, full.cache, full.kept, full.body.missing.length], [200, "public, max-age=86400", true, 0]);
    assert.deepEqual([part.status, part.cache, part.kept, part.body.missing.length], [200, "public, max-age=1800", true, NPM.length]);
    assert.deepEqual([none.status, none.cache, none.kept, "shown" in none.body], [503, "no-store", false, false]);
  } finally {
    Object.assign(globalThis, real);
  }
});

test("the page says downloads, never users", () => {
  const line = home.body.match(/<p class="bk-dl">[\s\S]*?<\/p>/)[0];
  assert.match(line, /__DOWNLOADS__\+<\/b> downloads on npm and PyPI/);
  assert.doesNotMatch(line, /user|developer|customer/i);
});
