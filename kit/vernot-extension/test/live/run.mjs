// Loads the built extension in a real Chromium, signs a page through the popup, and checks the file it downloads.
// The test copy adds one host permission, because only a person's click on the toolbar grants activeTab.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const shots = process.env.SHOTS, tmp = mkdtempSync(join(tmpdir(), "vx-")), ext = join(tmp, "ext");
cpSync(fileURLToPath(new URL("../../dist", import.meta.url)), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json")));
manifest.host_permissions = ["http://127.0.0.1/*"];
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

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
  const page = await ctx.newPage(), errors = [];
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
  const del = helper.locator("#list li button").nth(1);
  await del.click();
  check("the first click on Delete only asks", await helper.locator("#list li").count() === 2);
  await del.click();
  await helper.waitForFunction(() => document.querySelectorAll("#list li").length === 1);
  check("the second click deletes", true);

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
