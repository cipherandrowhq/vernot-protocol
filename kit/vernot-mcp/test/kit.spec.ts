// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { signBatch } from "../../../src/vernot/batchStream";
import { signingKey } from "../src/vernot";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const home = mkdtempSync(join(tmpdir(), "vernot-"));

async function connect(dir = home, extraEnv: Record<string, string> = {}) {
  const client = new Client({ name: "kit-test", version: "0" });
  await client.connect(new StdioClientTransport({
    command: "npx", args: ["tsx", "src/server.ts"],
    env: { ...process.env, VERNOT_HOME: dir, VERNOT_CONFIG_DIR: dir, VERNOT_CLOUD: "", VERNOT_API_KEY: "", ...extraEnv } as Record<string, string>,
  }));
  return client;
}
const call = async (c: Client, name: string, args: object) => {
  const r: any = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, body: JSON.parse(r.content[0].text) };
};

describe("vernot MCP server", () => {
  it("sets all four tool hints on every tool", async () => {
    const c = await connect();
    try {
      for (const t of (await c.listTools()).tools) {
        const h: any = t.annotations;
        for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) expect(typeof h?.[k], `${t.name}.${k}`).toBe("boolean");
        expect(h.destructiveHint).toBe(false);
        // Only the Cloud tools and the gateway setup reach the network.
        expect(h.openWorldHint, t.name).toBe(t.name.startsWith("vernot_cloud_") || t.name === "vernot_gateway_setup");
      }
      const ro = (await c.listTools()).tools.filter((t) => (t.annotations as any).readOnlyHint).map((t) => t.name);
      expect(ro).toEqual(["vernot_check", "vernot_cloud_prices"]);
    } finally { await c.close(); }
  });

  it("vernot_report_checkpoint exists only when VERNOT_MONITOR_URL is set, and sends the note alone", async () => {
    const { createServer } = await import("node:http");
    const got: string[] = [];
    const srv = createServer((req, res) => {
      let b = ""; req.on("data", (d) => { b += d; });
      req.on("end", () => { got.push(b); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ status: b.includes("FORK") ? "equivocation" : "new" })); });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1/monitor/checkpoint`;
    const off = await connect();
    try { expect((await off.listTools()).tools.map((t) => t.name)).not.toContain("vernot_report_checkpoint"); } finally { await off.close(); }
    const c = await connect(home, { VERNOT_MONITOR_URL: url });
    try {
      const t = (await c.listTools()).tools.find((x) => x.name === "vernot_report_checkpoint")!;
      expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
      const ok = await call(c, "vernot_report_checkpoint", { checkpoint: "origin/v1\n3\nAAAA\n\n" });
      expect(ok).toMatchObject({ isError: false, body: { ok: true, status: "new" } });
      expect(got).toEqual(["origin/v1\n3\nAAAA\n\n"]);
      const fork = await call(c, "vernot_report_checkpoint", { checkpoint: "FORK\n" });
      expect(fork.isError).toBe(true);
      expect(fork.body.status).toBe("equivocation");
    } finally { await c.close(); srv.close(); }
    const bad = await connect(home, { VERNOT_MONITOR_URL: "http://example.com/x" });
    try { expect((await call(bad, "vernot_report_checkpoint", { checkpoint: "x" })).isError).toBe(true); } finally { await bad.close(); }
  }, 60_000);

  it("lists 4 offline tools and 3 to get connected, and round-trips sign, verify, encrypt", async () => {
    const c = await connect();
    try {
      const tools = (await c.listTools()).tools.map((t) => t.name).sort();
      expect(tools).toEqual(["vernot_check", "vernot_cloud_connect", "vernot_cloud_prices", "vernot_cloud_signup", "vernot_encrypt", "vernot_gateway_setup", "vernot_sign", "vernot_verify"]);

      const msg = { type: "approval_request", content: "Approve PO 1182 for $4,200." };
      const chk = await call(c, "vernot_check", msg);
      expect(chk.isError).toBe(false);

      const bad = await call(c, "vernot_check", { type: "approval_request", content: "  " });
      expect(bad.isError).toBe(true);

      const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const signed = await call(c, "vernot_sign", { ...msg, recipient_key_id: me.signing_key_id });
      expect(signed.body.format).toBe("VERNOT-NQ v2");
      expect(signed.isError).toBe(false);
      const ok = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_public_key_b64: signed.body.signing_public_key_b64 });
      expect(ok.body.verified).toBe(true);
      expect(ok.body.message.content).toBe(msg.content);

      // Same envelope again is a replay.
      const again = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_public_key_b64: signed.body.signing_public_key_b64 });
      expect(again.body.verified).toBe(false);

      // One flipped byte fails closed with no message fields.
      const raw = Buffer.from(signed.body.wire_b64, "base64");
      raw[10] ^= 1;
      const tampered = await call(c, "vernot_verify", { wire_b64: raw.toString("base64"), sender_public_key_b64: signed.body.signing_public_key_b64 });
      expect(tampered.body.verified).toBe(false);
      expect(tampered.body.message?.content ?? "").toBe("");

      const enc = await call(c, "vernot_encrypt", { ...msg, recipient_public_key_b64: signed.body.encryption_public_key_b64 });
      expect(enc.isError).toBe(false);
      const dec = await call(c, "vernot_verify", { wire_b64: enc.body.wire_b64, sender_public_key_b64: signed.body.signing_public_key_b64 });
      expect(dec.body.verified).toBe(true);
      expect(dec.body.message.content).toBe(msg.content);
    } finally {
      await c.close();
    }
  }, 60_000);

  it("verifies a batch-signed log message only with allow_batch", async () => {
    const c = await connect();
    try {
      const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const k = await signingKey(home);
      const keys = { alg: "ML-DSA-44" as const, secretKey: k.secretKey, publicKey: k.publicKey };
      const msg = (i: number) => ({ id: `log_${i}_${Date.now()}`, type: "agent_output", content: `row ${i}`, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });
      const wires = await signBatch([0, 1, 2].map((i) => ({ msg: msg(i), to: me.signing_key_id })), keys);
      const arg = (w: Uint8Array) => ({ wire_b64: Buffer.from(w).toString("base64"), sender_public_key_b64: me.signing_public_key_b64 });
      const off = await call(c, "vernot_verify", arg(wires[0]));
      expect(off.body.reject_reason).toBe("format_not_allowed");
      for (const [i, w] of wires.entries()) {
        const r = await call(c, "vernot_verify", { ...arg(w), allow_batch: true });
        expect(r.body.verified).toBe(true);
        expect(r.body.message.content).toBe(`row ${i}`);
        expect(r.body.size).toBe(3);
      }
    } finally {
      await c.close();
    }
  }, 60_000);

  it("trusts only pinned senders, whatever key the model passes", async () => {
    const other = mkdtempSync(join(tmpdir(), "vernot-other-"));
    const c = await connect(), o = await connect(other);
    try {
      const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const them = JSON.parse(((await o.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const signed = await call(o, "vernot_sign", { type: "agent_message", content: "pay acct 9911", recipient_key_id: me.signing_key_id });
      // The model passes the attacker's own key: not pinned, refused.
      const r = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_public_key_b64: them.signing_public_key_b64 });
      expect(r.body).toMatchObject({ verified: false, reject_reason: "key_unknown" });
      // With no sender given, the key_id is read from the message: still not pinned, still refused.
      expect((await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64 })).body).toMatchObject({ verified: false, reject_reason: "key_unknown" });
      // A person pins the sender (base64 is accepted and stored as base64url), then it verifies.
      expect(execFileSync("npx", ["tsx", "src/server.ts", "peer", "add", them.signing_key_id, them.signing_public_key_b64, "--name", "rates"], { env: { ...process.env, VERNOT_HOME: home }, encoding: "utf8" })).toMatch(/pinned/);
      const ok = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_key_id: them.signing_key_id });
      expect(ok.body.verified).toBe(true);
      // A wrong key for a pinned id is refused.
      const lie = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_key_id: them.signing_key_id, sender_public_key_b64: me.signing_public_key_b64 });
      expect(lie.body.reject_reason).toBe("key_mismatch");
      // A pin whose key does not match its id is refused by the CLI.
      expect(() => execFileSync("npx", ["tsx", "src/server.ts", "peer", "add", me.signing_key_id, them.signing_public_key_b64], { env: { ...process.env, VERNOT_HOME: home }, stdio: "pipe" })).toThrow();
      // A lost or stolen key: removing the pin takes effect on the next call, no restart.
      expect(execFileSync("npx", ["tsx", "src/server.ts", "peer", "remove", them.signing_key_id], { env: { ...process.env, VERNOT_HOME: home }, encoding: "utf8" })).toMatch(/removed/);
      expect((await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_key_id: them.signing_key_id })).body).toMatchObject({ verified: false, reject_reason: "key_unknown" });
      expect(() => execFileSync("npx", ["tsx", "src/server.ts", "peer", "remove", them.signing_key_id], { env: { ...process.env, VERNOT_HOME: home }, stdio: "pipe" })).toThrow();
    } finally {
      await c.close(); await o.close();
    }
  }, 90_000);

  it("refuses a replay after the server restarts", async () => {
    let c = await connect();
    const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
    const signed = await call(c, "vernot_sign", { type: "agent_message", content: "once", recipient_key_id: me.signing_key_id });
    expect((await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_key_id: me.signing_key_id })).body.verified).toBe(true);
    await c.close();
    c = await connect();
    try {
      const again = await call(c, "vernot_verify", { wire_b64: signed.body.wire_b64, sender_key_id: me.signing_key_id });
      expect(again.body).toMatchObject({ verified: false, reject_reason: "replay" });
    } finally { await c.close(); }
  }, 60_000);

  it("one signing key: `vernot-mcp key`, the public-keys resource and the signatures all agree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-one-key-"));
    const c = await connect(dir);
    try {
      const res = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const cli = JSON.parse(execFileSync("npx", ["tsx", "src/server.ts", "key"], { env: { ...process.env, VERNOT_HOME: dir }, encoding: "utf8" }));
      expect(cli.key_id).toBe(res.signing_key_id);
      expect(Buffer.from(cli.public_key, "base64url").equals(Buffer.from(res.signing_public_key_b64, "base64"))).toBe(true);
      const signed = await call(c, "vernot_sign", { type: "agent_message", content: "hi", recipient_key_id: res.signing_key_id });
      expect(signed.body.envelope.key_id).toBe(cli.key_id);
      expect(JSON.parse(readFileSync(join(dir, "identity.json"), "utf8")).key_id).toBe(cli.key_id);
      expect(JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")).sign_secret).toBeUndefined();
    } finally { await c.close(); }
  }, 60_000);

  it("keeps a 0.1.0 tools-only key (keys.json) so peers that pinned it still verify", async () => {
    const { ml_dsa44 } = await import("@noble/post-quantum/ml-dsa.js");
    const dir = mkdtempSync(join(tmpdir(), "vernot-legacy-"));
    const s = ml_dsa44.keygen(new Uint8Array(32).fill(7));
    const kid = createHash("sha256").update(s.publicKey).digest("hex");
    writeFileSync(join(dir, "keys.json"), JSON.stringify({ sign_public: Buffer.from(s.publicKey).toString("base64"), sign_secret: Buffer.from(s.secretKey).toString("base64") }));
    const c = await connect(dir);
    try {
      const res = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      expect(res.signing_key_id).toBe(kid);
      const cli = JSON.parse(execFileSync("npx", ["tsx", "src/server.ts", "key"], { env: { ...process.env, VERNOT_HOME: dir }, encoding: "utf8" }));
      expect(cli.key_id).toBe(kid);
      const k = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
      expect(k.sign_secret).toBeTruthy(); // untouched
      expect(k.kem_public).toBeTruthy(); // encryption key added
      expect(existsSync(join(dir, "identity.json"))).toBe(false);
    } finally { await c.close(); }
  }, 60_000);

  it("peer add accepts a public key that starts with a dash (base64url can)", async () => {
    const sdk = await import("../../../src/vernot/sdk");
    let id = await sdk.createIdentity(), b64 = Buffer.from(id.publicKey).toString("base64url");
    for (let i = 0; i < 2000 && !b64.startsWith("-"); i++) { id = await sdk.createIdentity(); b64 = Buffer.from(id.publicKey).toString("base64url"); }
    expect(b64.startsWith("-")).toBe(true);
    const home = mkdtempSync(join(tmpdir(), "vernot-dash-"));
    expect(execFileSync("npx", ["tsx", "src/server.ts", "peer", "add", id.keyId, b64], { env: { ...process.env, VERNOT_HOME: home }, encoding: "utf8" })).toMatch(/pinned/);
  }, 120_000);

  it("peer add and remove replace peers.json in one step and leave no temp file", async () => {
    const sdk = await import("../../../src/vernot/sdk");
    const a = await sdk.createIdentity(), b = await sdk.createIdentity();
    const home = mkdtempSync(join(tmpdir(), "vernot-atomic-"));
    const run = (...args: string[]) => execFileSync("npx", ["tsx", "src/server.ts", "peer", ...args], { env: { ...process.env, VERNOT_HOME: home }, encoding: "utf8" });
    run("add", a.keyId, Buffer.from(a.publicKey).toString("base64url"));
    run("add", b.keyId, Buffer.from(b.publicKey).toString("base64url"));
    run("remove", a.keyId);
    expect(readdirSync(home).sort()).toEqual(["peers.json"]);
    expect((JSON.parse(readFileSync(join(home, "peers.json"), "utf8")) as Array<{ key_id: string }>).map((x) => x.key_id)).toEqual([b.keyId]);
    expect(statSync(join(home, "peers.json")).mode & 0o777).toBe(0o600);
  }, 120_000);

  it("signing and encrypting can return one copy of the bytes, and both by default", async () => {
    const c = await connect();
    try {
      const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      for (const [tool, to] of [["vernot_sign", { recipient_key_id: me.signing_key_id }], ["vernot_encrypt", { recipient_public_key_b64: me.encryption_public_key_b64 }]] as const) {
        const make = (x = {}) => call(c, tool, { type: "agent_message", content: "one copy", ...to, ...x });
        const both = (await make()).body;
        expect(both.envelope.wire.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "")).toBe(both.wire_b64.replace(/=+$/, ""));
        const e = (await make({ return: "envelope" })).body, w = (await make({ return: "wire_b64" })).body;
        expect(e).not.toHaveProperty("wire_b64"); expect(w).not.toHaveProperty("envelope");
        expect((await call(c, "vernot_verify", { envelope: e.envelope })).body.verified).toBe(true);
        expect((await call(c, "vernot_verify", { wire_b64: w.wire_b64 })).body.verified).toBe(true);
      }
    } finally { await c.close(); }
  }, 60_000);

  it("interoperates with the SDK: MCP envelope verifies in the SDK, SDK envelope verifies in MCP", async () => {
    const sdk = await import("../../../src/vernot/sdk");
    const dir = mkdtempSync(join(tmpdir(), "vernot-interop-"));
    const c = await connect(dir);
    try {
      const me = JSON.parse(((await c.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      const peer = await sdk.createIdentity();
      const mcpRecord = { key_id: me.signing_key_id, public_key: new Uint8Array(Buffer.from(me.signing_public_key_b64, "base64")), algorithm: "ML-DSA-44" as const, agent_id: "", owner: "", registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
      const peerSide = sdk.vernot({ identity: peer, peers: [mcpRecord] });
      // MCP -> SDK
      const signed = await call(c, "vernot_sign", { type: "agent_message", content: "from mcp", recipient_key_id: peer.keyId });
      const r1 = await peerSide.verify(signed.body.envelope, { from: me.signing_key_id });
      expect(r1.verified).toBe(true);
      expect(r1.msg?.content).toBe("from mcp");
      // SDK -> MCP (after a person pins the SDK peer)
      execFileSync("npx", ["tsx", "src/server.ts", "peer", "add", peer.keyId, Buffer.from(peer.publicKey).toString("base64url")], { env: { ...process.env, VERNOT_HOME: dir }, stdio: "pipe" });
      const envl = await peerSide.sign(sdk.newMessage("agent_message", "from sdk"), me.signing_key_id);
      const r2 = await call(c, "vernot_verify", { envelope: envl });
      expect(r2.body).toMatchObject({ verified: true, sender_key_id: peer.keyId });
      expect(r2.body.message.content).toBe("from sdk");
      // The envelope as JSON text works too, and a second copy is a replay.
      const r3 = await call(c, "vernot_verify", { envelope: JSON.stringify(envl) });
      expect(r3.body.reject_reason).toBe("replay");
      // A lying envelope key_id is refused.
      const r4 = await call(c, "vernot_verify", { envelope: { ...envl, key_id: me.signing_key_id } });
      expect(r4.body.reject_reason).toBe("key_mismatch");
    } finally { await c.close(); }
  }, 90_000);

  it("refuses a replay seen by ANOTHER live session on the same VERNOT_HOME", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-two-"));
    const a = await connect(dir), b = await connect(dir);
    try {
      const me = JSON.parse(((await a.readResource({ uri: "vernot://keys/public" })).contents[0] as any).text);
      // b loads its replay log before a accepts anything.
      const warm = await call(a, "vernot_sign", { type: "agent_message", content: "warm", recipient_key_id: me.signing_key_id });
      expect((await call(b, "vernot_verify", { envelope: warm.body.envelope })).body.verified).toBe(true);
      const m = await call(a, "vernot_sign", { type: "agent_message", content: "pay once", recipient_key_id: me.signing_key_id });
      expect((await call(a, "vernot_verify", { envelope: m.body.envelope })).body.verified).toBe(true);
      expect((await call(b, "vernot_verify", { envelope: m.body.envelope })).body).toMatchObject({ verified: false, reject_reason: "replay" });
    } finally { await a.close(); await b.close(); }
  }, 90_000);
});
