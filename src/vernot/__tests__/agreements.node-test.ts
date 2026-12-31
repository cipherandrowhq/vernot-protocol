// The short way in, with real files and a mailbox in memory.
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agreements, readMoney, templateFields, type AgreementsOptions } from "../agreements";
import { checkJobFile } from "../jobFile";
import { createIdentity } from "../sdk";
import { fakeJobCloud } from "./fakeJobCloud";

const [buyerId, workerId, strangerId] = await Promise.all([1, 2, 3].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) })));
const folder = () => mkdtempSync(join(tmpdir(), "agr-"));
const soon = () => new Date(Date.now() + 86_400_000).toISOString();
const photo = join(folder(), "door.jpg"); writeFileSync(photo, "a photo");
function two(b: Partial<AgreementsOptions> = {}, w: Partial<AgreementsOptions> = {}) {
  const cloud = fakeJobCloud(), base = { fetch: cloud.fetch, apiUrl: "https://cloud.test" };
  const bo = { identity: buyerId, folder: folder(), apiKey: "vk_test_x", monthlyLimit: "100.00 USD", ...base, ...b } as AgreementsOptions & { folder: string }, wo = { identity: workerId, folder: folder(), ...base, ...w } as AgreementsOptions & { folder: string };
  return { cloud, bo, wo, buyer: agreements(bo), worker: agreements(wo) };
}
const delivery = { to: workerId.keyId, template: "delivery", details: { order: "1042", from: "Unit 3", to: "Suite 4B" }, price: "48.00 USD" };

