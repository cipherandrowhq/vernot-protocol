// The page a shared receipt link opens: what it says, what it lets you download, and what a hostile sender can't do.
// Real signatures from harness/receipt-page/serve.mts. SITE_DIST=<built site> [PORT=8791] node site/vernot/test/receipt-link.browser.cjs
const { chromium } = require("playwright");
const { spawn } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path");
const ROOT = path.join(__dirname, "../../.."), DIST = process.env.SITE_DIST || path.join(__dirname, "../dist"), PORT = process.env.PORT || "8791";
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "receipt-link-"));
let fail = 0;
const ok = (c, m) => { console.log(`${c ? "ok   " : "FAIL "}${m}`); if (!c) fail++; };
(async () => {
  const srv = spawn(process.execPath, ["--import", "tsx", "harness/receipt-page/serve.mts", DIST, PORT], { cwd: ROOT, env: { ...process.env, OUT }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done, no) => { srv.stdout.on("data", (d) => /ready/.test(d) && done()); srv.on("exit", () => no(new Error("the test server stopped"))); });
  const links = JSON.parse(fs.readFileSync(path.join(OUT, "links.json"), "utf8"));
  const b = await chromium.launch();
  const open = async (name, o = {}) => {
    const c = await b.newContext({ locale: o.locale || "en-US", timezoneId: "America/New_York", acceptDownloads: true, reducedMotion: "reduce" });
    if (o.registryDown) await c.route("**/public-keys/**", (r) => r.fulfill({ status: 503, body: "" }));
    const p = await c.newPage(), sent = [], key = links[name].split(".").pop();
    p.on("request", (r) => sent.push(r.url() + (r.postData() || "")));
    await p.goto(links[name]);
    await p.locator(".rc-card:visible, #rl-err:visible").first().waitFor({ timeout: 20_000 }).catch(() => {});
    return { p, text: await p.locator("main").innerText(), leaked: () => sent.some((s) => s.includes(key)), close: () => c.close() };
  };
  const download = async (p, sel) => { const [d] = await Promise.all([p.waitForEvent("download", { timeout: 10_000 }), p.click(sel)]); return { name: d.suggestedFilename(), body: fs.readFileSync(await d.path()) }; };
  const trustOf = (j) => Object.keys(j).filter((k) => /^(attesters|receipt_logs|revocation_)/.test(k));
  try {
    for (const [name, save, pdf] of [["record", "#rl-json", "#rl-pdf"], ["receipt", "[data-save]", "[data-pdf]"], ["receiptBatched", "[data-save]", "[data-pdf]"]]) {
      const x = await open(name);
      ok(/Signed and unchanged/.test(x.text) && /We have not confirmed who sent it/.test(x.text), `${name}: says it holds, and that the sender is not confirmed`);
      ok(await x.p.locator("main .btn:visible:not(.ghost)").count() === 1, `${name}: one main button`);
      const f = await download(x.p, pdf); ok(f.body.subarray(0, 5).toString() === "%PDF-" && /^receipt-\d+\.pdf$/.test(f.name), `${name}: the PDF downloads`);
      const signed = (await download(x.p, save)).body, j = JSON.parse(signed); ok(j.attester && j.registry && j.signers.length === 1, `${name}: the signed file carries the keys that check it`);
      if (name !== "record") {
        await x.p.goto(links[name].replace(/\/r\/.*/, "/report/")); await x.p.locator("input[type=file]").first().setInputFiles({ name: "receipt.json", mimeType: "application/json", buffer: signed });
        ok(await x.p.getByText("This receipt checks out").first().waitFor({ timeout: 10_000 }).then(() => true, () => false), `${name}: the signed file checks out when opened again`);
      }
      ok(!x.leaked(), `${name}: the key after # stays in the browser`);
      await x.close();
    }
    for (const [name, save, members] of [["recordPlanted", "#rl-json", "attester,envelope,manifest,receipt_log,registry,signers,stamp,vernot_record"], ["receiptPlanted", "[data-save]", null]]) {
      const x = await open(name), j = JSON.parse((await download(x.p, save)).body), clean = members ?? null;
      ok(!(j.attesters || []).some((a) => a.public_key === "AAAA") && !(j.receipt_logs || []).some((l) => l.public_key === "AAAA") && !JSON.stringify(trustOf(j)).includes("revocation_feed") && (!clean || Object.keys(j).sort().join() === clean), `${name}: keys the sender planted are not in the signed file`);
      await x.close();
    }
    for (const [name, o, say, m] of [
      ["recordChanged", {}, /does not check out/, "a changed record says so"],
      ["recordChanged", { registryDown: true }, /could not be checked/, "with the key registry down it says it could not check"],
      ["filesChanged", {}, /does not check out/, "a changed record of three files says so"],
      ["recordKeyEnded", {}, /expired or been revoked/, "a key that ended is not called a changed record"],
      ["recordStampedKeyEnded", {}, /expired or been revoked/, "nor is one that was stamped after its key was revoked"],
      ["recordMalformed", {}, /did not open|does not check out/, "a malformed record ends in an answer, not a loading line"],
      ["damaged", {}, /missing or wrong|damaged/, "a cut off link says so"],
    ]) {
      const x = await open(name, o);
      ok(say.test(x.text) && !/Signed and unchanged|Opening the link/.test(x.text), `${name}: ${m}`);
      ok(!/Subject|WO-|quote\.txt|annex|are unchanged|Download PDF/.test(await x.p.evaluate(() => { document.querySelectorAll("main details").forEach((d) => { d.open = true; }); return document.querySelector("main").innerText; })), `${name}: none of its facts or downloads show`);
      if (/KeyEnded$/.test(name)) ok(!/It was changed/.test(x.text), `${name}: does not claim a change`);
      await x.close();
    }
    for (const name of ["recordOddName", "recordSoftHyphen", "recordTwoLines", "recordMinus"]) {
      const x = await open(name); await x.p.evaluate(() => { window.print = () => { window.printed = true; }; });
      await x.p.click("#rl-pdf"); await x.p.waitForTimeout(300);
      ok(await x.p.evaluate(() => window.printed) && /\.txt \(156 B\)/.test(x.text), `${name}: a file name our PDF can't draw goes to print, not altered`);
      await x.close();
    }
    {
      const k = await open("recordMarks"), pdf = await download(k.p, "#rl-pdf");
      ok(pdf.body.includes(Buffer.from("(Acme\x99 \x91A\x92\x96B.txt", "latin1")), "the PDF keeps a name's own quotes, dash and trademark sign");
      await k.close();
      const s = await open("record", { locale: "sv-SE" }), f = await download(s.p, "#rl-pdf").catch(() => null);
      ok(f?.body.subarray(0, 5).toString() === "%PDF-", "a Swedish reader gets the PDF");
      await s.close();
    }
    {
      // The page says real links start with /r/, so that is the address it shows, and a reload or another link still opens.
      const x = await open("receiptWithWords"), want = links.receiptWithWords, card = () => x.p.locator(".rc-card:visible").first().waitFor({ timeout: 20_000 });
      ok(x.p.url() === want, "a receipt link keeps the /r/ address the page calls real");
      ok(/^Receipt #\d+ \| VERNOT$/.test(await x.p.title()), "the tab names the receipt");
      ok((x.text.match(/not confirmed|not checked|not signed or checked/g) || []).length === 2, "who sent it is said once, and once over the sender's own words");
      const gaps = await x.p.evaluate(() => { const r = document.querySelector(".rc-top p"), n = document.querySelector(".rc-name"); return { p: getComputedStyle(r).maxWidth, lines: Math.round(n.closest("dd").clientHeight / parseFloat(getComputedStyle(n).lineHeight)) }; });
      ok(gaps.p === "none" && gaps.lines === 1, "text uses the card's width, and the agent's name stays whole");
      await x.p.click("summary:has-text('Tell the sender you')"); await x.p.click("[data-ack]");
      await x.p.getByText("You told the sender on").waitFor({ timeout: 10_000 });
      await x.p.reload(); await card();
      ok(await x.p.locator("[data-ack]").isDisabled() && /You told the sender on/.test(await x.p.locator("main").textContent()), "after a reload it remembers the sender was told");
      await x.p.evaluate((h) => { location.hash = h; }, links.record.split("#")[1]);
      await x.p.getByText("work-order-WO-2041.txt").first().waitFor({ timeout: 20_000 }).then(() => ok(true, "a file link pasted into the same tab opens"), () => ok(false, "a file link pasted into the same tab opens"));
      ok(x.p.url() === links.record, "and keeps its own address"); ok(!x.leaked(), "the key after # stays in the browser through all of it");
      await x.close();
    }
    {
      // A slow link must not rename the receipt opened after it.
      const c = await b.newContext({ locale: "en-US" }), p = await c.newPage(), id = links.receiptWithWords.split("#")[1].split(".")[0];
      let free; const held = new Promise((r) => { free = r; });
      await p.route(`**/receipt-links/${id}`, async (r) => { await held; await r.continue(); });
      await p.goto(links.receiptWithWords.replace("/r/", "/report/")); await p.waitForTimeout(500);
      await p.evaluate((h) => { location.hash = h; }, links.receiptChanged.split("#")[1]);
      await p.locator(".rc-card").waitFor(); const was = await p.locator("h1").innerText();
      free(); await p.waitForTimeout(2500);
      ok(await p.locator("h1").innerText() === was, "a slow link does not rename the receipt opened after it");
      await c.close();
    }
  } finally { await b.close(); srv.removeAllListeners("exit"); srv.kill(); }
  console.log(fail ? `${fail} failed` : "all passed");
  process.exitCode = fail ? 1 : 0;
})();
