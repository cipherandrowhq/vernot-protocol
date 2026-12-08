// node --test test/copy.nodetest.mjs (after node build.mjs): wording rules for every built page and text file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
const files = walk(dist).filter(f => /\.(html|txt|xml)$/.test(f));

test("no 'a time the sender did not choose' phrasing (reads oddly; say independent timestamp)", () => {
  for (const f of files) {
    const t = readFileSync(f, "utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.ok(!/(did not|didn't|could not|couldn't) (choose|pick)/i.test(t), `${f.slice(dist.length)} still says it`);
  }
});
