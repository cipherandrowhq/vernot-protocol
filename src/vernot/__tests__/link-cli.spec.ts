// `vernot link` (kit/vernot-sdk/bin/link.ts): make, list, read and delete receipt links against a fake Cloud.
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type CliDeps } from "../../../kit/vernot-sdk/bin/vernot";
import { acknowledgeReceiptLink, parseLinkFragment, readReceiptLink } from "../receipts/link";
import { readQr } from "./qrRead";
import { fakeLinkCloud } from "./fakeLinkCloud";

const API = "http://127.0.0.1:9";
const bundle = { vernot_record: 1, envelope: { x: 1 }, manifest: { items: [{ name: "pod.pdf", kind: "file", sha256: "0".repeat(64), size: 3 }, { name: "bol.pdf", kind: "file", sha256: "1".repeat(64), size: 4 }] } };

function setup(env: Record<string, string> = { VERNOT_API_KEY: "vk_test_good" }) {
  const dir = mkdtempSync(join(tmpdir(), "vernot-link-"));
  const file = join(dir, "pod.vernot-record.json");
  writeFileSync(file, JSON.stringify(bundle));
  const cloud = fakeLinkCloud();
  // An empty per user folder, so a key saved on this machine by create-vernot-app --cloud never leaks in.
  const deps: CliDeps = { env: { VERNOT_API_URL: API, VERNOT_CONFIG_DIR: mkdtempSync(join(tmpdir(), "vernot-cfg-")), ...env }, fetch: cloud.fetch as typeof fetch, cwd: dir };
  return { dir, file, cloud, deps };
}
async function run(args: string[], deps: CliDeps) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }, deps);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("vernot link", () => {
  it("uses a saved key only for VERNOT Cloud and this computer; another address needs VERNOT_API_KEY", async () => {
    for (const [url, sent] of [["https://api.vernot.dev", true], [API, true], ["https://preview.example.com", false], ["https://api.vernot.dev@example.com", false]] as const) {
      const s = setup({ VERNOT_API_URL: url });
      writeFileSync(join(s.deps.env!.VERNOT_CONFIG_DIR!, "api-key"), "vk_test_good\n");
      for (const cmd of [["link", "list"], ["exports"], ["pack", "--out", join(s.dir, "p.zip"), "--title", "t", "--receipts", "1"]]) {
        const before = s.cloud.hits.length, r = await run(cmd, s.deps);
        if (sent) expect(s.cloud.hits.length, `${cmd[0]} ${url}`).toBeGreaterThan(before);
        else { expect(r.code, cmd[0]).toBe(2); expect(r.err).toContain("set VERNOT_API_KEY for that address"); expect(s.cloud.hits.length).toBe(before); }
      }
      if (!sent) {
        const r = await run(["link", "list"], { ...s.deps, env: { ...s.deps.env, VERNOT_API_KEY: "vk_test_good" } });
        expect(r.code, r.err).toBe(0);
      }
    }
  });

  it("makes a link that opens on vernot.dev/r/ and decrypts to the bundle", async () => {
    const s = setup();
    const r = await run(["link", s.file, "--owner-domain", "Acme.com", "--note", "POD for load 4471", "--days", "30"], s.deps);
    expect(r.code).toBe(0);
    const url = r.out.split("\n")[0];
    expect(url).toMatch(/^https:\/\/vernot\.dev\/r\/#[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect(r.out).toContain("expires 2027-01-16");
    expect(r.out).not.toContain("vk_test_good");
    const p = parseLinkFragment(new URL(url).hash)!;
    const back = await readReceiptLink({ apiUrl: API, ...p, fetch: s.cloud.fetch });
    expect(back.payload).toEqual({ v: 1, bundle, owner_domain: "acme.com", note: "POD for load 4471" });
    const post = s.cloud.hits.find((h) => h.method === "POST")!;
    expect(post).toMatchObject({ path: "/v1/receipt-links", auth: "Bearer vk_test_good", body: { expires_days: 30 } });
    // The key never reaches Cloud: not in the path, not in the body.
    expect(JSON.stringify(s.cloud.hits)).not.toContain(p.key);
  });

  it("--json for agents, with the webhook secret when --notify-url is given", async () => {
    const s = setup();
    const r = await run(["link", s.file, "--notify-url", "https://hooks.example.com/ack", "--json"], s.deps);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j).toMatchObject({ ok: true, id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), expires_at: expect.any(String), webhook_secret: expect.stringMatching(/^whsec_/) });
    expect(j.url).toContain(j.id);
    expect(s.cloud.hits[0].body.notify_url).toBe("https://hooks.example.com/ack");
  });

  it("--footer writes the HTML, text and QR files next to the bundle", async () => {
    const s = setup();
    const r = await run(["link", s.file, "--footer", "--owner-domain", "acme.com"], s.deps);
    expect(r.code).toBe(0);
    const url = r.out.split("\n")[0];
    const html = readFileSync(join(s.dir, "link-footer.html"), "utf8");
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain("acme.com shared a signed record with you.");
    expect(readFileSync(join(s.dir, "link-footer.txt"), "utf8")).toContain(url);
    const svg = readFileSync(join(s.dir, "link-qr.svg"), "utf8");
    expect(svg.startsWith("<svg")).toBe(true);
    // Rebuild the module grid from the SVG path and read it back.
    const n = Number(/viewBox="0 0 (\d+) /.exec(svg)![1]) - 8;
    const m = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
    for (const [, x, y] of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) m[Number(y) - 4][Number(x) - 4] = true;
    expect(readQr(m).text).toBe(url);
    expect(r.out).toContain("link-footer.html");
  });

  it("list shows counts; status reads acknowledgement names with the key in the link; delete removes it", async () => {
    const s = setup();
    const url = (await run(["link", s.file], s.deps)).out.split("\n")[0];
    const p = parseLinkFragment(new URL(url).hash)!;
    let st = await run(["link", "status", url], s.deps);
    expect(st).toMatchObject({ code: 0 });
    expect(st.out).toContain("2 files, made 2026-12-17");
    expect(st.out).toContain("not acknowledged yet");
    await acknowledgeReceiptLink({ apiUrl: API, ...p, name: "Dana at Bolt Logistics", fetch: s.cloud.fetch });
    await acknowledgeReceiptLink({ apiUrl: API, ...p, fetch: s.cloud.fetch });

    const ls = await run(["link", "list"], s.deps);
    expect(ls.code).toBe(0);
    expect(ls.out).toContain(`${p.id}  made 2026-12-17  expires 2027-03-17  2 acknowledgements, last 2026-12-18`);
    const lj = JSON.parse((await run(["link", "list", "--json"], s.deps)).out);
    expect(lj.links[0]).toMatchObject({ id: p.id, acks: 2 });

    st = await run(["link", "status", url], s.deps);
    expect(st.out).toContain("acknowledged 2 times:");
    expect(st.out).toContain("2026-12-18T00:00:00.000Z  Dana at Bolt Logistics");
    expect(st.out).toContain("(no name given)");
    const sj = JSON.parse((await run(["link", "status", url, "--json"], s.deps)).out);
    expect(sj).toMatchObject({ ok: true, id: p.id, files: ["pod.pdf", "bol.pdf"], acks: [{ name: "Dana at Bolt Logistics" }, { name: null }] });

    const del = await run(["link", "delete", url], s.deps);
    expect(del).toMatchObject({ code: 0, out: `deleted ${p.id}: the link no longer opens` });
    const gone = await run(["link", "status", url], s.deps);
    expect(gone.code).toBe(1);
    expect(gone.err).toContain("no such link");
    expect((await run(["link", "delete", p.id, "--json"], s.deps)).code).toBe(1);
  });

  it("status needs no API key; the others do, and read .vernot/api-key when the env has none", async () => {
    const s = setup({});
    expect((await run(["link", "list"], s.deps)).err).toContain("no API key");
    expect((await run(["link", s.file], s.deps)).code).toBe(2);
    mkdirSync(join(s.dir, ".vernot"));
    writeFileSync(join(s.dir, ".vernot", "api-key"), "vk_test_good\n");
    const r = await run(["link", s.file], s.deps);
    expect(r.code).toBe(0);
    const url = r.out.split("\n")[0];
    expect((await run(["link", "status", url], { ...s.deps, cwd: tmpdir() })).code).toBe(0);
  });

  it("finds the per user key that create-vernot-app --cloud saved, outside the project", async () => {
    const s = setup({});
    expect((await run(["link", "list"], s.deps)).err).toContain("create-vernot-app --cloud");
    writeFileSync(join(s.deps.env!.VERNOT_CONFIG_DIR!, "api-key"), "vk_test_good\n");
    // A key file planted in the project (a cloned repo) does not win over the person's own key.
    mkdirSync(join(s.dir, ".vernot"));
    writeFileSync(join(s.dir, ".vernot", "api-key"), "vk_test_wrong\n");
    const r = await run(["link", s.file], s.deps);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("vk_test_good");
  });

  it("a key Cloud refuses is exit 1 with a plain reason", async () => {
    const s = setup({ VERNOT_API_KEY: "vk_test_wrong" });
    const r = await run(["link", s.file], s.deps);
    expect(r).toMatchObject({ code: 1, err: "cannot make the link: VERNOT Cloud did not accept the API key" });
    const j = await run(["link", "list", "--json"], s.deps);
    expect(j.code).toBe(1);
    expect(JSON.parse(j.out)).toMatchObject({ ok: false, error: "unauthorized", status: 401 });
  });

  it("refuses bad usage with exit 2 and never calls Cloud", async () => {
    const s = setup();
    writeFileSync(join(s.dir, "not-a-bundle.json"), JSON.stringify({ hello: 1 }));
    const cases: Array<[string[], RegExp]> = [
      [["link"], /usage/],
      [["link", s.file, "extra"], /usage/],
      [["link", join(s.dir, "missing.json")], /cannot read/],
      [["link", join(s.dir, "not-a-bundle.json")], /not a record bundle/],
      [["link", s.file, "--days", "0"], /--days/],
      [["link", s.file, "--days", "401"], /--days/],
      [["link", s.file, "--days", "1.5"], /--days/],
      [["link", s.file, "--notify-url", "http://hooks.example.com"], /https/],
      [["link", s.file, "--note", "x".repeat(501)], /--note/],
      [["link", s.file, "--owner-domain", "not a domain"], /--owner-domain/],
      [["link", s.file, "--trust", "t.json"], /unknown option --trust for link/],
      [["link", "list", "--footer"], /only for making a link/],
      [["link", "list", "x"], /usage/],
      [["link", "status"], /usage/],
      [["link", "status", "https://vernot.dev/r/"], /whole link/],
      [["link", "delete", "nope"], /link id/],
    ];
    for (const [args, re] of cases) {
      const r = await run(args, s.deps);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.err, args.join(" ")).toMatch(re);
    }
    expect(s.cloud.hits).toHaveLength(0);
    expect(existsSync(join(s.dir, "link-footer.html"))).toBe(false);
  });

  it("refuses a plain http API URL that is not localhost", async () => {
    const s = setup({ VERNOT_API_KEY: "vk_test_good", VERNOT_API_URL: "http://api.example.com" });
    const r = await run(["link", "list"], s.deps);
    expect(r).toMatchObject({ code: 2, err: "VERNOT_API_URL must be https" });
  });
});
