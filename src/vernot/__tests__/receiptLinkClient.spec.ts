// Receipt links from the sender's side: list, delete, the email footer and its QR code (receipts/link.ts, linkFooter.ts, qr.ts).
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  createReceiptLink, readReceiptLink, acknowledgeReceiptLink, listReceiptLinks, deleteReceiptLink, receiptLinkFooter,
} from "../index";
import { qrMatrix, qrSvg } from "../receipts/qr";
import { readQr } from "./qrRead";
import { fakeLinkCloud } from "./fakeLinkCloud";

const bundle = { vernot_record: 1, envelope: { x: 1 }, manifest: { items: [{ name: "pod.pdf", kind: "file", sha256: "0".repeat(64), size: 3 }] } } as never;
const apiUrl = "https://api.example.test";
const apiKey = "vk_test_good";

describe("listReceiptLinks and deleteReceiptLink", () => {
  it("lists the account's links with ack counts, sending the key as a Bearer token", async () => {
    const c = fakeLinkCloud();
    expect(await listReceiptLinks({ apiUrl, apiKey, fetch: c.fetch })).toEqual({ links: [] });
    const a = await createReceiptLink({ apiUrl: apiUrl + "/", apiKey, bundle, fetch: c.fetch });
    await createReceiptLink({ apiUrl, apiKey, bundle, fetch: c.fetch, expiresDays: 7 });
    await acknowledgeReceiptLink({ apiUrl, id: a.id, key: a.key, name: "Dana", fetch: c.fetch });
    await acknowledgeReceiptLink({ apiUrl, id: a.id, key: a.key, fetch: c.fetch });
    const { links } = await listReceiptLinks({ apiUrl, apiKey, fetch: c.fetch });
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ id: a.id, acks: 2, last_ack_at: "2026-12-18T01:00:00.000Z" });
    expect(links[1]).toMatchObject({ acks: 0, last_ack_at: null });
    const list = c.hits.filter((h) => h.method === "GET" && h.path === "/v1/receipt-links");
    expect(list.every((h) => h.auth === `Bearer ${apiKey}`)).toBe(true);
  });

  it("drops malformed rows and refuses a reply with no list", async () => {
    const f = async () => new Response(JSON.stringify({ links: [{ id: "short" }, { id: "A".repeat(22), created_at: "c", expires_at: "e", acks: "x" }] }));
    expect((await listReceiptLinks({ apiUrl, apiKey, fetch: f })).links).toEqual([{ id: "A".repeat(22), created_at: "c", expires_at: "e", acks: 0, last_ack_at: null }]);
    await expect(listReceiptLinks({ apiUrl, apiKey, fetch: async () => new Response("{}") })).rejects.toThrow("no list");
  });

  it("a refused key throws with the status and code", async () => {
    const c = fakeLinkCloud();
    await expect(listReceiptLinks({ apiUrl, apiKey: "wrong", fetch: c.fetch })).rejects.toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("deletes a link: it stops opening", async () => {
    const c = fakeLinkCloud();
    const a = await createReceiptLink({ apiUrl, apiKey, bundle, fetch: c.fetch });
    expect((await readReceiptLink({ apiUrl, id: a.id, key: a.key, fetch: c.fetch })).payload.bundle).toEqual(bundle);
    expect(await deleteReceiptLink({ apiUrl, apiKey, id: a.id, fetch: c.fetch })).toEqual({ deleted: true });
    expect(c.hits.at(-1)).toMatchObject({ method: "DELETE", path: `/v1/receipt-links/${a.id}`, auth: `Bearer ${apiKey}` });
    await expect(readReceiptLink({ apiUrl, id: a.id, key: a.key, fetch: c.fetch })).rejects.toMatchObject({ status: 404 });
    await expect(deleteReceiptLink({ apiUrl, apiKey, id: "../etc", fetch: c.fetch })).rejects.toThrow("bad id");
  });
});

