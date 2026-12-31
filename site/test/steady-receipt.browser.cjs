// A receipt link shows one loading line and then the receipt: no other page flashes by and nothing jumps.
// Run: OUT=/tmp/rp npx tsx harness/receipt-page/serve.mts <built site> 8788, then LINKS=/tmp/rp/links.json node test/steady-receipt.browser.cjs
const { chromium } = require("playwright"), fs = require("fs");
const links = JSON.parse(fs.readFileSync(process.env.LINKS || "/tmp/rp/links.json", "utf8"));
const origin = new URL(links.receipt).origin;
const receipt = Buffer.from(fs.readFileSync(process.env.LINKS ? process.env.LINKS.replace("links.json", "receipt.json") : "/tmp/rp/receipt.json")).toString("base64url");
const report = l => l.replace("/r/", "/report/"), sheet = /Signed and unchanged/, checked = /This receipt checks out/, file = `${origin}/report/#receipt=${receipt}`;
// name: [address, what the finished page must say]
const pages = {
  receipt: [links.receipt, sheet], receiptWithWords: [links.receiptWithWords, sheet], dashboardFile: [file, checked],
  record: [links.record, /WO-2041\.txt/], recordKnownSender: [links.recordKnownSender, /harborpropertycare/], german: [links.record.replace("/r/", "/de/r/"), /WO-2041\.txt/],
  damaged: [links.damaged, /missing or wrong/], cutOff: [`${origin}/r/#v_short`, /incomplete/], reportCutOff: [`${origin}/report/#v_short`, /cut off/],
  noLink: [`${origin}/r/`, /incomplete/], plainReport: [`${origin}/report/`, /Open a file|Choose|Drop/i], gone: [links.gone, /minute/],
  scriptLost: [links.record, /Could not open the link/], reportScriptLost: [report(links.receipt), /did not load fully/],
  neverAnswers: [links.record, /Could not open the link/], reportNeverAnswers: [report(links.receipt), /open the link again/],
  neverStarts: [links.record, /Could not open the link/], reportNeverStarts: [report(links.receipt), /did not load fully/],
  // "Skip to content" while it loads: the receipt still opens.
  skipWhileOpening: [links.receipt, sheet], skipEarly: [links.record, /WO-2041\.txt/], skipEarlyReport: [report(links.receipt), sheet], skipWhileOpeningRecord: [report(links.record), /WO-2041\.txt/],
  // Another link pasted into the same tab.
  pastedAfterCutOff: [`${origin}/r/#v_short`, /WO-2041\.txt/, links.record], pastedFile: [report(links.receiptWithWords), checked, file],
  skipLink: [links.record, /WO-2041\.txt/, `${origin}/r/#main`],
};
const only = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  const check = async (w, h, name, [url, want, next]) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 500 }), page = await ctx.newPage(), seen = [];
    await page.exposeFunction("__see", s => { seen.push(s); });
    await page.addInitScript(() => {
      window.__shift = 0;
      new PerformanceObserver(l => { for (const e of l.getEntries()) window.__shift += e.value; }).observe({ type: "layout-shift", buffered: true });
      let last = "";
      const look = () => {
        const main = document.querySelector("main");
        if (main) {
          const now = document.documentElement.classList.contains("opening") ? "LOADING " + main.innerText.trim() : "PAGE " + (main.querySelector("h1")?.innerText || "");
          if (now !== last) window.__see(last = now);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    if (/Lost$/.test(name)) await page.route(/\/(link|report)-ui\.js/, r => r.abort()); // the page must still come up
    if (/ever/.test(name)) { // the 45 and 75 second limits, in 2
      await page.route(/Starts$/.test(name) ? /\/site\.js/ : /receipt-links\//, () => {});
      await page.addInitScript(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 45000 || ms === 75000 ? 2000 : ms, ...a); });
    }
    if (/^skipWhile/.test(name)) {
      await page.route(/receipt-links\//, async r => { await new Promise(x => setTimeout(x, 1500)); await r.continue(); });
      await page.addInitScript(() => addEventListener("DOMContentLoaded", () => setTimeout(() => { if (document.documentElement.classList.contains("opening")) location.hash = "#main"; }, 300)));
    }
    if (/^skipEarly/.test(name)) { // before the page's own script has run
      await page.route(/-ui\.js/, async r => { await new Promise(x => setTimeout(x, 1000)); await r.continue(); });
      await page.addInitScript(() => setTimeout(() => { location.hash = "#main"; }, 700));
    }
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 80, downloadThroughput: 500000, uploadThroughput: 200000 });
    await page.goto(url, { waitUntil: "commit" });
    const linked = !["noLink", "plainReport"].includes(name);
    const settle = () => page.waitForFunction(([src, flags, still]) => document.documentElement.classList.contains("opening") === still && new RegExp(src, flags).test(document.querySelector("main")?.innerText || ""), [want.source, want.flags, name === "gone"], { timeout: 15000 }).then(() => true, () => false);
    const faults = [];
    if (next) {
      await page.waitForFunction(() => document.querySelector("main h1") && !document.documentElement.classList.contains("opening"), null, { timeout: 15000 });
      await page.waitForTimeout(300);
      seen.length = 0;
      await page.evaluate(h => { window.__shift = 0; location.hash = h; }, new URL(next).hash);
    }
    if (!await settle()) faults.push("it never says " + want);
    await page.waitForTimeout(700);
    if (name === "gone" ? seen.length !== 2 : name === "skipLink" ? seen.length : false) faults.push("it changed");
    if (["gone", "skipLink"].includes(name)) { console.log(`${faults.length ? "FAIL" : "ok  "} ${w} ${name}: ${JSON.stringify(seen)} ${faults.join("; ")}`); bad += faults.length ? 1 : 0; return void await ctx.close(); }
    const shift = await page.evaluate(() => window.__shift);
    const load = seen.filter(s => s.startsWith("LOADING")), full = seen.filter(s => s.startsWith("PAGE"));
    if (linked && !load.length) faults.push("no loading line");
    if (new Set(load).size > 1 || load.some(s => s.length > 60)) faults.push("the loading line changes");
    if (full.length !== 1) faults.push("more than one page was shown");
    if (linked && !next && !seen[0]?.startsWith("LOADING")) faults.push("the page showed before the loading line");
    if (shift > 0.02) faults.push(`it jumps (${shift.toFixed(3)})`);
    console.log(`${faults.length ? "FAIL" : "ok  "} ${w} ${name}: ${JSON.stringify(seen.map(s => s.slice(0, 70)))} shift ${shift.toFixed(3)}${faults.length ? " | " + faults.join("; ") : ""}`);
    bad += faults.length ? 1 : 0;
    await ctx.close();
  };
  const todo = [[1280, 800], [390, 844]].flatMap(([w, h]) => Object.entries(pages).filter(([n]) => !only.length || only.includes(n)).map(([n, u]) => [w, h, n, u]));
  await Promise.all([0, 1, 2, 3].map(async () => { for (let t; (t = todo.shift());) await check(...t); }));
  await browser.close();
  process.exit(bad ? 1 : 0);
})();
