// PRO-04: anchors in the Sigstore Rekor public log. Answers recorded from rekor.sigstage.dev on 4 Dec 2026
// for a test-only anchor key (test-vectors/anchor/rekor.json); TSA tokens from test-vectors/anchor/vectors.json.
import { describe, expect, it } from "vitest";
import RV from "../../../test-vectors/anchor/rekor.json";
import V from "../../../test-vectors/anchor/vectors.json";
import { importAnchorKey, verifyRekorEntry, REKOR_KEYS, REKOR_STAGING, REKOR_PUBLIC, type RekorEntry } from "../receipts/rekor";
import { ANCHOR_TYPE, anchorDigest, auditRekorWindow, verifyAnchor, type AnchorRecord, type AnchorStatement } from "../receipts/anchor";
import { jcs } from "../jcs";
import { TransparencyLog, MemoryLogStore } from "../transparencyLog";

const rv = RV as unknown as { pkcs8: string; entries: RekorEntry[]; index: RekorEntry[]; forks: Array<{ statement: AnchorStatement; entry: RekorEntry }> };
const tv = V as unknown as Record<string, string>;
const STAGING = REKOR_KEYS[REKOR_STAGING];
const ST: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
const ST2: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector 2"] };
const art = (st: AnchorStatement) => new TextEncoder().encode(jcs(st));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function record(st: AnchorStatement, rekor: RekorEntry | null): Promise<AnchorRecord> {
  return {
    statement: st, digest: hex(await anchorDigest(st)), ots: null, rekor, created_at: "2026-12-04T09:16:06.000Z",
    tsa: ["freetsa", "digicert"].map((n) => ({ name: n, url: "", nonce: tv.nonce, token: tv[`${n}.tsr`] })),
  };
}

describe("Rekor entry checks", () => {
  it("accepts the recorded entry under the staging key and the anchor key", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    expect(await verifyRekorEntry(rv.entries[0], key.spki, { rekorKey: STAGING, artifact: art(ST) })).toMatchObject({ ok: true, digest: tv.digest });
  });

  it("refuses the wrong Rekor key, a changed body, another anchor key and another artifact", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    const e = rv.entries[0];
    expect(await verifyRekorEntry(e, key.spki, { rekorKey: REKOR_KEYS[REKOR_PUBLIC], artifact: art(ST) })).toMatchObject({ ok: false, reason: "bad_set" });
    const body = JSON.parse(atob(e.body));
    body.spec.data.hash.value = "00".repeat(32);
    expect(await verifyRekorEntry({ ...e, body: btoa(JSON.stringify(body)) }, key.spki, { rekorKey: STAGING })).toMatchObject({ ok: false, reason: "bad_set" });
    expect(await verifyRekorEntry({ ...e, integratedTime: e.integratedTime - 3600 }, key.spki, { rekorKey: STAGING })).toMatchObject({ ok: false, reason: "bad_set" });
    const other = await importAnchorKey(btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8",
      ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair).privateKey) as ArrayBuffer))));
    expect(await verifyRekorEntry(e, other.spki, { rekorKey: STAGING })).toMatchObject({ ok: false, reason: "other_key" });
    expect(await verifyRekorEntry(e, key.spki, { rekorKey: STAGING, artifact: art(ST2) })).toMatchObject({ ok: false, reason: "wrong_digest" });
    expect(await verifyRekorEntry({ ...e, body: "%%%" }, key.spki, { rekorKey: STAGING })).toMatchObject({ ok: false });
  });

  it("verifyAnchor with a pinned anchor key needs the Rekor entry", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    const trust = { anchorSpki: key.spki, rekorKey: STAGING };
    expect(await verifyAnchor(await record(ST, rv.entries[0]), undefined, 2, trust)).toMatchObject({ ok: true });
    expect(await verifyAnchor(await record(ST, null), undefined, 2, trust)).toMatchObject({ ok: false, reason: "not_in_rekor" });
    expect(await verifyAnchor(await record(ST, rv.entries[1]), undefined, 2, trust)).toMatchObject({ ok: false, reason: "rekor_wrong_digest" });
  });
});

describe("Rekor audit: split view shows up (PRO-04)", () => {
  const log = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), "vernot.example/revocations");
  const logs = [{ publicKey: log.publicKey, origin: "vernot.example/revocations" }];

  it("the index holds every entry made with the key", () => {
    expect(rv.index.length).toBe(4);
  });

  it("passes when every logged anchor is published and they agree", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    const entries = rv.index.filter((e) => e.uuid !== rv.forks[1].entry.uuid);
    const anchors = [await record(ST, rv.entries[0]), await record(ST2, rv.entries[1]), await record(rv.forks[0].statement, rv.forks[0].entry)];
    expect(await auditRekorWindow({ entries, anchors, trust: { anchorSpki: key.spki, rekorKey: STAGING }, logs })).toMatchObject({ ok: true, entries: 3 });
  });

  it("fails when Rekor holds an anchor the operator did not publish to this client", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    const anchors = [await record(ST, rv.entries[0]), await record(ST2, rv.entries[1]), await record(rv.forks[0].statement, rv.forks[0].entry)];
    expect(await auditRekorWindow({ entries: rv.index, anchors, trust: { anchorSpki: key.spki, rekorKey: STAGING }, logs })).toEqual({ ok: false, reason: "unpublished_anchor" });
  });

  it("fails when the published anchors hold two histories of one log", async () => {
    const key = await importAnchorKey(rv.pkcs8);
    const anchors = [
      await record(ST, rv.entries[0]), await record(ST2, rv.entries[1]),
      await record(rv.forks[0].statement, rv.forks[0].entry), await record(rv.forks[1].statement, rv.forks[1].entry),
    ];
    expect(await auditRekorWindow({ entries: rv.index, anchors, trust: { anchorSpki: key.spki, rekorKey: STAGING }, logs })).toEqual({ ok: false, reason: "fork" });
  });
});

describe("pinned production anchor key", () => {
  it("is an ECDSA P-256 SPKI and matches the key pinned in the spec", async () => {
    const { PINNED_ANCHOR_SPKI_B64 } = await import("../receipts/rekor");
    expect(PINNED_ANCHOR_SPKI_B64).toBeTruthy();
    const der = Uint8Array.from(atob(PINNED_ANCHOR_SPKI_B64!), (c) => c.charCodeAt(0));
    await expect(crypto.subtle.importKey("spki", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])).resolves.toBeTruthy();
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const spec = readFileSync(fileURLToPath(new URL("../../../docs/spec/VERNOT-SPEC.md", import.meta.url).href), "utf8").replace(/\s+/g, "");
    expect(spec).toContain(PINNED_ANCHOR_SPKI_B64!);
  });
});
