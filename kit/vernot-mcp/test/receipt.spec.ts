// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReceipt } from "../src/receipt";
import { loadKeys, sign } from "../src/vernot";
import { verifyRecord } from "../../../src/vernot/record";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { messagesIn } from "../../../src/vernot/pack/packJob";

const KEY = `vn_live_${"a".repeat(43)}`, SAYS = "Order 40 units of SKU 1182", receipt = { attestation: { log_index: 8 }, checkpoint: { origin: "vernot.dev/log/s2" } };
type Reply = { status: number; body: unknown } | "down";
function cloud(...replies: Reply[]) {
  const home = mkdtempSync(join(tmpdir(), "vernot-receipt-")), sent: Buffer[] = [], waits: number[] = [];
  const fetch = (async (u: string, init: RequestInit = {}) => {
    if (String(u).endsWith("/whoami")) { const k = new Headers(init.headers).get("X-API-Key") ?? ""; return new Response(JSON.stringify({ company_id: k.startsWith("vn_test_") ? "test-side" : "northwind", name: "Northwind" }), { status: 200 }); }
    if (!String(u).endsWith("/v1/stamp")) return new Response("{}", { status: 404 });
    sent.push(Buffer.from(init.body as Uint8Array));
    const r = replies.length > 1 ? replies.shift()! : replies[0];
    if (r === "down") throw new Error("offline");
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof globalThis.fetch;
  return { home, sent, waits, d: { env: { VERNOT_API_KEY: KEY, VERNOT_HOME: home } as NodeJS.ProcessEnv, fetch, sleep: async (ms: number) => { waits.push(ms); } } };
}
const OK = { status: 200, body: { stamped: true, receipt, stamps_this_month: 4, cap: 2500 } }, message = { type: "agent_message", content: SAYS };

describe("vernot_receipt_create", () => {
  it("sends a fingerprint, never the message, and keeps both here in a form a proof package takes", async () => {
    const c = cloud(OK), r = await createReceipt({ message }, c.d);
    expect(r).toMatchObject({ ok: true, body: { receipt: "s2/8", counted: "yes: 1 receipt in the plan", receipts_this_month: 4, monthly_limit: 2500 } });
    expect(c.sent).toHaveLength(1); expect(c.sent[0][0]).toBe(0xb1); expect(c.sent[0].includes(SAYS)).toBe(false);
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(messagesIn(readFileSync(String(r.body.saved_to)))).toHaveLength(1);
  });

  it("takes what vernot_sign made here, and nothing another key signed", async () => {
    const c = cloud(OK), s = await sign(message, "0".repeat(64), await loadKeys(c.home));
    for (const i of [{ envelope: s.envelope }, { envelope: JSON.stringify(s.envelope) }, { wire_b64: s.wire_b64 }]) expect((await createReceipt(i, c.d)).ok).toBe(true);
    const other = await sign(message, "0".repeat(64), await loadKeys(mkdtempSync(join(tmpdir(), "vernot-other-"))));
    c.sent.length = 0;
    for (const [i, error] of [[{ envelope: other.envelope }, "another_key"], [{ wire_b64: "AAAA" }, "not_a_signed_message"], [{}, "one_message"], [{ message, envelope: s.envelope }, "one_message"], [{ message: { type: "agent_message", content: "" } }, "invalid_message"]] as const)
      expect((await createReceipt(i as never, c.d)).body.error).toBe(error);
    expect(c.sent).toHaveLength(0);
  });

  it("says so when the receipt's signer is not an agent on this account", async () => {
    const asked: string[] = [], on = (agents: unknown) => { const c = cloud(OK); return { ...c.d, fetch: (async (u: string, init?: RequestInit) => {
      if (!String(u).includes("/account/agents")) return c.d.fetch(u, init);
      asked.push(String(u)); return agents === null ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ agents }), { status: 200 });
    }) as typeof fetch }; };
    expect((await createReceipt({ message }, on([]))).body).toMatchObject({ receipt: "s2/8", agent: { listed: false, why: expect.stringContaining("not an agent on this account") } });
    expect((await createReceipt({ message }, on([{ agent: "invoice-bot", status: "active" }]))).body.agent).toEqual({ name: "invoice-bot", listed: true });
    expect((await createReceipt({ message }, on(null))).body).not.toHaveProperty("agent"); // not known, so not said
    expect(asked.every((u) => /find=[0-9a-f]{64}/.test(u))).toBe(true);
  });

  it("never sends the whole message on its own", async () => {
    const c = cloud({ status: 403, body: { error: "full_required" } });
    expect((await createReceipt({ message }, c.d)).body).toMatchObject({ error: "full_required", message: expect.stringContaining("If the person agrees") });
    expect(c.sent.every((b) => b[0] === 0xb1)).toBe(true);
    const f = cloud(OK);
    expect((await createReceipt({ message, send_full_message: true }, f.d)).body.sent).toBe("the whole signed message");
    expect(f.sent[0].includes(SAYS)).toBe(true);
  });

  it("sends the same signed message again after no answer, so it counts once", async () => {
    const c = cloud("down", { status: 503, body: {} }, { status: 200, body: { ...OK.body, duplicate: true } });
    expect((await createReceipt({ message }, c.d)).body.counted).toBe("yes: 1 receipt in the plan"); // the lost try made it
    expect(c.sent).toHaveLength(3); expect(c.sent[0].equals(c.sent[2])).toBe(true);
    expect((await createReceipt({ message }, cloud("down").d)).body).toMatchObject({ error: "no_answer", message: expect.stringContaining("may or may not") });
  });

  it("after a lost answer it never says that no receipt was made, and keeps the message to ask again with", async () => {
    for (const after of [{ status: 429, body: { error: "stamp_rate_limited", message: "Too fast." } }, { status: 403, body: { error: "agent_stopped", message: "Stopped." } }, { status: 200, body: {} }] as Reply[]) {
      const c = cloud("down", after), r = await createReceipt({ message }, c.d);
      expect(r.ok).toBe(false); expect(String(r.body.message)).toContain("may or may not"); expect(String(r.body.message)).not.toContain("No receipt was made");
      expect(messagesIn(readFileSync(String(r.body.message_saved_to)))).toHaveLength(1);
      const capped = cloud({ status: 402, body: { error: "monthly_cap_reached" } }); capped.d.env = c.d.env;
      expect(String((await createReceipt({ envelope: r.body.envelope }, capped.d)).body.message)).toContain("may or may not");
      const again = cloud(OK); again.d.env = c.d.env;
      expect((await createReceipt({ envelope: r.body.envelope }, again.d)).ok).toBe(true);
      expect(again.sent[0].equals(c.sent[0])).toBe(true); // the same bytes, so the same receipt
      expect(readdirSync(join(c.home, "receipts"))).toHaveLength(1);
    }
    const no = cloud({ status: 402, body: { error: "monthly_cap_reached" } }); await createReceipt({ message }, no.d);
    expect(readdirSync(join(no.home, "receipts"))).toHaveLength(0);
  });

  it("the same number from another server never replaces a saved message", async () => {
    const c = cloud(OK), a = await createReceipt({ message }, c.d);
    const b = await createReceipt({ message: { ...message, content: "Another" } }, { ...c.d, env: { ...c.d.env, VERNOT_API_URL: "http://localhost:1" } });
    expect(a.body.receipt).toBe(b.body.receipt); expect(a.body.saved_to).not.toBe(b.body.saved_to);
    expect(readdirSync(join(c.home, "receipts"))).toHaveLength(2);
  });

  it("saves before it checks, and gives every request a time limit", async () => {
    const c = cloud(OK), limits: unknown[] = []; let saved = 0;
    const fetch = (async (u: string, i: RequestInit = {}) => { limits.push(i.signal); if (String(u).endsWith("trust-keys")) saved = readdirSync(join(c.home, "receipts")).length; return c.d.fetch(u, i); }) as typeof globalThis.fetch;
    await createReceipt({ message }, { ...c.d, fetch });
    expect(saved).toBe(1); expect(limits).toHaveLength(3); expect(limits.every((s) => s instanceof AbortSignal)).toBe(true);
    let t = 0; const slow = cloud("down"), d = { ...slow.d, now: () => t, sleep: async (ms: number) => { t += ms + 10_000; } };
    await createReceipt({ message }, { ...d, tries: 9 });
    expect(slow.sent.length).toBeLessThanOrEqual(3);
  });

  it("says what to do when it is refused", async () => {
    const one = async (status: number, body: unknown) => (await createReceipt({ message }, cloud({ status, body }).d)).body;
    expect(await one(422, { reject_reason: "key_unknown" })).toMatchObject({ error: "key_unknown", message: expect.stringContaining("vernot_key_register") });
    expect(await one(403, { error: "agent_stopped", message: "A person stopped this agent." })).toMatchObject({ error: "agent_stopped", message: "No receipt was made. A person stopped this agent." });
    expect(await one(402, { error: "monthly_cap_reached", message: "Used up." })).toMatchObject({ error: "monthly_cap_reached" });
    expect((await createReceipt({ message }, { env: { VERNOT_CONFIG_DIR: tmpdir() + "/none", VERNOT_HOME: tmpdir() } as NodeJS.ProcessEnv, cwd: tmpdir() })).body.error).toBe("no_api_key");
  });

  it("a receipt that can't be saved is still reported, with what to do", async () => {
    const c = cloud(OK); await loadKeys(c.home); writeFileSync(join(c.home, "receipts"), "");
    expect((await createReceipt({ message }, c.d)).body).toMatchObject({ receipt: "s2/8", not_saved: expect.stringContaining("could not be saved") });
  });
});

