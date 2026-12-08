// node --test test/anchor.nodetest.mjs: the built checker verifies a recorded anchor record (real TSA tokens, 4 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const here = new URL(".", import.meta.url);
const ctx = { crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, console, Uint8Array, URL };
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL("../assets/checker.js", here), "utf8") + ";globalThis.VernotChecker = VernotChecker;", ctx);
const V = JSON.parse(readFileSync(new URL("../../test-vectors/anchor/vectors.json", here), "utf8"));

const record = (tsa) => JSON.stringify({
  statement: { type: "vernot-anchor-v1", checkpoints: ["vernot anchor test vector"] },
  digest: V.digest, ots: null, created_at: "2026-12-04T09:16:06.000Z",
  tsa: tsa.map((n) => ({ name: n, url: "", nonce: V.nonce, token: V[`${n}.tsr`] })),
});

test("two TSAs pass", async () => {
  const checks = await ctx.VernotChecker.checkAnchorRecord(record(["freetsa", "digicert"]), []);
  assert.equal(checks[0].state, "pass", checks[0].detail);
});

test("one TSA fails", async () => {
  const checks = await ctx.VernotChecker.checkAnchorRecord(record(["freetsa"]), []);
  assert.equal(checks[0].state, "fail");
});
