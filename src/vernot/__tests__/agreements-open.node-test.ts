// Offers for whoever has the link: one tap, or a code as well. And offers sent to a website.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agreements } from "../agreements";
import { checkJobFile } from "../jobFile";
import { BrowserJobs } from "../jobFolder";
import { parseJobLink } from "../jobRoom";
import { fromB64url } from "../receipts/link";
import { createIdentity } from "../sdk";
import { B, H, T0, W, X, folder, iso, own, two } from "./rt/kit";

const by = { finishBy: iso(T0 + 24 * H) }, price = "5.00 USD";
const open = (more = {}) => { const { to: _, ...o } = own(price); return { ...o, ...by, ...more }; };
const said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message);
/** A browser's localStorage. */
function storage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
async function person(t: ReturnType<typeof two>, name = "Sam", kept = storage()) {
  const seed = crypto.getRandomValues(new Uint8Array(32)), { identity: _, folder: __, ...o } = t.wo;
  return agreements({ ...o, identity: await createIdentity({ seed }), seed, person: true, name, folder: new BrowserJobs(kept, "vernot.job.") });
}

describe("an offer for whoever has the link", () => {
  it("a device whose clock is behind is told so, and nothing is signed", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t); t.clock.w = T0 - 3 * 60_000;
    expect(await said(sam.answer(o.link!, "accept", { id: o.id }))).toMatch(/clock on this device is behind.*nothing was signed/);
    t.clock.w = T0; expect((await t.buyer.read(o.id)).status).toBe("offered");
    expect(await sam.answer(o.link!, "accept", { id: o.id })).toMatchObject({ status: "working" });
  });
  it("a person with nothing set up says yes, does the work and is owed the money, and the saved file checks", async () => {
    const t = two(), o = await t.buyer.offer(open({ toName: "Sam's Prints" })), sam = await person(t);
    expect(o).toMatchObject({ open: true, status: "offered", other: { key_id: "", name: "Sam's Prints" } });
    expect(o.code).toBeUndefined();
    const seen = await sam.read(o.link!);
    expect(seen).toMatchObject({ you: "worker", status: "offered", id: o.id }); expect(seen.needs_code).toBeUndefined();
    expect(await sam.answer(o.link!, "accept", { id: seen.id })).toMatchObject({ status: "working", you: "worker" });
    const b = await t.buyer.read(o.id);
    expect(b).toMatchObject({ status: "working", accepted: { by: "person", name: "Sam", meant: "Sam's Prints" } });
    expect([b.open, parseJobLink(b.link!)!.invite]).toEqual([undefined, undefined]);
    await sam.submit(o.id, "s", { price, result: { link: "https://example.com" }, files: { photo: new Uint8Array([1, 2, 3]) } });
    expect((await t.buyer.check(o.id, "s", { ok: true, how: "Looked at it" })).payment).toMatchObject({ status: "okay", amount: price });
    expect((await sam.read(o.id)).payment).toMatchObject({ status: "okay" });
    const f = join(folder(), "a.json"); await t.buyer.save(o.id, f);
    const r = await checkJobFile(JSON.parse(readFileSync(f, "utf8")), { now: () => T0 + H });
    expect([r.ok, r.problems, r.state!.invited?.by]).toEqual([true, [], "person"]);
  });

  it("needs the code when there is one, says when it is wrong, and never puts it in the link or the terms", async () => {
    const t = two(), o = await t.buyer.offer(open({ code: true })), sam = await person(t);
    expect(o.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    const seen = await sam.read(o.link!);
    expect(seen.needs_code).toBe(true);
    expect(JSON.stringify(seen) + o.link).not.toContain(o.code!);
    expect(await said(sam.answer(o.link!, "accept"))).toMatch(/needs the code/);
    expect(await said(sam.answer(o.link!, "accept", { code: "AAAA-AAAA" }))).toMatch(/that code is not right/);
    expect((await t.buyer.read(o.id)).status).toBe("offered");
    await sam.answer(o.link!, "accept", { code: o.code!.toLowerCase().replace("-", " ") });
    const b = await t.buyer.read(o.id);
    expect(b).toMatchObject({ status: "working", accepted: { with_code: true } });
    expect(b.code).toBeUndefined();
  });

  it("two people use the link at the same moment: one has the work, the other is told, and nothing of it stays with them", async () => {
    const t = two(), o = await t.buyer.offer(open()), kept = [storage(), storage()], p = [await person(t, "Ann", kept[0]), await person(t, "Ben", kept[1])];
    const r = await Promise.all(p.map((x) => said(x.answer(o.link!, "accept")))), lost = r.findIndex((x) => x !== "yes");
    expect(r.filter((x) => x === "yes")).toHaveLength(1);
    expect(r[lost]).toMatch(/someone else used this link first/);
    expect(await p[lost].list()).toEqual([]);
    expect(await t.buyer.read(o.id)).toMatchObject({ status: "working", accepted: { name: ["Ann", "Ben"][1 - lost] } });
    const late = await person(t, "Cat"), seen = await late.read(o.link!);
    expect([seen.taken, seen.you]).toEqual([true, "neither"]);
    expect(await said(late.answer(o.link!, "accept"))).toMatch(/someone else used this link first/);
    expect((await p[1 - lost].submit(o.id, "s", { price })).steps[0].status).toBe("to_check");
  });

  it("one that said yes with no connection hears later that somebody else was first", async () => {
    let left = 1e9;
    const t = two({}, {}, (f) => async (u, i) => { if ((i?.method ?? "GET") === "POST" && left-- <= 0) throw new TypeError("offline"); return f(u, i); });
    const o = await t.buyer.offer(open()), ann = await person(t, "Ann"), ben = await person(t, "Ben");
    left = 1; // its key goes out, its yes does not
    const v = await ann.answer(o.link!, "accept").catch((e: Error) => e.message);
    left = 1e9;
    expect(v).toMatchObject({ mailbox: "no_answer" });
    await ben.answer(o.link!, "accept");
    expect(await said(ann.read(o.id))).toMatch(/someone else used this link first/);
    expect(await ann.list()).toEqual([]);
    expect(await t.buyer.read(o.id)).toMatchObject({ accepted: { name: "Ben" }, status: "working" });
  });

  it("without the invite part, the link reads but does not accept, and an agent still has to say who it expects", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t), bare = o.link!.replace(/\.i[\w-]{43}$/, "");
    expect((await sam.read(bare)).you).toBe("neither");
    expect(await said(sam.answer(bare, "accept"))).toMatch(/Copy the whole link/);
    expect(await said(t.worker.answer(o.link!, "accept"))).toMatch(/pass it as trust/);
    expect(await t.worker.answer(o.link!, "accept", { trust: B.keyId })).toMatchObject({ status: "working" });
    expect((await t.buyer.read(o.id)).accepted).toEqual({ by: "agent" });
  });

  it("asks for a change before saying yes: both see it, and the first offer can still be accepted by the same one", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t);
    expect(await said(sam.answer(o.link!, "ask"))).toMatch(/what you would change/);
    expect(await sam.answer(o.link!, "ask", { reason: "I can do it by Monday" })).toMatchObject({ status: "offered", notes: [{ by: "worker", text: "I can do it by Monday" }] });
    const b = await t.buyer.read(o.id);
    expect(b).toMatchObject({ status: "offered", notes: [{ text: "I can do it by Monday" }] }); expect(b.next[0]).toMatch(/wrote back/);
    expect((await sam.answer(o.id, "accept")).status).toBe("working");
    expect((await t.buyer.read(o.id)).status).toBe("working");
  });

  it("can be declined, or taken back by the sender, and then nobody can accept it", async () => {
    const t = two(), sam = await person(t), a = await t.buyer.offer(open()), b = await t.buyer.offer(open({ title: "Other" }));
    expect((await sam.answer(a.link!, "decline", { reason: "Too busy" })).status).toBe("declined");
    expect((await t.buyer.read(a.id)).status).toBe("declined");
    expect((await t.buyer.move(b.id, "cancel")).next).toEqual(["It was cancelled, and nothing is owed."]);
    expect(await said(sam.answer(b.link!, "accept"))).toMatch(/took this offer back/);
    expect((await t.buyer.read(b.id)).status).toBe("cancelled");
  });

  it("a private link brings the agreement back on another device, and signs on", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t);
    await sam.answer(o.link!, "accept"); await sam.start(o.id, "s", { price });
    const mine = sam.privateLink(o.id), seed = fromB64url(parseJobLink(mine)!.own!);
    const phone = agreements({ ...t.wo, identity: await createIdentity({ seed }), seed, person: true, folder: new BrowserJobs(storage(), "x.") });
    expect(await phone.takeIn(mine)).toMatchObject({ id: o.id, you: "worker", steps: [{ status: "started" }] });
    expect((await phone.submit(o.id, "s", { price })).steps[0].status).toBe("to_check");
    // The first device goes on from there, without telling two stories.
    expect((await sam.read(o.id)).steps[0].status).toBe("to_check");
    expect((await t.buyer.check(o.id, "s", { ok: true })).payment!.status).toBe("okay");
    expect(() => t.buyer.privateLink(o.id)).toThrow(/no private link/);
  });

  it("gives the same link for the same offer, and another for another company", async () => {
    const t = two(), a = await t.buyer.offer(open({ toName: "A" }));
    expect((await agreements(t.bo).offer(open({ toName: "A" }))).link).toBe(a.link);
    expect((await t.buyer.offer(open({ toName: "B" }))).id).not.toBe(a.id);
    expect((await t.buyer.offer(open({ toName: "A", code: true }))).id).not.toBe(a.id);
  });
});

