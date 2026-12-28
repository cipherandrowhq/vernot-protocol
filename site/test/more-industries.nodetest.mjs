// node --test test/more-industries.nodetest.mjs (after node build.mjs): secondary-industry posts stay quiet and honest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MORE_INDUSTRY_POSTS } from "../content/posts-industry-more.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = p => readFileSync(new URL(p, dist), "utf8");
const text = h => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("each secondary-industry post is built and listed under More industries on industries.html", () => {
  const uc = read("industries.html");
  const more = uc.slice(uc.indexOf("More industries</h3>"));
  for (const p of MORE_INDUSTRY_POSTS) {
    read(`blog/${p.slug}.html`);
    assert.ok(more.includes(`${p.slug}.html`), p.slug);
  }
});

test("secondary-industry posts are not linked from the home page, or on industries.html before More industries", () => {
  for (const page of ["index.html", "industries.html"]) {
    const h = read(page).split("More industries</h3>")[0];
    for (const p of MORE_INDUSTRY_POSTS) assert.ok(!h.includes(`${p.slug}.html`), `${page} links ${p.slug}`);
  }
});

test("secondary-industry posts claim no compliance, certification or customers", () => {
  for (const p of MORE_INDUSTRY_POSTS) {
    const t = text(read(`blog/${p.slug}.html`));
    assert.ok(!/\b(is|are|makes you|becomes?) (fully )?(compliant|certified)\b/i.test(t.replace(/does not by itself make you compliant/g, "")), p.slug);
    assert.match(t, /no customers in this sector yet/, p.slug);
    assert.ok(!/CNSA 2\.0|FIPS/.test(t), p.slug);
  }
});
