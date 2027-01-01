/**
 * Signed acceptance (spec 12.12): the receiver of a message answers with a signed VERNOT message
 * of its own that binds the exact message it accepted or rejected, by the SHA-256 of its wire.
 * Both messages can be stamped (blind or not), so both companies hold a record that neither one
 * can change: who asked, under which grant, and who accepted.
 *
 *   const m = await acceptanceMessage(received, "accepted", { type: "deal_accept", receipt: stampId });
 *   const env = await vernotB.sign(m, received.keyId);
 *   // Either side, later:
 *   await checkAcceptance(verifiedReply.msg, originalEnvelope, { signer: companyA.keyId, responder: companyB.keyId, replySigner: verifiedReply.keyId });
 */
import { jcs } from "./jcs";
import { parseIJson } from "./ijson";
import { bytesToHex } from "./codebook";
import { freshId, type AnyEnvelope } from "./sdk";
import { wireBytes } from "./trail";
import type { VernotJ } from "./core";

export const ACCEPT_META_KEY = "vernot.accepts";
const HEX64 = /^[0-9a-f]{64}$/;

export interface Acceptance {
  v: 1;
  /** SHA-256 (hex) of the accepted message's wire: the binary wire, or the JCS text of an SJ1 envelope. */
  wire_sha256: string;
  /** key_id that signed the accepted message. */
  signer: string;
  /** The accepted message's id. Informational: wire_sha256 is what binds. */
  message_id: string;
  decision: "accepted" | "rejected";
  /** Optional id of the stamp receipt of the accepted message, so the two records link. */
  receipt?: string;
}

export type AcceptanceResult =
  | { ok: true; acceptance: Acceptance }
  | { ok: false; reason: "acceptance_invalid" | "acceptance_mismatch"; detail?: string };

const sha256Hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

/** Parses the `vernot.accepts` metadata value. Null when it is not well formed. */
export function parseAcceptance(v: unknown): Acceptance | null {
  if (typeof v !== "string") return null;
  let o: unknown;
  try { o = parseIJson(v); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const a = o as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!["v", "wire_sha256", "signer", "message_id", "decision", "receipt"].includes(k)) return null;
  if (a.v !== 1) return null;
  if (typeof a.wire_sha256 !== "string" || !HEX64.test(a.wire_sha256)) return null;
  if (typeof a.signer !== "string" || !HEX64.test(a.signer)) return null;
  if (typeof a.message_id !== "string" || a.message_id.length < 1 || a.message_id.length > 128) return null;
  if (a.decision !== "accepted" && a.decision !== "rejected") return null;
  if (a.receipt !== undefined && (typeof a.receipt !== "string" || a.receipt.length < 1 || a.receipt.length > 128)) return null;
  // One encoding only: the value must be the JCS text.
  if (jcs(a) !== v) return null;
  return a as unknown as Acceptance;
}

/**
 * The message to sign to accept or reject a message you received and verified. `received` is the
 * envelope as it arrived, its verified message and the key that signed it.
 */
export async function acceptanceMessage(
  received: { envelope: AnyEnvelope; msg: VernotJ; keyId: string },
  decision: Acceptance["decision"],
  p: { type?: string; content?: string; receipt?: string; id?: string; now?: () => number; metadata?: Record<string, string | number | boolean | null> } = {},
): Promise<VernotJ> {
  const a: Acceptance = {
    v: 1, wire_sha256: await sha256Hex(wireBytes(received.envelope)), signer: received.keyId,
    message_id: received.msg.id, decision, ...(p.receipt !== undefined ? { receipt: p.receipt } : {}),
  };
  const text = jcs(a);
  if (!parseAcceptance(text)) throw new TypeError("acceptanceMessage: bad acceptance");
  return {
    id: p.id ?? freshId("resp"),
    type: p.type ?? "agent_message",
    content: p.content ?? `${decision} ${received.msg.id}`,
    confidence: null,
    metadata: { ...(p.metadata ?? {}), in_reply_to: received.msg.id, [ACCEPT_META_KEY]: text },
    timestamp: new Date((p.now ?? Date.now)()).toISOString(),
    signature: "",
  };
}

/**
 * Checks that a verified reply accepts (or rejects) exactly `original`. Verify both messages'
 * signatures first: this checks only the binding between them. `expect.signer` is the key that
 * must have signed the original. Anyone who has seen the original can sign an acceptance of it,
 * so to learn that a given party accepted, pass `expect.responder` (that party's key, normally the
 * one the original was addressed to) and `expect.replySigner` (the key that verify() says signed
 * the reply): they must be equal, and a responder with no replySigner fails.
 */
export async function checkAcceptance(reply: VernotJ, original: AnyEnvelope, expect: {
  signer?: string; decision?: Acceptance["decision"]; responder?: string; replySigner?: string;
} = {}): Promise<AcceptanceResult> {
  const raw = reply.metadata?.[ACCEPT_META_KEY];
  const a = parseAcceptance(raw);
  if (!a) return { ok: false, reason: "acceptance_invalid" };
  let wire: Uint8Array;
  try { wire = wireBytes(original); } catch { return { ok: false, reason: "acceptance_mismatch", detail: "unreadable original" }; }
  if (a.wire_sha256 !== await sha256Hex(wire)) return { ok: false, reason: "acceptance_mismatch", detail: "wire_sha256" };
  if (expect.signer !== undefined && a.signer !== expect.signer) return { ok: false, reason: "acceptance_mismatch", detail: "signer" };
  if (expect.decision !== undefined && a.decision !== expect.decision) return { ok: false, reason: "acceptance_mismatch", detail: "decision" };
  if (expect.responder !== undefined && expect.replySigner !== expect.responder) return { ok: false, reason: "acceptance_mismatch", detail: "responder" };
  return { ok: true, acceptance: a };
}
