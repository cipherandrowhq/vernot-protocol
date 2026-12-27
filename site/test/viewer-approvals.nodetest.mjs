// The receipt viewer says what an approval shows, and no more: whose key signed it, and whether it came before the action.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { lib, trail, keys, people } from "./approval-trails.mjs";

const ctx = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout, CompressionStream, DecompressionStream, Blob, Response });
vm.runInContext(readFileSync(new URL("../assets/viewer.js", import.meta.url), "utf8") + ";globalThis.V = VernotViewer;", ctx);
const see = (text) => ctx.V.view(text, { keys });
const line = (r) => r.checks.find((c) => c.id === "approvals");
const { agent, jane, helper } = people;
const OWN = /agent's own key/, LATE = /after the action ran/;

test("an approval by someone else's key, before the action, still checks out", async () => {
  const r = await see((await trail()).text);
  assert.equal(r.verdict, "valid");
  assert.equal(r.steps[1].approval.state, "pass");
  assert.match(r.steps[1].title, /^jane@example\.com approved/);
});

test("an approval signed with the agent's own key is a caution that names the key, not a person's yes", async () => {
  const r = await see((await trail({ by: agent })).text);
  assert.equal(r.verdict, "review");
  assert.equal(r.headline, "Authentic, with a note on approvals");
  const st = r.steps[1];
  assert.equal(st.state, "warn");
  assert.match(st.approval.detail, OWN);
  assert.doesNotMatch(st.title, /jane|person/);
  assert.match(line(r).detail, OWN);
  assert.equal(line(r).state, "warn");
});

test("a no signed with the agent's own key gets the same note", async () => {
  const r = await see((await trail({ by: agent, decision: "denied", result: false })).text);
  assert.equal(r.verdict, "review");
  assert.match(r.steps[1].approval.detail, OWN);
  assert.doesNotMatch(r.steps[1].title, /jane|person/);
});

test("a grant does not hide the agent's own key, on either end of it", async () => {
  for (const o of [{ by: agent, from: jane }, { by: helper, from: agent }]) {
    const r = await see((await trail(o)).text);
    assert.equal(r.verdict, "review");
    assert.match(r.steps[1].approval.detail, OWN);
  }
  assert.equal((await see((await trail({ by: helper, from: jane })).text)).verdict, "valid");
});

test("an approval signed after the action ran is a caution; a clock a few seconds out is not", async () => {
  const r = await see((await trail({ signedAfterMs: 10 * 60_000 })).text);
  assert.equal(r.verdict, "review");
  assert.match(r.steps[1].approval.detail, LATE);
  assert.match(line(r).detail, LATE);
  assert.equal((await see((await trail({ signedAfterMs: 20_000 })).text)).verdict, "valid");
});

test("both notes show when both are true", async () => {
  const r = await see((await trail({ by: agent, signedAfterMs: 10 * 60_000 })).text);
  assert.match(r.steps[1].approval.detail, OWN); assert.match(r.steps[1].approval.detail, LATE);
  assert.match(line(r).detail, OWN); assert.match(line(r).detail, LATE);
});

test("a note does not hide that the approver's key could not be confirmed", async () => {
  const { StaticKeyResolver } = lib, only = { name: "the test keys", resolver: new StaticKeyResolver([await keys.resolver.resolve(agent.keyId)]) };
  const r = await ctx.V.view((await trail({ signedAfterMs: 10 * 60_000 })).text, { keys: only });
  assert.match(line(r).detail, /could not be fully checked/); assert.match(line(r).detail, LATE);
  assert.equal(r.headline, "Authentic, approvals not fully checked");
});

test("a changed approval still fails, whoever signed it", async () => {
  const { records } = await trail({ by: agent });
  records[1].approval.principal = "mailto:mallory@example.com";
  assert.equal((await see(records.map((x) => JSON.stringify(x)).join("\n"))).verdict, "invalid");
});

test("an approval opened on its own says when the agent it covers signed it", async () => {
  const own = await see(JSON.stringify((await trail({ by: agent })).approval));
  assert.equal(own.verdict, "review");
  assert.match(own.summary, OWN);
  assert.doesNotMatch(own.headline, /jane|person/);
  assert.equal((await see(JSON.stringify((await trail()).approval))).verdict, "valid");
});
