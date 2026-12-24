// node --test test/more-tools.nodetest.mjs (after node build.mjs): the post and its cards exist only in a VERNOT_MORE_TOOLS=1 build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const slug = "signed-tool-calls-haystack-dify-flowise-langflow-pi";

test("the post, its cards and its crawler entries appear only with VERNOT_MORE_TOOLS=1", () => {
  const on = process.env.VERNOT_MORE_TOOLS === "1";
  assert.equal(existsSync(`${dist}blog/${slug}.html`), on);
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml", "blog/index.html", "integrations.html"]) assert.equal(readFileSync(dist + f, "utf8").includes(slug), on, f);
  assert.equal(/Activepieces/.test(readFileSync(dist + "integrations.html", "utf8")), on);
});
