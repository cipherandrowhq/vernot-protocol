// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for witnesses in an agreement (tests/test_agreement_witness.py runs it).
 *   npx tsx kit/vernot-py/scripts/agreement-witness-interop.ts <witness key id>
 * Prints what the witness has to sign, reads its statement from stdin, and prints how the step ended on both sides.
 */
import { createInterface } from "node:readline";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../../../src/vernot/sdk";
import { defineStep, jobDesk, outcome, type WitnessProof } from "../../../src/vernot/job";

async function main() {
  const [buyer, worker] = await Promise.all([1, 2].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) })));
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const say = (x: unknown) => process.stdout.write(`${JSON.stringify(x)}\n`);
  const step = defineStep({
    kind: "delivery.dropoff@1",
    run: async (c) => {
      say({ to: worker.keyId, job: c.job, start: c.start, step: c.step });
      const witness = [JSON.parse((await lines.next()).value as string) as WitnessProof];
      return outcome({ door: "4B" }, { proof: { witness } });
    },
  });
  const desk = (identity: VernotIdentity) => jobDesk({ vernot: vernot({ identity, peers: [publicRecord(buyer), publicRecord(worker)] }), steps: [step] });
  const B = desk(buyer), W = desk(worker);
  const mine = await B.offer({ to: worker.keyId, title: "Deliver", steps: [{ id: "drop", kind: "delivery.dropoff@1", by: "worker", proof: { witness: [{ key_id: process.argv[2], name: "Door lock 4B" }] } }], finishBy: new Date(Date.now() + 3600_000).toISOString() });
  const theirs = (await W.receive(mine.record())).job!;
  await theirs.accept();
  const did = await theirs.do("drop");
  const got = await B.receive(theirs.record());
  say({ ok: did.ok, why: did.ok ? null : String(did.error), refused: got.refused, seen: mine.state().steps.drop.confirmedBy ?? null });
  process.exit(0);
}
void main();
