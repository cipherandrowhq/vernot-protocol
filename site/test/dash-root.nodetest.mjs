import { test } from "node:test";
import assert from "node:assert/strict";
import { dashTarget, onRequest } from "../functions/index.js";

test("dash.* root goes to the dashboard sign-in", () => {
  assert.equal(dashTarget("https://dash.vernot.dev/"), "https://dash.vernot.dev/account/");
  assert.equal(dashTarget("https://dash.vernot.dev/?ref=x"), "https://dash.vernot.dev/account/?ref=x");
});

test("other hosts and paths are untouched", () => {
  assert.equal(dashTarget("https://vernot.dev/"), null);
  assert.equal(dashTarget("https://redesign-pr126.vernot-site.pages.dev/"), null);
  assert.equal(dashTarget("https://dash.vernot.dev/account/"), null);
  assert.equal(dashTarget("https://dash.vernot.dev/faq.html"), null);
});

test("onRequest redirects with 302 or falls through", async () => {
  const r = onRequest({ request: new Request("https://dash.vernot.dev/"), next: () => "next" });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "https://dash.vernot.dev/account/");
  assert.equal(onRequest({ request: new Request("https://vernot.dev/"), next: () => "next" }), "next");
});
