// SPDX-License-Identifier: Apache-2.0
/**
 * Vapi server URL: handles `tool-calls` (runs your tools, signed) and `end-of-call-report` (closes the trail).
 * Checked against docs.vapi.ai/server-url/events on 14 Dec 2026: `message.type`, `message.call.id`,
 * `message.toolCallList[] {id, function {name, arguments}}`; reply `{results: [{name, toolCallId, result}]}`.
 * Vapi authenticates with a credential header you set (Bearer or X-Vapi-Secret) or an HMAC; pass `verify` (required)
 * to check it, because this package cannot know which you chose.
 */
import { VoiceHub, parseArgs, asText, requireVerifier, type Reply } from "./hub";

export interface VapiOptions {
  /** Required: checks the credential header or HMAC you configured in Vapi. Return false to refuse with 401. */
  verify?: (headers: Record<string, string | string[] | undefined>) => boolean | Promise<boolean>;
  /** Dev only: accept every request unchecked. Without `verify` or this, construction throws. */
  unsafeSkipVerify?: boolean;
  /**
   * Your Vapi private API key, needed to hash recordings (stamp scope "everything"). The address in Vapi's report is
   * private, so the file is fetched through Vapi's download endpoint. The key is sent only to api.vapi.ai.
   */
  apiKey?: string;
}

// Vapi's download endpoint answers with a short-lived signed link to its own storage, which is on Cloudflare R2.
// If you keep recordings in your own bucket, add that host to the hub's `recording.hosts`.
const VAPI_HOSTS = ["api.vapi.ai", "r2.cloudflarestorage.com"];

export function vapiHandler(hub: VoiceHub, o: VapiOptions = {}) {
  const check = requireVerifier("vapiHandler", o.verify, o.unsafeSkipVerify);
  return async (body: any, headers: Record<string, string | string[] | undefined> = {}): Promise<Reply> => {
    if (check && !(await o.verify!(headers))) return { status: 401, body: { error: "unauthorized" } };
    const m = body?.message;
    const id = m?.call?.id;
    if (!m || typeof id !== "string") return { status: 400, body: { error: "bad_request" } };
    if (m.type === "tool-calls") {
      const caller = m.call?.customer?.number ?? m.customer?.number;
      const list: any[] = m.toolCallList ?? m.toolCalls ?? [];
      const results = [];
      for (const t of list) {
        const name = t.function?.name ?? t.name;
        const args = parseArgs(t.function?.arguments ?? t.arguments);
        // Vapi may deliver a tool call again: the same toolCallId runs once.
        const out = typeof t.id === "string" && t.id ? await hub.invokeOnce(id, t.id, name, args, caller) : await hub.invoke(id, name, args, caller);
        results.push({ name, toolCallId: t.id, result: asText(out) });
      }
      return { status: 200, body: { results } };
    }
    if (m.type === "end-of-call-report") {
      // Vapi's own transcript, when the report carries one (artifact.transcript); kept only if the stamp scope allows.
      const t = m.artifact?.transcript ?? m.transcript;
      if (typeof t === "string") hub.transcript(id, t);
      // Turns from artifact.messages (role, message, time in ms), unless your code already added them with hub.say.
      if (hub.hasNoTurns(id) && Array.isArray(m.artifact?.messages)) {
        for (const x of m.artifact.messages) {
          const who = x?.role === "user" ? "caller" : x?.role === "assistant" || x?.role === "bot" ? "agent" : null;
          if (who && typeof x.message === "string") hub.say(id, who, x.message, undefined, Number.isFinite(x.time) ? x.time : undefined);
        }
      }
      const url = m.artifact?.recordingUrl;
      if (o.apiKey && (url || m.artifact?.recording)) {
        await hub.recording(id, `https://api.vapi.ai/call/${encodeURIComponent(id)}/mono-recording`, "audio/wav", { headers: { authorization: `Bearer ${o.apiKey}` }, hosts: VAPI_HOSTS });
      } else if (typeof url === "string") await hub.recording(id, url);
      await hub.end(id);
      return { status: 200, body: {} };
    }
    return { status: 200, body: {} };
  };
}
