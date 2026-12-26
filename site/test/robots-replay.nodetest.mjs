// The 3D replay on the robots page must load from this site only: the live content security policy blocks every other host.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const at = (p) => new URL("../" + p, import.meta.url);
const js = readFileSync(at("assets/robots.js"), "utf8"), page = readFileSync(at("content/robots.mjs"), "utf8"), scene = readFileSync(at("assets/robots/scene/index.w3d"), "utf8");

test("the replay fetches nothing from another host", () => {
  assert.doesNotMatch(js, /(import\(|src\s*=|fetch\(|load\()\s*["'`]https?:/);
});
test("every texture the replay draws is in the repo", () => {
  const names = [...scene.matchAll(/url='"[^"]*\/([^/"]+)\.\w+"' role='baseColorMap'/g)].map((m) => m[1]);
  assert.ok(names.length > 10);
  for (const n of new Set(names)) assert.ok(existsSync(at(`assets/robots/tex/${n}.webp`)), n);
});
test("each command in the results table has a start time in the replay", () => {
  const table = page.match(/<table id="robo-runs">[\s\S]*?<\/table>/)[0], rows = table.match(/<tr><td>/g).length;
  assert.equal(js.match(/STARTS = \[([^\]]+)\]/)[1].split(",").length, rows);
});
