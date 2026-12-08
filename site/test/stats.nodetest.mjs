// node --test test/stats.nodetest.mjs (named so vitest skips it): the stats endpoint forwards only allowlisted, content-free fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, pageGroup, onRequestPost } from "../functions/api/e.js";

test("page groups", () => {
  assert.equal(pageGroup("/quickstart.html"), "quickstart");
  assert.equal(pageGroup("/how-to-use.html"), "how-to");
  assert.equal(pageGroup("/blog/why-sign.html"), "blog");
  assert.equal(pageGroup("/"), "home");
  assert.equal(pageGroup("/nope.html"), "other");
});

test("drops unknown events and every field not on the list", () => {
  assert.equal(clean({ event: "identify", props: { email: "a@b.c" } }), null);
  const [e, p] = clean({ event: "checker_run", path: "/checker.html", props: { verdict: "valid", source: "paste", message: "SECRET", email: "a@b.c" } });
  assert.equal(e, "checker_run");
  assert.deepEqual(p, { path: "/checker.html", page: "checker", verdict: "valid", source: "paste" });
  const [, w] = clean({ event: "waitlist_signup", path: "/early-access.html", props: { want: ["hosted", "x<script>"], email: "a@b.c" } });
  assert.deepEqual(w.want, ["hosted"]);
  assert.ok(!JSON.stringify(w).includes("@"));
  const [, pv] = clean({ event: "pageview", path: "/checker.html?m=abc#m=xyz", props: { ref: "News.YCombinator.com/item?id=1" } });
  assert.equal(pv.path, "/checker.html");
  assert.equal(pv.ref_host, "news.ycombinator.com");
});

test("sends nothing until STATS_SALT is set, or with DNT or GPC", async () => {
  const calls = [];
  globalThis.fetch = async (...a) => { calls.push(a); return new Response(null); };
  const req = h => new Request("https://x/api/e", { method: "POST", headers: h, body: JSON.stringify({ event: "pageview", path: "/" }) });
  const run = (env, h = {}) => onRequestPost({ request: req(h), env, waitUntil: p => p });
  await run({});
  await run({ POSTHOG_KEY: "phc_test" });
  await run({ POSTHOG_KEY: "phc_test", STATS_SALT: "s" }, { dnt: "1" });
  await run({ POSTHOG_KEY: "phc_test", STATS_SALT: "s" }, { "sec-gpc": "1" });
  assert.equal(calls.length, 0);
  await run({ POSTHOG_KEY: "phc_test", STATS_SALT: "s" }, { "cf-connecting-ip": "203.0.113.9", "user-agent": "ua" });
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0][1].body);
  assert.equal(body.properties.$ip, null);
  assert.equal(body.properties.$process_person_profile, false);
  assert.ok(!calls[0][1].body.includes("203.0.113.9"));
  assert.match(body.distinct_id, /^v_[0-9a-f]{24}$/);
});
