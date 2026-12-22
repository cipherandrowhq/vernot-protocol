// SPDX-License-Identifier: Apache-2.0
// Throughput numbers. Quick smoke by default; `BENCH=1 npx vitest run test/bench` prints the full table.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { EmailTrail, verifyEmail, composeMessage, gmailSender, type Draft } from "../../src";
import { verifyAssertion, parseCoseKey } from "../../src/passkey";
import { SoftAuthenticator } from "../sim/authenticator";
import { FakeGmail } from "../sim/mail";

const FULL = process.env.BENCH === "1";
const N = FULL ? 1000 : 20;
const ms = (t0: number) => performance.now() - t0;
const mb = () => Math.round(process.memoryUsage().heapUsed / 1e6);

async function oneEmail(agent: any, jane: any, i: number) {
  const gmail = new FakeGmail(); const to = [`u${i}@example.com`];
  const d: Draft = { subject: "Re: case " + i, text: `Hello ${i},\nYour request is done.\n` };
  const t = EmailTrail.start({ agent, threadId: "t" + i });
  await t.drafted(d, { model: "mock", prompt: "p", to });
  await t.reviewed({ approver: jane, decision: "approved", draft: d, final: d });
  const { raw } = composeMessage(d, { from: "a@example.com", to });
  await t.send(raw, gmailSender(gmail, raw), { to });
  const c = await t.close();
  return { c, raw, d, to };
}

describe("bench (small shared CPU; numbers are indicative)", () => {
  it("draft + approve + send + close, then verify", async () => {
    const agent = await createIdentity(), jane = await createIdentity(); const peers = [publicRecord(agent), publicRecord(jane)];
    const heap0 = mb(); const t0 = performance.now(); const done = [];
    for (let i = 0; i < N; i++) done.push(await oneEmail(agent, jane, i));
    const build = ms(t0);
    const recs = done.reduce((n, x) => n + x.c.records.length, 0);
    const t1 = performance.now();
    for (const x of done) { const v = await verifyEmail(x.c.records, peers, { approvers: [jane.keyId], final: x.d, sent: x.raw, to: x.to }); expect(v.ok).toBe(true); }
    const ver = ms(t1);
    const out = { emails: N, records: recs, build_ms: Math.round(build), emails_per_s: +(N / (build / 1000)).toFixed(1), records_per_s: +(recs / (build / 1000)).toFixed(1), ms_per_record: +(build / recs).toFixed(2), verify_all_ms: Math.round(ver), verify_ms_per_email: +(ver / N).toFixed(2), heap_mb_delta: mb() - heap0 };
    if (FULL) console.log("BENCH thread", JSON.stringify(out));
  }, 300_000);

  it("one trail with a long chain (many draft+review rounds, one send)", async () => {
    const agent = await createIdentity(), jane = await createIdentity(); const peers = [publicRecord(agent), publicRecord(jane)];
    const k = FULL ? 500 : 20; const heap0 = mb(); const gmail = new FakeGmail();
    const t = EmailTrail.start({ agent }); const t0 = performance.now();
    for (let i = 0; i < k; i++) {
      const d: Draft = { subject: "m" + i, text: "body " + i };
      await t.drafted(d); await t.reviewed({ approver: jane, decision: "approved", draft: d, final: d });
    }
    const last: Draft = { subject: "m" + (k - 1), text: "body " + (k - 1) };
    const { raw } = composeMessage(last, { from: "a@example.com", to: ["b@example.com"] });
    await t.send(raw, gmailSender(gmail, raw));
    const c = await t.close(); const build = ms(t0);
    const t1 = performance.now(); const v = await verifyEmail(c.records, peers, { approvers: [jane.keyId] }); const ver = ms(t1);
    if (FULL) console.log("BENCH chain", JSON.stringify({ messages: k, records: c.records.length, build_ms: Math.round(build), verify_ms: Math.round(ver), verify_ok: v.ok, heap_mb_delta: mb() - heap0, problems: v.problems.slice(0, 2) }));
  }, 600_000);

  it("passkey assertion verify", () => {
    const a = new SoftAuthenticator(); const key = parseCoseKey(a.coseKey()); const n = FULL ? 2000 : 20; const xs = Array.from({ length: n }, (_, i) => a.assert({ challenge: "c" + i, signCount: i + 1 }));
    const t0 = performance.now();
    xs.forEach((x, i) => expect(verifyAssertion(x, { publicKey: key, rpId: a.rpId, origins: [a.origin], challenge: "c" + i, prevSignCount: i }).ok).toBe(true));
    if (FULL) console.log("BENCH passkey", JSON.stringify({ n, ms_per_verify: +(ms(t0) / n).toFixed(3) }));
  });
});
