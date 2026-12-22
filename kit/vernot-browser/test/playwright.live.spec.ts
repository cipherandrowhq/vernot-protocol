// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { createIdentity } from "@vernotprotocol/sdk";
import { signedPage, readActions } from "../src";

// Runs a real Chromium against a data: page when Playwright is installed; skipped otherwise.
function loadPlaywright(): any {
  for (const base of [import.meta.url, "file:///opt/node22/lib/node_modules/"]) {
    try { return createRequire(base)("playwright"); } catch { /* next */ }
  }
  return null;
}
const pw = loadPlaywright();
const PAGE = `data:text/html,<form onsubmit="document.title='sent:'+document.getElementById('q').value;document.body.append('done');return false"><input id=q name=q><input id=pw type=password name=pw><button id=go>Go</button></form>`;

describe.skipIf(!pw)("real Chromium", () => {
  it("signs a real login-style form: password never leaves the page, screenshots change", async () => {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage();
      const sp = signedPage(page, { agent: await createIdentity() });
      await sp.goto(PAGE, { why: "Open the form" });
      await sp.submit({ fields: [{ selector: "#q", value: "red shoes" }, { selector: "#pw", value: "p4ssw0rd-xyz" }], submit: "#go" }, { why: "Submit the search" });
      const out = await sp.finish("done");
      expect(out.report.ok).toBe(true);
      expect(await page.title()).toBe("sent:red shoes");
      expect(JSON.stringify(out.records)).not.toContain("p4ssw0rd-xyz");
      const lines = await readActions(out.shareable, out.keys);
      const submit = lines.find((l) => l.name === "browser.form_submit")!;
      const res = lines.find((l) => l.seq === submit.seq + 1)!;
      expect(submit.screenshotBefore).not.toBe(res.screenshotAfter);
    } finally { await browser.close(); }
  }, 60000);
});
