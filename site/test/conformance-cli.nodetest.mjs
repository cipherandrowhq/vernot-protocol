// node --test test/conformance-cli.nodetest.mjs (after node build.mjs): the one-command conformance test is on the site and in the
// crawler files unless VERNOT_CONFORMANCE_CLI=0, names the real package, and makes no claim of a mark.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SITE } from "../content/site.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const read = f => readFileSync(dist + f, "utf8");
const on = SITE.conformanceCli;
const post = "blog/test-your-vernot-implementation-one-command.html";
const pkg = ["../../../conformance/package.json", "../../conformance/package.json"].map(p => new URL(p, import.meta.url)).find(u => existsSync(u));
const command = `npx ${JSON.parse(readFileSync(pkg, "utf8")).name} test`;

test("shown everywhere or nowhere", () => {
  assert.equal(existsSync(dist + post), on);
  for (const f of ["test-vectors.html", "llms.txt", "whats-new.html"]) assert.equal(read(f).includes(command), on, f);
  for (const f of ["sitemap.xml", "llms-full.txt"]) assert.equal(read(f).includes("test-your-vernot-implementation-one-command"), on, f);
});

test("wording and structured data", { skip: !on }, () => {
  const html = read(post);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /\bcertif|\bnotari/i);
  assert.match(html, /application\/ld\+json/);
});

test("every area of the suite has a name on the page", () => {
  const rows = read("test-vectors.html").match(/<h3 id="areas"[\s\S]*?<\/table>/)[0];
  assert.doesNotMatch(rows, />[a-z_]+\.[a-z_]+<\/a>/);
});
