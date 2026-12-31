// @reads none (only files it makes itself)
import { createHash } from "node:crypto";
// Proof package: built from and checked against a real receipt log, with full and blind stamps.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/proofPackage.node-test.ts
import { beforeAll, describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { blindStampRequest } from "../receipts/blind";
import { fromEnvelope } from "../mcpEnvelope";
import { signRecord } from "../registryAuthority";
import { stampRecord } from "../record";
import { buildPackManifest, type PackFile, type PackManifest } from "../pack/manifest";
import { buildProofPackage, verifyProofPackage, PROOF_PACKAGE_FORMAT, type ProofPackage, type ProofPackageInput } from "../pack/proofPackage";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { deflateRawSync } from "node:zlib";
import { packContents } from "../pack/proofPackage";
import { crc32, unzip, zipStore } from "../pack/zipStore";
import { main } from "../../../kit/vernot-sdk/bin/vernot";
import type { Receipt } from "../receipts/attestation";
import V from "../../../test-vectors/vernot-proof-package.json";
import { edited, verdict, type Case } from "../../../test-vectors/generate-proof-package-vectors";
import type { VernotJ } from "../core";
import type { TrustFileJson } from "../receipts/offlineVerify";

const te = new TextEncoder(), td = new TextDecoder();
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const AT = "2026-12-21T12:00:00.000Z";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });
const signedRec = (k: Kp, reg: Kp, agent: string) => signRecord({ key_id: k.keyId, public_key_b64: b64(k.publicKey), algorithm: "ML-DSA-44", agent_id: agent, owner: "o",
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null } as unknown as Parameters<typeof signRecord>[0], reg.secretKey);

