// SPDX-License-Identifier: Apache-2.0
// The built piece, loaded the way Activepieces loads one (a CommonJS bundle), against its real framework.
// Build first: npm run build
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyRecordFromJson, loadOrCreateIdentity, publicRecord, verifyTrail } from "@vernotprotocol/sdk";

const require = createRequire(import.meta.url);
const { vernot } = require("../dist/index.js");
const file = join(mkdtempSync(join(tmpdir(), "ap-")), "agent-key.json");
const peers = [publicRecord(await loadOrCreateIdentity(file))];
const agentKey = readFileSync(file, "utf8");
const run = (propsValue: object, auth: object = { agentKey }) =>
  vernot.getAction("sign_tool_call").run({ auth: { type: "CUSTOM_AUTH", props: auth }, propsValue });
const refund = { toolName: "issue_refund", toolArguments: { orderId: "A-1042" }, toolResult: "refunded" };

/** Stamps while `ok`, up to `limit` times. */
function cloud(ok: boolean, limit = Infinity) {
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/account/usage") return new Response('{"company_id":"co_test"}');
    if (path === "/v1/keys") return new Response('{"ok":true}', { status: 201 });
    if (path === "/api/vernot/agent/stopped") return new Response("{}", { status: 404 }); // the question before a call, not a stamp
    ok = ok && limit-- > 0;
    return new Response(JSON.stringify(ok ? { stamped: true, receipt: { id: "r1" } } : { stamped: false, reject_reason: "key_unknown" }), { status: ok ? 200 : 403 });
  });
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("the Activepieces piece", () => {
  it("describes itself to Activepieces", () => {
    const m = vernot.metadata();
    expect(m.displayName).toBe("VERNOT");
    expect(Object.keys(m.actions)).toEqual(["sign_tool_call"]);
    expect(() => JSON.stringify(m)).not.toThrow();
  });
  it("checks the pasted key when the connection is made", async () => {
    expect(await vernot.auth.validate({ auth: { agentKey } })).toEqual({ valid: true });
    expect((await vernot.auth.validate({ auth: { agentKey: "nope" } })).valid).toBe(false);
  });
  it("signs a call and its result, and the records verify with the public key alone", async () => {
    const out = JSON.parse(JSON.stringify(await run(refund)));
    expect(out).toMatchObject({ verified: true, answered: true, stamps: ["none", "none"] });
    expect((await verifyTrail(out.records, [keyRecordFromJson(out.publicKey)])).ok).toBe(true);
    expect(out.publicKey.key_id).toBe(peers[0].key_id);
    expect(JSON.stringify(out)).not.toContain(JSON.parse(agentKey).seed);
  });
  it("stamps with an API key, and fails the step when a required stamp is refused", async () => {
    cloud(true);
    expect((await run(refund, { agentKey, apiKey: "k" })).stamps).toEqual(["stamped", "stamped"]);
    cloud(false);
    await expect(run({ toolName: "issue_refund", requireStamp: true }, { agentKey, apiKey: "k" })).rejects.toThrow("stamp_failed");
    await expect(run({ toolName: "issue_refund", requireStamp: true })).rejects.toThrow("needs a VERNOT Cloud API key");
  });
  it("keeps the signed records in the error when only the result's stamp is refused", async () => {
    cloud(true, 1);
    const err = await run({ ...refund, requireStamp: true }, { agentKey, apiKey: "k" }).then(() => "", (e: Error) => e.message);
    const kept = JSON.parse(err.slice(err.indexOf("[")));
    expect(kept.map((r: any) => r.kind)).toEqual(["tool_call", "tool_result"]);
    expect(kept[0].stamp.status).toBe("stamped");
    expect((await verifyTrail(kept, peers)).ok).toBe(true);
  });
  it("still signs the result when the call's stamp is refused, and keeps both records in the error", async () => {
    cloud(false);
    const err = await run({ ...refund, requireStamp: true }, { agentKey, apiKey: "k" }).then(() => "", (e: Error) => e.message);
    const rep = await verifyTrail(JSON.parse(err.slice(err.indexOf("["))), peers);
    expect([rep.ok, rep.unansweredCalls.length, err.startsWith("stamp_failed")]).toEqual([true, 0, true]);
  });
  it("signs an argument with no exact JSON form as its text and keeps both records", async () => {
    const out = await run({ ...refund, toolArguments: { order: 2 ** 60 } });
    expect(out.verified).toBe(true);
    expect(out.records.map((r: { kind: string }) => r.kind)).toEqual(["tool_call", "tool_result"]);
    expect(Buffer.from(out.records[0].envelope.wire, "base64url").toString("latin1")).toContain('"order":"1152921504606847000"');
  });
  it("carries on without a stamp when VERNOT Cloud is down and stamping is optional", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    const out = await run(refund, { agentKey, apiKey: "k" });
    expect(out.verified).toBe(true);
    expect(out.stamps).not.toContain("stamped");
    await expect(run({ ...refund, requireStamp: true }, { agentKey, apiKey: "k" })).rejects.toThrow();
  });
});
