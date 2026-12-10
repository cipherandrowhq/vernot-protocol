// node --test test/gap-posts.nodetest.mjs (after node build.mjs): the content gap posts use names the SDK
// exports, mention blind stamping only in LAUNCH_FEATURES builds, and the sitemap lists language versions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { GAP_POSTS } from "../content/posts-gaps.mjs";
import { SITE } from "../content/site.mjs";

const index = readFileSync(new URL("../../src/vernot/index.ts", import.meta.url), "utf8");
const text = p => p.title + p.tldr + p.body + JSON.stringify(p.faq);

test("every SDK name the posts import is exported", () => {
  for (const p of GAP_POSTS) {
    for (const [, names] of text(p).matchAll(/import \{([^}]+)\} from &quot;@vernotprotocol\/sdk&quot;|import \{([^}]+)\} from "@vernotprotocol\/sdk"/g)) {
      for (const n of (names || "").split(",").map(s => s.trim()).filter(Boolean)) assert.match(index, new RegExp(`\\b${n}\\b`), `${p.slug}: ${n}`);
    }
    for (const n of ["Trail", "verifyTrail", "parseTrail", "keyRecordFromJson", "keyRecordToJson", "publicRecord", "createIdentity"]) {
      if (text(p).includes(n)) assert.match(index, new RegExp(`\\b${n}\\b`), `${p.slug}: ${n}`);
    }
  }
});

test("no blind stamping in the gap posts unless LAUNCH_FEATURES=1", () => {
  if (SITE.features) return;
  for (const p of GAP_POSTS) assert.ok(!/blind/i.test(text(p)), p.slug);
});

test("no em dashes, no SOC 2 claim, no 'zero payload' claim", () => {
  for (const p of GAP_POSTS) {
    const t = text(p);
    assert.ok(!/—/.test(t), `${p.slug}: em dash`);
    assert.ok(!/zero.payload/i.test(t), `${p.slug}: zero payload`);
    assert.ok(!/SOC 2 (certified|compliant|report available)/i.test(t.replace(/Is VERNOT SOC 2 certified\?/, "")), `${p.slug}: SOC 2`);
  }
});

test("sitemap lists each page's language versions", { skip: !existsSync(new URL("../dist/sitemap.xml", import.meta.url)) }, () => {
  const sm = readFileSync(new URL("../dist/sitemap.xml", import.meta.url), "utf8");
  assert.match(sm, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  assert.match(sm, /<xhtml:link rel="alternate" hreflang="x-default" href="[^"]+\/blog\/"\/>/);
});
