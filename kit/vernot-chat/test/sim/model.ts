// SPDX-License-Identifier: Apache-2.0
// Mock LLM in the shape of an AI SDK language model (doGenerate / doStream). No network.
export type Params = { prompt: any[]; [k: string]: unknown };
export interface MockOpts {
  reply?: string | ((p: Params) => string);
  chunks?: number;
  /** Stream: error after this many chunks (controller.error). */
  errorAfter?: number;
  /** Stream: emit an error part after this many chunks. */
  errorPartAfter?: number;
  throwOnGenerate?: Error;
  usage?: Record<string, unknown>;
}

export function mockModel(o: MockOpts = {}) {
  const seen: Params[] = [];
  const text = (p: Params) => (typeof o.reply === "function" ? o.reply(p) : o.reply ?? "Thanks, I can help with that.");
  return {
    seen,
    async doGenerate(p: Params) {
      seen.push(p);
      if (o.throwOnGenerate) throw o.throwOnGenerate;
      return { content: [{ type: "text", text: text(p) }], finishReason: "stop", usage: o.usage ?? { inputTokens: 10, outputTokens: 5 } };
    },
    async doStream(p: Params) {
      seen.push(p);
      const full = text(p), n = o.chunks ?? 4, size = Math.max(1, Math.ceil(full.length / n));
      const parts: any[] = [];
      for (let i = 0; i < full.length; i += size) parts.push({ type: "text-delta", delta: full.slice(i, i + size) });
      parts.push({ type: "finish", finishReason: "stop", usage: o.usage ?? { inputTokens: 10, outputTokens: 5 } });
      let i = 0;
      const stream = new ReadableStream({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 1));
          if (o.errorAfter !== undefined && i === o.errorAfter) return c.error(new Error("upstream reset"));
          if (o.errorPartAfter !== undefined && i === o.errorPartAfter) { c.enqueue({ type: "error", error: new Error("provider overloaded") }); c.close(); return; }
          if (i < parts.length) c.enqueue(parts[i++]); else c.close();
        },
      });
      return { stream };
    },
  };
}

type Mw = { wrapGenerate: (a: any) => Promise<any>; wrapStream: (a: any) => Promise<any> };
/** What wrapLanguageModel does: hand the middleware the params and a thunk for the real call. */
export const through = (mw: Mw, model: ReturnType<typeof mockModel>) => ({
  generate: (params: Params) => mw.wrapGenerate({ params, doGenerate: () => model.doGenerate(params) }),
  stream: (params: Params) => mw.wrapStream({ params, doStream: () => model.doStream(params) }),
});

export const userPrompt = (text: string, system = "You are Acme support. Never promise refunds.", extra: any[] = []): Params => ({
  prompt: [{ role: "system", content: system }, ...extra, { role: "user", content: [{ type: "text", text }] }],
});
