// Bundle entry for assets/testevent.js: what the dashboard's "Send test event" needs in the browser.
// A throwaway ML-DSA-44 key is made here, signs one message and builds the blind stamp request.
// The secret key never leaves the page; the portal gets only the public key, the proof and the blind request.
import { createIdentity, vernot, newMessage, blindStampRequest, proveRegistration, NQ2_BROADCAST } from "vernot";

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

/** The account's one test agent: the same name every time, since a name stays on the account for good. */
const testAgentName = async (owner: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dashboard-test ${owner}`)))].slice(0, 6).map((x) => x.toString(16).padStart(2, "0")).join("");

/** `otherName`: a name made up for this test, for when the account's own was stopped or is taken. */
export async function prepareTestEvent(owner: string, text: string, otherName = false) {
  const id = await createIdentity();
  const agentId = `dashboard-test-${otherName ? [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("") : await testAgentName(owner)}`;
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

/**
 * The practice agent on the dashboard's Try it page: one throwaway key that signs everything the page does, so the
 * receipts read as one agent's work. Register it, send each signed line, then retire it.
 */
export async function practiceAgent(owner: string) {
  const id = await createIdentity(), client = vernot({ identity: id, peers: [] });
  const agentId = `practice-agent-${[...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  const pop = await proveRegistration({ public_key: id.publicKey, algorithm: id.alg, agent_id: agentId, owner, secretKey: id.secretKey });
  return {
    agentId, keyId: id.keyId,
    register: { public_key_b64: b64(id.publicKey), algorithm: id.alg, agent_id: agentId, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } },
    async sign(text: string) {
      const w = String((await client.sign(newMessage("agent_message", text), NQ2_BROADCAST) as { wire?: string }).wire).replace(/-/g, "+").replace(/_/g, "/");
      const wire = Uint8Array.from(atob(w.padEnd(Math.ceil(w.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
      return b64(blindStampRequest(wire, id.publicKey));
    },
  };
}

/** A lasting key for a no code tool (n8n, Vapi, Zapier). The seed goes only into the file the person takes away. */
export async function prepareToolKey(owner: string, tool: string, job = "") {
  const seed = crypto.getRandomValues(new Uint8Array(32)), id = await createIdentity({ seed });
  // Named after its job, so mail and lists say which one it is: send-email-1f2c3d.
  const name = job.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || tool;
  const agentId = `${name}-${id.keyId.slice(0, 6)}`;
  const pop = await proveRegistration({ public_key: id.publicKey, algorithm: id.alg, agent_id: agentId, owner, secretKey: id.secretKey });
  return {
    agentId, keyId: id.keyId, seed: [...seed].map((x) => x.toString(16).padStart(2, "0")).join(""),
    register: { public_key_b64: b64(id.publicKey), algorithm: id.alg, agent_id: agentId, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } },
  };
}

/**
 * A lasting key for an agent the person's own AI writes. The seed goes only into the one secret they take away.
 * `register(name)` is what Cloud needs to add it, so a name that is taken can be changed without a new key.
 */
export async function prepareAgentKey(owner: string) {
  const seed = crypto.getRandomValues(new Uint8Array(32)), id = await createIdentity({ seed });
  return {
    keyId: id.keyId, seed: b64(seed).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    async register(name: string) {
      const pop = await proveRegistration({ public_key: id.publicKey, algorithm: id.alg, agent_id: name, owner, secretKey: id.secretKey });
      return { public_key_b64: b64(id.publicKey), algorithm: id.alg, agent_id: name, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } };
    },
  };
}
