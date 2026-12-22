// SPDX-License-Identifier: Apache-2.0
/**
 * OpenAI Realtime API (voice agents over WebSocket, WebRTC data channel or SIP): the function calls and the spoken
 * turns of one session, signed into one trail.
 * Event names checked against the OpenAI Realtime reference on 21 Dec 2026: the server sends
 * `response.function_call_arguments.done` ({call_id, name, arguments (JSON string), response_id}) and
 * `response.done` (response.output[] holds `function_call` items); you answer with
 * `conversation.item.create` {item:{type:"function_call_output", call_id, output}} and then `response.create`.
 * Turns come from `conversation.item.input_audio_transcription.completed` (caller) and
 * `response.output_audio_transcript.done` (agent; the earlier beta name `response.audio_transcript.done` is accepted too).
 * Transport agnostic: you own the connection, this takes each parsed server event and returns the client events to send.
 * Not run against the live Realtime API.
 */
import { VoiceHub, parseArgs, asText } from "./hub";

export interface OpenAIRealtimeSession {
  /** One parsed server event in; the client events to send back out (function outputs, then one `response.create`). */
  handle(event: unknown): Promise<unknown[]>;
  /**
   * Feed audio your app already handles: `"caller"` for what you send (`input_audio_buffer.append` bytes, decoded),
   * `"agent"` for what comes back (`response.output_audio.delta`, decoded). Hashed as it passes, never kept.
   * Needs stamp scope "everything".
   */
  audio(side: "caller" | "agent", chunk: Uint8Array): void;
  end(): ReturnType<VoiceHub["end"]>;
}

export interface OpenAIRealtimeOptions {
  /** MIME type listed for each audio side, for example `audio/pcm;rate=24000`. Default `application/octet-stream`. */
  audioMime?: string;
}

/** One per Realtime session. `sessionId` is your own id (the session has none a client can rely on before `session.created`). */
export function openaiRealtimeSession(hub: VoiceHub, sessionId: string, caller?: string, o: OpenAIRealtimeOptions = {}): OpenAIRealtimeSession {
  const mime = o.audioMime ?? "application/octet-stream";
  const sinks: Partial<Record<"caller" | "agent", { write(c: Uint8Array): void }>> = {};
  const taken = new Set<string>();
  // Calls taken per response, so a response with several calls gets one `response.create` after the last.
  const inflight = new Map<string, Promise<unknown>[]>();

  const run = (responseId: string, callId: string, name: string, args: unknown): Promise<unknown> => {
    const p = hub.invokeOnce(sessionId, callId, name, args, caller).then((result) => ({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: callId, output: asText(result) },
    }));
    const list = inflight.get(responseId) ?? [];
    list.push(p);
    inflight.set(responseId, list);
    return p;
  };

  return {
    async handle(e: any) {
      switch (e?.type) {
        case "conversation.item.input_audio_transcription.completed":
          if (typeof e.transcript === "string" && e.transcript) hub.say(sessionId, "caller", e.transcript, caller);
          return [];
        case "response.output_audio_transcript.done":
        case "response.audio_transcript.done":
          if (typeof e.transcript === "string" && e.transcript) hub.say(sessionId, "agent", e.transcript, caller);
          return [];
        case "response.function_call_arguments.done": {
          const id = String(e.call_id ?? "");
          if (!id || typeof e.name !== "string" || taken.has(id)) return [];
          taken.add(id);
          return [await run(String(e.response_id ?? ""), id, e.name, parseArgs(e.arguments))];
        }
        case "response.done": {
          const rid = String(e.response?.id ?? "");
          const out: unknown[] = [];
          // Calls the arguments event did not already carry (some transports only deliver response.done).
          for (const it of Array.isArray(e.response?.output) ? e.response.output : []) {
            const id = String(it?.call_id ?? "");
            if (it?.type !== "function_call" || !id || typeof it.name !== "string" || taken.has(id)) continue;
            taken.add(id);
            out.push(await run(rid, id, it.name, parseArgs(it.arguments)));
          }
          const earlier = inflight.get(rid) ?? [];
          inflight.delete(rid);
          await Promise.allSettled(earlier); // a slow tool may still run: its answer goes out first
          // Outputs of calls started on earlier events were returned by those; only the model's next turn is owed.
          const ran = earlier.length > 0;
          const status = e.response?.status;
          if (ran && status !== "cancelled" && status !== "failed" && status !== "incomplete") out.push({ type: "response.create" });
          return out;
        }
        default:
          return [];
      }
    },
    audio(side, chunk) { (sinks[side] ??= hub.audioSink(sessionId, `${side}.raw`, mime)).write(chunk); },
    end: () => hub.end(sessionId),
  };
}
