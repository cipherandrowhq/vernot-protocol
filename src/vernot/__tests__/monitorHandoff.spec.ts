// Client-to-monitor checkpoint hand-off and the fail-closed witness policy (spec 10.5.1, 15.14).
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { MemoryNodeStore, MerkleTree, leafHash } from "../receipts/merkle";
import { signCheckpoint } from "../receipts/checkpoint";
import { SIG_COSIG_ED25519, b64, ed25519CosigMessage, noteKeyId, splitNote, withCosignatures, type Witness } from "../receipts/witness";
import { CheckpointMonitor, MemoryMonitorStore, handleMonitorRequest } from "../receipts/monitor";
import { checkWitnessPolicy, handOffCheckpoint } from "../receipts/witnessPolicy";

const te = new TextEncoder();
const ORIGIN = "vernot.test/receipts/v1";
const logKeys = ml_dsa44.keygen(new Uint8Array(32).fill(7));
const otherKeys = ml_dsa44.keygen(new Uint8Array(32).fill(8));
const tree = (n: number, tag = "leaf") => { const t = new MerkleTree(new MemoryNodeStore()); for (let i = 0; i < n; i++) t.appendLeafHash(leafHash(te.encode(`${tag} ${i}`))); return t; };
const note = (t: MerkleTree, keys = logKeys, time = "2026-12-13T12:00:00.000Z") =>
  signCheckpoint({ origin: ORIGIN, size: t.size(), root: t.root(), time }, keys.secretKey, keys.publicKey);
const monitor = (opts = {}) => new CheckpointMonitor([{ origin: ORIGIN, logPublicKey: logKeys.publicKey }], new MemoryMonitorStore(), opts);

const wSeed = new Uint8Array(32).fill(21);
const witness: Witness = { name: "witness.test/w1", type: SIG_COSIG_ED25519, publicKey: ed25519.getPublicKey(wSeed), url: "https://witness.test" };
function cosigned(n: string, time = 1_796_700_000): string {
  const body = splitNote(n)!.body;
  const t = new Uint8Array(8); new DataView(t.buffer).setBigUint64(0, BigInt(time));
  const blob = new Uint8Array(76);
  blob.set(noteKeyId(witness.name, SIG_COSIG_ED25519, witness.publicKey)); blob.set(t, 4);
  blob.set(ed25519.sign(ed25519CosigMessage(`${body.split("\n").slice(0, 3).join("\n")}\n`, time), wSeed), 12);
  return withCosignatures(n, [`— ${witness.name} ${b64(blob)}`]);
}

describe("checkpoint monitor", () => {
  it("flags two log-signed checkpoints of the same size with different roots, and keeps both", async () => {
    const m = monitor();
    const honest = note(tree(8)), fork = note(tree(8, "fork"));
    expect((await m.submit(honest, "client-a")).status).toBe("new");
    expect((await m.submit(honest)).status).toBe("known");
    const r = await m.submit(fork, "client-b");
    expect(r.status).toBe("equivocation");
    expect(m.evidence()).toHaveLength(1);
    expect(m.evidence()[0]).toMatchObject({ kind: "same_size_different_root", first: honest, second: fork });
  });

  it("rejects notes the log did not sign, unknown logs and oversize input; none are stored", async () => {
    const m = monitor();
    expect(await m.submit(note(tree(4), otherKeys))).toEqual({ status: "rejected", reason: "bad_signature" });
    expect(await m.submit("other/log\n1\nAAAA\n\n")).toEqual({ status: "rejected", reason: "unknown_log" });
    expect(await m.submit("x".repeat(70_000))).toEqual({ status: "rejected", reason: "too_large" });
    expect((await m.submit(note(tree(4)))).status).toBe("new");
  });

  it("compares different sizes only when the log's proofs are available", async () => {
    const small = tree(5), big = tree(9);
    const proofSource = async (_o: string, from: number, to: number) => (from === 5 && to === 9 ? big.consistencyProof(5, 9).map(b64) : null);
    const m = monitor({ proofSource });
    await m.submit(note(small));
    expect((await m.submit(note(big))).status).toBe("new");
    // A fork at size 9 built on different leaves cannot satisfy the proof from the honest size 5.
    const m2 = monitor({ proofSource });
    await m2.submit(note(small));
    expect((await m2.submit(note(tree(9, "fork")))).status).toBe("equivocation");
    expect(m2.evidence()[0].kind).toBe("consistency_failed");
    // No proof source: reported as unchecked, not as a clean pass.
    const m3 = monitor();
    await m3.submit(note(small));
    expect((await m3.submit(note(big))).status).toBe("unchecked");
  });

  it("keeps its state across a restart", async () => {
    const store = new MemoryMonitorStore();
    const mk = (s: MemoryMonitorStore) => new CheckpointMonitor([{ origin: ORIGIN, logPublicKey: logKeys.publicKey }], s);
    await mk(store).submit(note(tree(8)));
    expect((await mk(new MemoryMonitorStore(store.export()!)).submit(note(tree(8, "fork")))).status).toBe("equivocation");
  });

  it("the HTTP handler takes a note over POST only and replies in JSON", async () => {
    const m = monitor();
    const post = (body: string) => handleMonitorRequest(new Request("https://m.test/v1/monitor/checkpoint", { method: "POST", body }), m);
    expect(await (await post(note(tree(8)))).json()).toEqual({ status: "new" });
    const fork = await post(note(tree(8, "fork")));
    expect(await fork.json()).toEqual({ status: "equivocation", kind: "same_size_different_root" });
    expect((await post(note(tree(3), otherKeys))).status).toBe(422);
    expect((await handleMonitorRequest(new Request("https://m.test/x"), m)).status).toBe(405);
  });
});

