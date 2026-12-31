/** A 401 for an API key that has worked keeps the stamp; a 401 for a key that never worked is still a refusal. */
import { describe, expect, it } from "vitest";
import { Stamper, memoryStampStore } from "../stampQueue";

const W = (n: number) => new Uint8Array([0x11, n, n + 1, n + 2]);
function setup(status: number, extra: Partial<ConstructorParameters<typeof Stamper>[0]> = {}) {
  const s = { status, calls: 0 }, told: string[] = [], errors: string[] = [];
  const f = (async () => {
    s.calls++;
    return s.status === 200 ? Response.json({ stamped: true, receipt: { n: s.calls } }) : Response.json({ error: s.status === 401 ? "invalid_api_key" : "x" }, { status: s.status });
  }) as unknown as typeof fetch;
  const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, onKeyRefused: (r) => told.push(r), onError: (_i, r) => errors.push(r), ...extra });
  return { s, st, told, errors };
}

describe("API key refused", () => {
  it("a key that worked: stamps are kept, the app is told once, and all get receipts when the key is back", async () => {
    const { s, st, told, errors } = setup(200);
    expect((await st.stamp(W(1))).status).toBe("stamped");
    s.status = 401;
    for (let i = 2; i <= 4; i++) expect(await st.stamp(W(i))).toMatchObject({ status: "pending", reason: "invalid_api_key" });
    expect(await st.flush({ force: true })).toBe(3);
    expect(s.calls).toBe(5); // one call per flush, not one per stamp
    expect(told).toEqual(["invalid_api_key"]);
    s.status = 200;
    expect(await st.flush({ force: true })).toBe(0);
    expect(await st.stats()).toEqual({ stamped: 4, dropped: 0, pending: 0 });
    expect(errors).toEqual([]);
    s.status = 401;
    await st.stamp(W(9));
    expect(told).toHaveLength(2);
    await st.close({ timeoutMs: 0 });
  });

  it("a key that never worked: refused at once, inline and in background mode", async () => {
    const a = setup(401);
    expect(await a.st.stamp(W(1))).toMatchObject({ status: "rejected", reason: "invalid_api_key", httpStatus: 401 });
    const b = setup(401, { mode: "background" });
    await b.st.stamp(W(1));
    await b.st.flush({ force: true });
    expect(b.errors).toEqual(["invalid_api_key"]);
    expect(await b.st.stats()).toEqual({ stamped: 0, dropped: 1, pending: 0 });
    await b.st.close({ timeoutMs: 0 });
  });

  it("stamps saved by an earlier process survive a restart into a refused key, and go out with a new one", async () => {
    const store = memoryStampStore();
    const a = setup(503, { store });
    await a.st.stamp(W(1));
    a.st.stop();
    const b = setup(401, { store });
    expect(await b.st.flush({ force: true })).toBe(1);
    expect(b.told).toEqual(["invalid_api_key"]);
    const c = setup(200, { store, apiKey: "new" });
    expect(await c.st.flush({ force: true })).toBe(0);
    for (const x of [a, b, c]) await x.st.close({ timeoutMs: 0 });
  });

  it("other refusals are still final", async () => {
    const { s, st } = setup(200);
    await st.stamp(W(1));
    for (const code of [400, 402, 403, 422]) { s.status = code; expect((await st.stamp(W(code))).status).not.toBe("pending"); }
    expect(await st.stats()).toEqual({ stamped: 1, dropped: 4, pending: 0 });
  });
});

describe("a page from something in between, not from VERNOT", () => {
  const page = (status: number) => (async () => new Response("<html>Blocked</html>", { status })) as unknown as typeof fetch;
  it.each([401, 403, 404, 407])("%i: once the service has worked the stamp is kept, and gets its receipt later", async (code) => {
    let f: typeof fetch = (async () => Response.json({ stamped: true, receipt: { n: 1 } })) as unknown as typeof fetch;
    const told: string[] = [], errors: string[] = [];
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: ((...a: Parameters<typeof fetch>) => f(...a)) as typeof fetch, blind: false, baseDelayMs: 60_000, onKeyRefused: (r) => told.push(r), onError: (_i, r) => errors.push(r) });
    const good = f;
    await st.stamp(W(1));
    f = page(code);
    expect(await st.stamp(W(2))).toMatchObject({ status: "pending", reason: `http ${code}, not an answer from VERNOT` });
    expect(await st.flush({ force: true })).toBe(1);
    f = good;
    expect(await st.flush({ force: true })).toBe(0);
    expect(await st.stats()).toEqual({ stamped: 2, dropped: 0, pending: 0 });
    expect([told.length, errors.length]).toEqual([1, 0]);
    await st.close({ timeoutMs: 0 });
  });
  it("a wrong address, which never worked, is still said at once", async () => {
    const st = new Stamper({ apiUrl: "https://wrong.test", apiKey: "k", fetch: page(404), blind: false });
    expect(await st.stamp(W(1))).toMatchObject({ status: "rejected", httpStatus: 404, reason: "http 404, not an answer from VERNOT" });
  });
});
