// The workflow step that the n8n and Activepieces kits bundle (kit/shared/agreementStep.ts), against the fake mailbox.
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agreementStep } from "../../shared/agreementStep";
import { agreements } from "../../../src/vernot/agreements";
import { createIdentity } from "../../../src/vernot/sdk";
import { fakeJobCloud } from "../../../src/vernot/__tests__/fakeJobCloud";

const seeds = [21, 22].map((n) => new Uint8Array(32).fill(n)), [store, shop] = await Promise.all(seeds.map((seed) => createIdentity({ seed })));
const keyText = (n: number) => JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: seeds[n].reduce((s, b) => s + b.toString(16).padStart(2, "0"), "") });
const folder = () => mkdtempSync(join(tmpdir(), "step-"));

async function agreed(needsPhoto = false) {
  const cloud = fakeJobCloud(), base = { fetch: cloud.fetch as typeof fetch, apiUrl: "https://cloud.test" };
  const buyer = agreements({ identity: store, seed: seeds[0], folder: folder(), apiKey: "k", monthlyLimit: "100.00 USD", ...base }), worker = agreements({ identity: shop, seed: seeds[1], folder: folder(), ...base });
  const o = await buyer.offer({ to: shop.keyId, title: "Translate a page", steps: [{ id: "translate", what: "Translate it", price: "40.00 USD", ...(needsPhoto ? { files: ["page"] } : {}) }], finishBy: new Date(Date.now() + 3_600_000).toISOString() });
  const { id } = await worker.answer(o.link!, "accept", { trust: store.keyId });
  await buyer.read(id);
  return { cloud, base, buyer, worker, id, shared: o.link!, theirs: buyer.privateLink(id), ours: worker.privateLink(id) };
}