describe("QR code", () => {
  const url = `https://vernot.dev/r/#${"A".repeat(22)}.${"B".repeat(43)}`;

  it("reads back exactly: format bits, zero Reed Solomon syndromes in every block, byte payload", () => {
    const texts = [url, "a", "Hello, wörld! 你好", "x".repeat(300), "y".repeat(1200), "z".repeat(2331)];
    for (let i = 0; i < 20; i++) texts.push(`https://vernot.dev/r/#${"abcdefghijklmnopqrstuv".slice(i)}${"0".repeat(i)}.${"k".repeat(43)}`);
    for (const t of texts) expect(readQr(qrMatrix(t)).text).toBe(t);
    expect(readQr(qrMatrix("z".repeat(2331))).version).toBe(40);
    expect(() => qrMatrix("z".repeat(2332))).toThrow("too long");
  });

  it("one flipped data module fails the reader (the reader corrects nothing)", () => {
    const m = qrMatrix(url);
    m[m.length - 1][m.length - 1] = !m[m.length - 1][m.length - 1];
    expect(() => readQr(m)).toThrow(/syndrome|byte mode/);
  });

  it("a receipt link fits version 6 and stays the same (checked once with jsQR)", () => {
    const m = qrMatrix(url);
    expect(m.length).toBe(41);
    const rows = m.map((r) => r.map((b) => (b ? 1 : 0)).join("")).join("\n");
    expect(createHash("sha256").update(rows).digest("hex")).toBe("6f10687f4c10c6a66696fb602411b0e782064fcaabf49b0e1200e76ff1d53779");
  });

  it("the SVG has a quiet zone and escapes its label", () => {
    const s = qrSvg("hi", { label: `a"<b>`, size: 120 });
    expect(s).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 29 29" width="120" height="120"/);
    expect(s).toContain('aria-label="a&quot;&lt;b&gt;"');
    expect(s).not.toContain("<b>");
  });
});

describe("receiptLinkFooter", () => {
  const url = `https://vernot.dev/r/#${"A".repeat(22)}.${"B".repeat(43)}`;

  it("gives a table, plain text and a QR of the same link", () => {
    const f = receiptLinkFooter(url, { sender: "Acme Freight" });
    expect(f.html.startsWith('<table role="presentation"')).toBe(true);
    expect(f.html).toContain(`href="${url}"`);
    expect(f.html).toContain("Acme Freight shared a signed record with you.");
    expect(f.html).toContain("Free, no account needed.");
    expect(f.text).toBe(`Acme Freight shared a signed record with you.\nCheck this record and let Acme Freight know you got it: ${url}\nFree, no account needed.\n`);
    expect(f.html).not.toMatch(/<svg|<script|<style|class=/);
    const path = /<path d="([^"]+)"/.exec(f.qrSvg)![1];
    expect(path).toBe(/<path d="([^"]+)"/.exec(qrSvg(url))![1]);
    expect(readQr(qrMatrix(url)).text).toBe(url);
  });

  it("no sender: neutral words", () => {
    const f = receiptLinkFooter(url);
    expect(f.text).toContain("A signed record came with this message.");
    expect(f.text).toContain("let the sender know");
  });

  it("copy has no dashes in prose", () => {
    for (const f of [receiptLinkFooter(url), receiptLinkFooter(url, { sender: "x" })]) {
      expect(f.text.replace(url, "")).not.toMatch(/[\u2014\u2013-]/);
      expect(f.html.replace(url, "").replace(/<[^>]+>/g, "")).not.toMatch(/[\u2014\u2013-]/);
    }
  });

  it("escapes the sender and keeps it on one line", () => {
    const f = receiptLinkFooter(url, { sender: `<img src=x onerror=alert(1)>\n"Bob" & 'Co'` });
    expect(f.html).not.toContain("<img");
    expect(f.html).toContain("&lt;img src=x onerror=alert(1)&gt; &quot;Bob&quot; &amp; &#39;Co&#39;");
    expect(f.text.split("\n")[0]).toBe(`<img src=x onerror=alert(1)> "Bob" & 'Co' shared a signed record with you.`);
  });

  it("refuses anything that is not an https receipt link", () => {
    for (const bad of ["nope", `http://vernot.dev/r/#${"A".repeat(22)}.${"B".repeat(43)}`, "https://vernot.dev/r/", `javascript:alert(1)//#${"A".repeat(22)}.${"B".repeat(43)}`]) {
      expect(() => receiptLinkFooter(bad)).toThrow(TypeError);
    }
  });
});
