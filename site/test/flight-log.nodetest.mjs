// node --test test/flight-log.nodetest.mjs (after node build.mjs): the signed flight log page and post exist only in a VERNOT_V060=1 build,
// are in the crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = ["drone-flight-log.html", "blog/signed-flight-log-mavlink-drones-ardupilot-px4.html"];
const on = existsSync(dist + files[0]);

test("page and post appear only with VERNOT_V060=1, and are in the crawler files", () => {
  for (const f of files) assert.equal(existsSync(dist + f), on, f);
  const llms = readFileSync(dist + "llms.txt", "utf8"), full = readFileSync(dist + "llms-full.txt", "utf8"), map = readFileSync(dist + "sitemap.xml", "utf8");
  for (const slug of ["drone-flight-log", "signed-flight-log-mavlink-drones-ardupilot-px4"]) {
    for (const [n, t] of [["llms.txt", llms], ["llms-full.txt", full], ["sitemap.xml", map]]) assert.equal(t.includes(slug), on, `${n} ${slug}`);
  }
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("signed-flight-log-mavlink-drones-ardupilot-px4"), on);
});

test("no overclaiming words, structured data present, says what was and was not tested, internal links resolve", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /military[- ]grade|\bunforgeable\b|\bnotarized\b|\bimmutable\b|battle[- ]tested|\bblack box\b/i, f);
    assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.doesNotMatch(text, /\bis (certified|audited|approved)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /John Nowlan/, f);
    assert.match(text, /tamper[- ]evident/i, f);
    assert.match(text, /ArduCopter and PX4[^.]*(simulat)/, f); // both were run in simulation, 22 Dec 2026
    assert.match(text, /not tested[^.]*real (drone|aircraft|airframe)|not yet on a real airframe/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      const base = new URL(dist + f, "file:///");
      assert.ok(existsSync(fileURLToPath(new URL(h, base))), `${f}: broken link ${h}`);
    }
  }
});
