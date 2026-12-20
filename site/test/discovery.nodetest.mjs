// Share previews, icons and agent discovery files on vernot.dev, and that only real things are advertised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { LANGS } from "../i18n/langs.mjs";
import { SITE } from "../content/site.mjs";

const at = p => new URL(`../dist/${p}`, import.meta.url);
const dist = p => readFileSync(at(p), "utf8");
const home = dist("index.html");

test("icons: favicon.ico and apple-touch-icon.png at the root, linked from every page head", () => {
  const ico = readFileSync(at("favicon.ico"));
  assert.equal(ico.readUInt16LE(2), 1, "ICO type");
  assert.ok(ico.readUInt16LE(4) >= 2, "ICO holds several sizes");
  const png = readFileSync(at("apple-touch-icon.png"));
  assert.equal(png.readUInt32BE(16), 180); assert.equal(png.readUInt32BE(20), 180);
  for (const page of ["index.html", "blog/index.html"]) {
    const up = page.includes("/") ? "../" : "";
    for (const tag of [`<link rel="icon" href="${up}favicon.ico"`, `<link rel="icon" href="${up}assets/vernot-favicon.svg"`, `<link rel="icon" href="${up}assets/icon-96.png" sizes="96x96" type="image/png">`, `<link rel="apple-touch-icon" href="${up}apple-touch-icon.png">`, `<link rel="manifest" href="${up}site.webmanifest">`])
      assert.ok(dist(page).includes(tag), `${page}: ${tag}`);
  }
  const m = JSON.parse(dist("site.webmanifest"));
  for (const i of m.icons) assert.ok(existsSync(at(i.src.slice(1))), i.src);
});

test("share preview: 1200x630 image with og and twitter tags", () => {
  const og = readFileSync(at("assets/og.png"));
  assert.equal(og.readUInt32BE(16), 1200); assert.equal(og.readUInt32BE(20), 630);
  for (const re of [/property="og:image" content="https:\/\/vernot\.dev\/assets\/og\.png"/, /property="og:image:alt" content="[^"]+"/, /name="twitter:card" content="summary_large_image"/, /name="twitter:title" content="[^"]+"/, /name="twitter:description" content="[^"]+"/, /name="twitter:image" content="https:\/\/vernot\.dev\/assets\/og\.png"/])
    assert.match(home, re);
});

test("agent skills index (v0.2.0): every entry's digest matches its SKILL.md", () => {
  const idx = JSON.parse(dist(".well-known/agent-skills/index.json"));
  assert.equal(idx.$schema, "https://schemas.agentskills.io/discovery/0.2.0/schema.json");
  assert.ok(idx.skills.length >= 1);
  for (const s of idx.skills) {
    assert.match(s.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.equal(s.type, "skill-md");
    const body = readFileSync(at(s.url.slice(1)));
    assert.equal(s.digest, "sha256:" + createHash("sha256").update(body).digest("hex"));
    const fm = body.toString().match(/^---\nname: (.+)\ndescription: (".*")\n---\n/);
    assert.ok(fm, "front matter with a quoted description");
    assert.equal(fm[1], s.name); assert.equal(JSON.parse(fm[2]), s.description);
  }
});

test("homepage Link header names agent-useful relations, and the api-catalog only once it exists", () => {
  const h = dist("_headers");
  const m = h.match(/^\/\n  Link: (.+)$/m);
  assert.ok(m, "Link header on /");
  for (const rel of ["service-desc", "service-doc", "describedby"]) assert.match(m[1], new RegExp(`rel="${rel}"`));
  assert.equal(/rel="api-catalog"/.test(m[1]), existsSync(at(".well-known/api-catalog")));
  for (const [, href] of m[1].matchAll(/<\/([^>]+)>/g)) assert.ok(existsSync(at(href)), href);
});

test("only real things are advertised: no OAuth, MCP server card or A2A card on a site with no sign-in, remote MCP or A2A agent", () => {
  for (const p of [".well-known/oauth-authorization-server", ".well-known/oauth-protected-resource", ".well-known/openid-configuration", ".well-known/agent-card.json", ".well-known/mcp/server-card.json", "auth.md"])
    assert.ok(!existsSync(at(p)), p);
});

test("unknown paths get a real 404 page, kept out of search", () => {
  const nf = dist("404.html");
  assert.match(nf, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(nf, /rel="canonical"|404\.md/);
  assert.doesNotMatch(dist("sitemap.xml"), /404\.html/);
  // Served at any depth, so no relative links.
  assert.doesNotMatch(nf, /\b(href|src)="(?![a-z]+:|\/|#)/);
});

test("post-launch copy: the spec is version 0.1, not draft-00, in the English site", () => {
  // The header badge is the published SDK version (design review, 17 Dec 2026); the spec's own version stays in the footer.
  assert.match(home, new RegExp(`<span class="tag">v${SITE.sdkPublished.replace(/\./g, "\\.")}</span>`));
  assert.match(home, /VERNOT · Spec v0\.1 · SDK v/);
  const own = readdirSync(at("")).filter(f => /\.(html|md|txt)$/.test(f)).concat(readdirSync(at("blog")).map(f => "blog/" + f).filter(f => /\.(html|md)$/.test(f)));
  for (const f of own) assert.doesNotMatch(dist(f).replace(/draft-cipherandrow-vernot-00/g, ""), /draft-00/i, f);
  assert.ok(!LANGS.some(l => dist(`${l.code}/industries.html`).includes("draft-00")), "translated industries pages");
});
