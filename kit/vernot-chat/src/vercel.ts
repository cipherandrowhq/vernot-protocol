// SPDX-License-Identifier: Apache-2.0
// Vercel AI SDK (`ai`, v5 and later) language model middleware. Needs no `ai` import: the shapes below are the parts used.
import type { ChatInput, ChatRecorder, ChatTurn } from "./chat";

interface Part { type: string; text?: string; toolName?: string; output?: unknown; result?: unknown; [k: string]: unknown }
interface Msg { role: string; content: string | Part[] }
interface CallParams { prompt: Msg[]; [k: string]: unknown }
interface GenResult { content?: Part[]; text?: string; finishReason?: string; usage?: { inputTokens?: number; outputTokens?: number }; [k: string]: unknown }
interface StreamResult { stream: ReadableStream<Record<string, any>>; [k: string]: unknown }

const textOf = (c: string | Part[]): string => (typeof c === "string" ? c : c.filter((p) => p.type === "text").map((p) => p.text ?? "").join(""));
const asText = (v: unknown): string => { try { return typeof v === "string" ? v : JSON.stringify(v ?? null, (_k, x) => (typeof x === "bigint" ? x.toString() : x)) ?? "null"; } catch { return "[unserialisable]"; } };
const nonText = (c: string | Part[]): number => (typeof c === "string" ? 0 : c.filter((p) => p.type !== "text").length);

/** The text the model receives, flattened: what an input must appear in to count as "in the prompt". */
export function promptText(prompt: Msg[]): string {
  const out: string[] = [];
  for (const m of prompt) {
    if (typeof m.content === "string") out.push(m.content);
    else for (const p of m.content) out.push(p.type === "text" ? p.text ?? "" : p.type === "tool-result" ? asText(p.output ?? p.result) : "");
  }
  return out.join("\n");
}

/** What the model is newly given by this call, read from its prompt: the customer's message, and tool results since its last answer. */
export function inputsFromPrompt(prompt: Msg[]): { inputs: ChatInput[]; system: string | undefined } {
  const system = prompt.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n") || undefined;
  const inputs: ChatInput[] = [];
  let lastAssistant = -1;
  prompt.forEach((m, i) => { if (m.role === "assistant") lastAssistant = i; });
  const fresh = prompt.slice(lastAssistant + 1);
  for (const m of fresh) {
    if (m.role === "user") inputs.push({ kind: "user_message", source: "customer", text: textOf(m.content), nonText: nonText(m.content) });
    else if (m.role === "tool" && Array.isArray(m.content)) {
      for (const p of m.content) if (p.type === "tool-result") inputs.push({ kind: "tool_result", source: String(p.toolName ?? "tool"), text: asText(p.output ?? p.result) });
    }
  }
  return { inputs, system };
}

const answer = (content: Part[] | undefined, text: string | undefined) => text ?? (content ?? []).filter((p) => p.type === "text").map((p) => p.text ?? "").join("");

/**
 * Wrap a model so every call is signed before it answers and again with its answer:
 *
 *   const model = wrapLanguageModel({ model: anthropic("claude-opus-5-5"), middleware: vernotChat(chat) });
 *
 * Documents and pages you retrieved go in with `chat.attach(...)` before you call the model. If the model
 * throws, the failure is signed as the turn's answer and the error is rethrown. Recording never changes the
 * request or the response. If signing fails the call goes ahead unrecorded and `onError` is told; with
 * `failClosed: true` the call does not go ahead (use it when an unrecorded answer is worse than none).
 */
export function vernotChat(chat: ChatRecorder, opts: { onError?: (e: unknown) => void; failClosed?: boolean } = {}) {
  const begin = async (params: CallParams): Promise<ChatTurn | undefined> => {
    try {
      const { inputs, system } = inputsFromPrompt(params.prompt);
      return await chat.begin(inputs, { system, prompt: params.prompt, promptText: promptText(params.prompt) });
    } catch (e) { opts.onError?.(e); if (opts.failClosed) throw e; return undefined; }
  };
  const safe = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { opts.onError?.(e); } };
  return {
    async wrapGenerate({ doGenerate, params }: { doGenerate: () => Promise<GenResult>; params: CallParams }): Promise<GenResult> {
      const turn = await begin(params);
      let res: GenResult;
      try { res = await doGenerate(); } catch (e) { if (turn) await safe(() => turn.fail(e)); throw e; }
      if (turn) await safe(() => turn.reply(answer(res.content, res.text), { finishReason: res.finishReason, usage: res.usage }));
      return res;
    },
    async wrapStream({ doStream, params }: { doStream: () => Promise<StreamResult>; params: CallParams }): Promise<StreamResult> {
      const turn = await begin(params);
      let res: StreamResult;
      try { res = await doStream(); } catch (e) { if (turn) await safe(() => turn.fail(e)); throw e; }
      if (!turn) return res;
      const chunks: string[] = [];
      let size = 0, finishReason: string | undefined, usage: unknown, closed = false;
      const MAX = 64 << 20;
      // Signs the answer once: whole, or marked incomplete when the reader left early or the stream broke.
      const close = async (how: { aborted?: unknown; error?: unknown } = {}) => {
        if (closed) return; closed = true;
        const text = chunks.join("");
        if (how.error !== undefined) await safe(() => turn.reply(text, { incomplete: true, finishReason: "error", error: `${(how.error as Error)?.name ?? "Error"}: ${(how.error as Error)?.message ?? String(how.error)}` }));
        else if (how.aborted !== undefined) await safe(() => turn.reply(text, { incomplete: true, finishReason: "aborted" }));
        else await safe(() => turn.reply(text, { finishReason, usage }));
      };
      const reader = res.stream.getReader();
      const stream = new ReadableStream<Record<string, any>>({
        async pull(ctl) {
          let r: ReadableStreamReadResult<Record<string, any>>;
          try { r = await reader.read(); } catch (e) { await close({ error: e }); return ctl.error(e); }
          if (r.done) { await close(); return ctl.close(); }
          const part = r.value;
          if (part.type === "text-delta") { const d = String(part.delta ?? part.textDelta ?? ""); if (size < MAX) { chunks.push(d); size += d.length; } }
          else if (part.type === "finish") { finishReason = part.finishReason; usage = part.usage; }
          else if (part.type === "error") await close({ error: part.error });
          ctl.enqueue(part);
        },
        async cancel(reason) { await close({ aborted: reason ?? "cancelled" }); await reader.cancel(reason).catch(() => {}); },
      }, { highWaterMark: 0 });
      return { ...res, stream };
    },
  };
}
