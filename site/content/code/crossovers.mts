// Run from the root of the VERNOT reference repo with @opentelemetry/api installed: npx tsx crossovers.mts
import { trace } from "@opentelemetry/api";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";

const [planner, worker, memory] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair()));
const rec = (k: typeof planner, agent_id: string): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey,
  algorithm: "ML-DSA-44", agent_id, owner: "acme", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
const keys = new StaticKeyResolver([rec(planner, "planner"), rec(worker, "worker"), rec(memory, "memory-store")]);
const sign = (id: string, content: string, from: typeof planner, to: typeof planner) => encodeVernotNQ2({ id, type: "task_result",
  content, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" } as any, from.secretKey, from.publicKey, to.keyId);

// A. OpenTelemetry: verify the message, then record the result on the span that handles it.
const tracer = trace.getTracer("worker");
const guard = new ReplayGuard();
async function handle(wire: Uint8Array) {
  return tracer.startActiveSpan("invoke_agent worker", async (span) => {
    const r = await verifyVernot(wire, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [worker.keyId] });
    span.setAttributes({ "vernot.verified": r.verified, "vernot.key_id": r.keyId ?? "", "vernot.message_id": r.msg.id,
      "vernot.reject_reason": r.rejectReason ?? "" }); // custom attributes, not OTel conventions
    span.end();
    return r;
  });
}
const task = await sign("req_5e6f7a8b9c0d", "Summarise open invoices for cus_4421", planner, worker);
console.log("A", (await handle(task)).verified, (await handle(task)).rejectReason);

// B. Memory: store the signed wire, verify on recall, drop what fails.
const store = new Map<string, Uint8Array>();
store.set("pref:payment_terms", await sign("mem_1a2b3c4d5e6f", "Customer cus_4421 pays NET-30", worker, memory));
const poisoned = Buffer.from(store.get("pref:payment_terms")!); poisoned[poisoned.indexOf(Buffer.from("NET-30")) + 4] = 0x39;
store.set("pref:payment_terms_copy", poisoned); // someone edits a memory row directly
async function recall(key: string) {
  const r = await verifyVernot(store.get(key)!, { resolver: keys, mode: "archive", recipientKeyIds: [memory.keyId] });
  return r.verified ? `${r.agentId}: ${r.msg.content}` : `dropped (${r.rejectReason})`;
}
console.log("B", await recall("pref:payment_terms"), "|", await recall("pref:payment_terms_copy"));