describe("required witness policy and hand-off", () => {
  const opts = { logPublicKey: logKeys.publicKey, origin: ORIGIN, witnesses: [witness], quorum: 1, nowSeconds: 1_796_700_100 };

  it("accepts a log-signed checkpoint with the required cosignature", () => {
    const r = checkWitnessPolicy(cosigned(note(tree(6))), opts);
    expect(r.ok && r.cosigners).toEqual([witness.name]);
  });

  it("fails closed when the witness line is missing, and returns the note to keep", () => {
    const n = note(tree(6));
    const r = checkWitnessPolicy(n, opts);
    expect(r).toMatchObject({ ok: false, reason: "witness_missing", note: n, seenAt: 1_796_700_100 });
  });

  it("fails on a cosignature from the future, a wrong log key and a misconfigured quorum", () => {
    expect(checkWitnessPolicy(cosigned(note(tree(6)), 1_796_800_000), opts)).toMatchObject({ ok: false, reason: "witness_missing" });
    expect(checkWitnessPolicy(cosigned(note(tree(6), otherKeys)), opts)).toMatchObject({ ok: false, reason: "log_signature" });
    expect(() => checkWitnessPolicy(note(tree(6)), { ...opts, quorum: 2 })).toThrow(RangeError);
  });

  it("hands a refused checkpoint to the monitor, which flags the fork against the one it already holds", async () => {
    const m = monitor();
    await m.submit(note(tree(6)));
    const fork = note(tree(6, "fork"));
    expect(checkWitnessPolicy(fork, opts)).toMatchObject({ ok: false });
    const viaFetch = (async (u: unknown, init?: RequestInit) => handleMonitorRequest(new Request(String(u), init), m)) as typeof fetch;
    expect(await handOffCheckpoint(fork, "https://m.test/v1/monitor/checkpoint", "client-b", viaFetch)).toEqual({ ok: true, status: "equivocation" });
    expect(await handOffCheckpoint(fork, "https://m.test/x", undefined, (async () => { throw new Error("down"); }) as typeof fetch)).toEqual({ ok: false, reason: "unreachable" });
  });

  it("sends an API key only to an https monitor", async () => {
    const seen: Array<string | null> = [];
    const spy = (async (_u: unknown, init?: RequestInit) => { seen.push(new Headers(init?.headers).get("x-api-key")); return new Response(JSON.stringify({ status: "new" })); }) as typeof fetch;
    const n = note(tree(4));
    await handOffCheckpoint(n, "https://m.test/watch", "gw", spy, "vn_live_k");
    await handOffCheckpoint(n, "http://localhost:8787/watch", "gw", spy, "vn_live_k");
    await handOffCheckpoint(n, "https://m.test/watch", "gw", spy);
    expect(seen).toEqual(["vn_live_k", null, null]);
  });
});
