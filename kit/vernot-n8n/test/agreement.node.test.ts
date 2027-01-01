// SPDX-License-Identifier: MIT
// Offline tests of the Agreement part of the built node, against the fake mailbox the SDK's own tests use.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeHelpers, type IExecuteFunctions, type INode, type INodeExecutionData, type INodeParameters } from "n8n-workflow";
import type { Vernot as VernotNode } from "../nodes/Vernot/Vernot.node";
import { agreements, createIdentity } from "../../vernot-sdk/src/index";
import { fakeJobCloud } from "../../../src/vernot/__tests__/fakeJobCloud";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Vernot } = require("../dist/nodes/Vernot/Vernot.node.js") as { Vernot: typeof VernotNode };

/** The credential always holds a key. With a private link it is not the one that signs. */
const STRANGER = JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: "77".repeat(32) });
type Params = Record<string, unknown>;
function ctx(items: Params[], extra: { cred?: Record<string, unknown>; continueOnFail?: boolean; files?: Record<string, string> } = {}): IExecuteFunctions {
  const data: INodeExecutionData[] = items.map(() => ({ json: { order: "A-1042" } }));
  const node = { name: "VERNOT", type: "vernot", typeVersion: 2, position: [0, 0] as [number, number], parameters: {} };
  // As n8n does on load: a saved value with no field for this operation is dropped.
  const { description } = new Vernot(), known = items.map((p) => NodeHelpers.getNodeParameters(description.properties, { resource: "agreement", ...p } as INodeParameters, true, false, node as INode, description)! as Params);
  const at = (o: unknown, path: string) => path.split(".").reduce<unknown>((x, k) => (x as Params | undefined)?.[k], o);
  return {
    getInputData: () => data,
    getNodeParameter: (name: string, i: number, fallback?: unknown) => at(known[i], name) ?? fallback,
    getCredentials: async () => extra.cred ?? { agentKey: STRANGER },
    getNode: () => node,
    continueOnFail: () => Boolean(extra.continueOnFail),
    helpers: { getBinaryDataBuffer: async (_i: number, name: string) => { const f = extra.files?.[name]; if (f === undefined) throw new Error(`This item has no binary field ${name}`); return Buffer.from(f); } },
  } as unknown as IExecuteFunctions;
}
const run = async (p: Params | Params[], extra = {}) => { const [out] = await new Vernot().execute.call(ctx([p].flat(), extra)); return out.map((x) => x.json as Record<string, any>); };

async function agreed() {
  const cloud = fakeJobCloud(), real = globalThis.fetch, seeds = [31, 32].map((n) => new Uint8Array(32).fill(n));
  const [store, shop] = await Promise.all(seeds.map((seed) => createIdentity({ seed }))), folder = () => mkdtempSync(join(tmpdir(), "n8n-"));
  const buyer = agreements({ identity: store, seed: seeds[0], folder: folder(), apiKey: "k", monthlyLimit: "100.00 USD", fetch: cloud.fetch as typeof fetch }), worker = agreements({ identity: shop, seed: seeds[1], folder: folder(), fetch: cloud.fetch as typeof fetch });
  const o = await buyer.offer({ to: shop.keyId, title: "Print flyers", steps: [{ id: "print", what: "Print 500 flyers", price: "40.00 USD", files: ["photo"] }], finishBy: new Date(Date.now() + 3_600_000).toISOString() });
  const { id } = await worker.answer(o.link!, "accept", { trust: store.keyId });
  await buyer.read(id);
  globalThis.fetch = cloud.fetch as typeof fetch;
  return { worker: worker.privateLink(id), buyer: buyer.privateLink(id), shared: o.link!, buyerKey: JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: "1f".repeat(32) }), end: () => { globalThis.fetch = real; } };
}

test("a workflow does a step, another checks it, and the payment goes out once it is okay", async () => {
  const x = await agreed(), own = { cred: { agentKey: x.buyerKey, apiKey: "k" } };
  try {
    const [read] = await run({ operation: "read", link: x.worker });
    assert.equal(read.order, "A-1042");
    assert.equal(read.agreement.mailbox_id, x.worker.split("#")[1].split(".")[0]);
    assert.deepEqual([read.agreement.you, read.agreement.status, read.agreement.okay_to_pay], ["worker", "working", false]);
    await run({ operation: "start", link: x.worker, step: "print", price: "40.00 USD" });
    await assert.rejects(run({ operation: "submit", link: x.worker, step: "print", price: "40.00 USD" }), /photo/);
    const [handed] = await run({ operation: "submit", link: x.worker, step: "print", price: "40.00 USD", files: { file: [{ label: "photo", binary: "data" }] }, submitOptions: { result: '{"flyers":500}' } }, { files: { data: "a photo" } });
    assert.equal(handed.agreement.steps[0].status, "to_check");
    assert.deepEqual(handed.agreement.steps[0].result, { flyers: 500 });
    const [checked] = await run({ operation: "check", link: x.shared, step: "print", right: true, how: "Counted them" }, own);
    assert.equal(checked.agreement.steps[0].status, "ok");
    await run({ operation: "finish", link: x.worker });
    const [done] = await run({ operation: "confirm", link: x.shared }, own);
    assert.deepEqual([done.agreement.okay_to_pay, done.agreement.payment.amount], [true, "40.00 USD"]);
    assert.equal((await run({ operation: "paid", link: x.shared, reference: "tr_1" }, own))[0].agreement.okay_to_pay, false);
    assert.equal((await run({ operation: "received", link: x.worker }))[0].agreement.payment.status, "received");
  } finally { x.end(); }
});

test("a result is only right when somebody says so, and the link never comes out", async () => {
  const x = await agreed();
  try {
    const out = JSON.stringify(await run({ operation: "read", link: x.worker }));
    for (const part of x.worker.split("#")[1].split(".").slice(1)) assert.ok(!out.includes(part.slice(1)));
    await run({ operation: "submit", link: x.worker, step: "print", price: "40.00 USD", files: { file: [{ label: "photo", binary: "data" }] } }, { files: { data: "x" } });
    const [no] = await run({ operation: "check", link: x.buyer, step: "print", how: "Never looked at Result Is Right" });
    assert.equal(no.agreement.steps[0].status, "failed");
  } finally { x.end(); }
});

test("one bad item does not stop the others when the node may continue", async () => {
  const x = await agreed();
  try {
    const out = await run([{ operation: "read", link: "https://acme.com" }, { operation: "read", link: x.shared }, { operation: "start", link: x.worker, step: "print", startOptions: { details: "[1]" } }], { continueOnFail: true });
    assert.match(out[0].error, /not the link of an agreement/);
    assert.equal(out[1].agreement.you, "neither");
    assert.match(out[2].error, /Details is an object/);
  } finally { x.end(); }
});

test("it has no way to offer, accept, change or end for money", () => {
  const list = new Vernot().description.properties.find((p) => p.name === "operation" && p.displayOptions?.show?.resource?.includes("agreement"))!;
  assert.deepEqual(list.options!.map((o) => (o as { value: string }).value), ["note", "check", "confirm", "dispute", "finish", "submit", "read", "received", "paid", "start", "failed"]);
});

test("a workflow saved before agreements existed is still a tool call, in both versions", () => {
  const { description } = new Vernot(), saved = { toolName: "issue_refund", toolArguments: "{}" };
  for (const typeVersion of [1, 2]) {
    const p = NodeHelpers.getNodeParameters(description.properties, saved, true, false, { typeVersion } as INode, description)!;
    assert.deepEqual([p.resource, p.operation, p.toolName, p.link], ["toolCall", "sign", "issue_refund", undefined]);
  }
});
