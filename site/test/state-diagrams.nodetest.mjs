// The diagrams on /security.html show the arrows of docs/vernot/security/STATE-MACHINES.md, each explained once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stateDiagrams } from "../content/state-diagrams.mjs";

const doc = readFileSync(new URL("../../docs/vernot/security/STATE-MACHINES.md", import.meta.url), "utf8");
const all = (s, re) => [...s.matchAll(re)].map((m) => m[1]);
const sorted = (a) => [...new Set(a)].sort();

test("every replay, grant and key arrow of the reviewer document is drawn and listed", () => {
  const want = sorted(all(doc, /^\| ([RGK]\d+) \|/gm));
  const listed = all(stateDiagrams, /<dt>(\w+)<\/dt>/g);
  assert.deepEqual([...listed].sort(), want);
  const drawn = all(stateDiagrams, /<text class="tt"[^>]*>([^<]+)</g).flatMap((t) => {
    const r = /^(\w)(\d) to \w(\d)$/.exec(t);
    return r ? Array.from({ length: r[3] - r[2] + 1 }, (_, i) => r[1] + (+r[2] + i)) : [t];
  });
  assert.deepEqual(sorted(drawn), want);
});
