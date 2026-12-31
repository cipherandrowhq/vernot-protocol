// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, verifyTrail, type Stamper } from "@vernotprotocol/sdk";
import { signedPage, SignedComputer, readActions, redactUrl, looksSecret, type PageLike } from "../src";

/** A page whose screenshot changes with every action, so before/after hashes differ. */
function fakePage(attrs: Record<string, Record<string, string>> = {}) {
  let state = 0; let url = "about:blank"; const log: string[] = [];
  const page: PageLike = {
    goto: async (u) => { log.push("goto " + u); url = u; state++; },
    click: async (s) => { log.push("click " + s); state++; if (s === "#boom") throw new Error("element not found"); },
    fill: async (s, v) => { log.push(`fill ${s}=${v}`); state++; },
    screenshot: async () => new TextEncoder().encode("img" + state),
    url: () => url,
    title: async () => "Title",
    getAttribute: async (s, n) => attrs[s]?.[n] ?? null,
  };
  return { page, log };
}
const PW = "hunter2-very-secret";

async function session(attrs = {}, extra: object = {}) {
  const agent = await createIdentity();
  const f = fakePage(attrs);
  const sp = signedPage(f.page, { agent, ...extra });
  return { sp, f, agent };
}

describe("signed browser actions", () => {
  it("signs navigate, click, type and form submit with screenshot hashes before and after, in one verifying trail", async () => {
    const { sp } = await session({ "#pw": { type: "password" } });
    await sp.goto("https://shop.example/login", { why: "Open the login page to check the order" });
    await sp.type("#email", "ann@example.com", { why: "Enter the account email" });
    await sp.submit({ fields: [{ selector: "#email", value: "ann@example.com" }, { selector: "#pw", value: PW }], submit: "#go" }, { why: "Sign in" });
    await sp.click("#orders");
    const out = await sp.finish("2 orders found");
    expect(out.report.ok).toBe(true);
    expect(out.report.sealed).toBe(true);
    // navigate, type, form_submit, click = 4 calls + 4 results + output + seal
    expect(out.records.length).toBe(10);
    // The shared copy (no values) already shows each action, its why and the screenshot hashes.
    const lines = await readActions(out.shareable, out.keys);
    const calls = lines.filter((l) => l.kind === "tool_call"), results = lines.filter((l) => l.kind === "tool_result");
    expect(calls.map((c) => c.name)).toEqual(["browser.navigate", "browser.type", "browser.form_submit", "browser.click"]);
    expect(calls[0].why).toBe("Open the login page to check the order");
    expect(calls[2].why).toBe("Sign in");
    for (let i = 0; i < 4; i++) {
      expect(calls[i].screenshotBefore).toMatch(/^[0-9a-f]{64}$/);
      expect(results[i].screenshotAfter).toMatch(/^[0-9a-f]{64}$/);
      expect(results[i].screenshotAfter).not.toBe(calls[i].screenshotBefore);
      if (i) expect(calls[i].screenshotBefore).toBe(results[i - 1].screenshotAfter); // one frame ends where the next begins
    }
  });

  it("never signs or keeps a password, and keeps nothing a guess could be checked against", async () => {
    const { sp } = await session({ "#pw": { type: "password" } });
    await sp.submit({ fields: [{ selector: "#email", value: "ann@example.com" }, { selector: "#pw", value: PW }], submit: "#go" });
    await sp.type("#code", "123456", { secret: true });
    await sp.type("input[name=password]", "another-" + PW);
    const out = await sp.finish();
    const all = JSON.stringify(out.records);
    expect(all).not.toContain(PW);
    expect(all).not.toContain("123456");
    expect(all).not.toContain("another-");
    expect(all).toContain("ann@example.com"); // non-secret typed text is kept beside the record, locally
    expect(JSON.stringify(out.shareable)).not.toContain("ann@example.com");
    expect(out.report.ok).toBe(true);
  });

  it("the shareable copy drops values and salts, still verifies, and keeps the why", async () => {
    const { sp, agent } = await session();
    await sp.type("#q", "red shoes", { why: "Search for what the user asked for" });
    const out = await sp.finish();
    expect(out.shareable.every((r) => !r.values && !r.salts)).toBe(true);
    expect((await verifyTrail(out.shareable, out.keys, { requireSealed: true })).ok).toBe(true);
    expect((await readActions(out.shareable, out.keys))[0].why).toBe("Search for what the user asked for");
    expect(JSON.stringify(out.shareable)).not.toContain("red shoes");
    expect(agent).toBeTruthy();
  });

  it("detects an edited typed value and a removed record", async () => {
    const { sp } = await session();
    await sp.type("#amount", "40");
    await sp.click("#pay");
    const out = await sp.finish();
    const edited = structuredClone(out.records);
    const rec = edited.find((r) => r.kind === "tool_call")!;
    const k = Object.keys(rec.values!)[0];
    (rec.values as any)[k].value = "4000";
    const bad = await verifyTrail(edited, out.keys, { requireSealed: true });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).toContain("digest_mismatch");
    const cut = out.records.filter((r) => r.seq !== 2);
    expect((await verifyTrail(cut, out.keys, { requireSealed: true })).ok).toBe(false);
  });

  it("signs a failed action as an error result and rethrows", async () => {
    const { sp } = await session();
    await expect(sp.click("#boom")).rejects.toThrow("element not found");
    const out = await sp.finish();
    expect(out.report.ok).toBe(true);
    const r = out.records.find((x) => x.kind === "tool_result")!;
    expect(JSON.stringify(r.values)).toContain("element not found");
  });

  it("redacts secret-looking URL parts", () => {
    expect(redactUrl("https://u:p@x.example/a?token=abc&q=shoes#frag")).toBe("https://x.example/a?token=%5Bredacted%5D&q=shoes#[redacted]");
    expect(looksSecret({ type: "password" })).toBe(true);
    expect(looksSecret({ autocomplete: "one-time-code" })).toBe(true);
    expect(looksSecret({ name: "email" })).toBe(false);
  });

  it("keepTypedValues:false signs that text was typed and keeps no text at all", async () => {
    const { sp } = await session({}, { keepTypedValues: false });
    await sp.type("#note", "private note");
    const out = await sp.finish();
    expect(JSON.stringify(out.records)).not.toContain("private note");
    expect(out.report.ok).toBe(true);
  });

  it("sends the closing record (and the first) to the stamper with stamp 'ends'", async () => {
    const sent: number[] = [];
    const stamper = { stamp: async (w: Uint8Array) => { sent.push(w.length); return { status: "stamped" as const, receipt: { n: sent.length } }; } } as unknown as Stamper;
    const { sp } = await session({}, { stamper, stamp: "ends" });
    await sp.goto("https://a.example/");
    await sp.click("#x");
    const out = await sp.finish();
    expect(out.report.ok).toBe(true);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(out.records.some((r) => r.stamp?.status === "stamped")).toBe(true);
  });
});

describe("signed computer use", () => {
  it("signs each screen action, redacts secret text, and runs the executor", async () => {
    let shots = 0; const ran: any[] = [];
    const c = new SignedComputer({
      agent: await createIdentity(),
      screenshot: async () => new TextEncoder().encode("s" + shots),
      execute: async (a) => { ran.push(a); shots++; return { ok: true }; },
      isSecret: (a) => a.text === PW,
    });
    await c.run({ action: "left_click", coordinate: [10, 20] }, { why: "Focus the search box" });
    await c.run({ action: "type", text: "blue boots" }, { why: "Type the query" });
    await c.run({ action: "type", text: PW });
    const out = await c.finish();
    expect(ran.length).toBe(3);
    expect(out.report.ok).toBe(true);
    expect(JSON.stringify(out.records)).not.toContain(PW);
    expect(JSON.stringify(out.records)).toContain("blue boots");
    expect(JSON.stringify(out.shareable)).not.toContain("blue boots");
  });
});
