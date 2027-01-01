// node --test test/chat-setup.nodetest.mjs: builds the site as released (on) and with CHAT_SETUP=0 (off). Off, nothing anywhere mentions it. On, the guide
// and the post are in every crawler file, carry structured data, and keep to the wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const build = fileURLToPath(new URL("../build.mjs", import.meta.url)), out = mkdtempSync(join(tmpdir(), "chat-setup-"));
// The live site's flags (docs/project/topics/WEBSITES.md): without them the Cloud pages are the waitlist ones.
const LIVE = { LAUNCH: "1", LAUNCH_DATE: "2026-12-22", CLOUD_OPEN: "1", CLOUD_API_LIVE: "1", PORTAL_LINKS: "1", STARTUPS: "1", ASK_FIRST: "1", AGENT_SETUP: "1" };
const run = (name, more) => new Promise(done => execFile(process.execPath, [build], { env: { ...process.env, ...LIVE, CHAT_SETUP: "", CHAT_SETUP_DATE: "", ...more, OUT_DIR: join(out, name) }, maxBuffer: 1e8 }, (error, _, stderr) => done({ error, stderr })));
const guide = "connect-from-a-chat", post = "connect-claude-first-receipt-ai-agent", crawl = ["llms.txt", "llms-full.txt", "llms-cloud.txt", "sitemap.xml"];
const read = (name, f) => readFileSync(join(out, name, f), "utf8");

const [off, on, undated] = await Promise.all([run("off", { CHAT_SETUP: "0" }), run("on", { CHAT_SETUP_DATE: "2026-12-30" }), run("undated", { CHAT_SETUP_DATE: "not a day" })]);
test.after(() => rmSync(out, { recursive: true, force: true }));

test("off: no page, no post, no line", () => {
  assert.ifError(off.error);
  for (const f of [`${guide}.html`, `blog/${post}.html`]) assert.equal(existsSync(join(out, "off", f)), false, f);
  for (const f of [...crawl, "whats-new.html", "index.html", "blog/index.html", "feed.xml"].filter(f => existsSync(join(out, "off", f)))) assert.doesNotMatch(read("off", f), new RegExp(`${guide}|${post}|vernot_receipt_create`), f);
});

test("on without being asked: both are in the crawler files, and it needs a release date", () => {
  assert.ifError(on.error);
  assert.ok(undated.error); assert.match(undated.stderr, /without a release date/);
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) for (const s of [guide, post]) assert.ok(read("on", f).includes(s), `${f} ${s}`);
  for (const f of ["llms.txt", "llms-cloud.txt"]) assert.match(read("on", f), /vernot_receipt_create makes one receipt/, f);
  assert.ok(existsSync(join(out, "on", `${guide}.md`)));
});

test("on: structured data, honest words, links that resolve", () => {
  for (const f of [`${guide}.html`, `blog/${post}.html`]) {
    const html = read("on", f), text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const kinds = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(m => JSON.stringify(JSON.parse(m[1]))).join();
    assert.match(kinds, /FAQPage/, f); assert.match(kinds, /TechArticle|BlogPosting/, f);
    assert.doesNotMatch(text, /\b(certified|notarized|unforgeable|immutable)\b|\bthe first (to|ever)\b|—/i, f);
    for (const must of [/tamper-evident/, /counts as 1/, /in place of a live model/, /Only calls sent through/]) assert.match(text, must, f);
    for (const [, h] of html.matchAll(/href="(?!https?:)([^"#:]*\.(?:html|md|txt|xml))(?:#[^"]*)?"/g)) assert.ok(existsSync(h.startsWith("/") ? join(out, "on", h) : join(out, "on", f, "..", h)), `${f}: broken link ${h}`);
  }
});
