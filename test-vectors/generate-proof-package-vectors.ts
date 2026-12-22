// Proof packages (vernot-proof-package/1) with the verdict every checker must give. Two throwaway
// time-stamping authorities are made with openssl, so the packages have outside timestamps offline.
//   npx tsx test-vectors/generate-proof-package-vectors.ts
// Keys and signatures are new on every run; the verdicts are not.
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../src/vernot/encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../src/vernot/verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../src/vernot/receipts/log";
import { ANCHOR_TYPE, makeAnchor } from "../src/vernot/receipts/anchor";
import { blindStampRequest } from "../src/vernot/receipts/blind";
import { signRecord } from "../src/vernot/registryAuthority";
import { stampRecord } from "../src/vernot/record";
import { fromEnvelope } from "../src/vernot/mcpEnvelope";
import { buildPackManifest, type PackFile } from "../src/vernot/pack/manifest";
import { buildProofPackage, verifyProofPackage, PROOF_PACKAGE_FORMAT, type ProofPackage } from "../src/vernot/pack/proofPackage";
import type { VernotJ } from "../src/vernot/core";
import type { TrustFileJson } from "../src/vernot/receipts/offlineVerify";

const te = new TextEncoder();
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
type Data = { text: string } | { b64: string };
export interface Case {
  id: string; package: string; trust?: string; set?: Record<string, Data>; remove?: string[]; rename?: Record<string, string>;
  /** Write a fresh manifest over the edited files, as a dishonest sender would. */
  reseal?: boolean;
  manifest_sha256?: string; ignore_cover?: boolean;
}

/** Applies a case's edits to its package. */
export function edited(files: PackFile[], c: Case, generatedAt: string): PackFile[] {
  const bytes = (d: Data) => ("text" in d ? te.encode(d.text) : new Uint8Array(Buffer.from(d.b64, "base64")));
  let out = files.filter((f) => !c.remove?.includes(f.name)).map((f) => ({ name: c.rename?.[f.name] ?? f.name, data: c.set?.[f.name] ? bytes(c.set[f.name]) : f.data }));
  for (const [name, d] of Object.entries(c.set ?? {})) if (!files.some((f) => f.name === name)) out.push({ name, data: bytes(d) });
  if (c.reseal) {
    out = out.filter((f) => f.name !== "manifest.json");
    out.push({ name: "manifest.json", data: te.encode(JSON.stringify(buildPackManifest(out, { generatedAt, profile: PROOF_PACKAGE_FORMAT }).manifest)) });
  }
  return out;
}
export const verdict = (v: Awaited<ReturnType<typeof verifyProofPackage>>) => ({
  ok: v.ok, ...(v.reason ? { reason: v.reason } : {}), ...(v.name ? { name: v.name } : {}), failures: v.failures, keys_from: v.keys_from,
  pages_checked: v.pages_checked, receipts: v.receipts, files_matched: v.files_matched,
});

