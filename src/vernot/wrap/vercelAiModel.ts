/**
 * Vercel AI SDK language model middleware (`ai` v5 and later; LanguageModelV2 and V3): every model step's answer
 * is signed by the agent's key into the same hash-chained trail as `vernotTools`.
 *
 *   const trail = new Trail({ identity, peers: [] });
 *   const model = wrapLanguageModel({ model: openai("gpt-4o"), middleware: vernotModel(trail) });
 *   const result = await generateText({ model, tools: vernotTools({ quote }, trail), prompt });
 *
 * Each step is recorded as an `agent_output` whose value is `{ text, toolCalls, finishReason, model, promptSha256 }`.
 * `promptSha256` is a digest of the exact prompt the model was given, so the answer is bound to its input
 * without the prompt being stored (`includePrompt: true` stores it, in a redactable trail as a digest). It is null
 * when the prompt has no JSON form. A short or guessable prompt can be found from its digest by trying.
 * An answer too large for one record is signed as its digest and size, as the trail does with any large value.
 * No new record kind and no format change: it uses the trail as it is. This file needs no `ai` import.
 *
 * Recording never changes the request or the response. If a record cannot be made the call goes ahead and
 * `onError` is told, unless the trail's stamping is "required" (or `failClosed: true`): then the answer is
 * withheld and the error thrown, the same fail-closed rule as `vernotTools`. A stream has already passed on its
 * text by then, so there the error ends the stream instead.
 */
import { Trail } from "../trail";
import { jcs } from "../jcs";
import { bytesToHex } from "../codebook";

interface Part { type: string; text?: string; delta?: string; id?: string; toolCallId?: string; toolName?: string; input?: unknown; [k: string]: unknown }
interface CallParams { prompt: unknown }
interface GenResult { content?: Part[]; text?: string; finishReason?: unknown; usage?: unknown; [k: string]: unknown }
interface StreamResult { stream: ReadableStream<Part>; [k: string]: unknown }
interface ModelLike { modelId?: string; provider?: string }

export interface VernotModelOptions {
  /** Called with a recording failure the call went ahead despite. */
  onError?: (e: unknown) => void;
  /** Withhold the answer when it cannot be recorded. Default: true when the trail's stamping is "required". */
  failClosed?: boolean;
  /** Also sign the prompt itself (not only its digest). Default false: prompts hold customer data. */
  includePrompt?: boolean;
  /** Agent label recorded with each answer (the record's `agent` field). */
  agent?: string;
}

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;
/** V3 reports { unified, raw }; V2 a string. */
const reasonOf = (r: unknown): unknown => (r && typeof r === "object" && "unified" in r ? (r as { unified: unknown }).unified : r);
const parsed = (x: unknown): unknown => { if (typeof x !== "string") return x ?? null; try { return JSON.parse(x); } catch { return x; } };

/** The prompt as plain JSON, bytes as hex. Undefined when it has no JSON form. */
function plainPrompt(prompt: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(prompt ?? null, function (this: Record<string, unknown>, k, v) {
      const raw = this[k]; // before toJSON: a Buffer would otherwise become a list of numbers
      return raw instanceof Uint8Array ? bytesToHex(raw) : typeof raw === "bigint" ? raw.toString() : v;
    }));
  } catch { return undefined; }
}

async function digestOf(plain: unknown): Promise<string | null> {
  if (plain === undefined) return null;
  try { return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(jcs(plain))))); }
  catch { return null; }
}

