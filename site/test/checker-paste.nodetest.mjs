// What people paste into the checker: a trail goes to the receipt viewer, a receipt alone says what is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ctx = vm.createContext({ console, crypto, TextEncoder, TextDecoder, atob, btoa, performance, URL, setTimeout, window: {} });
vm.runInContext(readFileSync(join(HERE, "../assets/checker.js"), "utf8") + "\n;globalThis.C = VernotChecker;", ctx);
const C = ctx.C;
const wire = "ETL__wAA", receipt = { attestation: { log_id: "x" }, signature: "y" };
const record = JSON.stringify({ trail: "trail_1", seq: 0, envelope: { vernot: 1, format: "NQ2", wire }, stamp: { status: "stamped", receipt } });

test("one line of a trail, or the whole file, goes to the receipt viewer", () => {
  assert.equal(C.isTrailInput(record), true);
  assert.equal(C.isTrailInput(record + "\n" + record + "\n"), true);
});
test("a receipt alone says what is missing", () => {
  assert.throws(() => C.parseInput(JSON.stringify(receipt)), /This is a receipt.*receipt box/);
  assert.throws(() => C.parseInput(JSON.stringify({ receipt })), /This is a receipt/);
});
