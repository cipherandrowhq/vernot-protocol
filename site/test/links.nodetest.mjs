// Every link on the built site opens a page that exists, and no short address redirects to itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deadLinks, redirectLoops } from "../lib/linkcheck.mjs";

const dist = s => fileURLToPath(new URL(`../../${s}/dist/`, import.meta.url));
const built = Object.fromEntries([["https://vernot.dev", dist("vernot")], ["https://cipherandrow.com", dist("cipherandrow")]].filter(([, d]) => existsSync(d + "index.html")));
const FROM = "https://vernot.dev";

test("no link points at a missing page or anchor", { skip: !built[FROM] && "build the site first" }, () => {
  assert.deepEqual(deadLinks(built, FROM), []);
});

test("no redirect points at its own page", { skip: !built[FROM] && "build the site first" }, () => {
  assert.deepEqual(redirectLoops(readFileSync(built[FROM] + "_redirects", "utf8")), []);
});
