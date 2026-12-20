// vernot registry (src/vernot/selfRegistryCli.ts): init, add, rotate, revoke, list, snapshot and serve
// against a temp folder, then the hosted clients check what it serves.
import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { registryCommand } from "../selfRegistryCli";
import { SignedRegistryResolver, RevocationFeedClient, type FeedResponse, type SignedRecord } from "../registryAuthority";
import { fromB64url } from "../transparencyLog";

function io() {
  const out: string[] = [], err: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, out, err };
}
const pkB64 = (n: number) => Buffer.from(ml_dsa44.keygen(new Uint8Array(32).fill(n)).publicKey).toString("base64");

describe("vernot registry", () => {
  it("init writes the seeds with mode 600 and refuses a second init", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vreg-"));
    const a = io();
    expect(await registryCommand(["init", "--dir", dir, "--owner", "example.com"], a.io)).toBe(0);
    expect(a.out.join("\n")).toContain("example.com/revocations");
    if (process.platform !== "win32") expect(statSync(join(dir, "registry-keys.json")).mode & 0o777).toBe(0o600);
    const b = io();
    expect(await registryCommand(["init", "--dir", dir, "--owner", "example.com"], b.io)).toBe(2);
    expect(b.err.join("")).toMatch(/already holds/);
  });

  it("add, rotate, revoke, list and snapshot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vreg-"));
    await registryCommand(["init", "--dir", dir, "--owner", "example.com"], io().io);
    const keyFile = join(dir, "agent.pub");
    writeFileSync(keyFile, pkB64(1));
    const a = io();
    expect(await registryCommand(["add", "--dir", dir, "--public-key", keyFile, "--agent", "planner", "--days", "90"], a.io)).toBe(0);
    const oldId = a.out[0].match(/added ([0-9a-f]{64})/)![1];
    const r = io();
    expect(await registryCommand(["rotate", oldId, "--dir", dir, "--public-key", pkB64(2), "--overlap-days", "1"], r.io)).toBe(0);
    expect(r.out.join("\n")).toContain("not revoked");
    const v = io();
    expect(await registryCommand(["revoke", oldId, "--dir", dir, "--reason", "compromised"], v.io)).toBe(0);
    expect(v.out[0]).toMatch(/Logged in the revocation feed/);
    const l = io();
    expect(await registryCommand(["list", "--dir", dir, "--json"], l.io)).toBe(0);
    const recs = JSON.parse(l.out[0]) as Array<{ key_id: string; revoked_at: string | null }>;
    expect(recs).toHaveLength(2);
    expect(recs.find((x) => x.key_id === oldId)!.revoked_at).not.toBeNull();
    const out = join(dir, "snap.json");
    expect(await registryCommand(["snapshot", "--dir", dir, "--out", out], io().io)).toBe(0);
    const snap = JSON.parse(readFileSync(out, "utf8")) as { signers: SignedRecord[]; revocation_feed: FeedResponse[] };
    expect(snap.signers).toHaveLength(2);
    expect(snap.revocation_feed[0].entries).toHaveLength(1);
  });

  it("refuses bad usage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vreg-"));
    const e = io();
    expect(await registryCommand(["add", "--dir", dir, "--public-key", pkB64(1), "--agent", "a"], e.io)).toBe(1);
    expect(e.err.join("")).toMatch(/init first/);
    expect(await registryCommand(["revoke", "nothex", "--dir", dir], io().io)).toBe(2);
    expect(await registryCommand(["list", "--dir", dir, "--bogus", "x"], io().io)).toBe(2);
    expect(await registryCommand(["nope", "--dir", dir], io().io)).toBe(2);
  });

  it("serve: SignedRegistryResolver and RevocationFeedClient work against it, and a revoke shows at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vreg-"));
    await registryCommand(["init", "--dir", dir, "--owner", "example.com"], io().io);
    const a = io();
    await registryCommand(["add", "--dir", dir, "--public-key", pkB64(3), "--agent", "buyer"], a.io);
    const id = a.out[0].match(/added ([0-9a-f]{64})/)![1];
    let close = () => {};
    let base = "";
    const ready = new Promise<void>((res) => {
      void registryCommand(["serve", "--dir", dir, "--port", "0"], io().io, { onListen: (c, port) => { close = c; base = `http://127.0.0.1:${port}`; res(); } });
    });
    await ready;
    try {
      const tk = await (await fetch(`${base}/api/vernot/trust-keys`)).json() as { registry: { public_key: string }; revocation_log: { public_key: string; origin: string } };
      const resolver = new SignedRegistryResolver(async (k) => {
        const r = await fetch(`${base}/api/vernot/public-keys/${k}?signed=1`);
        return r.ok ? (await r.json()) as SignedRecord : null;
      }, fromB64url(tk.registry.public_key), { cacheMs: 0 });
      expect((await resolver.resolve(id))?.revoked_at).toBeNull();
      await registryCommand(["revoke", id, "--dir", dir], io().io);
      expect((await resolver.resolve(id))?.revoked_at).not.toBeNull();
      const client = new RevocationFeedClient(fromB64url(tk.revocation_log.public_key), tk.revocation_log.origin);
      const feed = await (await fetch(`${base}/api/vernot/revocations?since=0`)).json() as FeedResponse;
      expect(await client.apply(feed)).toEqual({ ok: true, added: 1 });
      expect((await fetch(`${base}/nothing`)).status).toBe(404);
    } finally { close(); }
  });
});
