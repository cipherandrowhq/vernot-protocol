// Loads the built extension in a real Chromium, signs a page through the popup, and checks the file it downloads.
// With VX_API and VX_PAGE (a local copy of the service and of vernot.dev/page/) it also adds a trusted time and opens a link.
// The test copy adds one host permission, because only a person's click on the toolbar grants activeTab.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const shots = process.env.SHOTS, tmp = mkdtempSync(join(tmpdir(), "vx-")), ext = join(tmp, "ext");
cpSync(fileURLToPath(new URL("../../dist", import.meta.url)), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json")));
manifest.host_permissions = ["http://127.0.0.1/*"];
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

const API = process.env.VX_API, PAGE = process.env.VX_PAGE;
if (API) for (const f of readdirSync(ext).filter((f) => f.endsWith(".js"))) {
  writeFileSync(join(ext, f), readFileSync(join(ext, f), "utf8").replaceAll("https://api.vernot.dev", API).replaceAll("https://vernot.dev/page/", PAGE));
}

const chat = "<!doctype html><title>Refund for order A-1042</title><nav>menu</nav><main><p>You: Can I still return the blue jacket?</p><p id=a>Assistant: Yes. You have until 14 January, and the refund is $40.</p></main>";
const site = createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end(chat); });
await new Promise((r) => site.listen(0, "127.0.0.1", r));