describe("stamp this file", () => {
  const folder = (...names: string[]) => { const dir = mkdtempSync(join(tmpdir(), "vernot-files-")); for (const n of names) writeFileSync(join(dir, n), `the text of ${n}`); return dir; };

  it("sends no name and no content, and saves a record `vernot verify record` takes, beside the file", async () => {
    const c = cloud(OK), dir = folder("plan.pdf"), r = await createReceipt({ files: ["plan.pdf"] }, { ...c.d, cwd: dir });
    expect(r).toMatchObject({ ok: true, body: { receipt: "s2/8", counted: "yes: 1 receipt in the plan", saved_to: join(dir, "plan.pdf.vernot-record.json"), files: [{ name: "plan.pdf", kind: "file" }] } });
    expect(c.sent).toHaveLength(1); expect(c.sent[0][0]).toBe(0xb1); expect(c.sent[0].includes("plan")).toBe(false);
    const b = JSON.parse(readFileSync(String(r.body.saved_to), "utf8")), keys = new StaticKeyResolver([publicRecord(await loadOrCreateIdentity(join(c.home, "identity.json")))]);
    expect(b.stamp).toEqual({ status: "stamped", receipt });
    expect(await verifyRecord(b, { "plan.pdf": "the text of plan.pdf" }, keys)).toMatchObject({ ok: true });
    expect((await verifyRecord(b, { "plan.pdf": "the text of plan.pdF" }, keys)).problems).toEqual(["plan.pdf: content differs from the stamped file"]);
    expect(messagesIn(readFileSync(String(r.body.saved_to)))).toHaveLength(1);
    expect(readdirSync(join(c.home, "receipts"))).toEqual([]);
  });

  it("the same unchanged file is not paid for twice, and a changed one gets a record of its own", async () => {
    const c = cloud(OK), dir = folder("a.txt", "b.txt"), d = { ...c.d, cwd: dir }, both = { files: ["a.txt", join(dir, "b.txt")] };
    await createReceipt(both, d);
    expect((await createReceipt(both, d)).body).toMatchObject({ receipt: "s2/8", counted: "no: nothing was sent", already: expect.stringContaining("These files have a receipt") });
    expect(c.sent).toHaveLength(1);
    writeFileSync(join(dir, "a.txt"), "changed");
    expect((await createReceipt(both, d)).body.saved_to).toBe(join(dir, "a.txt.vernot-record-2.json"));
    expect(c.sent).toHaveLength(2);
  });

  it("a receipt on Test is no answer on Live, and a new sign in to the same account still finds it", async () => {
    const c = cloud(OK), dir = folder("a.txt"), as = (key: string) => createReceipt({ files: ["a.txt"] }, { ...c.d, cwd: dir, env: { ...c.d.env, VERNOT_API_KEY: key } });
    await as(`vn_test_${"t".repeat(43)}`);
    const live = await as(KEY); expect(live.body.counted).toBe("yes: 1 receipt in the plan"); expect(live.body.saved_to).toBe(join(dir, "a.txt.vernot-record-2.json"));
    expect((await as(`vn_live_${"b".repeat(43)}`)).body).toMatchObject({ counted: "no: nothing was sent", saved_to: live.body.saved_to });
    expect((await as(`vn_test_${"u".repeat(43)}`)).body.saved_to).toBe(join(dir, "a.txt.vernot-record.json"));
    expect(c.sent).toHaveLength(2);
  });

  it("a receipt that does not match leaves no record beside the file, and asking again sends the same bytes", async () => {
    const c = cloud(OK), dir = folder("a.txt"), keys = await createIdentity(), b64 = Buffer.from(keys.publicKey).toString("base64");
    const fetch = (async (u: string, i?: RequestInit) => (String(u).endsWith("trust-keys") ? new Response(JSON.stringify({ attester: { public_key: b64 }, receipt_log: { public_key: b64, origin: "vernot.dev/log/s2" } }), { status: 200 }) : c.d.fetch(u, i))) as typeof globalThis.fetch;
    for (let n = 0; n < 2; n++) expect((await createReceipt({ files: ["a.txt"] }, { ...c.d, fetch, cwd: dir })).body).toMatchObject({ error: "receipt_mismatch" });
    expect(readdirSync(dir)).toEqual(["a.txt"]);
    expect(c.sent).toHaveLength(2); expect(c.sent[0].equals(c.sent[1])).toBe(true);
  });

  it("a record that could not go beside the file is found again, and not paid for twice", async () => {
    const c = cloud(OK), dir = folder("a.txt"), d = { ...c.d, cwd: dir };
    for (const n of ["", ...[2, 3, 4, 5, 6, 7, 8, 9].map((x) => `-${x}`)]) writeFileSync(join(dir, `a.txt.vernot-record${n}.json`), "{}");
    const r = await createReceipt({ files: ["a.txt"] }, d); expect(String(r.body.saved_to)).toContain(join(c.home, "receipts"));
    expect((await createReceipt({ files: ["a.txt"] }, d)).body).toMatchObject({ counted: "no: nothing was sent", saved_to: r.body.saved_to });
    expect(c.sent).toHaveLength(1);
  });

  it("after this computer's signing key changed, a lost answer does not stand in the way", async () => {
    const c = cloud("down"), dir = folder("a.txt"); await createReceipt({ files: ["a.txt"] }, { ...c.d, cwd: dir });
    rmSync(join(c.home, "identity.json")); const again = cloud(OK); again.d.env = c.d.env;
    expect((await createReceipt({ files: ["a.txt"] }, { ...again.d, cwd: dir })).ok).toBe(true);
  });

  it("a record someone else put there does not pass for a receipt", async () => {
    const c = cloud(OK), dir = folder("a.txt"), other = cloud(OK);
    await createReceipt({ files: ["a.txt"] }, { ...other.d, cwd: dir });
    expect((await createReceipt({ files: ["a.txt"] }, { ...c.d, cwd: dir })).body.counted).toBe("yes: 1 receipt in the plan");
    expect(c.sent).toHaveLength(1);
  });

  it("asked again after a lost answer, by file or by envelope, it sends the same bytes and saves the record beside the file", async () => {
    for (const by of ["file", "envelope"]) {
      const c = cloud("down"), dir = folder("a.txt"), lost = await createReceipt({ files: ["a.txt"] }, { ...c.d, cwd: dir });
      expect(String(lost.body.message)).toContain("may or may not"); expect(existsSync(join(dir, "a.txt.vernot-record.json"))).toBe(false);
      const again = cloud({ status: 200, body: { ...OK.body, duplicate: true } }); again.d.env = c.d.env;
      const r = await createReceipt(by === "file" ? { files: ["a.txt"] } : { envelope: lost.body.envelope }, { ...again.d, cwd: dir });
      expect(again.sent[0].equals(c.sent[0])).toBe(true);
      expect(r.body).toMatchObject({ saved_to: join(dir, "a.txt.vernot-record.json"), files: [{ name: "a.txt" }] });
      expect(readdirSync(join(c.home, "receipts"))).toEqual([]);
    }
  });

  it("says what is wrong with a path before anything is sent", async () => {
    const c = cloud(OK), dir = folder("a.txt"); mkdirSync(join(dir, "sub")); writeFileSync(join(dir, "sub", "a.txt"), "x");
    for (const [files, why] of [[["none.txt"], "no such file"], [["sub"], "it is a folder"], [["a.txt", "sub/a.txt"], "Two files are named a.txt"], [[], "1 to 200 files"]] as [string[], string][])
      expect((await createReceipt({ files }, { ...c.d, cwd: dir })).body).toMatchObject({ error: "invalid_files", message: expect.stringContaining(why) });
    expect((await createReceipt({ files: ["a.txt"], message }, { ...c.d, cwd: dir })).body.error).toBe("one_message");
    expect(c.sent).toHaveLength(0);
  });

  it.skipIf(process.getuid?.() === 0)("keeps the record with the messages when the file's folder can't be written", async () => {
    const c = cloud(OK), dir = folder("a.txt"); chmodSync(dir, 0o500);
    const r = await createReceipt({ files: ["a.txt"] }, { ...c.d, cwd: dir }); chmodSync(dir, 0o700);
    expect(String(r.body.saved_to)).toContain(join(c.home, "receipts"));
  });
});