/** trust.json with the signer written as a plain key plus something that only looks like the registry's record. */
export function unsigned(files: PackFile[]): Array<[string, string]> {
  const t = JSON.parse(Buffer.from(files.find((f) => f.name === "trust.json")!.data).toString("utf8"));
  const r = t.signers[0].record, plain = { key_id: r.key_id, public_key: r.public_key_b64, algorithm: r.algorithm, registered_at: r.registered_at };
  return ([["set to null", { record: null }], ["with no signature", { record: r }], ["with a null signature", { record: r, signature: null }], ["that is empty", { record: {}, signature: "x" }]] as Array<[string, object]>)
    .map(([what, x]) => [what, JSON.stringify({ ...t, signers: [{ ...plain, ...x }] })]);
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "tsa-"));
  const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  writeFileSync(join(dir, "tsa.cnf"), "[tsa]\nserial=serial\ndefault_policy=1.2.3.4\ndigests=sha256\nsigner_digest=sha256\n");
  writeFileSync(join(dir, "serial"), "01\n");
  const tsas = ["one", "two"].map((n) => {
    ssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${n}.key`, "-out", `${n}.pem`, "-days", "3650", "-subj", `/CN=VERNOT test vector TSA ${n}`,
      "-addext", "extendedKeyUsage=critical,timeStamping", "-addext", "keyUsage=critical,digitalSignature");
    const spki = new X509Certificate(readFileSync(join(dir, `${n}.pem`))).publicKey.export({ type: "spki", format: "der" });
    return { name: n, url: `http://${n}.tsa.example`, pin: createHash("sha256").update(spki).digest("hex") };
  });
  const net = async (url: string, init: RequestInit) => {
    const n = new URL(url).host.split(".")[0];
    if (!tsas.some((t) => t.name === n)) return new Response("no", { status: 404 });
    writeFileSync(join(dir, "q"), init.body as Uint8Array);
    ssl("ts", "-reply", "-config", "tsa.cnf", "-section", "tsa", "-queryfile", "q", "-signer", `${n}.pem`, "-inkey", `${n}.key`, "-chain", `${n}.pem`, "-out", "r");
    return new Response(readFileSync(join(dir, "r")));
  };

  const [sender, recipient, attester, logKey, logKey2, registry, otherRegistry] = await Promise.all(Array.from({ length: 7 }, () => generateMLDSA44KeyPair()));
  const rec = (k: Kp): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });
  const signed = (reg: Kp, agent: string) => signRecord({ key_id: sender.keyId, public_key_b64: b64(sender.publicKey), algorithm: "ML-DSA-44", agent_id: agent, owner: "o",
    registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null } as unknown as Parameters<typeof signRecord>[0], reg.secretKey);
  const makeLog = (key: Kp, origin: string) => new ReceiptLog({ store: new MemoryLogStore(), origin, checkpointReuseMs: 0, logKey: key,
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]) }) });
  const sign = (id: string, content: string, metadata: Record<string, unknown> = {}) => encodeVernotNQ2(
    { id, type: "agent_message", content, confidence: null, metadata, timestamp: new Date().toISOString(), signature: "" } as VernotJ, sender.secretKey, sender.publicKey, recipient.keyId);

  // Text chosen to reach every rule of the pages: escaping, hidden characters, line wrapping, long words,
  // characters the PDF cannot draw, shortening in the middle of emoji, and JSON as JavaScript writes it.
  const plain = await sign("msg_plain", "We agree to pay 4,200 on delivery.\nNet 30 days.", { zeta: 1, alpha: { "10": "ten" }, rate: 0.1, big: 1e21, tiny: 1e-7, whole: 5, ok: true, none: null, nested: { b: "\u0007 \"q\"", a: {} } });
  const hostile = await sign("msg_hostile", "Refund approved. <script>alert('1')</script> & \u202Eevil\u200b\ttab\r\nnew line \u2028 “quoted” – caf\u00e9 (paren\\slash)");
  const long = await sign("msg_long", `${"x".repeat(150)} ${"emoji \u{1F40E} 漢字 ".repeat(130)}end`);
  const held = await sign("msg_held", "Private terms nobody else should read.");
  const contract = te.encode("%PDF signed contract"), ties = new Uint8Array(1280), large = new Uint8Array(1_363_149);
  const bundle = (await stampRecord({ v: { identity: { ...sender, agentId: "a" } as never, peers: [] }, scope: "everything", subject: "Order 7",
    items: [{ name: "contract v2.pdf", kind: "file", bytes: contract }, { name: "=ties, \"1.25\" KB.bin", kind: "file", bytes: ties }, { name: "large.bin", kind: "file", bytes: large }] })).bundle!;
  const record = fromEnvelope(bundle.envelope);

  const log = makeLog(logKey, "vectors/one"), log2 = makeLog(logKey2, "vectors/two");
  const receipts = [await log.attest(plain)];
  for (const w of [hostile, long, held, record]) receipts.push(await log.attest(blindStampRequest(w, sender.publicKey)));
  await new Promise((r) => setTimeout(r, 1_100)); // a time stamp has whole seconds, and must not come before the stamp
  const anchor = await makeAnchor({ type: ANCHOR_TYPE, checkpoints: [receipts[4].checkpoint] }, { tsas, backupTsas: [], pins: tsas.map((t) => t.pin), calendars: [], fetch: net });
  rmSync(dir, { recursive: true });

  const published = { attester: { public_key: b64(attester.publicKey) }, receipt_logs: [{ public_key: b64(logKey.publicKey), origin: "vectors/one" }, { public_key: b64(logKey2.publicKey), origin: "vectors/two" }],
    registry: { public_key: b64(registry.publicKey) }, tsa_pins: tsas.map((t) => t.pin) };
  const inPack = { ...published, signers: [signed(registry, "billing-agent")] };
  const trust: Record<string, TrustFileJson> = {
    published, other_keys: { ...published, attester: { public_key: b64(recipient.publicKey) } }, other_tsa: { ...published, tsa_pins: ["0".repeat(64)] },
    revoked_signer: { ...published, signers: [{ public_key: b64(sender.publicKey), revoked_at: "2026-02-01T00:00:00.000Z" }] },
    signer_only: { ...published, signers: [{ public_key: b64(sender.publicKey) }] }, broken: { receipt_logs: published.receipt_logs } as unknown as TrustFileJson,
  };
  const AT = new Date().toISOString();
  const common = { generatedAt: AT, trust: inPack, anchors: { anchors: [anchor], proofs: [] } };
  const packages: Record<string, ProofPackage> = {
    order: await buildProofPackage({ ...common, title: "Order 7 \u{1F40E} dispute (final)", note: "Sent to Acme's lawyer.\nTwo lines, and one very long one: " + "word ".repeat(60), preparedBy: "Example & Co", receipts,
      messages: [plain, hostile, long, record].map((data, n) => ({ name: String(n), data })), files: [{ name: "contract v2.pdf", data: contract }],
      receiptLinks: { "0": "https://cipherandrow.com/r/abc?x=1&y=2#k" } }),
    two_logs: await buildProofPackage({ ...common, title: "Two logs", receipts: [receipts[0], await log2.attest(hostile)], messages: [{ name: "a", data: plain }, { name: "b", data: hostile }] }),
    made_up_name: await buildProofPackage({ ...common, title: "Made-up name", receipts: [receipts[0]], messages: [{ name: "a", data: plain }],
      trust: { ...published, registry: { public_key: b64(otherRegistry.publicKey) }, signers: [signed(otherRegistry, "Some Bank")] } }),
  };
  const file = (p: string, n: string) => packages[p].files.find((f) => f.name === n)!.data;
  const text = (n: string) => new TextDecoder().decode(file("order", n));
  const o = (id: string, c: Partial<Case>): Case => ({ id, package: "order", trust: "published", ...c });
  const about = JSON.parse(text("about.json")) as Record<string, unknown>;
  const aboutWith = (x: Record<string, unknown>) => ({ "about.json": { text: JSON.stringify({ ...about, ...x }) } });
  const cases: Case[] = [
    o("intact, your keys", {}), { id: "intact, the package's keys", package: "order" }, o("two logs", { package: "two_logs" }),
    o("right manifest hash", { manifest_sha256: packages.order.manifest_sha256 }), o("wrong manifest hash", { manifest_sha256: "0".repeat(64) }),
    o("a changed byte, old manifest", { set: { "messages/0.wire": { text: "x" } } }), o("a removed file, old manifest", { remove: ["files/contract_v2.pdf"] }), o("an added file, old manifest", { set: { "x.txt": { text: "x" } } }),
    o("another real message under a receipt", { reseal: true, set: { "messages/0.wire": { b64: b64(held) } } }),
    o("a message with no receipt", { reseal: true, remove: ["receipts/3.receipt.json"], set: { "messages/9.wire": { b64: b64(held) } } }),
    o("a changed attached file", { reseal: true, set: { "files/contract_v2.pdf": { text: "%PDF other contract" } } }),
    o("a rewritten cover", { reseal: true, set: { "COVER.html": { text: text("COVER.html").replace("4,200", "42,000") } } }), o("a rewritten PDF", { reseal: true, set: { "cover.pdf": { text: "%PDF-1.4 fake" } } }),
    o("a rewritten table", { reseal: true, set: { "index.csv": { text: "receipt\n" } } }), o("rewritten readable text", { reseal: true, set: { "readable/0.txt": { text: "We agree to pay nothing." } } }),
    o("an extra page", { reseal: true, set: { "SUMMARY.html": { text: "they admit it" } } }), o("no cover", { reseal: true, remove: ["COVER.html"] }), o("a message taken out", { reseal: true, remove: ["messages/0.wire"] }),
    o("a renamed receipt", { reseal: true, rename: { "receipts/3.receipt.json": "receipts/7.receipt.json" } }), o("an odd receipt name", { reseal: true, rename: { "receipts/3.receipt.json": "receipts/x.json" } }),
    o("no receipts", { reseal: true, remove: receipts.map((_, n) => `receipts/${n}.receipt.json`) }),
    o("an unknown cover version", { reseal: true, set: aboutWith({ cover_version: 99 }) }), o("an unknown cover version, cover ignored", { reseal: true, ignore_cover: true, set: aboutWith({ cover_version: 99 }) }),
    o("a changed title", { reseal: true, set: aboutWith({ title: "They admit it" }) }), o("a script link", { reseal: true, set: aboutWith({ checker_url: "javascript:alert(1)" }) }),
    o("a link not in normal form", { reseal: true, set: aboutWith({ receipt_links: { "0": "https://CIPHERANDROW.com/r/../abc" } }) }), o("a date not in RFC 3339", { reseal: true, set: aboutWith({ generated_at: "Dec 21 2026" }) }),
    ...["about.json", "trust.json", "anchors.json", "receipts/0.receipt.json"].flatMap((n) => ["null", "[]", "{", "{}"].map((junk) => o(`${n} is ${junk}`, { reseal: true, set: { [n]: { text: junk } } }))),
    o("other keys", { trust: "other_keys" }), o("a key you know is revoked", { trust: "revoked_signer" }), o("timestamps your pins do not cover", { trust: "other_tsa" }), o("a trust file with no attester", { trust: "broken" }),
    { id: "a name only the sender's registry signed, sender's keys", package: "made_up_name" }, o("a name only the sender's registry signed, your keys", { package: "made_up_name", trust: "signer_only" }),
    ...unsigned(packages.order.files).map(([what, t]) => o(`a signer record ${what}, your keys`, { reseal: true, set: { "trust.json": { text: t } } })),
  ];
  const out = [];
  for (const c of cases) {
    const v = await verifyProofPackage(edited(packages[c.package].files, c, AT), { ...(c.trust ? { trust: trust[c.trust] } : {}), expectedManifestSha256: c.manifest_sha256, ignoreCover: c.ignore_cover });
    out.push({ ...c, expect: verdict(v) });
  }
  const pack = (p: ProofPackage) => Object.fromEntries(p.files.map((f): [string, Data] => {
    const t = Buffer.from(f.data).toString("utf8");
    return [f.name, Buffer.from(t, "utf8").equals(Buffer.from(f.data)) ? { text: t } : { b64: b64(f.data) }];
  }));
  writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "vernot-proof-package.json"), JSON.stringify({
    format: PROOF_PACKAGE_FORMAT, generated_at: AT,
    note: "Each case takes a package, applies its edits (remove, rename, set, then a fresh manifest when reseal is true) and gives the verdict. `trust` names the keys the checker holds; without it the package's own keys are used. All keys and time-stamping authorities were made for this file.",
    trust, packages: Object.fromEntries(Object.entries(packages).map(([k, p]) => [k, pack(p)])), cases: out,
  }, null, 1) + "\n");
  for (const c of out) console.log(c.expect.ok ? "ok  " : "FAIL", c.id, c.expect.reason ?? "", c.expect.receipts.anchored);
}
if (process.argv[1]?.endsWith("generate-proof-package-vectors.ts")) void main();
