// Vectors for the stream stamp wire (0x15 0x04, docs/spec 10.4.4), built from the stream records in
// vernot-batch-stream.json. Records come from that file, so this adds no new signatures.
//   npx tsx test-vectors/generate-stream-stamp-vectors.ts
import { readFileSync, writeFileSync } from "node:fs";
import { streamStampWires, streamStampSignatureFault } from "../src/vernot/batchStream";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const src = JSON.parse(readFileSync(new URL("./vernot-batch-stream.json", import.meta.url), "utf8"));
const pk = unhex(src.signer_public_key_hex);

const vectors = src.stream.vectors.map((v: { description: string; records: string[] }) => {
  const records = v.records.map(unhex);
  try {
    const wires = streamStampWires(records);
    return { description: v.description, records: v.records, wires: wires.map(hex), signature_faults: wires.map((w) => streamStampSignatureFault(w, pk)) };
  } catch (e) {
    return { description: v.description, records: v.records, error: (e as Error).message };
  }
});
const intact = vectors[0];
const tamper = (i: number, at: number) => { const w = unhex(intact.wires[i]); w[at < 0 ? w.length + at : at] ^= 1; return w; };
const tampered = [[0, -1], [1, -40], [2, 2 + 128 + 2420 + 5]].map(([i, at]) => ({ description: `stamp wire ${i + 1} with one byte flipped at ${at}`, wire: hex(tamper(i, at)), signature_fault: streamStampSignatureFault(tamper(i, at), pk) }));

writeFileSync(new URL("./vernot-stream-stamp.json", import.meta.url), JSON.stringify({
  spec: "draft-cipherandrow-vernot-00, 10.4.4",
  note: "Stream stamp wires built from the stream records of vernot-batch-stream.json (same test signer). `error` means the records cannot be turned into stamp wires. signature_fault null means the wire verifies under signer_public_key_hex.",
  signer_public_key_hex: src.signer_public_key_hex,
  vectors, tampered,
}, null, 1) + "\n");
console.log(vectors.map((v: { description: string; wires?: string[]; error?: string }) => `${v.description}: ${v.error ?? v.wires!.length + " wires"}`).join("\n"));
console.log(tampered.map((t) => t.signature_fault).join(","));