let S: Awaited<ReturnType<typeof setup>>;
async function setup() {
  const [sender, recipient, attester, logKey, registry] = await Promise.all([1, 2, 3, 4, 5].map(() => generateMLDSA44KeyPair()));
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "t/v1", checkpointReuseMs: 0,
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]) }), logKey });
  const sign = (content: string) => encodeVernotNQ2({ id: `req_${content.replace(/[^a-z]/gi, "").padEnd(12, "0").slice(0, 12)}`, type: "agent_message", content, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" } as VernotJ, sender.secretKey, sender.publicKey, recipient.keyId);
  const wFull = await sign("We agree to pay 4,200 on delivery.");
  const wBlind = await sign("Refund approved. <script>alert(1)</script> \u202Eevil");
  const wHeld = await sign("Private terms nobody else should read.");
  const contract = te.encode("%PDF signed contract"), photo = te.encode("photo bytes");
  const bundle = (await stampRecord({ v: { identity: { ...sender, agentId: "a" } as never, peers: [] }, scope: "everything", subject: "Order 7",
    items: [{ name: "contract v2.pdf", kind: "file", bytes: contract }, { name: "photo.jpg", kind: "file", bytes: photo }] })).bundle!;
  const wRecord = fromEnvelope(bundle.envelope);
  const receipts: Receipt[] = [await log.attest(wFull)];
  for (const w of [wBlind, wHeld, wRecord]) receipts.push(await log.attest(blindStampRequest(w, sender.publicKey)));
  const trust = {
    attester: { public_key: b64(attester.publicKey) }, receipt_log: { public_key: b64(logKey.publicKey), origin: "t/v1" },
    registry: { public_key: b64(registry.publicKey) }, signers: [signedRec(sender, registry, "billing-agent")],
  };
  const { signers: _drop, ...published } = trust;
  const input: ProofPackageInput = {
    title: "Order 7 dispute", note: "Sent to Acme's lawyer.", preparedBy: "Example Co", generatedAt: AT, receipts, trust,
    messages: [{ name: "a", data: wFull }, { name: "b", data: wBlind }, { name: "r", data: wRecord }], files: [{ name: "contract v2.pdf", data: contract }],
  };
  return { sender, registry, bundle, wBlind, wFull, wHeld, contract, receipts, trust, published, input, pack: await buildProofPackage(input) };
}
beforeAll(async () => { S = await setup(); });

const get = (p: ProofPackage | PackFile[], n: string) => (Array.isArray(p) ? p : p.files).find((f) => f.name === n)!;
const page = (p: ProofPackage, n: string) => td.decode(get(p, n).data);
/** What a dishonest sender would do: change files and write a fresh manifest over them. */
function reseal(files: PackFile[], edit: (f: PackFile[]) => PackFile[]): PackFile[] {
  const f = edit(files.filter((x) => x.name !== "manifest.json"));
  return [...f, { name: "manifest.json", data: te.encode(JSON.stringify(buildPackManifest(f, { generatedAt: AT, profile: PROOF_PACKAGE_FORMAT }).manifest)) }];
}
const swap = (name: string, data: Uint8Array | string) => (fs: PackFile[]) => fs.map((f) => (f.name === name ? { name, data: typeof data === "string" ? te.encode(data) : data } : f));

describe("building a proof package", () => {
  it("matches full and blind stamps to their messages, and keeps a withheld one as a fingerprint", () => {
    expect(S.pack).toMatchObject({ receipts: 4, with_message: 3, fingerprint_only: ["2"], unused: [] });
    expect(S.pack.files.map((f) => f.name)).toEqual(expect.arrayContaining(["COVER.html", "cover.pdf", "README.txt", "index.csv", "receipts/0.receipt.json", "messages/1.wire", "readable/0.txt", "files/contract_v2.pdf", "manifest.json"]));
    const everything = S.pack.files.map((f) => td.decode(f.data)).join("\n");
    expect(everything).not.toContain("Private terms");
  });
  it("shows what was signed, who the registry says signed it, and what it does not prove", () => {
    const c = page(S.pack, "COVER.html");
    expect(c).toContain("We agree to pay 4,200 on delivery.");
    expect(c).toContain("billing-agent");
    expect(c).toContain("Message not included.");
    expect(c).toContain("What it does not show");
    expect(c).toMatch(/photo\.jpg.*?Not included in this package/s);
    expect(page(S.pack, "cover.pdf")).toContain("We agree to pay 4,200 on delivery.");
    for (const w of [/certified/i, /notari[sz]ed/i, /court-ready/i]) expect(c).not.toMatch(w);
  });
  it("shows hostile message text as text", () => {
    const c = page(S.pack, "COVER.html");
    expect(c).not.toContain("<script>");
    expect(c).toContain("&lt;script&gt;");
    expect(c).toContain("[U+202E]evil");
    expect(c).not.toContain("\u202e");
  });
  it("reports messages and files that match nothing instead of including them", async () => {
    const p = await buildProofPackage({ ...S.input, receipts: [S.receipts[0]], files: [{ name: "contract v2.pdf", data: S.contract }] });
    expect(p.unused.sort()).toEqual(["b", "contract v2.pdf", "r"]);
    expect(p.files.some((f) => f.name.startsWith("files/"))).toBe(false);
  });
  it("refuses a receipt that does not check out, no receipts, and an unsafe link", async () => {
    const bad = structuredClone(S.receipts[0]);
    bad.attestation.attested_at = "2020-01-01T00:00:00.000Z";
    await expect(buildProofPackage({ ...S.input, receipts: [bad] })).rejects.toThrow(/does not check out: 0 \(bad_signature\)/);
    await expect(buildProofPackage({ ...S.input, receipts: [] })).rejects.toThrow(/at least one/);
    await expect(buildProofPackage({ ...S.input, receiptLinks: { "0": "javascript:alert(1)" } })).rejects.toThrow(/https/);
  });
  it("gives the same bytes for the same input", async () => {
    expect((await buildProofPackage(S.input)).manifest_sha256).toBe(S.pack.manifest_sha256);
  });
});

describe("checking a proof package", () => {
  it("passes with your own published keys, and says so", async () => {
    const v = await verifyProofPackage(S.pack.files, { trust: S.published });
    expect(v).toMatchObject({ ok: true, keys_from: "you", pages_checked: true, receipts: { total: 4, with_message: 3, fingerprint_only: 1 }, files_matched: 1, title: "Order 7 dispute" });
  });
  it("passes with the package's keys but warns that they came from the sender", async () => {
    const v = await verifyProofPackage(S.pack.files);
    expect(v).toMatchObject({ ok: true, keys_from: "package" });
    expect(v.warnings.join(" ")).toMatch(/came from the package itself/);
  });
  it("catches a plain edit through the manifest", async () => {
    const v = await verifyProofPackage(swap("messages/0.wire", "x")(S.pack.files));
    expect(v).toMatchObject({ ok: false, reason: "pack_file_changed", name: "messages/0.wire" });
  });

  const lies: Array<[string, (f: PackFile[]) => PackFile[], string]> = [
    ["a message swapped for another real one", (f) => swap("messages/0.wire", S.wHeld)(f), "pack_receipt_failed"],
    ["an extra signed message with no receipt", (f) => [...f, { name: "messages/9.wire", data: S.wHeld }].filter((x) => x.name !== "receipts/2.receipt.json"), "pack_message_unmatched"],
    ["a changed file", (f) => swap("files/contract_v2.pdf", "%PDF other contract")(f), "pack_file_not_stamped"],
    ["a rewritten cover", (f) => swap("COVER.html", page(S.pack, "COVER.html").replace("4,200", "42,000"))(f), "pack_page_changed"],
    ["a rewritten PDF", (f) => swap("cover.pdf", "%PDF-1.4 fake")(f), "pack_page_changed"],
    ["rewritten readable text", (f) => swap("readable/0.txt", "We agree to pay nothing.")(f), "pack_page_changed"],
    ["an extra page", (f) => [...f, { name: "SUMMARY.html", data: te.encode("he admits it") }], "pack_file_unexpected"],
    ["a removed cover", (f) => f.filter((x) => x.name !== "COVER.html"), "pack_file_missing"],
    ["a renamed receipt", (f) => f.map((x) => (x.name === "receipts/2.receipt.json" ? { ...x, name: "receipts/7.receipt.json" } : x)), "pack_receipt_misnamed"],
    ["an unknown cover version", (f) => swap("about.json", page(S.pack, "about.json").replace('"cover_version": 1', '"cover_version": 99'))(f), "pack_cover_version_unknown"],
  ];
  it.each(lies)("catches %s even with a fresh manifest", async (_n, edit, reason) => {
    const v = await verifyProofPackage(reseal(S.pack.files, edit), { trust: S.published });
    expect(v).toMatchObject({ ok: false, reason });
  });
  it("removing a message leaves a cover that no longer matches", async () => {
    const v = await verifyProofPackage(reseal(S.pack.files, (f) => f.filter((x) => x.name !== "messages/0.wire")));
    expect(v.reason).toBe("pack_page_changed");
  });

  it("a package made with the sender's own fake log passes only against its own keys", async () => {
    const fake = await setup();
    expect((await verifyProofPackage(fake.pack.files)).ok).toBe(true);
    expect(await verifyProofPackage(fake.pack.files, { trust: S.published })).toMatchObject({ ok: false, reason: "pack_receipt_failed" });
  });
  it("a name the sender made up is refused when you hold the signer's key yourself", async () => {
    const reg = await generateMLDSA44KeyPair();
    const p = await buildProofPackage({ ...S.input, trust: { ...S.trust, registry: { public_key: b64(reg.publicKey) }, signers: [signedRec(S.sender, reg, "Some Bank")] } });
    expect(page(p, "COVER.html")).toContain("Some Bank");
    const v = await verifyProofPackage(p.files, { trust: { ...S.published, signers: [{ public_key: b64(S.sender.publicKey) }] } });
    expect(v).toMatchObject({ ok: false, reason: "pack_page_disagrees" });
  });
  it("an old signer record in the package cannot hide a revocation you know about", async () => {
    const v = await verifyProofPackage(S.pack.files, { trust: { ...S.published, signers: [{ public_key: b64(S.sender.publicKey), revoked_at: "2026-02-01T00:00:00.000Z" }] } });
    expect(v).toMatchObject({ ok: false, reason: "pack_receipt_failed" });
    expect(v.failures[0].reason).toBe("signer_key_revoked");
  });
  it("checks the manifest hash you were given, and never throws on junk", async () => {
    expect(await verifyProofPackage(S.pack.files, { expectedManifestSha256: "0".repeat(64) })).toMatchObject({ ok: false, reason: "pack_manifest_changed" });
    expect((await verifyProofPackage([])).ok).toBe(false);
    for (const n of ["about.json", "trust.json", "anchors.json", "receipts/0.receipt.json"]) {
      for (const junk of ["null", "[]", "{", "{}"]) {
        const v = await verifyProofPackage(reseal(S.pack.files, swap(n, junk)), { trust: S.published });
        expect(typeof v.ok).toBe("boolean");
      }
    }
    const m = JSON.parse(page(S.pack, "manifest.json")) as PackManifest;
    expect(m.files.length).toBe(S.pack.files.length - 1);
  });
});

describe("shared vectors (Python checks the same file)", () => {
  const packs = Object.fromEntries(Object.entries(V.packages as Record<string, Record<string, { text?: string; b64?: string }>>).map(([k, p]) =>
    [k, Object.entries(p).map(([name, d]) => ({ name, data: d.text !== undefined ? te.encode(d.text) : new Uint8Array(Buffer.from(d.b64!, "base64")) }))]));
  it.each((V.cases as unknown as Array<Case & { expect: unknown }>).map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const trust = c.trust ? (V.trust as unknown as Record<string, TrustFileJson>)[c.trust] : undefined;
    expect(verdict(await verifyProofPackage(edited(packs[c.package], c, V.generated_at), { trust, expectedManifestSha256: c.manifest_sha256, ignoreCover: c.ignore_cover }))).toEqual(c.expect);
  });
});

