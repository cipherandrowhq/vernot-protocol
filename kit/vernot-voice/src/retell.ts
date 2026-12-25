// SPDX-License-Identifier: Apache-2.0
/**
 * Retell: a custom-function endpoint and the agent webhook.
 * Checked against docs.retellai.com on 14 Dec 2026. Custom function request: `{name, args, call: {call_id, ...}}`
 * with an `X-Retell-Signature` header over the RAW body; reply a 2xx JSON object (15,000 characters at most).
 * Agent webhook: `{event: "call_ended" | ..., call: {call_id}}`, same signature, reply 2xx within 10 s.
 * Pass `verify(rawBody, signature)` (required): with the Retell SDK, `(b, s) => Retell.verify(b, process.env.RETELL_API_KEY!, s)`.
 * Do not turn on "payload: args only": the call id is needed.
 */
import { VoiceHub, asText, jsonBody, parseArgs, requireVerifier, type Reply } from "./hub";

export interface RetellOptions {
  /** Required: checks `X-Retell-Signature` over the raw body. Return false to refuse with 401. */
  verify?: (rawBody: string, signature: string | undefined) => boolean | Promise<boolean>;
  /** Dev only: accept every request unchecked. Without `verify` or this, construction throws. */
  unsafeSkipVerify?: boolean;
}

const CAP = 15_000;

export function retellFunction(hub: VoiceHub, o: RetellOptions = {}) {
  const check = requireVerifier("retellFunction", o.verify, o.unsafeSkipVerify);
  return async (rawBody: string, signature?: string): Promise<Reply> => {
    if (check && !(await o.verify!(rawBody, signature))) return { status: 401, body: { error: "unauthorized" } };
    let b: any;
    try { b = JSON.parse(rawBody); } catch { return { status: 400, body: { error: "bad_json" } }; }
    const id = b?.call?.call_id;
    if (typeof b?.name !== "string" || typeof id !== "string") return { status: 400, body: { error: "bad_request" } };
    const caller = b.call.from_number ?? b.call.retell_llm_dynamic_variables?.caller;
    const out = await hub.invoke(id, b.name, parseArgs(b.args), caller);
    const text = asText(out);
    if (text.length > CAP) return { status: 200, body: { error: "result_too_large" } };
    return { status: 200, body: jsonBody(out) };
  };
}

/** Agent webhook: closes the trail on `call_ended`. Safe on retries (a second call_ended finds no open call). */
export function retellWebhook(hub: VoiceHub, o: RetellOptions = {}) {
  const check = requireVerifier("retellWebhook", o.verify, o.unsafeSkipVerify);
  return async (rawBody: string, signature?: string): Promise<Reply> => {
    if (check && !(await o.verify!(rawBody, signature))) return { status: 401, body: { error: "unauthorized" } };
    let b: any;
    try { b = JSON.parse(rawBody); } catch { return { status: 400, body: { error: "bad_json" } }; }
    if (b?.event === "call_ended" && typeof b?.call?.call_id === "string") {
      // Retell's own transcript (call.transcript), when present; kept only if the stamp scope allows.
      if (typeof b.call.transcript === "string") hub.transcript(b.call.call_id, b.call.transcript);
      // Turns from transcript_object; Retell gives audio-relative word times, so the call start plus the first word is used.
      if (hub.hasNoTurns(b.call.call_id) && Array.isArray(b.call.transcript_object)) {
        for (const x of b.call.transcript_object) {
          const who = x?.role === "user" ? "caller" : x?.role === "agent" ? "agent" : null;
          const t0 = Number(x?.words?.[0]?.start), base = Number(b.call.start_timestamp);
          if (who && typeof x.content === "string") hub.say(b.call.call_id, who, x.content, undefined, Number.isFinite(base) ? base + (Number.isFinite(t0) ? t0 * 1000 : 0) : undefined);
        }
      }
      if (typeof b.call.recording_url === "string") await hub.recording(b.call.call_id, b.call.recording_url, "audio/wav");
      await hub.end(b.call.call_id);
    }
    return { status: 204, body: "" };
  };
}
