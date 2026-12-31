// node --test test/live.nodetest.mjs (after node build.mjs): the home page's live code panel. What it shows must be
// what the open SDK really returns.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url)), dist = root + "dist/";
const home = readFileSync(dist + "index.html", "utf8"), block = home.slice(home.indexOf('id="live"'), home.indexOf('id="formats"'));
const lab = new Function(readFileSync(root + "assets/live-lab.js", "utf8") + ";return LiveLab")().createLab();

test("a second agent can never pay more than either limit, and revoking the key in the middle stops it", async () => {
  const l = await lab;
  assert.equal((await l.delegation(50000, 10000, 6000, false)).ok, true);
  assert.equal((await l.delegation(50000, 10000, 12400, false)).reason, "delegation_caveat");
  assert.equal((await l.delegation(50000, 60000, 55000, false)).ok, false, "handing on more than you have gives nothing extra");
  assert.equal((await l.delegation(50000, 10000, 6000, true)).reason, "delegation_untrusted");
});

test("every way of changing a run is caught, and the untouched copy passes", async () => {
  const l = await lab; assert.equal((await l.handoffs()).length, 4);
  assert.equal((await l.checkRun("")).ok, true);
  for (const how of ["edit", "remove", "swap", "cut"]) { const r = await l.checkRun(how); assert.equal(r.ok, false, how); assert.ok(r.problems.length, how); assert.ok(block.includes(`data-tamper="${how}"`), how); }
  assert.equal((await l.checkRun("")).ok, true, "the original is left alone");
});

test("a call passes only with the person's signed yes", async () => {
  const l = await lab;
  assert.equal((await l.approval("approved")).ok, true);
  for (const d of ["denied", "none"]) assert.equal((await l.approval(d)).ok, false, d);
});

test("the bundle is current, loads only when the panel is near, and leaves out the paid gateway code", () => {
  execFileSync("node", ["live-lab/build.mjs", "--check"], { cwd: root });
  assert.ok(existsSync(dist + "assets/live-lab.js")); assert.ok(statSync(dist + "assets/live-lab.js").size < 220_000);
  assert.ok(!/<script[^>]+live-lab/.test(home));
  assert.doesNotMatch(readFileSync(root + "live-lab/entry.ts", "utf8"), /vernot\/(firewall|guard|undo|control)/);
});

test("old links still land on the panel, and every home page has it", () => {
  for (const id of ["delegation", "handoffs", "controls"]) assert.equal((home.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, id);
  for (const l of ["de", "ar", "ja"]) if (existsSync(`${dist}${l}/index.html`)) { // the words are translated; code and results stay English, left to right
    const page = readFileSync(`${dist}${l}/index.html`, "utf8"), at = page.indexOf('id="live"'), part = page.slice(at, page.indexOf("</section>", at));
    assert.ok(at > 0 && !part.includes("Change a value. See the check."), l); assert.match(part, /<pre tabindex="0" lang="en" dir="ltr"/, l);
  }
  assert.match(readFileSync(root + "assets/live.css", "utf8"), /prefers-reduced-motion/);
});

test("what the panel says about agent controls matches the pricing page, in every language", { skip: !existsSync(new URL("../../cipherandrow/content/site.mjs", import.meta.url)) }, async () => { // that site is not in the open repo
  const { PRICE } = await import("../../cipherandrow/content/site.mjs");
  assert.ok(!("freeAgents" in PRICE), "agents have no limit on the pricing page");
  const foot = page => page.match(/<p class="small lc-foot">([\s\S]*?)<\/p>/)[1], en = foot(home);
  assert.doesNotMatch(en, /paid|undo/, "on every plan; undoing writes needs the Control pack");
  assert.ok(en.includes("with unlimited protected agents"));
  for (const f of readdirSync(root + "content/words")) {
    const text = foot(readFileSync(`${dist}${f.slice(0, -5)}/index.html`, "utf8"));
    assert.ok(text !== en && !/\d/.test(text) && text.includes("VERNOT Cloud") && text.includes("gateway.html"), f);
  }
});
