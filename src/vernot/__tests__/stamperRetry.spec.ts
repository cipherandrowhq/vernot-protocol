/** A stamp queued during an outage gets its receipt without the caller doing anything (no start(), no flush()). */
import { describe, expect, it } from "vitest";
import { Stamper } from "../stampQueue";

const W = (n: number) => new Uint8Array([0x11, n, n + 1, n + 2]);
const until = async (ok: () => boolean | Promise<boolean>, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!(await ok()) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
};

function api() {
  const s = { status: 200, calls: 0 };
  const f = (async () => {
    s.calls++;
    return s.status === 200 ? Response.json({ stamped: true, receipt: { n: s.calls } }) : Response.json({ error: "x" }, { status: s.status });
  }) as unknown as typeof fetch;
  return { s, f };
}
const make = (f: typeof fetch, extra: Partial<ConstructorParameters<typeof Stamper>[0]> = {}) =>
  new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 10, maxDelayMs: 40, ...extra });

describe("Stamper retries on its own", () => {
  it("the default mode sends a queued stamp again when the service is back", async () => {
    const { s, f } = api();
    s.status = 503;
    const got: string[] = [];
    const st = make(f, { onReceipt: (id) => got.push(id) });
    const out = await st.stamp(W(1));
    expect(out.status).toBe("pending");
    s.status = 200;
    await until(() => got.length > 0);
    expect(got).toEqual([(out as { id: string }).id]);
    expect(await st.stats()).toEqual({ stamped: 1, dropped: 0, pending: 0 });
  });

  it("a rate limit answer says why and when to retry", async () => {
    const message = "Over 600 requests a minute for this API key. Retry in 12 s.";
    const st = make((async () => Response.json({ error: "rate_limited", message }, { status: 429 })) as unknown as typeof fetch, { baseDelayMs: 60_000, maxDelayMs: 60_000 });
    expect(await st.stamp(W(1))).toMatchObject({ status: "pending", reason: `http 429: ${message}` });
    await st.close({ timeoutMs: 0 });
  });

  it("keeps trying through a longer outage, and close() ends the retries", async () => {
    const { s, f } = api();
    s.status = 429;
    const st = make(f);
    await st.stamp(W(1));
    await until(() => s.calls >= 4);
    expect(s.calls).toBeGreaterThanOrEqual(4);
    await st.close({ timeoutMs: 0 });
    const n = s.calls;
    await new Promise((r) => setTimeout(r, 120));
    expect(s.calls).toBe(n);
    expect((await st.stats()).pending).toBe(1);
  });

  it("a new stamp is not held back by an older one that is waiting much longer", async () => {
    const { s, f } = api();
    s.status = 503;
    const waits = [1, 0]; // the first stamp waits the whole ceiling, the second half the base delay
    const st = make(f, { baseDelayMs: 5_000, maxDelayMs: 60_000, random: () => waits.shift() ?? 0 });
    await st.stamp(W(1));
    s.status = 503;
    await st.stamp(W(2));
    s.status = 200;
    await until(async () => (await st.stats()).stamped === 1, 4_000);
    expect(await st.stats()).toEqual({ stamped: 1, dropped: 0, pending: 1 });
    await st.close();
  });

  it("a receipt whose onReceipt throws is delivered again; the other stamps are sent once", async () => {
    const { s, f } = api();
    s.status = 503;
    const got: string[] = [];
    let fail = true;
    const st = make(f, { baseDelayMs: 60_000, maxDelayMs: 60_000, onReceipt: (id) => { if (fail) { fail = false; throw new Error("disk full"); } got.push(id); } });
    for (let i = 1; i <= 5; i++) await st.stamp(W(i));
    s.status = 200;
    s.calls = 0;
    expect(await st.flush({ force: true })).toBe(1);
    expect(s.calls).toBe(5);
    expect((await st.pending())[0].lastError).toBe("onReceipt: disk full");
    expect(await st.flush({ force: true })).toBe(0);
    expect(s.calls).toBe(6);
    expect(new Set(got).size).toBe(5);
    expect((await st.stats()).stamped).toBe(5);
    await st.close();
  });

  it("onRejected and onError that throw do not stop the run", async () => {
    const { s, f } = api();
    s.status = 503;
    const boom = () => { throw new Error("boom"); };
    const st = make(f, { baseDelayMs: 60_000, maxDelayMs: 60_000, onRejected: boom, onError: boom });
    for (let i = 1; i <= 3; i++) await st.stamp(W(i));
    s.status = 422;
    expect(await st.flush({ force: true })).toBe(0);
    expect(await st.stats()).toEqual({ stamped: 0, dropped: 3, pending: 0 });
  });
});
