// SPDX-License-Identifier: Apache-2.0
/**
 * Deepgram Voice Agent API: client-side functions over your WebSocket to Deepgram.
 * Checked against developers.deepgram.com on 14 Dec 2026: the server sends
 * `{type:"FunctionCallRequest", functions:[{id, name, arguments (JSON string), client_side}]}`; for
 * `client_side:true` you answer `{type:"FunctionCallResponse", id, name, content}`. A
 * `FunctionCallCancelled` means do not answer that id. Deepgram's docs show two response shapes across
 * versions (`id/name/content` here, `function_call_id/output` in an early-access note): this sends the first.
 * The Voice Agent socket has no call id of its own, so you pass one (your session id).
 * `ConversationText` (`{role: "user" | "assistant", content}`, checked 20 Dec 2026) gives both sides' turns.
 * Deepgram keeps no recording for you here: the audio is what your app sends and receives, so `audio()` hashes it.
 */
import { VoiceHub, parseArgs, asText } from "./hub";

export interface DeepgramSession {
  handle(msg: unknown): Promise<unknown[]>;
  /**
   * Feed the audio your app already handles on the socket: `"caller"` for what you send to Deepgram, `"agent"`
   * for the binary frames it sends back. Hashed as it passes, never kept. Needs stamp scope "everything".
   * The two sides are two recordings, as raw bytes in the format of your Settings message.
   */
  audio(side: "caller" | "agent", chunk: Uint8Array): void;
  end(): ReturnType<VoiceHub["end"]>;
}

export interface DeepgramOptions {
  /** MIME type listed for each audio side, for example `audio/L16;rate=16000` for linear16 at 16 kHz. Default `application/octet-stream`. */
  audioMime?: string;
}

/** One per Voice Agent connection. `handle(parsedMessage)` returns the messages to send back to Deepgram. */
export function deepgramSession(hub: VoiceHub, sessionId: string, caller?: string, o: DeepgramOptions = {}): DeepgramSession {
  const cancelled = new Set<string>();
  const seen = new Set<string>();
  const mime = o.audioMime ?? "application/octet-stream";
  const sinks: Partial<Record<"caller" | "agent", { write(c: Uint8Array): void }>> = {};
  return {
    async handle(msg: any) {
      if (msg?.type === "ConversationText") {
        // Both sides: "user" is the caller, "assistant" is the agent. Kept only if the stamp scope allows turns.
        const who = msg.role === "user" ? "caller" : msg.role === "assistant" ? "agent" : null;
        if (who && typeof msg.content === "string") hub.say(sessionId, who, msg.content, caller);
        return [];
      }
      if (msg?.type === "FunctionCallCancelled") { for (const id of [msg.id, ...(msg.ids ?? []), ...(msg.function_ids ?? [])]) if (id) cancelled.add(String(id)); return []; }
      if (msg?.type !== "FunctionCallRequest" || !Array.isArray(msg.functions)) return [];
      const out: unknown[] = [];
      for (const f of msg.functions) {
        if (!f.client_side) continue; // Deepgram runs it against your endpoint; nothing for us to sign here
        if (cancelled.has(String(f.id)) || seen.has(String(f.id))) continue; // cancelled, or a repeat of a request already taken
        seen.add(String(f.id));
        const result = await hub.invoke(sessionId, f.name, parseArgs(f.arguments), caller);
        if (cancelled.has(String(f.id))) continue; // barge-in while the tool ran: send nothing
        out.push({ type: "FunctionCallResponse", id: f.id, name: f.name, content: asText(result) });
      }
      return out;
    },
    audio(side, chunk) { (sinks[side] ??= hub.audioSink(sessionId, `${side}.raw`, mime)).write(chunk); },
    end: () => hub.end(sessionId),
  };
}
