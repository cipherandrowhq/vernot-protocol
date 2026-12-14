// The quickstart has one copy and paste block per language that runs on its own: every name it uses is
// imported or declared in the block. The step snippets lean on names from other steps (dockAgent). Run after `node build.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../dist/quickstart.html", import.meta.url), "utf8");
// Strips tags until none are left (one pass can leave a tag made by joined pieces).
const stripTags = s => { for (let p; p !== s;) { p = s; s = s.replace(/<[^>]+>/g, ""); } return s; };
const unescape = s => stripTags(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const blocks = [...html.matchAll(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g)].map(m => unescape(m[1]));

test("a TypeScript block signs and verifies with two agents and nothing undefined", () => {
  const b = blocks.find(s => s.includes("try-vernot.mjs"));
  assert.ok(b, "no try-vernot.mjs block on the quickstart");
  assert.match(b, /^import \{[^}]*\bcreateIdentity\b[^}]*\} from "@vernotprotocol\/sdk";/m);
  for (const name of ["publicRecord", "vernot", "newMessage"]) assert.match(b, new RegExp(`import \\{[^}]*\\b${name}\\b`), name);
  for (const name of ["dispatch", "dock", "tx", "rx", "envelope", "r"]) assert.match(b, new RegExp(`const ${name} =`), name);
  assert.doesNotMatch(b, /dockAgent/);
  assert.match(b, /rx\.verify\(envelope, \{ from: dispatch\.keyId \}\)/, "names the sender it expects");
});

test("a Python block does the same", () => {
  const b = blocks.find(s => s.includes("try_vernot.py"));
  assert.ok(b, "no try_vernot.py block on the quickstart");
  assert.match(b, /^from vernot import [^\n]*create_identity[^\n]*public_record[^\n]*Vernot[^\n]*new_message/m);
  for (const name of ["dispatch", "dock", "tx", "rx", "envelope", "r"]) assert.match(b, new RegExp(`^${name} =`, "m"), name);
  assert.match(b, /rx\.verify\(envelope, from_=dispatch\.key_id\)/, "names the sender it expects");
});
