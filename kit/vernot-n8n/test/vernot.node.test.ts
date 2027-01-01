// SPDX-License-Identifier: MIT
// Offline tests of the built package: the node runs against a hand-made n8n execute context and a fake VERNOT Cloud.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NodeHelpers, type IExecuteFunctions, type INode, type INodeExecutionData, type INodeParameters } from "n8n-workflow";
import type { VernotApi as VernotCredential } from "../credentials/VernotApi.credentials";
import type { Vernot as VernotNode } from "../nodes/Vernot/Vernot.node";
import { createIdentity, keyRecordFromJson, verifyTrail } from "../../vernot-sdk/src/index";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Vernot } = require("../dist/nodes/Vernot/Vernot.node.js") as { Vernot: typeof VernotNode };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { VernotApi } = require("../dist/credentials/VernotApi.credentials.js") as { VernotApi: typeof VernotCredential };

/** The text of an identity file, as `loadOrCreateIdentity` writes it. */
const keyText = (byte: string, extra: object = {}) => JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: byte.repeat(32), ...extra });
const agentKey = keyText("5a");

type Params = Record<string, unknown>;
function ctx(items: Params[], cred: Record<string, unknown> | null, extra: { continueOnFail?: boolean; warnings?: string[]; typeVersion?: number } = {}): IExecuteFunctions {
  const data: INodeExecutionData[] = items.map(() => ({ json: { order: "A-1042" } }));
  const typeVersion = extra.typeVersion ?? 2;
  // Version 2 keeps the optional fields in a collection, version 1 beside the others.
  const saved = items.map(({ toolName, toolArguments, ...options }) => (typeVersion >= 2 ? { toolName, toolArguments, additionalOptions: options } : { toolName, toolArguments, ...options }) as Params);
  // As n8n does on load: a saved value with no field in this version of the node is dropped.
  const { description } = new Vernot(), node = { name: "Vernot", type: "vernot", typeVersion, position: [0, 0] as [number, number], parameters: {} };
  const known = saved.map((p) => NodeHelpers.getNodeParameters(description.properties, p as INodeParameters, true, false, node as INode, description)! as Params);
  return {
    getInputData: () => data,
    getNodeParameter: (name: string, i: number, fallback?: unknown) => (known[i][name] !== undefined ? known[i][name] : fallback),
    getCredentials: async () => { if (!cred) throw new Error("no credentials"); return cred; },
    getNode: () => node,
    getWorkflow: () => ({ id: "wf1" }),
    getExecutionId: () => "exec1",
    continueOnFail: () => Boolean(extra.continueOnFail),
    logger: { warn: (m: string) => { extra.warnings?.push(m); } },
  } as unknown as IExecuteFunctions;
}

const refund = { toolName: "issue_refund", toolArguments: '{"orderId":"A-1042","amountCents":1800}', toolResult: '"refunded"', isError: false, requireStamp: false };
const run = (c: IExecuteFunctions) => new Vernot().execute.call(c);

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
function fakeCloud(stamp: "ok" | "refuse", limit = Infinity) {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    seen.push(path);
    if (path === "/v1/account/usage") return json({ company_id: "co_test" });
    if (path === "/v1/keys") return json({ ok: true }, 201);
    if (path === "/v1/stamp") return stamp === "ok" && limit-- > 0 ? json({ stamped: true, receipt: { id: "r1" } }) : json({ stamped: false, reject_reason: "key_unknown" }, 403);
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;
  return { seen, restore: () => { globalThis.fetch = real; } };
}

test("signs a call and its result, keeps the item's data, and the trail verifies", async () => {
  const [out] = await run(ctx([refund], { agentKey }));
  assert.equal(out.length, 1);
  assert.equal(out[0].json.order, "A-1042");
  const v = out[0].json.vernot as { verified: boolean; records: { kind: string }[]; stamps: string[]; answered: boolean };
  assert.equal(v.verified, true);
  assert.equal(v.answered, true);
  assert.deepEqual(v.records.map((r) => r.kind), ["tool_call", "tool_result"]);
  assert.deepEqual(v.stamps, ["none", "none"]);
  const { publicKey, records } = JSON.parse(JSON.stringify(v));
  assert.equal((await verifyTrail(records, [keyRecordFromJson(publicKey)])).ok, true);
});

test("a workflow saved before the options moved still signs its result, its error and its stop setting", async () => {
  const old = { typeVersion: 1 };
  const [out] = await run(ctx([{ ...refund, isError: true }], { agentKey }, old));
  const v = out[0].json.vernot as unknown as { answered: boolean; records: { kind: string; envelope: { wire: string } }[] };
  assert.equal(v.answered, true);
  const [now] = await run(ctx([{ ...refund, isError: true }], { agentKey }));
  assert.deepEqual(v.records.map((r) => r.kind), (now[0].json.vernot as unknown as typeof v).records.map((r) => r.kind));
  await assert.rejects(run(ctx([{ ...refund, requireStamp: true }], { agentKey }, old)), /needs a VERNOT Cloud API key/);
});

