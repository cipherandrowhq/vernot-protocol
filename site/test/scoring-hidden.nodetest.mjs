// node --test test/scoring-hidden.nodetest.mjs (after node build.mjs): while message scoring is hidden, no built page,
// in English or any translation, still mentions it (John, 12 Dec 2026). SCORING=1 builds show it again and skip this.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { SCORING_LANG } from "../lib/scoring-lang.mjs";

const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const dist = new URL("../dist", import.meta.url).pathname;

test("no built page mentions message scoring", { skip: process.env.SCORING === "1" || !existsSync(dist) }, () => {
  const hits = [];
  for (const f of walk(dist).filter(f => /\.(html|md|txt)$/.test(f))) {
    const rel = f.slice(dist.length + 1), lang = rel.split("/")[0];
    const t = readFileSync(f, "utf8").replace(/<script(?![^>]*ld\+json)[^>]*>[\s\S]*?<\/script>/g, "");
    const rx = SCORING_LANG[lang] ? new RegExp(SCORING_LANG[lang].T, "u") : /message scor|content scored|\bscoring\b/i;
    if (rx.test(t)) hits.push(rel);
  }
  assert.deepEqual(hits, []);
});
