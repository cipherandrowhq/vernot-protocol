// A yes always says whom the offer was expected from, also when something else was signed first.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { rmSync, readdirSync } from "node:fs";
import { iso, own, H, T0, trust, two } from "./rt/kit";
const sent = async () => { const t = two(), o = await t.buyer.offer({ ...own("5.00 USD"), finishBy: iso(T0 + 24 * H) }); return { t, id: o.id, link: o.link! }; };

describe("whom an offer is from, before a yes", () => {
  it("asking first is no way around it, by id or by link", async () => {
    const { t, id, link } = await sent();
    await t.worker.answer(link, "ask", { reason: "Friday?" });
    await expect(t.worker.answer(id, "accept")).rejects.toThrow(/trust/);
    await expect(t.worker.answer(link, "accept")).rejects.toThrow(/trust/);
    await expect(t.worker.answer(id, "accept", { trust: "0".repeat(64) })).rejects.toThrow(/not by the one you trust/);
    expect((await t.worker.read(id)).status).toBe("offered");
    expect((await t.worker.answer(id, "accept", trust)).status).toBe("working");
  });
  it("said once is enough, and a wrong website is refused later too", async () => {
    const { t, id, link } = await sent();
    await t.worker.answer(link, "ask", { reason: "Friday?", ...trust });
    await expect(t.worker.answer(id, "accept", { website: "other.com" })).rejects.toThrow(/other\.com/);
    expect((await t.worker.answer(id, "accept")).status).toBe("working");
  });
  it("a lost folder does not make an earlier question count as having said it", async () => {
    const { t, link } = await sent();
    await t.worker.answer(link, "ask", { reason: "Friday?" });
    const d = t.wo.folder; for (const f of readdirSync(d)) rmSync(`${d}/${f}`, { recursive: true, force: true });
    await expect(t.worker.answer(link, "accept")).rejects.toThrow(/trust/);
  });
});