describe("vernot pack and verify-pack", () => {
  const run = async (args: string[]) => {
    const out: string[] = [], err: string[] = [];
    const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const write = (dir: string, files: Record<string, unknown>) => {
    for (const [n, d] of Object.entries(files)) { mkdirSync(dirname(join(dir, n)), { recursive: true }); writeFileSync(join(dir, n), d instanceof Uint8Array ? d : JSON.stringify(d)); }
  };
  it("makes a zip from saved receipts, messages, a record bundle and files, and checks it", async () => {
    const d = mkdtempSync(join(tmpdir(), "pack-"));
    write(d, { "r/0.json": S.receipts[0], "r/2.json": S.receipts[2], "m/a.wire": S.wFull, "m/other.wire": S.wBlind, "f/contract v2.pdf": S.contract,
      "rec.json": { ...S.bundle, stamp: { status: "stamped", receipt: S.receipts[3] } }, "trust.json": S.trust, "mine.json": S.published });
    const args = ["pack", join(d, "r"), join(d, "rec.json"), "--messages", join(d, "m"), "--files", join(d, "f"), "--trust", join(d, "trust.json"), "--title", "Order 7", "--out", join(d, "p.zip")];
    const made = await run(args);
    expect(made).toMatchObject({ code: 0 });
    expect(made.out).toContain("3 receipts, 2 with the signed message, 1 fingerprint only");
    expect(made.err).toContain("left out other.wire");
    expect((await run(args)).err).toContain("already exists");
    for (const t of ["null", "0", "false", '""', "[]"]) {
      writeFileSync(join(d, "none.json"), t);
      const r = await run(["verify-pack", join(d, "p.zip"), "--trust", join(d, "none.json")]);
      expect(r).toMatchObject({ code: 2, err: expect.stringContaining("is not a trust file") });
    }
    const mine = await run(["verify-pack", join(d, "p.zip"), "--trust", join(d, "mine.json")]);
    expect(mine.code).toBe(0);
    expect(mine.out).toContain("1 file is listed in a stamped record");
    expect((await run(["verify-pack", join(d, "p.zip")])).out).toContain("Keys used (from the package)");

    // Unpacked into a folder, with the clutter a Mac adds.
    const files = await unzip(new Uint8Array(readFileSync(join(d, "p.zip"))));
    write(join(d, "x"), Object.fromEntries(files.map((f) => [`Order 7/${f.name}`, f.data])));
    write(join(d, "x"), { "Order 7/.DS_Store": te.encode("x"), "__MACOSX/Order 7/._COVER.html": te.encode("x") });
    expect((await run(["verify-pack", join(d, "x"), "--json"])).code).toBe(0);
    writeFileSync(join(d, "x/Order 7/COVER.html"), "changed");
    const bad = await run(["verify-pack", join(d, "x")]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("a file was changed after the package was made (COVER.html)");
  });
  it("bad usage is exit 2", async () => {
    expect((await run(["pack"])).code).toBe(2);
    expect((await run(["verify-pack"])).code).toBe(2);
    expect((await run(["verify-pack", "/nope.zip"])).code).toBe(2);
    expect((await run(["verify-pack", "x", "--title", "t"])).err).toContain("unknown option --title");
  });
  it("reads a compressed zip, and refuses a damaged or oversized one", async () => {
    const data = te.encode("hello ".repeat(100)), packed = new Uint8Array(deflateRawSync(data));
    // A deflated entry is a stored one with the method, sizes and checksum of the original.
    const z = zipStore([{ name: "a.txt", data: packed }], new Date(AT)), dv = new DataView(z.buffer), cd = 30 + 5 + packed.length;
    dv.setUint16(cd + 10, 8, true); dv.setUint32(cd + 16, crc32(data), true); dv.setUint32(cd + 24, data.length, true);
    expect(td.decode((await unzip(z))[0].data)).toBe(td.decode(data));
    await expect(unzip(z, 100)).rejects.toThrow(/too large/);
    dv.setUint32(cd + 24, 10, true);
    await expect(unzip(z)).rejects.toThrow(/larger than it says/);
    await expect(unzip(te.encode("not a zip at all, sorry....."))).rejects.toThrow(/not a zip/);
    expect(packContents([]).length).toBe(0);
  });
});

/** A dishonest sender writes the manifest by hand, so the builder's own name check does not run. */
function handseal(files: PackFile[], edit: (f: PackFile[]) => PackFile[]): PackFile[] {
  const f = edit(files.filter((x) => x.name !== "manifest.json"));
  const m = JSON.parse(td.decode(files.find((x) => x.name === "manifest.json")!.data));
  const e = f.map((x) => ({ x, h: createHash("sha256").update(x.data).digest("hex") }));
  m.files = e.map(({ x, h }) => ({ name: x.name, sha256: h, size: x.data.length })).sort((a: any, b: any) => (a.name < b.name ? -1 : 1));
  return [...f, { name: "manifest.json", data: te.encode(JSON.stringify(m)) }];
}

describe("unsafe names under files/", () => {
  it.each(["files/../COVER.html", "files/../../../.bashrc", "files/receipt\u202Efdp.exe", "files/a\nb", "files//etc/x"])("%j is refused by name", async (name) => {
    const f = handseal(S.pack.files, (fs) => fs.map((x) => (x.name === "files/contract_v2.pdf" ? { ...x, name } : x)));
    const v = await verifyProofPackage(f, { trust: S.published });
    expect(v.reason).toBe("pack_manifest_invalid");
  });
});
