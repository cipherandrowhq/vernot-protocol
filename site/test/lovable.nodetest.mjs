// The Lovable page prints the message in the code folder, and that message carries the tested code and SQL unchanged.
// Run: node --test test/lovable.nodetest.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOVABLE, PROMPT } from "../content/partner-lovable.mjs";
import { PAGES, SIDE } from "../content/pages.mjs";

const read = f => readFileSync(new URL(`../content/code/lovable/${f}`, import.meta.url), "utf8").trim();
const text = LOVABLE.body.replace(/<pre[\s\S]*?<\/pre>/g, " ").replace(/<[^>]+>/g, " ") + LOVABLE.faq.map(f => f.q + f.a).join(" ");

test("the message carries the code and the SQL as tested", () => {
  assert.ok(PROMPT.includes(read("vernot.ts")));
  assert.ok(PROMPT.includes(read("vernot.sql")));
});
test("the page prints the whole message", () => {
  const shown = LOVABLE.body.match(/<code id="lovable-prompt">([\s\S]*?)<\/code>/)[1].replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  assert.equal(shown, PROMPT);
});
test("registered, in the sidebar, and honest", () => {
  assert.ok(PAGES.includes(LOVABLE));
  assert.ok(SIDE.some(([, l]) => l.some(([h]) => h === "/lovable.html")));
  assert.match(text, /not reviewed or endorsed/);
  assert.match(text, /spending limits, a way to stop it/);
  assert.doesNotMatch(text, /—|\bcompliant\b|\bcertified\b|\bnotarized\b|undefined|TODO|__TESTED__/);
});
