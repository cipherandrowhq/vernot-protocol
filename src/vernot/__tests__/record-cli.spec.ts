// `vernot stamp` and `vernot verify record` (kit/vernot-sdk/bin/vernot.ts), from files on disk.
import { describe, expect, it, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReceiptLog, LocalAttester, MemoryLogStore } from "../receipts/log";
import { blindStampRequest } from "../receipts/blind";
import { StaticKeyResolver } from "../verifier";
import { loadOrCreateIdentity } from "../identityFile";
import { publicRecord } from "../sdk";
import { stampRecord } from "../record";
import { signRecord } from "../registryAuthority";
import { main, type CliDeps } from "../../../kit/vernot-sdk/bin/vernot";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
let S: Awaited<ReturnType<typeof setup>>;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "vernot-record-"));
  const idPath = join(dir, "identity.json");
  const id = await loadOrCreateIdentity(idPath);
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "cli.test/vernot/v1",
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([publicRecord(id)]) }), logKey });
  const sent: Uint8Array[] = [];
  const deps: CliDeps = {
    env: { VERNOT_API_KEY: "vk_test" },
    stamper: () => ({
      stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => {
        const req = blindStampRequest(w, o.signerPublicKey!);
        sent.push(req);
        return { status: "stamped" as const, receipt: await log.attest(req) };
      },
    }),
  };
  const trust = {
    attester: { public_key: b64(attester.publicKey) },
    receipt_log: { public_key: b64(logKey.publicKey), origin: "cli.test/vernot/v1" },
    signers: [{ public_key: b64(id.publicKey) }],
  };
  const files = join(dir, "call");
  mkdirSync(files);
  writeFileSync(join(files, "CA7.wav"), Buffer.from([1, 2, 3, 4, 5, 6]));
  writeFileSync(join(files, "CA7.txt"), "Agent: the refund is 30 days.");
  const trustPath = join(dir, "trust.json");
  writeFileSync(trustPath, JSON.stringify(trust));
  return { dir, idPath, id, deps, sent, files, trustPath };
}

async function run(args: string[], deps: CliDeps = S.deps) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }, deps);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => { S = await setup(); });

