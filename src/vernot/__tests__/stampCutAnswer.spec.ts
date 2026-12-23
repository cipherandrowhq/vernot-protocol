import { describe, expect, it } from "vitest";
import { Stamper } from "../stampQueue";

const good = JSON.stringify({ stamped: true, receipt: { n: 1 } });
const wire = new Uint8Array([0x11, 1, 2, 3]);
/** A 200 whose body starts, then breaks (or never ends, until the request is aborted). */
const broken = (init: RequestInit, stall: boolean) => new Response(new ReadableStream({
  start(c) {
    c.enqueue(new TextEncoder().encode(good.slice(0, 9)));
    if (stall) init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
    else c.error(new TypeError("terminated"));
  },
}));

const cases: Array<[string, string, (init: RequestInit) => Response]> = [
  ["the connection breaks halfway through the answer", "network: terminated", (i) => broken(i, false)],
  ["the answer stalls halfway", "timeout", (i) => broken(i, true)],
  ["a proxy answers with its own page", "http 200, unreadable answer", () => new Response("<h1>Sign in to the wifi</h1>")],
];

describe("a stamp whose answer can't be read", () => {
  it.each(cases)("%s: it is sent again, never taken for a refusal", async (_, reason, first) => {
    let calls = 0;
    const got: unknown[] = [], refused: unknown[] = [];
    const st = new Stamper({
      apiUrl: "https://api.test", apiKey: "k", blind: false, baseDelayMs: 1, maxDelayMs: 2, timeoutMs: 50,
      onReceipt: (_id, r) => { got.push(r); }, onRejected: (_id, r) => { refused.push(r); },
      fetch: (async (_u: string, init: RequestInit) => (calls++ === 0 ? first(init) : new Response(good))) as typeof fetch,
    });
    expect(await st.stamp(wire)).toMatchObject({ status: "pending", reason });
    expect(await st.close({ timeoutMs: 1000 })).toBe(0);
    expect(got).toEqual([{ n: 1 }]);
    expect(refused).toEqual([]);
    expect(calls).toBe(2);
  });

  it("stampMany says unavailable, so the caller can send the batch again", async () => {
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", blind: false, fetch: (async () => new Response("<h1>hi</h1>")) as typeof fetch });
    expect(await st.stampMany([wire])).toMatchObject({ status: "unavailable", stamped: [] });
  });
});