/** The middleware object for `wrapLanguageModel({ model, middleware })`. */
export function vernotModel(trail: Trail, opts: VernotModelOptions = {}) {
  const failClosed = opts.failClosed ?? trail.stampMode === "required";
  const fail = (e: unknown) => { opts.onError?.(e); if (failClosed) throw e; };

  const record = async (model: ModelLike | undefined, params: CallParams, a: { text: string; toolCalls: { toolCallId?: string; toolName?: string; input: unknown }[]; finishReason?: unknown; incomplete?: string; error?: string }) => {
    const prompt = plainPrompt(params.prompt);
    const out: Record<string, unknown> = {
      text: a.text,
      toolCalls: a.toolCalls,
      finishReason: reasonOf(a.finishReason) ?? null,
      model: model?.modelId ? `${model.provider ?? "model"}:${model.modelId}` : null,
      promptSha256: await digestOf(prompt),
    };
    if (opts.includePrompt) out.prompt = prompt ?? null;
    if (a.incomplete) out.incomplete = a.incomplete;
    if (a.error) out.error = a.error;
    await trail.output(out, opts.agent);
  };

  const toolCallOf = (p: Part) => ({ toolCallId: p.toolCallId, toolName: p.toolName, input: parsed(p.input) });

  // Generic, so the result keeps the AI SDK's own type whichever version calls it.
  return {
    async wrapGenerate<R extends object>({ doGenerate, params, model }: { doGenerate: () => PromiseLike<R>; params: CallParams; model?: ModelLike }): Promise<R> {
      let res: R;
      try { res = await doGenerate(); } catch (e) {
        try { await record(model, params, { text: "", toolCalls: [], finishReason: "error", error: errorText(e) }); } catch (re) { opts.onError?.(re); }
        throw e;
      }
      const { text, finishReason, ...rest } = res as GenResult;
      const content = rest.content ?? [];
      try {
        await record(model, params, {
          text: text ?? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join(""),
          toolCalls: content.filter((p) => p.type === "tool-call").map(toolCallOf),
          finishReason,
        });
      } catch (e) { fail(e); }
      return res;
    },

    async wrapStream<R extends { stream: ReadableStream }>({ doStream, params, model }: { doStream: () => PromiseLike<R>; params: CallParams; model?: ModelLike }): Promise<R> {
      let res: R;
      try { res = await doStream(); } catch (e) {
        try { await record(model, params, { text: "", toolCalls: [], finishReason: "error", error: errorText(e) }); } catch (re) { opts.onError?.(re); }
        throw e;
      }
      const chunks: string[] = [];
      const toolCalls: ReturnType<typeof toolCallOf>[] = [];
      let finishReason: unknown, closed = false;
      // Signs the step once: whole, or marked incomplete when the reader left early or the stream broke.
      const close = async (how: { aborted?: unknown; error?: unknown } = {}) => {
        if (closed) return;
        closed = true;
        const a = { text: chunks.join(""), toolCalls, finishReason: how.error !== undefined ? "error" : how.aborted !== undefined ? "aborted" : finishReason };
        await record(model, params, how.error !== undefined ? { ...a, incomplete: "error", error: errorText(how.error) } : how.aborted !== undefined ? { ...a, incomplete: "aborted" } : a);
      };
      const reader = (res as StreamResult).stream.getReader();
      const stream = new ReadableStream<Part>({
        async pull(ctl) {
          let r: Awaited<ReturnType<typeof reader.read>>;
          try { r = await reader.read(); } catch (e) { try { await close({ error: e }); } catch (re) { opts.onError?.(re); } return ctl.error(e); }
          if (r.done) {
            try { await close(); } catch (e) { try { fail(e); } catch (fe) { return ctl.error(fe); } }
            return ctl.close();
          }
          const p = r.value;
          if (p.type === "text-delta") { chunks.push(String(p.delta ?? p.textDelta ?? "")); }
          else if (p.type === "tool-call") toolCalls.push(toolCallOf(p));
          else if (p.type === "finish") finishReason = p.finishReason;
          else if (p.type === "error") { try { await close({ error: p.error }); } catch (re) { opts.onError?.(re); } }
          ctl.enqueue(p);
        },
        async cancel(reason) {
          try { await close({ aborted: reason ?? "cancelled" }); } catch (e) { opts.onError?.(e); }
          await reader.cancel(reason).catch(() => {});
        },
      }, { highWaterMark: 0 });
      return { ...res, stream };
    },
  };
}
