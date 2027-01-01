// node --test test/benchmarks.nodetest.mjs (after node build.mjs): the speed pages stay short about what went wrong in our own
// tests, and keep the facts the "none lost" claim needs (Jack, 1 Jan 2027).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = f => readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8").replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

for (const f of ["benchmarks.html", "blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html"]) test(f, () => {
  const t = page(f);
  assert.match(t, /logged 10 of 3\.2 million stamps twice/);
  assert.match(t, /had to be sent again before they were accepted/);
  assert.match(t, /one laptop/);
  assert.match(t, /no outside audit yet/);
  assert.match(t, /on test servers/i);
  assert.doesNotMatch(t, /What went wrong|It was not perfect|we do not know why|Our laptop was unplugged/i);
});
