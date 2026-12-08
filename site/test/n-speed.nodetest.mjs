import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../dist/format-comparison.html", import.meta.url), "utf8");
const ns = JSON.parse(readFileSync(new URL("../content/data/n-speed.json", import.meta.url), "utf8"));
const tb = JSON.parse(readFileSync(new URL("../content/data/thread-bytes.json", import.meta.url), "utf8"));
const n = v => v.toLocaleString("en-US");

test("N speed section shows codec apart from signing, from measured data", () => {
  assert.match(html, /id="n-slower"/);
  assert.match(html, /encode and decode/);
  assert.match(html, /sign \(ML-DSA-44\)/);
  assert.match(html, /Sign at the edges/);
  const med = ns.rows.find(r => r.key === "medium");
  assert.ok(html.includes(`${n(med.j_bytes)} byte message`));
});

test("thread chart uses measured totals and states the crossovers", () => {
  assert.match(html, /id="thread-bytes"/);
  assert.match(html, /<svg viewBox="0 0 640 300"/);
  const last = tb.rows[tb.rows.length - 1];
  assert.ok(html.includes(`about ${n(Math.round(last.stream / last.messages))} bytes a message at ${n(last.messages)}`));
  const beatsJson = tb.rows.find(r => r.stream < r.json).messages;
  assert.ok(html.includes(`plain unsigned JSON from ${n(beatsJson)}`));
  assert.match(html, /Batches do not save bytes/);
});