let failed = 0;
const check = (name, ok) => { console.log(ok ? "PASS" : "FAIL", name); if (!ok) failed++; };
const ctx = await chromium.launchPersistentContext(join(tmp, "profile"), {
  channel: "chromium", headless: true, acceptDownloads: true, deviceScaleFactor: 2, colorScheme: process.env.SCHEME ?? "light",
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  const page = await ctx.newPage(), errors = [], out = [];
  // Every request that leaves the browser for somewhere other than the test page or the extension's own files.
  ctx.on("request", (r) => { if (/^http/.test(r.url()) && !r.url().startsWith(`http://127.0.0.1:${site.address().port}`)) out.push(r.url()); });
  ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  await page.goto(`http://127.0.0.1:${site.address().port}/`);
  // The extension's id, from Chromium's own list.
  const list = await ctx.newPage();
  await list.goto("chrome://extensions");
  const id = await list.evaluate(() => new Promise((r) => chrome.developerPrivate.getExtensionsInfo((x) => r(x[0].id))));
  const helper = await ctx.newPage();
  await helper.goto(`chrome-extension://${id}/records.html`);
  /** Opens the popup page with the chat as the tab in front. */
  const popup = async () => {
    const p = await ctx.newPage();
    await p.setViewportSize({ width: 360, height: 420 });
    await p.addInitScript(() => {
      const real = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async () => (await real({})).filter((t) => t.url?.startsWith("http://127.0.0.1"));
    });
    await p.goto(`chrome-extension://${id}/popup.html`);
    await p.waitForSelector("[data-view]:not([hidden])");
    await p.waitForTimeout(300);
    return p;
  };
  const save = async (p, name) => { if (shots) await p.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };

  /** The trusted time and the check link, against the service at VX_API. */
  const extras = async () => {
    const log = async () => JSON.parse(await (await fetch(`${API}/log`)).text()), before = (await log()).length;
    const seen = async () => (await log()).slice(before).join("\n");
    let p = await popup();
    await p.check("#timed");
    await save(p, "popup-timed");
    await p.click("#sign");
    await p.waitForSelector("#done:not([hidden])");
    check("the popup shows an outside time", /This copy existed by .* confirmed by 2 outside time services/.test(await p.textContent("#when")));
    await save(p, "popup-done-timed");
    check("only a fingerprint went out for it", /^POST \/v1\/page-time \{"sha256":"[0-9a-f]{64}"\}$/.test(await seen()));
    await p.click("#link");
    await p.waitForSelector("#linked:not([hidden])");
    await save(p, "popup-linked");
    const url = await p.inputValue("#url"), [id, key] = url.split("#")[1].split(".");
    const sent = await seen();
    check("the link's key, the text and the title were never sent", !sent.includes(key) && !/jacket|Refund|A-1042/.test(sent));

    // The other person: no extension, no account.
    const guest = await (await chromium.launch()).newContext({ deviceScaleFactor: 2, colorScheme: process.env.SCHEME ?? "light", acceptDownloads: true });
    guest.on("page", (g) => g.on("pageerror", (e) => errors.push(e.message)));
    const g = await guest.newPage();
    for (const [name, width] of [["desktop", 1280], ["phone", 390]]) {
      await g.setViewportSize({ width, height: 844 });
      await g.goto("about:blank");
      await g.goto(url);
      await g.waitForSelector(".pc-verdict");
      await g.waitForTimeout(600);
      await save(g, `page-${name}`);
      check(`${name}: nothing runs off the side`, await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    const said = await g.textContent("#pc");
    check("a stranger sees the copy, its time and its limits", /Unchanged since it was signed/.test(said) && /This copy existed by/.test(said) && /refund is \$40/.test(said) && /does not show that the site really said it/.test(said));
    const [gd] = await Promise.all([g.waitForEvent("download"), g.click("text=Save the file")]), gf = join(tmp, "guest.json");
    await gd.saveAs(gf);
    await g.click("text=Check another");
    await g.waitForSelector(".pc-drop");
    await save(g, "page-empty-phone");
    await g.setInputFiles(".pc-drop input", { name: "x.vernot.json", mimeType: "application/json", buffer: Buffer.from(readFileSync(gf, "utf8").replace("$40", "$90")) });
    await g.waitForSelector(".pc-verdict.bad");
    await g.waitForTimeout(600);
    await save(g, "page-bad-phone");
    check("a changed file is refused there", true);
    await g.goto("about:blank");
    await g.goto(url.slice(0, -5));
    await g.waitForSelector("text=This link is incomplete");
    await g.goto("about:blank");
    await g.goto(`${url.slice(0, -4)}AAAA`);
    await g.waitForSelector("text=This link is damaged");
    check("a cut or changed link says so", true);

    await helper.reload();
    await helper.waitForSelector("#list li");
    const first = helper.locator("#list li").first();
    await first.locator("button", { hasText: "Share" }).click();
    await helper.waitForSelector(".panel");
    await helper.waitForTimeout(300);
    await save(helper, "records-linked");
    await helper.locator(".panel button", { hasText: "End the link" }).click();
    await helper.waitForSelector(".panel >> text=Make a link");
    await helper.setInputFiles("#file", gf);
    await helper.waitForSelector("#result.good");
    check("the extension shows the outside time on a file too", /This copy existed by/.test(await helper.textContent("#result")));
    check("an ended link is gone", (await fetch(`${API}/v1/page-links/${id}`)).status === 404);

    // An older copy with neither: both can be added later, and deleting the page ends its link.
    const old = () => helper.locator("#list li").nth(1);
    await old().locator("button", { hasText: "Share" }).click();
    await helper.waitForSelector("text=Add the time");
    await helper.waitForTimeout(300);
    await save(helper, "records-share");
    await helper.click("text=Add the time");
    await old().locator(".ok").waitFor();
    check("a trusted time can be added later", true);
    await old().locator("button", { hasText: "Make a link" }).click();
    await old().locator(".url").waitFor();
    const late = (await old().locator(".url").inputValue()).split("#")[1].split(".")[0];
    const gone = old().locator("button", { hasText: "Delete" });
    await gone.click();
    await gone.click();
    await helper.waitForFunction(() => document.querySelectorAll("#list li").length === 1);
    check("deleting a page ends its link", (await fetch(`${API}/v1/page-links/${late}`)).status === 404);

    // No connection: the copy is still signed and saved.
    await ctx.route(`${API}/**`, (r) => r.abort());
    p = await popup();
    await p.check("#timed");
    await p.click("#sign");
    await p.waitForSelector("#done:not([hidden])");
    check("with no connection the copy is still saved, and it says why there is no time", /No trusted time was added/.test(await p.textContent("#no-time")));
    await save(p, "popup-offline");
    await ctx.unroute(`${API}/**`);
    await helper.reload();
    const top = () => helper.locator("#list li").first();
    await top().locator("button", { hasText: "Share" }).click();
    await helper.click("text=Make a link");
    await top().locator(".url").waitFor();
    await ctx.route(`${API}/**`, async (r) => { await new Promise((f) => setTimeout(f, 700)); await r.abort(); });
    const count = await helper.locator("#list li").count();
    await top().locator("button", { hasText: "Delete" }).click();
    await top().locator("button", { hasText: "Delete" }).click();
    await helper.locator("#list li").nth(1).locator("button", { hasText: "Share" }).click();
    await helper.waitForSelector("text=Not deleted: its link could not be ended");
    check("a failed delete says so, even after another click, and keeps the page", await helper.locator("#list li").count() === count);
    await save(helper, "records-not-deleted");
    await guest.browser().close();
  };

  let p = await popup();
  check("shows the chat's text, without the menu", /refund is \$40/.test(await p.textContent("#preview")) && !/menu/.test(await p.textContent("#preview")));
  check("selected text is off with nothing selected", await p.isDisabled("#sel"));
  await save(p, "popup-ready");
  await p.click("#sign");
  await p.waitForSelector("#done:not([hidden])");
  await p.waitForTimeout(500);
  await save(p, "popup-done");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#download")]);
  const file = join(tmp, "proof.vernot.json");
  await dl.saveAs(file);
  const raw = readFileSync(file, "utf8");

  await page.evaluate(() => getSelection().selectAllChildren(document.getElementById("a")));
  p = await popup();
  check("signs only the selected text", await p.isChecked("#sel") && !/blue jacket/.test(await p.textContent("#preview")));
  await p.click("#sign");
  await p.waitForSelector("#done:not([hidden])");

  await helper.reload();
  await helper.waitForSelector("#list li");
  check("both are in the list", await helper.locator("#list li").count() === 2);
  await helper.setInputFiles("#file", file);
  await helper.waitForSelector("#result:not([hidden])");
  check("the downloaded file checks, signed by this browser", /Unchanged since it was signed.*Signed by this browser/s.test(await helper.textContent("#result")));
  await helper.waitForTimeout(300);
  await save(helper, "records");
  await helper.setInputFiles("#file", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(raw.replace("$40", "$90")) });
  await helper.waitForSelector("#result.bad");
  check("a file with $40 changed to $90 is refused", true);
  await helper.waitForTimeout(300);
  await save(helper, "records-bad");
  check("nothing was sent anywhere", out.length === 0);
  const del = helper.locator("#list li button", { hasText: "Delete" }).first();
  await del.click();
  check("the first click on Delete only asks", await helper.locator("#list li").count() === 2);
  await del.click();
  await helper.waitForFunction(() => document.querySelectorAll("#list li").length === 1);
  check("the second click deletes", true);

  if (API) await extras();
  const sdk = await import(process.env.VERNOT_SDK ?? "@vernotprotocol/sdk"), proof = JSON.parse(raw);
  check("the file also checks with the public SDK", (await sdk.verifyTrail(proof.records, [sdk.keyRecordFromJson(proof.publicKey)])).ok);
  await page.close();
  p = await popup();
  check("says so when there is nothing to read", await p.isVisible("#blocked"));
  await save(p, "popup-blocked");
  check("no script errors", errors.length === 0);
  if (errors.length) console.log(errors);
} finally {
  await ctx.close();
  site.close();
}
process.exit(failed ? 1 : 0);