describe("vernot stamp", () => {
  it("stamps files as one bundle, then verify record checks them", async () => {
    const bundle = join(S.dir, "CA7.bundle.json");
    const s = await run(["stamp", join(S.files, "CA7.wav"), join(S.files, "CA7.txt"), "--subject", "call CA7", "--identity", S.idPath, "--out", bundle]);
    expect(s.err).toBe("");
    expect(s.code).toBe(0);
    expect(s.out).toMatch(/stamped 2 files as one bundle/);
    expect(S.sent).toHaveLength(1);
    const saved = JSON.parse(readFileSync(bundle, "utf8"));
    expect(saved.vernot_record).toBe(1);
    expect(saved.stamp.status).toBe("stamped");
    expect(saved.manifest).toMatchObject({ subject: "call CA7", items: [{ name: "CA7.wav", kind: "recording", size: 6 }, { name: "CA7.txt", kind: "transcript" }] });
    // The kinds come from the extensions, so the conversation scope would keep both.
    // It holds no file content.
    expect(readFileSync(bundle, "utf8")).not.toContain("refund is 30 days");

    const v = await run(["verify", "record", bundle, "--files", S.files, "--trust", S.trustPath, "--require-stamped"]);
    expect(v.code).toBe(0);
    expect(v.out).toMatch(/CA7\.wav {2}ok/);
    expect(v.out).toMatch(/record ok: signed by [0-9a-f]+/);
    expect(v.out).toMatch(/stamped at /);
    const j = await run(["verify", "record", bundle, "--files", S.files, "--trust", S.trustPath, "--json"]);
    expect(JSON.parse(j.out)).toMatchObject({ ok: true, stamped: true });
  });

  it("an edited file, a missing file, and --allow-missing", async () => {
    const bundle = join(S.dir, "edit.bundle.json");
    expect((await run(["stamp", join(S.files, "CA7.wav"), join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", bundle])).code).toBe(0);
    const edited = join(S.dir, "edited");
    mkdirSync(edited);
    writeFileSync(join(edited, "CA7.wav"), Buffer.from([1, 2, 3, 4, 5, 6]));
    writeFileSync(join(edited, "CA7.txt"), "Agent: the refund is 90 days.");
    const bad = await run(["verify", "record", bundle, "--files", edited, "--trust", S.trustPath]);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/CA7\.txt {2}content differs from the stamped file/);
    const only = join(S.dir, "only-wav");
    mkdirSync(only);
    writeFileSync(join(only, "CA7.wav"), Buffer.from([1, 2, 3, 4, 5, 6]));
    expect((await run(["verify", "record", bundle, "--files", only, "--trust", S.trustPath])).code).toBe(1);
    const allow = await run(["verify", "record", bundle, "--files", only, "--trust", S.trustPath, "--allow-missing"]);
    expect(allow.code).toBe(0);
    expect(allow.out).toMatch(/CA7\.txt {2}file not provided/);
  });

  it("a trust file without the signer says so, and --get-signer reads that key's signed record", async () => {
    const reg = await generateMLDSA44KeyPair(), bundle = join(S.dir, "nosigner.json"), trust = join(S.dir, "nosigner-trust.json");
    const { signers: _s, ...pins } = JSON.parse(readFileSync(S.trustPath, "utf8"));
    writeFileSync(trust, JSON.stringify({ ...pins, registry: { public_key: b64(reg.publicKey) } }));
    expect((await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", bundle])).code).toBe(0);
    const args = ["verify", "record", bundle, "--files", S.files, "--trust", trust], kid = S.id.keyId;
    let asked: string[] = [];
    const cloud = (body: unknown, status = 200): CliDeps => ({ env: {}, fetch: (async (u: string, init?: RequestInit) => { asked.push(u); expect(init?.headers).toBeUndefined(); return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch });
    const signed = JSON.parse(JSON.stringify(signRecord({ ...publicRecord(S.id), public_key_b64: b64(S.id.publicKey), agent_id: "a", owner: "o" } as never, reg.secretKey)));

    const plain = await run(args, cloud(signed));
    expect(plain.code).toBe(1); expect(asked).toEqual([]); // offline unless asked
    expect(plain.out).toContain("receipt signer_key_unknown"); expect(plain.err).toContain(kid); expect(plain.err).toContain("--get-signer");

    const good = await run([...args, "--get-signer", "--require-stamped"], cloud(signed));
    expect(good.err).toBe(""); expect(good.code).toBe(0); expect(good.out).toContain("record ok: signed by " + kid);
    expect(asked).toEqual([`https://api.vernot.dev/api/vernot/public-keys/${kid}?signed=1`]);

    // Another registry's signature, a plain key, and no record at all are never believed.
    const other = await generateMLDSA44KeyPair(), forged = JSON.parse(JSON.stringify(signRecord({ ...publicRecord(S.id), public_key_b64: b64(S.id.publicKey), agent_id: "a", owner: "o" } as never, other.secretKey)));
    for (const [body, status, says] of [[forged, 200, "not signed by the registry key"], [{ public_key: b64(S.id.publicKey) }, 200, "not signed by the registry key"], [{}, 404, "has no record of the key"]] as const) {
      const r = await run([...args, "--get-signer"], cloud(body, status));
      expect(r.code).toBe(1); expect(r.err).toContain(says); expect(r.out).not.toContain("record ok");
    }
    // A key the trust file names is not looked up.
    asked = [];
    expect((await run(["verify", "record", bundle, "--files", S.files, "--trust", S.trustPath, "--get-signer"], cloud(signed))).code).toBe(0); expect(asked).toEqual([]);
    expect((await run(["verify", "record", bundle, "--files", S.files, "--trust", join(S.dir, "none-trust.json")])).err).toContain("curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys");
  });

  it("--kind and --scope: a kind the scope leaves out is skipped, and nothing left is an error", async () => {
    const out = join(S.dir, "t.bundle.json");
    const t = await run(["stamp", join(S.files, "CA7.txt"), "--kind", "transcript", "--scope", "conversation", "--identity", S.idPath, "--out", out]);
    expect(t.code).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8")).manifest.items[0].kind).toBe("transcript");
    const none = await run(["stamp", join(S.files, "CA7.wav"), "--kind", "recording", "--scope", "tools", "--identity", S.idPath, "--out", join(S.dir, "none.json")]);
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/scope "tools" leaves out/);
    expect(existsSync(join(S.dir, "none.json"))).toBe(false);
  });

  it("uses the key a browser sign in saved: the environment first, then the user's key, then the folder's", async () => {
    const live = "vn_live_" + "a".repeat(43), test = "vn_test_" + "b".repeat(43), cfg = mkdtempSync(join(tmpdir(), "vernot-cfg-")), cwd = mkdtempSync(join(tmpdir(), "vernot-cwd-"));
    let n = 0;
    const stamp = async (env: Record<string, string>) => {
      const used: string[] = [];
      const r = await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", join(cwd, `${n++}.json`)],
        { ...S.deps, cwd, env: { VERNOT_CONFIG_DIR: cfg, ...env }, stamper: (c) => { used.push(c.apiKey); return S.deps.stamper!(c); } });
      expect(r.out + r.err).not.toMatch(/vn_(live|test)_/);
      return { ...r, used };
    };
    mkdirSync(join(cwd, ".vernot"));
    writeFileSync(join(cwd, ".vernot", "api-key"), live + "\n");
    expect(await stamp({})).toMatchObject({ code: 0, used: [live], err: expect.stringContaining("(Live)") });
    writeFileSync(join(cfg, "api-key"), test + "\n");
    expect(await stamp({})).toMatchObject({ code: 0, used: [test], err: `using the API key saved in ${join(cfg, "api-key")} (Test)` });
    expect(await stamp({ VERNOT_API_KEY: live })).toMatchObject({ code: 0, used: [live], err: "" });
    // A saved key goes only to VERNOT Cloud or this computer.
    for (const url of ["https://api.example.invalid", "https://api.vernot.dev.example.invalid"]) expect(await stamp({ VERNOT_API_URL: url })).toMatchObject({ code: 2, used: [] });
    writeFileSync(join(cfg, "api-key"), test.slice(0, 20) + "\n" + test.slice(20));
    const bad = await stamp({});
    expect(bad).toMatchObject({ code: 2, used: [] });
    expect(bad.err).toContain(join(cfg, "api-key"));
  });

  it("refuses bad usage, an existing --out, no API key, and two files with the same name", async () => {
    expect((await run(["stamp"])).code).toBe(2);
    expect((await run(["stamp", join(S.files, "CA7.txt"), "--kind", "audio", "--identity", S.idPath])).code).toBe(2);
    const exists = join(S.dir, "exists.json");
    writeFileSync(exists, "{}");
    const ow = await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", exists]);
    expect(ow.code).toBe(2);
    expect(ow.err).toMatch(/already exists/);
    const noKey = await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", join(S.dir, "nokey.json")], { ...S.deps, env: { VERNOT_CONFIG_DIR: S.dir }, cwd: S.dir });
    expect(noKey.code).toBe(2);
    expect(noKey.err).toMatch(/npx create-vernot-app --cloud to sign in.*VERNOT_API_KEY.*--no-stamp/);
    // --no-stamp signs without a key; the bundle says it is not stamped.
    const ns = join(S.dir, "nostamp.json");
    const signed = await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", ns, "--no-stamp"], { ...S.deps, env: {} });
    expect(signed.code).toBe(0);
    expect(JSON.parse(readFileSync(ns, "utf8")).stamp).toBeUndefined();
    const v = await run(["verify", "record", ns, "--files", S.files, "--trust", S.trustPath, "--require-stamped"]);
    expect(v.code).toBe(1);
    const other = join(S.dir, "other");
    mkdirSync(other);
    writeFileSync(join(other, "CA7.txt"), "x");
    expect((await run(["stamp", join(S.files, "CA7.txt"), join(other, "CA7.txt"), "--identity", S.idPath, "--no-stamp", "--out", join(S.dir, "dup.json")])).code).toBe(2);
  });

  it("a stamp that is not stamped writes the bundle and exits 1", async () => {
    const out = join(S.dir, "pending.json");
    const deps: CliDeps = { env: { VERNOT_API_KEY: "vk" }, stamper: () => ({ stamp: async () => ({ status: "pending" as const, id: "x", reason: "network" }) }) };
    const r = await run(["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", out], deps);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not stamped \(pending/);
    expect(JSON.parse(readFileSync(out, "utf8")).stamp.status).toBe("pending");
  });

  it("verify record never reads outside --files, whatever names the bundle holds", async () => {
    // A signer can put any name in a manifest. One with a folder in it is never opened, even with --allow-missing.
    const { bundle } = await stampRecord({ v: { identity: S.id, peers: [] }, scope: "everything",
      items: [{ name: "../trust.json", kind: "file", bytes: readFileSync(S.trustPath) }, { name: "CA7.txt", kind: "file", bytes: "Agent: the refund is 30 days." }] });
    const out = join(S.dir, "evil.json");
    writeFileSync(out, JSON.stringify(bundle));
    const r = await run(["verify", "record", out, "--files", S.files, "--trust", S.trustPath, "--allow-missing", "--json"]);
    expect(r.code).toBe(1);
    const rep = JSON.parse(r.out);
    expect(rep.items).toContainEqual({ name: "../trust.json", kind: "file", ok: false, reason: "unsafe name, not opened" });
    expect(rep.items).toContainEqual({ name: "CA7.txt", kind: "file", ok: true });
  });
});

describe("vernot stamp --register", () => {
  const refused = (reason: string, next?: string): CliDeps => ({ ...S.deps, stamper: () => ({ stamp: async () => ({ status: "rejected" as const, reason, httpStatus: 403, ...(next ? { next } : {}) }) }) });
  const base = (out: string) => ["stamp", join(S.files, "CA7.txt"), "--identity", S.idPath, "--out", join(S.dir, out)];

  it("names the next step when the account has not registered the key", async () => {
    const s = await run(base("reg1.json"), refused("key_unknown"));
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/--register my-agent/);
    expect(s.err).toMatch(/keys scope/);
  });
  it("passes on the service's own next step for other refusals", async () => {
    const s = await run(base("reg2.json"), refused("blind_required", "Ask an owner to allow full stamps."));
    expect(s.err).toMatch(/Ask an owner to allow full stamps\./);
  });
  it("registers the key under the given name, then stamps", async () => {
    const calls: Array<{ agentId: string; keyId: string }> = [];
    const register = (async (o: { agentId: string; identity: { keyId: string } }) => { calls.push({ agentId: o.agentId, keyId: o.identity.keyId }); return { status: "registered", keyId: o.identity.keyId, record: {} }; }) as unknown as NonNullable<CliDeps["register"]>;
    const s = await run([...base("reg3.json"), "--register", "front-desk"], { ...S.deps, register });
    expect(s.code).toBe(0);
    expect(calls).toEqual([{ agentId: "front-desk", keyId: S.id.keyId }]);
    expect(s.out).toMatch(/registered key .* as front-desk\nstamped 1 file/);
  });
  it("signs and saves nothing when registering fails", async () => {
    const register = (async () => ({ status: "failed", keyId: S.id.keyId, httpStatus: 403, error: "scope_required", next: "Make a key with the keys scope." })) as unknown as NonNullable<CliDeps["register"]>;
    const s = await run([...base("reg4.json"), "--register", "front-desk"], { ...S.deps, register });
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/scope_required.*Make a key with the keys scope\./);
    expect(existsSync(join(S.dir, "reg4.json"))).toBe(false);
  });
  it("refuses --register with --no-stamp", async () => {
    expect((await run([...base("reg5.json"), "--register", "x", "--no-stamp"])).code).toBe(2);
  });
});

describe("vernot stamp signs as an agent that setup registered here", () => {
  const live = "vn_live_" + "a".repeat(43), test = "vn_test_" + "b".repeat(43), other = "vn_live_" + "c".repeat(43);
  const owners: Record<string, string> = { [live]: "co_1", [test]: "co_1", [other]: "co_2" };
  async function computer(agents: [side: "live" | "sandbox", name: string][], keys: Record<string, string>) {
    const home = mkdtempSync(join(tmpdir(), "vernot-home-")), cfg = mkdtempSync(join(tmpdir(), "vernot-cfg-")), cwd = mkdtempSync(join(tmpdir(), "vernot-cwd-")), ids: Record<string, string> = {};
    for (const [side, name] of agents) {
      const file = join(home, "agents", side, `${name}-0.json`), id = await loadOrCreateIdentity(file);
      writeFileSync(file.replace(/json$/, "registered"), JSON.stringify({ agent_id: name, key_id: id.keyId, owner: "co_1" }));
      ids[`${side}/${name}`] = id.keyId;
    }
    for (const [f, k] of Object.entries(keys)) writeFileSync(join(cfg, f), k + "\n");
    let n = 0;
    const stamp = async (args: string[] = [], env: Record<string, string> = {}, reason?: string) => {
      const used: string[] = [], out = join(cwd, `${n++}.json`);
      const r = await run(["stamp", join(S.files, "CA7.txt"), "--out", out, ...args], { cwd, env: { VERNOT_HOME: home, VERNOT_CONFIG_DIR: cfg, ...env },
        fetch: (async (_u: string, i: RequestInit) => { const o = owners[(i.headers as Record<string, string>)["X-API-Key"]]; return new Response(JSON.stringify({ company_id: o }), { status: o ? 200 : 401 }); }) as unknown as typeof fetch,
        stamper: (c) => { used.push(c.apiKey); return { stamp: async () => (reason ? { status: "rejected", reason } : { status: "stamped", receipt: {} }) as never }; } });
      expect(r.out + r.err).not.toMatch(/vn_(live|test)_/);
      return { ...r, used, signer: existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).envelope.key_id as string : null };
    };
    return { home, cfg, ids, stamp };
  }

  it("works right after setup: the only agent signs, with the API key setup saved for its account", async () => {
    const c = await computer([["live", "billing"]], { "api-key": other, "api-key-live-co_1": live });
    const r = await c.stamp();
    expect(r).toMatchObject({ code: 0, used: [live], signer: c.ids["live/billing"], err: expect.stringContaining("signing as live/billing") });
    expect(existsSync(join(c.home, "identity.json"))).toBe(false);
    expect(await c.stamp(["--agent", "nobody"])).toMatchObject({ code: 2, used: [], signer: null, err: expect.stringContaining("live/billing") });
  });
  it("never guesses between agents, or between Live and Test", async () => {
    const c = await computer([["live", "billing"], ["sandbox", "billing"]], { "api-key-live-co_1": live, "api-key-sandbox-co_1": test });
    for (const a of [[], ["--agent", "billing"]]) expect(await c.stamp(a)).toMatchObject({ code: 2, used: [], signer: null, err: expect.stringContaining("test/billing, live/billing") });
    expect(await c.stamp(["--agent", "test/billing"])).toMatchObject({ code: 0, used: [test], signer: c.ids["sandbox/billing"] });
    expect(await c.stamp(["--agent", "live/billing"])).toMatchObject({ code: 0, used: [live], signer: c.ids["live/billing"] });
    // A key in the environment names its side.
    expect(await c.stamp([], { VERNOT_API_KEY: test })).toMatchObject({ code: 0, used: [test], signer: c.ids["sandbox/billing"] });
    expect(await c.stamp(["--agent", "live/billing"], { VERNOT_API_KEY: test })).toMatchObject({ code: 2, used: [], signer: null });
  });
  it("keeps signing with the key that signed before, and names the agent when that key is refused", async () => {
    const c = await computer([["live", "billing"]], { "api-key": live }), mine = await loadOrCreateIdentity(join(c.home, "identity.json"));
    expect(await c.stamp()).toMatchObject({ code: 0, used: [live], signer: mine.keyId });
    expect((await c.stamp([], {}, "key_unknown")).err).toContain("--agent live/billing");
    expect(await c.stamp(["--no-stamp"])).toMatchObject({ code: 0, used: [], signer: mine.keyId });
    expect(await c.stamp(["--agent", "billing", "--no-stamp"])).toMatchObject({ code: 0, used: [], signer: c.ids["live/billing"] });
    expect((await c.stamp(["--agent", "billing", "--register", "x"])).code).toBe(2);
  });
  it("uses no other account's API key, and makes no new key for a missing file", async () => {
    const c = await computer([["live", "billing"]], { "api-key": other });
    expect(await c.stamp()).toMatchObject({ code: 2, used: [], signer: null, err: expect.stringContaining("set VERNOT_API_KEY") });
    rmSync(join(c.home, "agents", "live", "billing-0.json"));
    expect(await c.stamp([], { VERNOT_API_KEY: live })).toMatchObject({ code: 2, used: [], signer: null, err: expect.stringContaining("is gone") });
    expect(existsSync(join(c.home, "agents", "live", "billing-0.json"))).toBe(false);
  });
});
