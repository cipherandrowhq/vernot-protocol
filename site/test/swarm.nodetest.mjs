// node --test site/vernot/test/swarm.nodetest.mjs: every attack in the robots page fleet sim goes through
// the real checker bundle, and the target robot refuses it for the reason the page shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ctx = { console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, setTimeout, clearTimeout };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(join(HERE, "../assets/checker.js"), "utf8") + "\n;window.VernotChecker = VernotChecker;", ctx);
vm.runInContext(readFileSync(join(HERE, "../assets/swarm.js"), "utf8"), ctx);
const C = ctx.VernotChecker, F = ctx.VernotFleet;

const WANT = {
  edit: "bad_signature", replay: "replay", spoof: "bad_signature", ownkey: "key_unknown",
  otherfleet: "sender_not_allowed", stolen: "key_revoked", recorded: "stale", backdate: "bad_signature",
  redirect: "not_for_this_robot", strip: "unsigned", forge: "bad_signature",
};

test("fleet control's own orders run on every robot", async () => {
  const fleet = await F.create(C);
  for (const r of F.ROBOTS) {
    const res = await fleet.deliver(r, await fleet.order(r, "goto C2"));
    assert.equal(res.ok, true, `${r}: ${res.detail}`);
  }
});

test("every attack is refused for its reason, on every robot, with the real checker", async () => {
  const fleet = await F.create(C);
  assert.equal(JSON.stringify(F.ATTACKS.map(a => a.id).sort()), JSON.stringify(Object.keys(WANT).sort()));
  for (const r of F.ROBOTS) for (const a of F.ATTACKS) {
    const atk = await fleet.attack(a.id, r);
    const res = await fleet.deliver(r, atk.wire);
    assert.equal(res.ok, false, `${a.id} ran on ${r}`);
    assert.equal(res.reason, WANT[a.id], `${a.id} on ${r}: ${res.detail}`);
  }
});

test("a replay is refused by the robot that ran it, and each robot keeps its own list", async () => {
  const fleet = await F.create(C);
  const w = await fleet.order("amr-1", "goto A1");
  assert.equal((await fleet.deliver("amr-1", w)).ok, true);
  assert.equal((await fleet.deliver("amr-1", w)).reason, "replay");
  assert.equal((await fleet.deliver("amr-2", w)).reason, "not_for_this_robot");
});

test("honest orders still run after every attack", async () => {
  const fleet = await F.create(C);
  for (const a of F.ATTACKS) await fleet.deliver("amr-3", (await fleet.attack(a.id, "amr-3")).wire);
  assert.equal((await fleet.deliver("amr-3", await fleet.order("amr-3", "goto D4"))).ok, true);
});
