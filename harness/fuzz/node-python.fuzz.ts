// Differential fuzzing: the same random and broken input goes to the Node SDK (src/vernot) and the Python
// package (kit/vernot-py), and both must give the same answer: accept or refuse, the same content when they
// accept, the same spec Section 14 code when they refuse, and no uncaught exception. What is covered:
// harness/fuzz/node-python/README.md. Needs python3 with `cryptography` 50 or newer (PYTHON picks another one).
//   npm run harness:fuzz:python
//   FUZZ_SCALE=20 FUZZ_SEED=7 npm run harness:fuzz:python      # 20 times as many cases, another seed
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { isDeepStrictEqual } from "node:util";
import { AREAS, longValues, makeCases, readableEdit } from "./node-python/cases";
import { askNode, askPython, type Answer, type Request } from "./node-python/peer";

const seed = Number(process.env.FUZZ_SEED ?? 20270101);
const scale = Number(process.env.FUZZ_SCALE ?? 1);

/** Shortens long runs, so a deeply nested input or a signature stays readable. */
const brief = (s: string, max: number) => s.replace(/(.{1,8}?)\1{15,}/g, (m, x: string) => `${x}…(${m.length / x.length} times)`)
  .replace(/[A-Za-z0-9+/_-]{100,}=*/g, (m) => `<${m.length} characters>`).slice(0, max);
/** The answer without what was accepted, so the same kind of disagreement is listed once. */
const kindOf = (a: Answer) => ("threw" in a ? `threw ${brief(a.threw, 60)}` : brief(JSON.stringify(a.result)
  .replace(/"message":\{.*?\}(?=\})/g, '"message":…').replace(/"jcs":.*/, '"jcs":…'), 300));

describe("Node and Python give the same answer", () => {
  for (const [area, { runs }] of Object.entries(AREAS)) {
    it.concurrent(area, async () => {
      const reqs = await makeCases(area, seed, Math.ceil(runs * scale));
      const [node, python] = await Promise.all([askNode(reqs), askPython(reqs)]);
      // One line per kind of disagreement, with its shortest input.
      const kinds = new Map<string, { n: number; req: Request }>();
      let accepted = 0;
      reqs.forEach((req, i) => {
        if (/"(verified|ok|valid)":true|"(active)"|\["ok"|,"ok"[,\]]/.test(JSON.stringify(node[i]))) accepted++;
        if (isDeepStrictEqual(node[i], python[i]) && !("threw" in node[i])) return;
        const k = `Node ${kindOf(node[i])} | Python ${kindOf(python[i])}`, seen = kinds.get(k);
        if (!seen) kinds.set(k, { n: 1, req });
        else { seen.n++; if (JSON.stringify(req).length < JSON.stringify(seen.req).length) seen.req = req; }
      });
      if (process.env.FUZZ_REPORT) console.log(`${area}: ${reqs.length} cases, ${accepted} with an accept, ${kinds.size} kinds of disagreement`);
      if (kinds.size) {
        throw new Error(`Node and Python disagree (seed ${seed}, ${reqs.length} cases):\n${[...kinds].sort((a, b) => b[1].n - a[1].n)
          .map(([k, v]) => `  ${v.n} times: ${k}\n      shortest input: ${process.env.FUZZ_FULL ? JSON.stringify(v.req) : brief(JSON.stringify(v.req), 700)}`).join("\n")}`);
      }
      expect(accepted, "no case was accepted: the generator is broken").toBeGreaterThan(0);
    }, 120_000 * Math.max(1, scale));
  }
});

// Comparing answers does not notice that both, or one, took minutes. Each input here holds one value of 100 KB.
describe("a long value is read in step with its length", () => {
  it("in every kind of JSON text", async () => {
    const reqs = await longValues(seed);
    for (const [side, ask] of [["Node", askNode], ["Python", askPython]] as const) {
      const t = performance.now();
      await ask(reqs);
      expect(performance.now() - t, `${side}: ms for ${reqs.length} inputs`).toBeLessThan(20_000);
    }
  }, 600_000);
});

describe("the generator", () => {
  // Signatures are random base64. Retrying until an edited text held no "NaN" never ended when one held it twice.
  it("gives readable JSON for any signature, and gives up on an edit that is not", () => {
    const text = '{"a":1,"sig":"xNaNxNaNx"}';
    for (const t of fc.sample(readableEdit(text), { numRuns: 2000, seed })) expect(() => JSON.parse(t), t).not.toThrow();
  });
});
