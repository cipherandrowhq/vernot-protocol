// Bundle entry for assets/testevent.js: what the dashboard's "Send test event" needs in the browser.
// A throwaway ML-DSA-44 key is made here, signs one message and builds the blind stamp request.
// The secret key never leaves the page; the portal gets only the public key, the proof and the blind request.
import { createIdentity, vernot, newMessage, blindStampRequest, proveRegistration, NQ2_BROADCAST } from "vernot";

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

export async function prepareTestEvent(owner: string, text: string) {
  const id = await createIdentity();
  const agentId = `dashboard-test-${[...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  const pop = await proveRegistration({ public_key: id.publicKey, algorithm: id.alg, agent_id: agentId, owner, secretKey: id.secretKey });
  const env = await vernot({ identity: id, peers: [] }).sign(newMessage("agent_message", text), NQ2_BROADCAST);
  const wire = Uint8Array.from(atob(String((env as { wire?: string }).wire).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String((env as { wire?: string }).wire).length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  return {
    agentId,
    keyId: id.keyId,
    register: { public_key_b64: b64(id.publicKey), algorithm: id.alg, agent_id: agentId, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } },
    stampData: b64(blindStampRequest(wire, id.publicKey)),
    wireB64: b64(wire),
  };
}
