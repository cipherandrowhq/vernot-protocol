// node --test test/refusal-receipts.nodetest.mjs (after node build.mjs): the two posts about refusal receipts and the
// EU AI Act export are listed only when POSTS_ON says so (lib/refusal-receipts.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { POSTS_ON, RECEIPTS_ON } from "../lib/refusal-receipts.mjs";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const closed = existsSync(new URL("../content/posts-agent-controls.mjs", import.meta.url));

test("the posts are in no file until they are approved", { skip: !closed && "closed posts not in this checkout" }, () => {
  const hits = readdirSync(dist, { recursive: true }).filter(f => /\.(html|md|txt|xml|json)$/.test(f))
    .filter(f => /signed-refusal-receipts|compliance-export-pack-eu/.test(f + readFileSync(join(dist, f), "utf8")));
  if (POSTS_ON) assert.ok(hits.length >= 4, String(hits)); else assert.deepEqual(hits, []);
  assert.equal((readFileSync(join(dist, "_redirects"), "utf8").match(/^\/blog\/(signed-refusal|compliance-export-pack)\S+ \/blog\/ 302$/gm) || []).length, POSTS_ON ? 0 : 4);
  const js = join(dist, "account/portal.js");
  if (existsSync(js)) assert.match(readFileSync(js, "utf8"), new RegExp(`RECEIPTS_ON = ${RECEIPTS_ON};`));
});
