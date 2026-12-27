// The newcomer format story: two encodings, three protection levels, one default (Jack, 6 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "../dist");
const page = p => readFileSync(join(DIST, p), "utf8");

test("home shows two encodings and three protection levels, signed by default", () => {
  const s = page("index.html").match(/<section[^>]*id="formats"[\s\S]*?<\/section>/)?.[0];
  assert.ok(s, "no #formats section on the home page");
  assert.equal([...s.matchAll(/<b class="lv-k">/g)].length, 2);
  const levels = [...s.matchAll(/<div class="lv-card lv-row[^"]*">[\s\S]*?<h4>([^<]+)/g)].map(m => m[1].trim());
  assert.deepEqual(levels, ["Signed", "Signed + stamped", "Signed + encrypted"]);
  assert.equal([...s.matchAll(/lv-tag">Start here</g)].length, 1);
  assert.match(s, /lv-def">[\s\S]{0,200}?<h4>Signed<\/h4><span class="lv-tag">Start here</);
  assert.match(s, /Default: signed\. Use this unless you have a reason not to\./);
});

test("guides name the same default", () => {
  assert.match(page("how-to-use.html"), /Signed, read as J\. Use this unless you have a reason not to\./);
  assert.match(page("quickstart.html"), /the default: <b>signed, read as J<\/b>/);
  assert.match(page("spec.html"), /The default is signed\./);
});

test("an Optimized path names stream and batch, with measured numbers on the high volume page and in llms.txt", () => {
  const h = page("index.html");
  assert.match(h, /id="optimized">Optimized for volume<[\s\S]{0,400}href="\/?high-volume\.html"/);
  const s = page("high-volume.html");
  assert.match(s, /<th>Batch<\/th><th>Stream<\/th>/);
  assert.match(s, /Signing time per message<\/th><td data-l="[^"]+"><div>[\d.]+ ms/);
  assert.match(s, /Bytes per message<\/th><td data-l="[^"]+"><div>[\d,]+</);
  assert.match(s, /batches save time, not bytes/);
  const llms = page("llms.txt");
  assert.match(llms, /Optimized for volume: stream live channels \(about [\d,]+ to [\d,]+ bytes a message instead of [\d,]+\)/);
});