describe("one step of an agreement, with nothing kept between steps", () => {
  it("does the work with one private link and checks it with the other, to the end", async () => {
    const x = await agreed(true), work = { link: x.ours, ...x.base }, pay = { link: x.theirs, ...x.base };
    expect(await agreementStep(work, { do: "read" })).toMatchObject({ you: "worker", status: "working", okay_to_pay: false });
    expect((await agreementStep(work, { do: "start", step: "translate", price: "40.00 USD" })).steps[0].status).toBe("started");
    await expect(agreementStep(work, { do: "submit", step: "translate", price: "40.00 USD" })).rejects.toThrow(/page/);
    const handed = await agreementStep(work, { do: "submit", step: "translate", price: "40.00 USD", result: { words: 300 }, files: { page: new TextEncoder().encode("Hallo") } });
    expect(handed.steps[0]).toMatchObject({ status: "to_check", files: [{ label: "page" }] });
    const again = x.cloud.rooms.values().next().value!.items.length;
    await agreementStep(work, { do: "submit", step: "translate", price: "40.00 USD", result: { words: 300 }, files: { page: new TextEncoder().encode("Hallo") } });
    expect(x.cloud.rooms.values().next().value!.items.length, "run twice, signed once").toBe(again);
    await agreementStep(pay, { do: "check", step: "translate", right: true, how: "Read it" });
    await agreementStep(work, { do: "finish" });
    // A private link brought the buyer's key: a person looks before money moves, and paid can't be signed.
    const end = await agreementStep(pay, { do: "confirm" });
    expect(end).toMatchObject({ status: "confirmed", okay_to_pay: false, payment: { status: "held", amount: "40.00 USD" } });
    await expect(agreementStep(pay, { do: "paid", text: "tr_1" })).rejects.toThrow(/person looks/);
    // With the buyer's own agent key it is okay to pay, once.
    const own = { link: x.shared, agentKey: keyText(0), apiKey: "k", ...x.base };
    expect(await agreementStep(own, { do: "read" })).toMatchObject({ okay_to_pay: true, payment: { status: "okay", idempotencyKey: expect.any(String) } });
    expect((await agreementStep(own, { do: "paid", text: "tr_1" })).okay_to_pay).toBe(false);
    await expect(agreementStep(own, { do: "paid", text: "tr_2" })).rejects.toThrow(/already signed/);
    expect((await agreementStep(work, { do: "received", text: "bank 7" })).payment?.status).toBe("received");
    // Both agents' own folders agree with what the workflows signed.
    expect([(await x.buyer.read(x.id)).status, (await x.worker.read(x.id)).status]).toEqual(["confirmed", "confirmed"]);
  }, 60_000);

  it("with the agent's own key and an API key, a stopped agent approves nothing", async () => {
    const x = await agreed(), work = { link: x.ours, ...x.base }, asked: string[] = [];
    await agreementStep(work, { do: "start", step: "translate", price: "40.00 USD" });
    await agreementStep(work, { do: "submit", step: "translate", price: "40.00 USD" });
    const stopped = (async (u: string, i?: RequestInit) => {
      if (!String(u).includes("/v1/agreements/limits")) return x.cloud.fetch(u, i);
      asked.push(new Headers(i?.headers).get("authorization") ?? "");
      return Response.json({ error: "agent_stopped", message: "A person stopped this agent" }, { status: 403 });
    }) as typeof fetch;
    const own = { link: x.shared, agentKey: keyText(0), apiKey: " key ", apiUrl: x.base.apiUrl, fetch: stopped };
    await expect(agreementStep(own, { do: "check", step: "translate", right: true, how: "Read it" })).rejects.toThrow(/stopped/);
    expect(asked[0]).toBe("Bearer key");
    expect((await agreementStep(own, { do: "read" })).steps[0].status).toBe("to_check");
  });

  it("signs nothing from a shared link when nobody can say whether it is whole", async () => {
    const x = await agreed(), n = x.cloud.rooms.values().next().value!.items.length;
    await expect(agreementStep({ link: x.shared, agentKey: keyText(1), apiKey: "k", ...x.base }, { do: "start", step: "translate", price: "40.00 USD" })).rejects.toThrow(/private link/);
    await expect(agreementStep({ link: x.shared, agentKey: keyText(0), ...x.base }, { do: "note", text: "Hello" })).rejects.toThrow(/add the API key/);
    expect(x.cloud.rooms.values().next().value!.items.length).toBe(n);
  });

  it("never gives the link, a key or the code back", async () => {
    const x = await agreed();
    for (const link of [x.shared, x.ours, x.theirs]) {
      const out = JSON.stringify(await agreementStep({ link, ...x.base }, { do: "read" }));
      expect(out).not.toContain("#");
      for (const part of link.split("#")[1].split(".").slice(1)) expect(out).not.toContain(part.slice(1));
    }
  });

  it("a stranger may look with the link and sign nothing", async () => {
    const x = await agreed(), items = () => x.cloud.rooms.values().next().value!.items.length, n = items();
    expect(await agreementStep({ link: x.shared, ...x.base }, { do: "read" })).toMatchObject({ you: "neither", okay_to_pay: false });
    await expect(agreementStep({ link: x.shared, ...x.base }, { do: "start", step: "translate", price: "40.00 USD" })).rejects.toThrow(/no key in it/);
    const other = JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: "33".repeat(32) });
    await expect(agreementStep({ link: x.shared, agentKey: other, ...x.base }, { do: "start", step: "translate", price: "40.00 USD" })).rejects.toThrow(/signed nothing here/);
    await expect(agreementStep({ link: "https://acme.com", ...x.base }, { do: "read" })).rejects.toThrow(/not the link/);
    expect(items()).toBe(n);
  });

  it("the buyer can't do the worker's step, more than agreed is refused, and a wrong result goes back", async () => {
    const x = await agreed(), work = { link: x.ours, ...x.base }, pay = { link: x.theirs, ...x.base };
    await expect(agreementStep(pay, { do: "start", step: "translate", price: "40.00 USD" })).rejects.toThrow();
    await expect(agreementStep(work, { do: "start", step: "translate", price: "41.00 USD" })).rejects.toThrow();
    await agreementStep(work, { do: "submit", step: "translate", price: "40.00 USD", result: "?" });
    expect((await agreementStep(pay, { do: "check", step: "translate", right: false, how: "Half is missing" })).steps[0].status).toBe("failed");
    await expect(agreementStep(pay, { do: "check", step: "translate", right: true, how: " " })).rejects.toThrow(/How you know/);
  });

  it("two workflows at the same moment do not contradict each other", async () => {
    const x = await agreed(), work = { link: x.ours, ...x.base };
    const r = await Promise.allSettled([agreementStep(work, { do: "start", step: "translate", price: "40.00 USD" }), agreementStep(work, { do: "start", step: "translate", price: "39.00 USD" })]);
    expect(r.filter((y) => y.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect((await x.buyer.read(x.id)).status).toBe("working");
    expect((await x.buyer.read(x.id)).two_stories_by).toBeUndefined();
  }, 30_000);

  it("no answer after signing is an error, and running it again works", async () => {
    const x = await agreed(), link = x.ours;
    let cut = true;
    const flaky = (async (u: string, i: RequestInit = {}) => { if (cut && i.method === "POST" && /items$/.test(new URL(u).pathname)) throw new TypeError("fetch failed"); return x.cloud.fetch(u, i); }) as typeof fetch;
    await expect(agreementStep({ link, apiUrl: "https://cloud.test", fetch: flaky }, { do: "start", step: "translate", price: "40.00 USD" })).rejects.toThrow(/did not answer/);
    cut = false;
    expect((await agreementStep({ link, apiUrl: "https://cloud.test", fetch: flaky }, { do: "start", step: "translate", price: "40.00 USD" })).steps[0].status).toBe("started");
  }, 60_000);
});

describe("the built piece's agreement actions", () => {
  it("does a step, hands in its file, and the other side checks it", async () => {
    const { vernot } = createRequire(import.meta.url)("../dist/index.js"), x = await agreed(true), auth = { type: "CUSTOM_AUTH", props: { agentKey: keyText(0), apiKey: "k", apiUrl: "https://cloud.test" } };
    const run = (name: string, propsValue: object) => vernot.getAction(name).run({ auth, propsValue });
    vi.stubGlobal("fetch", x.cloud.fetch);
    try {
      expect((await run("start_agreement_step", { link: x.ours, step: "translate", price: "40.00 USD", details: {} })).steps[0].status).toBe("started");
      expect((await run("hand_in_agreement_step", { link: x.ours, step: "translate", price: "40.00 USD", result: { words: 3 }, files: [{ label: "page", file: { filename: "p.txt", data: Buffer.from("Hallo") } }] })).steps[0].status).toBe("to_check");
      expect((await run("check_agreement_result", { link: x.shared, step: "translate", right: true, how: "Read it" })).steps[0].status).toBe("ok");
      await run("update_agreement", { link: x.ours, what: "finish" });
      expect((await run("update_agreement", { link: x.shared, what: "confirm" })).okay_to_pay).toBe(true);
      expect((await run("update_agreement", { link: x.shared, what: "paid", text: "tr_9" })).okay_to_pay).toBe(false);
      expect((await run("read_agreement", { link: x.ours })).payment.status).toBe("sent");
      await expect(run("update_agreement", { link: x.ours, what: "note" })).rejects.toThrow(/text is empty/i);
    } finally { vi.unstubAllGlobals(); }
  }, 60_000);
});
