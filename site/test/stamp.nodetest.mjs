// The VERNOT stamp (11c wax seal) drawn on verified receipts.
// node --test site/vernot/test/stamp.nodetest.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { generate } from "../tools/stamp-js.mjs";

const here = new URL(".", import.meta.url);
const read = (p) => readFileSync(new URL(p, here), "utf8");
globalThis.window = globalThis;
runInThisContext(read("../assets/vernot-stamp.js"));
const V = globalThis.VernotStamp;

test("vernot-stamp.js is generated from the current stamp artwork", () => {
  assert.equal(read("../assets/vernot-stamp.js"), generate(), "run: node site/vernot/tools/stamp-js.mjs");
});

test("the seal carries the receipt's own UTC time, not the sample", () => {
  const s = V.seal("2026-12-18T07:50:12.900Z");
  assert.match(s, />07:50:12Z</);
  assert.doesNotMatch(s, /14:02:07Z/);
  assert.match(s, /aria-label="VERNOT stamp, countersigned by VERNOT Cloud at 07:50:12 UTC"/);
  assert.match(s, /COUNTERSIGNED/);
  assert.match(s, /VERNOT CLOUD/);
});

test("two seals on one page never share an id", () => {
  const ids = (s) => [...s.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const a = V.seal("2026-12-18T07:50:12Z"), b = V.seal("2026-12-18T07:50:13Z");
  assert.equal(ids(a).length, 2);
  for (const id of ids(a)) { assert.ok(a.includes(`href="#${id}"`)); assert.ok(!ids(b).includes(id)); }
});

test("a bad time draws the seal without a time instead of throwing", () => {
  assert.match(V.seal("not a time"), /aria-label="VERNOT stamp, countersigned by VERNOT Cloud"/);
  assert.equal(V.time("nope"), "");
});

test("colours are themed by class, so the seal follows light and dark", () => {
  for (const s of [V.seal("2026-12-18T07:50:12Z"), V.icon()]) {
    assert.doesNotMatch(s, /#[0-9a-f]{6}/i);
    assert.match(s, /class="vs-wax"/);
    assert.match(s, /class="vs-ink"/);
  }
  const css = read("../assets/style.css");
  for (const c of [".vs-wax{fill:#087f5b}", ":root[data-theme=dark] .vs-wax{fill:#34d399}"]) assert.ok(css.includes(c), c);
});

test("the checker loads the stamp before its UI and shows it only on a passed receipt", () => {
  assert.match(read("../content/checker.mjs"), /"\/assets\/vernot-stamp\.js", "\/assets\/checker-ui\.js"/);
  const ui = read("../assets/checker-ui.js");
  assert.match(ui, /r\.verdict === "valid" && r\.checks\.some\(k => k\.id === "receipt" && k\.state === "pass"\)/);
});
