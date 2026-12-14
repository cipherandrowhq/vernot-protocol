// Gateway: requireWitness fails closed, and new checkpoints go to a monitor (spec 10.5.1, 15.14).
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { GatewayStamper, type StampConfig } from "../gateway/stamp";
import { MemoryNodeStore, MerkleTree, leafHash } from "../receipts/merkle";
import { signCheckpoint } from "../receipts/checkpoint";
import { SIG_COSIG_ED25519, b64, ed25519CosigMessage, noteKeyId, splitNote, withCosignatures, type Witness } from "../receipts/witness";
import { CheckpointMonitor, MemoryMonitorStore, handleMonitorRequest } from "../receipts/monitor";

const te = new TextEncoder();
const ORIGIN = "stamps.test/vernot/v1";
const logKeys = ml_dsa44.keygen(new Uint8Array(32).fill(7));
const signerPk = new Uint8Array(1312).fill(3);
const wSeed = new Uint8Array(32).fill(21);
const witness: Witness = { name: "witness.test/w1", type: SIG_COSIG_ED25519, publicKey: ed25519.getPublicKey(wSeed), url: "https://witness.test" };
const tree = (n: number, tag = "leaf") => { const t = new MerkleTree(new MemoryNodeStore()); for (let i = 0; i < n; i++) t.appendLeafHash(leafHash(te.encode(`${tag} ${i}`))); return t; };
const note = (t: MerkleTree) => signCheckpoint({ origin: ORIGIN, size: t.size(), root: t.root(), time: "2026-12-13T12:00:00.000Z" }, logKeys.secretKey, logKeys.publicKey);
function cosigned(n: string, time: number): string {
  const body = splitNote(n)!.body;
  const t = new Uint8Array(8); new DataView(t.buffer).setBigUint64(0, BigInt(time));
  const blob = new Uint8Array(76);
  blob.set(noteKeyId(witness.name, SIG_COSIG_ED25519, witness.publicKey)); blob.set(t, 4);
  blob.set(ed25519.sign(ed25519CosigMessage(`${body.split("\n").slice(0, 3).join("\n")}\n`, time), wSeed), 12);
  return withCosignatures(n, [`— ${witness.name} ${b64(blob)}`]);
}
const b64urlEncode = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

/** A stamp service that returns a receipt carrying whatever checkpoint `next()` gives. */
function setup(next: () => string, cfgExtra: Partial<StampConfig> = {}, monitorFetch?: typeof fetch) {
  const sent: string[] = [];
  const doFetch = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    if (url === "https://stamps.test/v1/stamp") {
      const wire = new Uint8Array(init!.body as Uint8Array);
      return Response.json({ stamped: true, receipt: { attestation: { message_sha256: await sha(wire) }, checkpoint: next() } });
    }
    sent.push(url);
    return monitorFetch ? monitorFetch(u, init) : new Response("", { status: 500 });
  }) as typeof fetch;
  const events: string[] = [];
  const cfg: StampConfig = { url: "https://stamps.test/v1/stamp", apiKey: "k", blind: false, attempts: 1, ...cfgExtra };
  const st = new GatewayStamper(cfg, doFetch, () => new Date(1_796_700_100_000).toISOString(), signerPk);
  const wire = (i: number) => b64urlEncode(te.encode(`wire number ${i}`));
  return { st, wire, events, sent };
}
const watch = (o: Record<string, unknown>, events: string[]) => ({
  logPublicKey: logKeys.publicKey, origin: ORIGIN, onEvent: (e: { kind: string }) => events.push(e.kind), ...o,
}) as NonNullable<StampConfig["checkpoints"]>;

describe("gateway checkpoint watch", () => {
  it("requireWitness: a receipt without the cosignature is a failed stamp (witness_missing); with it, stamped", async () => {
    const plain = note(tree(6));
    let which = 0;
    const events: string[] = [];
    const { st, wire } = setup(() => (which === 0 ? plain : cosigned(plain, 1_796_700_050)), {
      checkpoints: watch({ requireWitness: { witnesses: [witness], quorum: 1 } }, events),
    });
    const a = await st.stamp(wire(1), false);
    expect(a).toMatchObject({ status: "failed", reason: "witness_missing" });
    which = 1;
    expect((await st.stamp(wire(2), false)).status).toBe("stamped");
    expect(events).toEqual(["witness_missing"]);
  });

  it("a checkpoint not signed by the configured log key is refused as bad_checkpoint", async () => {
    const other = ml_dsa44.keygen(new Uint8Array(32).fill(8));
    const forged = signCheckpoint({ origin: ORIGIN, size: 3, root: tree(3).root(), time: "2026-12-13T12:00:00.000Z" }, other.secretKey, other.publicKey);
    const events: string[] = [];
    const { st, wire } = setup(() => forged, { checkpoints: watch({ requireWitness: { witnesses: [witness], quorum: 1 } }, events) });
    expect(await st.stamp(wire(1), false)).toMatchObject({ status: "failed", reason: "bad_checkpoint" });
  });

  it("auto-submits each new checkpoint once; on a split view it alerts, or halts when asked", async () => {
    for (const policy of ["alert", "halt"] as const) {
      const m = new CheckpointMonitor([{ origin: ORIGIN, logPublicKey: logKeys.publicKey }], new MemoryMonitorStore());
      await m.submit(note(tree(6))); // another client already showed the monitor the honest size-6 view
      const fork = note(tree(6, "fork"));
      const events: string[] = [];
      const viaMonitor = (async (u: string | URL | Request, init?: RequestInit) => handleMonitorRequest(new Request(String(u), init), m)) as typeof fetch;
      const { st, wire, sent } = setup(() => fork, { checkpoints: watch({ monitorUrl: "https://monitor.test/v1/monitor/checkpoint", onConflict: policy }, events) }, viaMonitor);
      expect((await st.stamp(wire(1), false)).status).toBe("stamped");
      await st.drain();
      expect(events).toEqual(["split_view"]);
      const second = await st.stamp(wire(2), false);
      await st.drain();
      expect(sent).toHaveLength(1); // the same checkpoint is handed over once
      if (policy === "halt") expect(second).toMatchObject({ status: "failed", reason: "split_view_detected" });
      else expect(second.status).toBe("stamped");
    }
  });

  it("a monitor that is down never blocks or fails a stamp", async () => {
    const { st, wire } = setup(() => note(tree(4)), { checkpoints: watch({ monitorUrl: "https://monitor.test/x" }, []) }, (async () => { throw new Error("down"); }) as typeof fetch);
    expect((await st.stamp(wire(1), false)).status).toBe("stamped");
    await st.drain();
  });

  it("without checkpoints set nothing changes", async () => {
    const { st, wire, sent } = setup(() => "not even a note");
    expect((await st.stamp(wire(1), false)).status).toBe("stamped");
    expect(sent).toHaveLength(0);
  });
});
