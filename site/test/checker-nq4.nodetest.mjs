// The checker verifies hybrid NQ4 (composite ML-DSA-44 + Ed25519, spec 8.5) and refuses a changed one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout });
vm.runInContext(readFileSync(new URL("../assets/checker.js", import.meta.url), "utf8") + ";globalThis.VernotChecker = VernotChecker;", ctx);
const C = ctx.VernotChecker;
const demo = await C.makeDemo();
const opts = () => ({ keys: demo.keys, receiptTrust: demo.receiptTrust, seen: C.newSeenList() });
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toB64 = b => btoa(String.fromCharCode(...b));

test("a hybrid NQ4 message verifies", async () => {
  const { hybrid } = await demo.samples();
  assert.equal(b64(hybrid.wire)[0], 0x13);
  const r = await C.check(hybrid.wire, undefined, opts());
  assert.equal(r.verdict, "valid", JSON.stringify(r.checks));
  assert.equal(r.wire.format, "NQ4");
  assert.match(r.checks.find(c => c.id === "signature").detail, /Ed25519/);
  assert.equal(r.message.content, "Release payment batch 118: 14 payments, $86,400.");
});

test("a changed NQ4 message is refused", async () => {
  const { hybrid } = await demo.samples();
  for (const at of [10, -100, -2000]) {
    const w = b64(hybrid.wire);
    w[at < 0 ? w.length + at : at] ^= 1;
    const r = await C.check(toB64(w), undefined, opts());
    assert.equal(r.verdict, "invalid", `flip at ${at}`);
  }
});
