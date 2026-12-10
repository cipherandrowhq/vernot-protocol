// node --test test/compare-agents.nodetest.mjs: the "How VERNOT compares" page stays sourced, fair and gated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const content = fileURLToPath(new URL("../content/", import.meta.url));
const load = env => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
  const m = await import(${JSON.stringify(content + "competitors.mjs")});
  const { PAGES } = await import(${JSON.stringify(content + "pages.mjs")});
  console.log(JSON.stringify({ cols: m.CMP_COLS, rows: m.CMP_ROWS, leads: m.CMP_LEADS, body: m.competitors.body, listed: PAGES.some(p => p.path === m.competitors.path) }));
`], { env: { ...process.env, ...env }, encoding: "utf8" }));

const off = load({ LAUNCH_FEATURES: "", VERNOT_V020: "" });
const on = load({ LAUNCH_FEATURES: "1", VERNOT_V020: "1" });
const text = d => d.body + JSON.stringify(d.rows);

test("page is built and every row has one cell per column", () => {
  assert.ok(off.listed);
  for (const [name, cells] of [...off.rows, ...on.rows]) assert.equal(cells.length, off.cols.length, name);
});

test("every competitor column links to a public https page", () => {
  for (const c of off.cols.slice(1)) assert.match(c.src, /^https:\/\//, c.name);
  for (const [, cells] of off.rows) for (const [, , src] of cells) if (src) assert.match(src, /^https:\/\//);
});

test("no 'first' or 'only' claims, no em dashes, and the date is stated", () => {
  const t = text(off).replace(/<[^>]+>/g, " ");
  assert.ok(!/\b(first|world's|only one)\b/i.test(t.replace(/Is VERNOT the only/g, "")), "first/only claim");
  assert.ok(!t.includes("—"), "em dash");
  assert.match(off.body, /as of \d+ December 2026/);
});

test("the page names where others are ahead", () => {
  assert.ok(off.leads.length >= 3);
  assert.match(off.body, /Where others are ahead/);
});

test("blind stamping and delegation grants appear only with LAUNCH_FEATURES=1", () => {
  assert.ok(!/blind|delegation grants/i.test(text(off)));
  assert.match(text(on), /Blind stamps/);
  assert.match(text(on), /delegation grants/i);
});

test("0.2.0 items show 'Not yet' until VERNOT_V020=1", () => {
  const vcell = (d, row) => d.rows.find(r => r[0] === row)[1][0];
  for (const row of ["Human approval records", "Model provenance"]) {
    assert.deepEqual(vcell(off, row), ["no", "Not yet"], row);
    assert.equal(vcell(on, row)[0], "yes", row);
  }
});
