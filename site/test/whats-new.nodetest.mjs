import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

// The 0.2.0 page, its llms.txt lines and JSON-LD appear only with VERNOT_V020=1.
const dist = new URL("../dist/", import.meta.url);

test("without VERNOT_V020 there is no 0.2.0 page or llms block", () => {
  assert.equal(process.env.VERNOT_V020 === "1", false, "suite runs on the default build");
  assert.equal(existsSync(new URL("whats-new.html", dist)), false);
  assert.doesNotMatch(readFileSync(new URL("llms.txt", dist), "utf8"), /New in 0\.2\.0/);
});

test("the 0.2.0 page lists only merged features and carries no blocked claims", async () => {
  const { OPEN_ITEMS, CLOUD_ITEMS } = await import("../content/whats-new.mjs");
  const heads = OPEN_ITEMS.map(([h]) => h);
  const root = f => existsSync(new URL(`../../../${f}`, import.meta.url));
  assert.equal(heads.includes("Signed human approvals"), root("src/vernot/approval.ts"));
  assert.equal(heads.includes("Signed model provenance"), root("src/vernot/provenance.ts"));
  assert.equal(CLOUD_ITEMS.some(([h]) => h === "Compliance audit pack"), root("src/vernot/portal/auditPack.ts"));
  const all = [...OPEN_ITEMS, ...CLOUD_ITEMS].map(i => i.join(" ")).join(" ");
  assert.doesNotMatch(all, /zero payload|salted HMAC|\.vernot\.proof\.json|certified|compliant with|unlimited/i);
  assert.doesNotMatch(all, /—/, "no em dashes");
});

test("0.2.0 page links only blog posts that are built", async () => {
  const { OPEN_ITEMS, CLOUD_ITEMS } = await import("../content/whats-new.mjs");
  const { POSTS } = await import("../content/posts.mjs");
  const built = new Set(POSTS.map(p => p.slug));
  const links = [...[...OPEN_ITEMS, ...CLOUD_ITEMS].map(i => i[2]).join(" ").matchAll(/href="\/blog\/([^"]+)\.html"/g)].map(m => m[1]);
  for (const slug of links) assert.ok(built.has(slug), `whats-new links unbuilt post ${slug}`);
});
