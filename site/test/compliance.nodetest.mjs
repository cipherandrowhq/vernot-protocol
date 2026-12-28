// Compliance guides (content/compliance-data.mjs): every framework has a page here and on cipherandrow.com,
// every claim is "supports evidence", nothing says VERNOT makes anyone compliant, every code block is cut
// from content/code/compliance.mts at a step comment, and every linked post is published.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { FRAMEWORKS, BLOCKS, CLOUD, BANNED, CORE, stepsFor, PROFILES, PROFILE_OF, LEVELS } from "../content/compliance-data.mjs";
import { POSTS } from "../content/posts.mjs";

const dist = new URL("../dist/", import.meta.url).pathname;
const text = f => readFileSync(dist + f, "utf8").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const denial = (t, i) => /\b(not|no|never|nor|without|does not|do not)\b[^.]{0,60}$/i.test(t.slice(Math.max(0, i - 80), i));

test("each framework is complete", () => {
  const slugs = new Set();
  for (const f of FRAMEWORKS) {
    assert.ok(!slugs.has(f.slug), `duplicate ${f.slug}`); slugs.add(f.slug);
    for (const k of ["name", "full", "region", "who", "lede", "group"]) assert.ok(f[k], `${f.slug}: ${k}`);
    assert.ok(f.rows.length >= 3, `${f.slug}: rows`);
    for (const [cite, asks, proto, cloud] of f.rows) {
      assert.ok(cite && asks && proto, `${f.slug}: row ${cite}`);
      for (const k of cloud || []) assert.ok(CLOUD[k], `${f.slug}: unknown cloud key ${k}`);
    }
    for (const k of f.recipe) assert.ok(BLOCKS[k] && !CORE.includes(k), `${f.slug}: recipe lists extras only (${k})`);
    assert.deepEqual(stepsFor(f).slice(0, CORE.length), CORE, `${f.slug}: core steps first`);
    for (const k of f.cloud) assert.ok(CLOUD[k], `${f.slug}: unknown cloud key ${k}`);
    assert.ok(f.owns.length >= 1 && f.faq.length >= 1, `${f.slug}: owns and faq`);
    assert.ok(f.sources.length && f.sources.every(([h]) => h.startsWith("https://")), `${f.slug}: sources`);
    for (const s of f.posts) assert.ok(POSTS.some(p => p.slug === s), `${f.slug}: post ${s} is not published`);
  }
});

test("code blocks start at a numbered step of the recipe script", () => {
  const lines = readFileSync(new URL("../content/code/compliance.mts", import.meta.url), "utf8").split("\n");
  Object.values(BLOCKS).forEach((b) => {
    const [a, z] = b.code.split("-").map(Number);
    assert.ok(lines[a - 1].startsWith("// ") && lines[a - 2] === "", `${b.name}: starts at a comment after a blank line (${a})`);
    assert.ok(z <= lines.length && lines[z - 1].trim() && !lines[z].startsWith("  "), `${b.name}: ends at line ${z}`);
  });
});

test("no page says VERNOT makes anyone compliant", () => {
  assert.ok(existsSync(dist + "compliance/index.html"), "build first");
  for (const f of FRAMEWORKS) {
    const t = text(`compliance/${f.slug}.html`);
    assert.ok(t.includes(`VERNOT for ${f.name}`), `${f.slug}: h1`);
    assert.equal((t.match(/Supports evidence:/g) || []).length, f.rows.length, `${f.slug}: each row supports evidence`);
    assert.match(t, /What you still own/);
    assert.match(t, /does not make any system compliant/);
    for (const re of [...BANNED, /\bguarantee/i]) for (const m of t.matchAll(new RegExp(re.source, "gi"))) {
      assert.ok(denial(t, m.index) || t[m.index + m[0].length] === "?", `${f.slug}: "${m[0]}"`);
    }
    assert.ok(!t.includes("__CODE"), `${f.slug}: code inlined`);
  }
});

test("each guide names its settings, and the settings page matches the profiles", () => {
  for (const f of FRAMEWORKS) {
    const p = PROFILES[PROFILE_OF[f.slug]];
    assert.ok(p, `${f.slug}: profile`);
    assert.ok(text(`compliance/${f.slug}.html`).includes(`${p.name}. ${p.why}`), `${f.slug}: settings shown`);
  }
  const t = text("choose-your-settings.html");
  for (const x of [...Object.values(PROFILES), ...LEVELS]) assert.ok(t.includes(x.name), x.name);
  assert.ok(!t.includes("__CODE"), "code inlined");
});

test("the key table says what the SDK does", async () => {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("npx", ["tsx", "site/vernot/content/code/settings-check.mts"], { cwd: new URL("../../../", import.meta.url), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), LEVELS.map(l => ({ call: l.call, verifies: true, seal: l.seal, blind: l.blind })));
});
