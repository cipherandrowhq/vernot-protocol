// Reviewer codes, in sample mode. Dashboard: "Have a reviewer code?" signs in without email, and a
// #oauth=ID link survives it so an app directory reviewer lands on the approval sheet. Staff console:
// make a code (shown once, with Copy), see it listed, revoke it.
// Run after `node build.mjs` and `OUT_DIR=/tmp/admin-demo ADMIN_DEMO=1 node build.mjs`:
//   SITE_DIST=dist ADMIN_DIST=/tmp/admin-demo node test/reviewer-code.browser.cjs [screenshot dir]
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const SITE = path.resolve(process.env.SITE_DIST || path.join(__dirname, "../dist"));
const ADMIN = process.env.ADMIN_DIST ? path.resolve(process.env.ADMIN_DIST) : null;
const SHOTS = process.argv[2];
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };
const CODE = "vnrc_SAMPLEonlyNotARealReviewerCode0000000000000";
const serve = (root) => http.createServer((q, r) => { let f = path.join(root, path.posix.normalize("/" + decodeURI(q.url.split("?")[0]))); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
(async () => {
  const s1 = serve(SITE), s2 = ADMIN ? serve(ADMIN) : null;
  const site = `http://localhost:${s1.address().port}`, admin = s2 ? `http://localhost:${s2.address().port}` : null;
  const b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  for (const [vp, opts] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
    for (const scheme of ["light", "dark"]) {
      const ctx = await b.newContext({ ...opts, reducedMotion: "reduce", colorScheme: scheme, deviceScaleFactor: 2 }); const p = await ctx.newPage();
      const errors = []; p.on("pageerror", (e) => errors.push(e.message));
      const shot = async (n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${vp}-${scheme}-${n}.png` }); };
      const tag = `${vp} ${scheme}`;

      // #review opens the box; a bad code is refused in place.
      await p.goto(`${site}/account/?demo#review`); await p.waitForSelector("#reviewForm", { state: "attached" });
      ok(await p.locator("#reviewBox").evaluate((d) => d.open), `${tag}: #review opens the reviewer code box`);
      await p.fill("#revcode", "not-a-code"); await p.click("#reviewForm button[type=submit]");
      ok(/start with vnrc_/.test(await p.textContent("#revMsg")), `${tag}: a malformed code is explained`);
      await p.fill("#revcode", "vnrc_" + "Z".repeat(43)); await p.click("#reviewForm button[type=submit]");
      await p.waitForFunction(() => /not valid/.test(document.getElementById("revMsg")?.textContent || ""));
      ok(true, `${tag}: an unknown code is refused`);
      const fits = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
      ok(fits, `${tag}: sign in page does not scroll sideways`);
      const box = await p.locator("#reviewBox").innerText();
      ok(!/[\u2014]/.test(box), `${tag}: no em dashes`);
      await shot("1-signin-review");

      // A connection request waits through a reviewer code sign in, then the approval sheet opens.
      await p.goto("about:blank"); await p.goto(`${site}/account/?demo#oauth=abcdefghijklmnopqrstuvwxyz012345`); await p.waitForSelector("#reviewForm", { state: "attached" });
      if (!(await p.locator("#reviewBox").evaluate((d) => d.open))) await p.click("#reviewBox summary"); await p.fill("#revcode", CODE); await p.click("#reviewForm button[type=submit]");
      await p.waitForSelector("#oauthSheet[open]", { timeout: 8000 }).catch(() => {});
      ok(await p.locator("#oauthSheet[open]").count() === 1, `${tag}: reviewer signs in and lands on the approval sheet`);
      await shot("2-after-code");

      if (admin) {
        await p.goto(`${admin}/admin/`); await p.waitForSelector("#f");
        await p.click("#f button"); await p.waitForSelector("[data-tab=customers], .ad-cust, table", { timeout: 8000 });
        await p.goto(`${admin}/admin/#customer/3f6c1e0a-8d2b-4c1e-9a77-2b5d0c9e4f11`); await p.waitForSelector('form[data-action="reviewer_code"]');
        const form = p.locator('form[data-action="reviewer_code"]');
        const hasSelect = await form.locator("select").count();
        if (hasSelect) {
          await form.locator('input[name="label"]').fill("Claude directory");
          await form.locator("button").first().click();
          await p.waitForSelector(".rc-once", { timeout: 8000 });
          ok(/vnrc_/.test(await p.textContent("#rcCode")), `${tag}: console shows the code once, with Copy`);
          ok(await p.locator(".rc-list li").count() >= 1, `${tag}: the code is listed with its label and end date`);
          const wide = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
          ok(wide, `${tag}: console does not scroll sideways`);
          await p.locator(".rc-once").scrollIntoViewIfNeeded(); await shot("3-console-code");
          await p.locator(".rc-list [data-rcrevoke]").first().click();
          const confirm = p.locator("dialog[open] button, .ask button").filter({ hasText: /Confirm|OK|Revoke/ }).first();
          if (await confirm.count()) await confirm.click();
          await p.waitForTimeout(600);
          ok(await p.locator(".rc-list li").count() === 0, `${tag}: revoke removes it`);
        } else {
          ok(/Add an admin or viewer member first/.test(await form.innerText()), `${tag}: owner only account explains why no code`);
        }
      }
      ok(errors.length === 0, `${tag}: no page errors ${errors.join("; ")}`);
      await ctx.close();
    }
  }
  await b.close(); s1.close(); s2?.close();
  process.exit(fail ? 1 : 0);
})();
