import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const dist = p => new URL("../dist/" + p, import.meta.url);

test("/docs goes to the quickstart", () => {
  assert.match(readFileSync(dist("_redirects"), "utf8"), /^\/docs \/quickstart\.html 301$/m);
});
test("the nav links VERNOT Cloud once, with no Pricing, in every language (John, 17 Dec audit)", () => {
  for (const f of ["index.html", "de/index.html", "ja/index.html"]) {
    if (!existsSync(dist(f))) continue;
    const nav = readFileSync(dist(f), "utf8").match(/<nav class="nav" id="site-nav"[\s\S]*?<\/nav>/)[0];
    assert.match(nav, /<a href="https:\/\/cipherandrow\.com\/">VERNOT Cloud<\/a>/, f);
    assert.ok(!/pricing/i.test(nav), f);
  }
});
test("the header links the open repo in every language, with no star count", () => {
  for (const f of ["index.html", "de/index.html", "ja/index.html"]) {
    if (!existsSync(dist(f))) continue;
    const page = readFileSync(dist(f), "utf8"), nav = page.match(/<nav class="nav" id="site-nav"[\s\S]*?<\/nav>/)[0];
    if (process.env.LAUNCH !== "1") { assert.ok(!nav.includes("gh-star"), f); continue; }
    assert.match(nav, /<a class="gh-star" href="https:\/\/github\.com\/[^"]+\/vernot-protocol" aria-label="Star VERNOT on GitHub">.*<span>Star<\/span><\/a>/, f);
  }
});