describe("an offer sent to a website", () => {
  const listed = (keys: object[]) => ({ wrap: (f: (u: string, i?: RequestInit) => Promise<Response>) => async (u: string, i?: RequestInit) => {
    const q = new URL(u); if (!q.pathname.endsWith("/owner-check")) return f(u, i);
    return Response.json(q.searchParams.has("key_id") ? { owner_verified: false } : { owner_domain: "acme.com", keys: q.searchParams.get("domain") === "acme.com" ? keys : [] });
  } });
  it("goes to the one key it lists, or the agent you name", async () => {
    const one = two({}, {}, listed([{ key_id: W.keyId }]).wrap), a = await one.buyer.offer({ ...own(price), ...by, to: "https://www.acme.com/" });
    expect(a.other).toMatchObject({ key_id: W.keyId, website: "acme.com" });
    expect((await one.worker.answer(a.link!, "accept", { trust: B.keyId })).status).toBe("working");
    expect((await agreements(one.bo).list())[0].other.website).toBe("acme.com");
    const many = two({}, {}, listed([{ key_id: X.keyId, agent_id: "sales" }, { key_id: W.keyId, agent_id: "planner" }]).wrap);
    expect(await said(many.buyer.offer({ ...own(price), ...by, to: "acme.com" }))).toMatch(/more than one key.*acme\.com\/sales, acme\.com\/planner/);
    expect(await said(many.buyer.offer({ ...own(price), ...by, to: "acme.com/nobody" }))).toMatch(/no agent called nobody/);
    expect((await many.buyer.offer({ ...own(price), ...by, to: "acme.com/planner" })).other.key_id).toBe(W.keyId);
    expect(await many.buyer.lookup("acme.com")).toEqual([{ key_id: X.keyId, agent: "sales" }, { key_id: W.keyId, agent: "planner" }]);
  });
  it("refuses a website that lists nothing, your own key, a key that was reported, and text that is neither", async () => {
    const t = two({ registry: { resolve: (id: string) => (id === X.keyId ? { revoked_at: iso(T0) } as never : null) } }, {}, listed([]).wrap);
    expect(await said(t.buyer.offer({ ...own(price), ...by, to: "acme.com" }))).toMatch(/lists no keys/);
    expect(await said(t.buyer.offer({ ...own(price), ...by, to: B.keyId }))).toMatch(/your own key/);
    expect(await said(t.buyer.offer({ ...own(price), ...by, to: X.keyId }))).toMatch(/reported lost/);
    expect(await said(t.buyer.offer({ ...own(price), ...by, to: "Bob" }))).toMatch(/is a key id/);
    expect(await t.buyer.list()).toEqual([]);
  });
});
