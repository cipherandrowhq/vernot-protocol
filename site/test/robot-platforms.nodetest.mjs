// node --test test/robot-platforms.nodetest.mjs (after node build.mjs): the robot platforms page and post are in the build and
// the crawler files unless VERNOT_ROBOT_PLATFORMS=0, keep to the wording rules, and say what was not tested.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const on = process.env.VERNOT_ROBOT_PLATFORMS !== "0";
const files = ["robot-platforms.html", "blog/signed-logs-lerobot-isaac-lab-viam-formant-dji.html"];

test("in the build and the crawler files only when switched on", () => {
  for (const f of files) {
    assert.equal(existsSync(dist + f), on, f);
    for (const c of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(readFileSync(dist + c, "utf8").includes(f.replace(/\.html$/, "")), on, `${c} ${f}`);
  }
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("robot-platforms.html"), on);
});

test("honest wording, structured data, working links", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bnotarized\b|\bcertified\b|\bimmutable\b|\bthe first\b|\bfirst (to|ever)\b/i, f);
    assert.match(text, /physical robot or drone/, f);
    assert.match(text, /not reviewed or endorsed/, f);
    assert.match(text, /John Nowlan/, f);
    assert.match(html, /application\/ld\+json/, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (/\.(html|md|txt|xml)$/.test(h)) assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
