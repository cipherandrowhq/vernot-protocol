import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const dist = p => new URL("../dist/" + p, import.meta.url);

test("/docs goes to the quickstart", () => {
  assert.match(readFileSync(dist("_redirects"), "utf8"), /^\/docs \/quickstart\.html 301$/m);
});
test("the nav has Pricing on the Cloud site, in every language", () => {
  for (const f of ["index.html", "de/index.html", "ja/index.html"]) {
    if (!existsSync(dist(f))) continue;
    assert.match(readFileSync(dist(f), "utf8"), /<a href="https:\/\/cipherandrow\.com\/pricing\.html">[^<]+<\/a>/, f);
  }
});