describe("agreements in a few calls", () => {
  it("runs from offer to paid, each call from a fresh start, and saves a file that checks itself", async () => {
    const { buyer, worker } = two(), offer = await buyer.offer({ ...delivery, finishBy: soon() });
    expect(offer).toMatchObject({ status: "offered", you: "buyer", most: "48.00 USD" });
    // Looking signs nothing and leaves nothing here.
    expect(await worker.read(offer.link!)).toMatchObject({ status: "offered", you: "worker", who: { key_id: buyerId.keyId, confirmed: false } });
    expect(await worker.list()).toEqual([]);
    await expect(worker.answer(offer.link!, "accept")).rejects.toThrow(/no website confirms/);
    const { id } = await worker.answer(offer.link!, "accept", { trust: buyerId.keyId });
    expect((await worker.answer(id, "accept")).status).toBe("working");
    await worker.submit(id, "pickup", { result: { parcels: 1 } });
    await expect(worker.submit(id, "dropoff", { files: { photo } })).rejects.toThrow(/up to 48.00 USD/);
    await worker.submit(id, "dropoff", { price: "48.00 USD", files: { photo } });
    // Asked again, it changes nothing.
    expect((await worker.submit(id, "dropoff", { price: "48.00 USD", files: { photo } })).steps[1].status).toBe("to_check");
    // A photo alone is not enough for money.
    expect((await buyer.read(id)).payment?.status).toBe("not_yet");
    await buyer.check(id, "dropoff", { ok: true, how: "Scanned at the desk" });
    await worker.move(id, "finish");
    const owed = await buyer.read(id);
    expect(owed.payment).toMatchObject({ status: "okay", amount: "48.00 USD", idempotencyKey: `vernot-job-${id}` });
    expect(owed.next.join()).toMatch(/Confirm/);
    await buyer.move(id, "confirm"); await buyer.move(id, "confirm");
    await buyer.move(id, "paid", { text: "ch_123" });
    expect((await worker.move(id, "received")).payment?.status).toBe("received");
    const file = join(folder(), "a.json");
    await buyer.save(id, file);
    expect(await checkJobFile(JSON.parse(readFileSync(file, "utf8")))).toMatchObject({ ok: true, state: { status: "confirmed" }, keys: { buyer: buyerId.keyId, worker: workerId.keyId } });
    await expect(buyer.save(id, file)).rejects.toThrow(/EEXIST/);
  });

  it("the agent cannot raise its own limit, and a repeated offer is one offer", async () => {
    const finishBy = soon(), { buyer, bo } = two(), a = await buyer.offer({ ...delivery, finishBy });
    expect((await buyer.offer({ ...delivery, finishBy })).id).toBe(a.id);
    await buyer.offer({ ...delivery, details: { ...delivery.details, order: "1043" }, finishBy });
    await expect(buyer.offer({ ...delivery, details: { ...delivery.details, order: "1044" }, finishBy })).rejects.toThrow(/over the limit a person set: 100.00 USD a month, 96.00 USD/);
    await expect(buyer.offer({ ...delivery, price: "1.00 EUR", finishBy })).rejects.toThrow(/limit is in USD/);
    await expect(agreements({ ...bo, folder: folder(), monthlyLimit: undefined }).offer({ ...delivery, finishBy })).rejects.toThrow(/nobody has set/);
  });

  it("two offers at the same moment from two programs cannot both slip under the limit", async () => {
    const finishBy = soon(), { bo } = two({ monthlyLimit: "50.00 USD" });
    const r = await Promise.allSettled(["1", "2", "3"].map((order) => agreements(bo).offer({ ...delivery, details: { ...delivery.details, order }, finishBy })));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(existsSync(join(bo.folder, "in-use.lock"))).toBe(false);
  });

  it("works with no connection, sends it later, and takes over a lock its program left behind", async () => {
    const { cloud, buyer, worker, wo } = two(), offer = await buyer.offer({ ...delivery, finishBy: soon() }), { id } = await worker.answer(offer.link!, "accept", { trust: buyerId.keyId });
    cloud.down = true;
    expect(await worker.submit(id, "pickup", { result: { parcels: 1 } })).toMatchObject({ mailbox: "no_answer", steps: [{ status: "ok" }, { status: "waiting" }] });
    writeFileSync(join(wo.folder, "in-use.lock"), "999999999.x");
    await agreements(wo).submit(id, "dropoff", { price: "48.00 USD", files: { photo } });
    cloud.down = false;
    expect((await buyer.read(id)).steps[0].status).toBe("waiting");
    expect((await agreements(wo).read(id)).mailbox).toBeUndefined();
    expect((await buyer.read(id)).steps.map((s) => s.status)).toEqual(["ok", "to_check"]);
  });

  it("a result with something missing is refused unsigned and can be given again", async () => {
    const { buyer, worker } = two(), offer = await buyer.offer({ ...delivery, finishBy: soon() }), { id } = await worker.answer(offer.link!, "accept", { trust: buyerId.keyId });
    await worker.submit(id, "pickup");
    await worker.start(id, "dropoff", { price: "48.00 USD" });
    await expect(worker.submit(id, "dropoff")).rejects.toThrow(/missing_proof.*photo/);
    expect((await worker.submit(id, "dropoff", { files: { photo } })).steps[1].status).toBe("to_check");
  });

  it("own steps, in words, are only owed once the buyer checked them", async () => {
    const { buyer, worker } = two(), offer = await buyer.offer({ to: workerId.keyId, title: "Clean the data", steps: [{ id: "clean", what: "Remove the doubles", price: "20.00 USD" }], price: "20.00 USD", finishBy: soon() });
    const { id } = await worker.answer(offer.link!, "accept", { trust: buyerId.keyId });
    await worker.submit(id, "clean", { price: "20.00 USD", result: { rows: 10 } });
    await buyer.check(id, "clean", { ok: false, reason: "Still doubles" });
    expect((await worker.read(id)).steps[0]).toMatchObject({ status: "failed", refused: "Still doubles" });
    // A try that did not work keeps what it used, so a second one needs room for it.
    await buyer.move(id, "end_early", { price: "5.00 USD", text: "Let us stop" });
    expect((await worker.read(id)).asks?.[0]).toMatch(/5\.00 USD\. (They|You) say: "Let us stop/);
    expect(await worker.answer(id, "agree_end")).toMatchObject({ status: "closed", payment: { status: "okay", amount: "5.00 USD" } });
  });

  it("refuses an offer for someone else, a read only link and bad input", async () => {
    const { buyer, wo } = two(), offer = await buyer.offer({ ...delivery, finishBy: soon() });
    await expect(agreements({ ...wo, identity: strangerId, folder: folder() }).answer(offer.link!, "accept", { trust: buyerId.keyId })).rejects.toThrow(/for another key/);
    await expect(buyer.offer({ ...delivery, details: { order: "1" }, finishBy: soon() })).rejects.toThrow(/details\.from: text/);
    await expect(buyer.offer({ ...delivery, details: { ...delivery.details, extra: 1 }, finishBy: soon() })).rejects.toThrow(/no details\.extra/);
    await expect(buyer.offer({ to: workerId.keyId, title: "x", steps: [{ id: "a", what: "b", price: "1.00 USD" }], price: "2.00 USD", finishBy: soon() })).rejects.toThrow(/add up to 1\.00 USD/);
    expect(Object.keys(templateFields())).toHaveLength(5);
  });

  it("reads money exactly", () => {
    expect([readMoney("48.00 USD"), readMoney("0.1 USD"), readMoney("1050 JPY"), readMoney("1.234 KWD")].map((m) => m.amount)).toEqual([4800, 10, 1050, 1234]);
    for (const x of ["0.001 USD", "10.5 JPY", "48", "-1 USD", "1e3 USD", "1,000.00 USD", "48.00 usd"]) expect(() => readMoney(x), x).toThrow();
  });
});