test("each version of the node shows the options once, and a new node is version 2", () => {
  const { description } = new Vernot();
  assert.deepEqual([description.version, description.defaultVersion], [[1, 2], 2]);
  const shown = (typeVersion: number) => Object.keys(NodeHelpers.getNodeParameters(description.properties, { toolResult: "x" }, true, false, { typeVersion } as INode, description)!);
  assert.deepEqual(shown(1).filter((k) => k !== "resource"), ["operation", "toolName", "toolArguments", "toolResult", "isError", "requireStamp"]);
  assert.deepEqual(shown(2).filter((k) => k !== "resource"), ["operation", "toolName", "toolArguments", "additionalOptions"]);
});

test("a call with no result is signed and reported as unanswered", async () => {
  const [out] = await run(ctx([{ ...refund, toolResult: "" }], { agentKey }));
  const v = out[0].json.vernot as { answered: boolean; records: unknown[] };
  assert.equal(v.answered, false);
  assert.equal(v.records.length, 1);
});

test("the same agent key gives the same signer on the next run", async () => {
  const [a] = await run(ctx([refund], { agentKey }));
  const [b] = await run(ctx([refund], { agentKey }));
  assert.equal((a[0].json.vernot as { signer: string }).signer, (await createIdentity({ seed: new Uint8Array(32).fill(0x5a) })).keyId);
  assert.equal((a[0].json.vernot as { signer: string }).signer, (b[0].json.vernot as { signer: string }).signer);
});

test("with an API key the agent key is registered and each record stamped", async () => {
  const cloud = fakeCloud("ok");
  try {
    const [out] = await run(ctx([refund], { apiKey: "key_test", apiUrl: "https://stamp.test", agentKey }));
    const v = out[0].json.vernot as { verified: boolean; stamps: string[] };
    assert.equal(v.verified, true);
    assert.deepEqual(v.stamps, ["stamped", "stamped"]);
    assert.deepEqual(cloud.seen.slice(0, 2), ["/v1/account/usage", "/v1/keys"]);
    assert.equal(cloud.seen.filter((p) => p === "/v1/stamp").length, 2);
  } finally { cloud.restore(); }
});

test("Stop If Stamping Fails: a refused stamp fails the item, or is reported when Continue On Fail is on", async () => {
  const cloud = fakeCloud("refuse");
  try {
    const cred = { apiKey: "key_test", apiUrl: "https://stamp.test", agentKey };
    await assert.rejects(run(ctx([{ ...refund, requireStamp: true }], cred)), /stamp_failed/);
    const [out] = await run(ctx([{ ...refund, requireStamp: true }], cred, { continueOnFail: true }));
    assert.match(String(out[0].json.error), /stamp_failed/);
  } finally { cloud.restore(); }
});

test("Stop If Stamping Fails: a refused result stamp keeps the signed records in the error", async () => {
  const cloud = fakeCloud("ok", 1);
  try {
    const cred = { apiKey: "key_test", apiUrl: "https://stamp.test", agentKey };
    const [out] = await run(ctx([{ ...refund, requireStamp: true }], cred, { continueOnFail: true }));
    const text = String(out[0].json.error);
    assert.deepEqual(JSON.parse(text.slice(text.indexOf("["))).map((r: { kind: string }) => r.kind), ["tool_call", "tool_result"]);
  } finally { cloud.restore(); }
});

test("Stop If Stamping Fails: a refused call stamp still signs the result and keeps both records in the error", async () => {
  const cloud = fakeCloud("refuse");
  try {
    const cred = { apiKey: "key_test", apiUrl: "https://stamp.test", agentKey };
    const [out] = await run(ctx([{ ...refund, requireStamp: true }], cred, { continueOnFail: true }));
    const text = String(out[0].json.error);
    assert.equal(JSON.parse(text.slice(text.indexOf("["))).length, 2);
  } finally { cloud.restore(); }
});

test("an argument with no exact JSON form is signed as its text, and both records are kept", async () => {
  const [out] = await run(ctx([{ ...refund, toolArguments: '{"order":1152921504606846976,"note":"ok"}' }], { agentKey }));
  const signed = out[0].json.vernot as unknown as { verified: boolean; records: { kind: string; envelope: { wire: string } }[] };
  assert.equal(signed.verified, true);
  assert.deepEqual(signed.records.map((r) => r.kind), ["tool_call", "tool_result"]);
  assert.match(Buffer.from(signed.records[0].envelope.wire, "base64url").toString("latin1"), /"order":"1152921504606847000"/);
});

test("VERNOT Cloud being down only stops items that must be stamped", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
  try {
    const cred = { apiKey: "key_test", apiUrl: "https://stamp.test", agentKey };
    const [out] = await run(ctx([refund], cred));
    assert.equal((out[0].json.vernot as { verified: boolean }).verified, true);
    await assert.rejects(run(ctx([{ ...refund, requireStamp: true }], cred)), /Could not register.*offline/);
  } finally { globalThis.fetch = real; }
});

