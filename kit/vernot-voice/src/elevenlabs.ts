// SPDX-License-Identifier: Apache-2.0
/**
 * ElevenLabs Agents, two ways to run a tool:
 *  - Client tools (JS `clientTools`, Python `ClientTools.register`): your app runs the function, so wrap it
 *    here. The ElevenLabs docs warn users can see and tamper with client-tool traffic: use this to RECORD, not
 *    to enforce, and keep money-moving tools on the server.
 *  - Webhook (server) tools: ElevenLabs calls your URL with the parameters you configured. The docs do not say
 *    what call id it sends, so you add one as a parameter (for example a header or body field filled from the
 *    conversation id) and say where to read it with `callId`. Not checked against a live agent.
 * Call end: your app knows when the conversation ends (client), or use ElevenLabs' post-call webhook and call
 * `hub.end(conversationId)` yourself.
 * Post-call webhook (`elevenLabsPostCall`): `post_call_transcription` carries `data.conversation_id` and
 * `data.transcript[] {role: "user" | "agent", message, time_in_call_secs}`; signed with `ElevenLabs-Signature`
 * (checked against elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks, 20 Dec 2026; the docs name
 * the header but not its format, so `verify` is yours: use the ElevenLabs SDK's `constructEvent`).
 * The recording is fetched from `GET /v1/convai/conversations/{id}/audio` (header `xi-api-key`), the on-demand
 * route the docs suggest with "Send audio data" off. The `post_call_audio` event (base64 MP3 in the body) is not used.
 */
import { VoiceHub, jsonBody, noEndSlash, parseArgs, requireVerifier, type Reply } from "./hub";

/** The `clientTools` object for the ElevenLabs JS SDK: same names, every call signed into the call's trail. */
export function elevenLabsClientTools(hub: VoiceHub, conversationId: string, caller?: string): Record<string, (p: any) => Promise<unknown>> {
  const names = Object.keys(hub.tools);
  return Object.fromEntries(names.map((n) => [n, (p: any) => hub.invoke(conversationId, n, p, caller)]));
}

export interface ElevenLabsWebhookOptions {
  /** Where the call id is. Default: header `x-conversation-id`, then body `conversation_id`. */
  callId?: (headers: Record<string, string | string[] | undefined>, body: any) => string | undefined;
  /** Required: check the secret header you configured on the tool. Return false to refuse with 401. */
  verify?: (headers: Record<string, string | string[] | undefined>) => boolean | Promise<boolean>;
  /** Dev only: accept every request unchecked. Without `verify` or this, construction throws. */
  unsafeSkipVerify?: boolean;
}

/** Handler for one webhook tool: `webhookTool(hub, "transfer_funds")`. The JSON body is the tool's arguments. */
export function elevenLabsWebhookTool(hub: VoiceHub, tool: string, o: ElevenLabsWebhookOptions = {}) {
  const check = requireVerifier("elevenLabsWebhookTool", o.verify, o.unsafeSkipVerify);
  return async (body: any, headers: Record<string, string | string[] | undefined> = {}): Promise<Reply> => {
    if (check && !(await o.verify!(headers))) return { status: 401, body: { error: "unauthorized" } };
    const h = headers["x-conversation-id"];
    const id = o.callId ? o.callId(headers, body) : (Array.isArray(h) ? h[0] : h) ?? body?.conversation_id;
    if (typeof id !== "string" || !id) return { status: 400, body: { error: "missing_conversation_id" } };
    const { conversation_id: _c, ...args } = (body ?? {}) as Record<string, unknown>;
    return { status: 200, body: jsonBody(await hub.invoke(id, tool, parseArgs(args))) };
  };
}

export interface ElevenLabsPostCallOptions {
  /** Required: check `ElevenLabs-Signature` over the RAW body, e.g. with the ElevenLabs SDK's `constructEvent`. */
  verify?: (rawBody: string, signature: string | undefined) => boolean | Promise<boolean>;
  /** Dev only: accept every request unchecked. Without `verify` or this, construction throws. */
  unsafeSkipVerify?: boolean;
  /** API host for the recording. Default `https://api.elevenlabs.io`; add its host to `recording.hosts` and `xi-api-key` to `recording.headers`. */
  apiBase?: string;
}

/**
 * Post-call webhook: turns both sides' spoken text (`user` is the caller) into the call's stamped bundle, and with
 * scope "everything" hashes the recording as it downloads. Closes the call. Safe on retries (a second event finds no open call).
 */
export function elevenLabsPostCall(hub: VoiceHub, o: ElevenLabsPostCallOptions = {}) {
  const check = requireVerifier("elevenLabsPostCall", o.verify, o.unsafeSkipVerify);
  return async (rawBody: string, signature?: string): Promise<Reply> => {
    if (check && !(await o.verify!(rawBody, signature))) return { status: 401, body: { error: "unauthorized" } };
    let b: any;
    try { b = JSON.parse(rawBody); } catch { return { status: 400, body: { error: "bad_json" } }; }
    if (b?.type !== "post_call_transcription") return { status: 200, body: {} };
    const d = b.data, id = d?.conversation_id;
    if (typeof id !== "string" || !id) return { status: 400, body: { error: "missing_conversation_id" } };
    if (hub.hasNoTurns(id) && Array.isArray(d.transcript)) {
      const start = Number(d.metadata?.start_time_unix_secs);
      for (const x of d.transcript) {
        const who = x?.role === "user" ? "caller" : x?.role === "agent" ? "agent" : null;
        const t = Number(x?.time_in_call_secs);
        if (who && typeof x.message === "string") hub.say(id, who, x.message, undefined, Number.isFinite(start) ? (start + (Number.isFinite(t) ? t : 0)) * 1000 : undefined);
      }
    }
    if (d.has_audio !== false) await hub.recording(id, `${noEndSlash(o.apiBase ?? "https://api.elevenlabs.io")}/v1/convai/conversations/${encodeURIComponent(id)}/audio`, "audio/mpeg");
    await hub.end(id);
    return { status: 200, body: {} };
  };
}
