// Run from the root of the VERNOT reference repo with ajv@8 and @opentelemetry/api installed: npx tsx crossovers2.mts
import { createHash } from "node:crypto";
import Ajv from "ajv";
import { trace } from "@opentelemetry/api";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";

type Agent = Awaited<ReturnType<typeof generateMLDSA44KeyPair>> & { id: string };
const agent = async (id: string): Promise<Agent> => ({ ...(await generateMLDSA44KeyPair()), id });
const [planner, refunds, payments, builder, outsider] = await Promise.all(
  ["spiffe://acme.example/ns/prod/sa/planner", "spiffe://acme.example/ns/prod/sa/refunds",
   "spiffe://acme.example/ns/prod/sa/payments", "builder", "outsider"].map(agent));
const record = (a: Agent, owner = "acme"): KeyRecord => ({ key_id: a.keyId, public_key: a.publicKey, algorithm: "ML-DSA-44",
  agent_id: a.id, owner, registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
// The outsider's key list entry says "acme": a label in a key list proves nothing about who owns the key.
const keys = new StaticKeyResolver([planner, refunds, payments, builder].map((a) => record(a)).concat(record(outsider, "acme")));
let n = 0;
const sign = (from: Agent, to: Agent, type: string, content: string, metadata: object = {}) => encodeVernotNQ2({
  id: `msg_${(++n).toString(16).padStart(12, "0")}`, type, content, confidence: null, metadata,
  timestamp: new Date().toISOString(), signature: "" } as any, from.secretKey, from.publicKey, to.keyId);
const verify = (wire: Uint8Array, me: Agent, guard = new ReplayGuard()) =>
  verifyVernot(wire, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [me.keyId] });
const edit = (wire: Uint8Array, from: string, to: string) => {
  const b = Buffer.from(wire); Buffer.from(to).copy(b, b.indexOf(Buffer.from(from))); return b; };

// 3. Agent frameworks: the handoff is a signed message, not shared state any node can rewrite.
const state = { customer: "cus_4421", amount: 42.0, reason: "damaged pallet" };
const handoff = await sign(planner, refunds, "handoff", JSON.stringify(state));
const injected = edit(handoff, '"amount":42', '"amount":92');           // a tool output rewrote the state
const forged = await sign(outsider, refunds, "handoff", JSON.stringify({ ...state, amount: 4200 }));
const h = await verify(handoff, refunds);
console.log("3", h.verified, h.agentId?.split("/").pop(), (await verify(injected, refunds)).rejectReason,
  (await verify(forged, refunds)).verified, (await verify(forged, refunds)).agentId);

// 4. in-toto: a builder attests which code each agent key was deployed with.
const codeDigest = createHash("sha256").update("refunds-agent v1.4.2 bundle").digest("hex");
const statement = { _type: "https://in-toto.io/Statement/v1", subject: [{ name: "refunds-agent.tgz", digest: { sha256: codeDigest } }],
  predicateType: "https://slsa.dev/provenance/v1", predicate: { vernot_key_ids: [refunds.keyId] } };
const attestation = await sign(builder, refunds, "agent_output", JSON.stringify(statement));
const attested = new Set<string>();
const a = await verify(attestation, refunds);
if (a.verified && a.agentId === "builder") JSON.parse(a.msg.content).predicate.vernot_key_ids.forEach((k: string) => attested.add(k));
const fromBuild = await sign(refunds, payments, "task_request", "Refund $42.00 to cus_4421");
const offBuild = await sign(outsider, payments, "task_request", "Refund $42.00 to cus_4421");
for (const w of [fromBuild, offBuild]) { const r = await verify(w, payments); console.log("4", r.verified, attested.has(r.keyId!)); }

// 5. DIDs: the organisation's DID document lists the keys that may speak for it.
const didDoc = { id: "did:web:acme.example", assertionMethod: [planner, refunds, payments].map((x) => `did:web:acme.example#${x.keyId}`) };
const speaksForAcme = (keyId: string) => didDoc.assertionMethod.includes(`${didDoc.id}#${keyId}`);
for (const w of [fromBuild, offBuild]) { const r = await verify(w, payments); console.log("5", r.verified, r.owner, speaksForAcme(r.keyId!)); }

// 6. SPIFFE: mTLS proves which workload is calling; the signature proves which agent wrote the message.
const accept = async (peerSpiffeId: string, wire: Uint8Array) => {
  const r = await verify(wire, payments);
  return r.verified && r.agentId === peerSpiffeId ? "accept" : r.verified ? "refuse: signer is not the caller" : `refuse: ${r.rejectReason}`;
};
console.log("6", await accept(refunds.id, fromBuild));                                   // honest call
console.log("6", await accept("spiffe://acme.example/ns/dev/sa/test", fromBuild));       // stolen key or relay, wrong workload
console.log("6", await accept(planner.id, edit(fromBuild, "$42.00", "$92.00")));        // a valid workload sends altered text

// 7. JSON Schema: the schema checks shape, the signature checks the sender. Verify first, then validate.
const ajv = new Ajv();
const valid = ajv.compile({ type: "object", required: ["customer", "amount"], additionalProperties: false,
  properties: { customer: { type: "string", pattern: "^cus_" }, amount: { type: "number", exclusiveMinimum: 0, maximum: 500 } } });
const forgedSmall = await sign(outsider, refunds, "handoff", JSON.stringify({ customer: "cus_4421", amount: 420 }));
const buggy = await sign(planner, refunds, "handoff", JSON.stringify({ customer: "cus_4421", amount: -42 }));
for (const w of [forgedSmall, buggy, handoff]) {
  const r = await verify(w, refunds); const body = JSON.parse(r.msg.content || "{}"); delete body.reason;
  console.log("7", "schema", valid(body), "signer", r.verified && speaksForAcme(r.keyId!));
}

// Chain: SPIFFE caller check, VERNOT verify, DID check, schema, OTel span. Timed over 200 messages.
const tracer = trace.getTracer("refunds");
const guard = new ReplayGuard();
const wires = await Promise.all(Array.from({ length: 200 }, (_, i) =>
  sign(planner, refunds, "handoff", JSON.stringify({ customer: "cus_4421", amount: 10 + i }))));
const times: number[] = [];
for (const w of wires) {
  const t0 = performance.now();
  await tracer.startActiveSpan("invoke_agent refunds", async (span) => {
    const r = await verifyVernot(w, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [refunds.keyId] });
    const ok = r.verified && r.agentId === planner.id && speaksForAcme(r.keyId!) && valid(JSON.parse(r.msg.content));
    span.setAttributes({ "vernot.verified": r.verified, "vernot.key_id": r.keyId ?? "", "app.accepted": ok });
    span.end();
  });
  times.push(performance.now() - t0);
}
times.sort((x, y) => x - y);
console.log("chain ms median", times[100].toFixed(2), "p95", times[190].toFixed(2), "wire bytes", wires[0].length);