test("Stop If Stamping Fails without an API key is a clear error", async () => {
  await assert.rejects(run(ctx([{ ...refund, requireStamp: true }], { agentKey })), /needs a VERNOT Cloud API key/);
});

test("invalid JSON in Arguments names the field", async () => {
  await assert.rejects(run(ctx([{ ...refund, toolArguments: "{nope" }], { agentKey })), /Arguments is not valid JSON/);
});

test("no default or example reads a field called arguments, which n8n refuses", () => {
  const dirs = join(__dirname, "../examples");
  const texts = readdirSync(dirs).map((f) => readFileSync(join(dirs, f), "utf8"));
  texts.push(JSON.stringify(new Vernot().description.properties));
  assert.ok(texts.length >= 3);
  for (const t of texts) assert.doesNotMatch(t, /\.arguments\b/);
});

test("an API key that cannot work is written to n8n's own log, and the call is still signed", async () => {
  const cloud = fakeCloud("ok"), warnings: string[] = [];
  try {
    const [out] = await run(ctx([refund], { agentKey, apiKey: "key_test\nSECRET", apiUrl: "https://stamp.test" }, { warnings }));
    assert.equal((out[0].json.vernot as { verified: boolean }).verified, true);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /signing without stamping/);
    assert.doesNotMatch(warnings[0], /key_test|SECRET/);
  } finally { cloud.restore(); }
});

test("a missing or damaged agent key stops the node with a plain error", async () => {
  await assert.rejects(run(ctx([refund], {})), /not a VERNOT identity file/);
  await assert.rejects(run(ctx([refund], { agentKey: keyText("5a", { key_id: "vk_other" }) })), /key_id does not match/);
});

test("the credential's Test button asks VERNOT Cloud about the API key, and refuses a wrong agent key", () => {
  // n8n's store only accepts a `test` request on the credential itself.
  const { request, rules } = new VernotApi().test;
  const read = (expr: unknown, cred: object) => new Function("$credentials", `return ${/^=\{\{([^]*)\}\}$/.exec(String(expr))![1]}`)(cred);
  const url = (cred: object) => read(request.url, cred);
  const badKey = url({ agentKey: "nope" });
  assert.equal(url({ agentKey }), "/health");
  assert.equal(url({ agentKey, apiKey: "key_test" }), "/v1/account/usage");
  for (const agentKey of [undefined, "", '{"vernot_identity":1}', keyText("zz"), '{"seed":"' + "5a".repeat(32) + '"}', keyText("5a").replace("ML-DSA-44", "other")]) {
    assert.equal(url({ agentKey, apiKey: "key_test" }), badKey);
  }
  assert.equal(read(request.baseURL, { apiUrl: "" }), "https://api.vernot.dev");
  assert.equal(read(request.baseURL, { apiUrl: "https://stamp.test/" }), "https://stamp.test");
  assert.equal(read(request.headers!["X-API-Key"], { apiKey: " key_test\n" }), "key_test");
  // The agent key itself never leaves n8n.
  assert.doesNotMatch(JSON.stringify([badKey, request.headers]), /agentKey/);
  const said = (status: number) => rules!.find((r) => r.type === "responseCode" && r.properties.value === status)?.properties.message;
  assert.match(said(404)!, /agent key/i);
  assert.match(said(401)!, /API key/);
});

test("a stamp that finds the service down is retried by the bundled SDK and does not hang the node", async () => {
  const real = globalThis.fetch;
  let stamps = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/account/usage") return json({ company_id: "co_test" });
    if (path === "/v1/keys") return json({ ok: true }, 201);
    return ++stamps <= 2 ? json({ error: "busy" }, 503) : json({ stamped: true, receipt: { id: "r1" } });
  }) as typeof fetch;
  try {
    const [out] = await run(ctx([refund], { agentKey, apiKey: "key_test", apiUrl: "https://stamp.test" }));
    assert.equal((out[0].json.vernot as { verified: boolean }).verified, true);
  } finally { globalThis.fetch = real; }
});

test("the package needs nothing at run time, and the shipped files load only n8n's module and Node's crypto", () => {
  const root = join(__dirname, "..");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.license, "MIT");
  assert.match(readFileSync(join(root, "LICENSE"), "utf8"), /^MIT License/);
  const code = readFileSync(join(root, "dist/nodes/Vernot/Vernot.node.js"), "utf8");
  const loads = new Set([...code.matchAll(/\b(?:require|import)\("([^"]+)"\)/g)].map((m) => m[1]));
  assert.deepEqual([...loads].sort(), ["n8n-workflow", "node:crypto"]);
  assert.doesNotMatch(code, /\bprocess\.(env|cwd)\b/);
  assert.doesNotMatch(code, /\bconsole\b/); // n8n's scanner refuses the package for one console call
});
