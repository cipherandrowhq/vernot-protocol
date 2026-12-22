// SPDX-License-Identifier: Apache-2.0
// Run: npx vite-node -c vitest.config.ts test/bench/bench.ts   (local pages and a local Chromium only)
import { createRequire } from "node:module";
import { createIdentity, verifyTrail } from "@vernotprotocol/sdk";
import { signedPage, SignedComputer, readActions } from "../../src";
import { startSite } from "../sim/site";
import os from "node:os";

const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
const mb = () => Math.round(process.memoryUsage().rss / 1048576);
const out: Record<string, unknown> = { machine: `${os.cpus().length} cores ${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB, node ${process.version}` };

// screenshot hashing
for (const m of [1, 8, 32]) {
  const b = new Uint8Array(m * 1048576).fill(3);
  const t = performance.now(); for (let i = 0; i < 5; i++) await crypto.subtle.digest("SHA-256", b);
  out[`sha256_${m}MB_MBps`] = Math.round((m * 5) / ((performance.now() - t) / 1000));
}

// signing throughput and verify time, no screenshots
const agent = await createIdentity();
const c = new SignedComputer({ agent, execute: async () => ({}) });
const rss0 = mb(); let t = performance.now();
for (let i = 0; i < 1000; i++) await c.run({ action: "left_click", coordinate: [i % 800, 10] }, { why: "step " + i });
out.sign_actions_per_s_no_screenshot = Math.round(1000 / ((performance.now() - t) / 1000));
const sealed = await c.finish();
t = performance.now(); const rep = await verifyTrail(sealed.shareable, sealed.keys, { requireSealed: true });
out.verify_1000_actions_ms = Math.round(performance.now() - t); out.verify_ok = rep.ok; out.records = sealed.records.length;
t = performance.now(); await readActions(sealed.shareable, sealed.keys); out.readActions_1000_ms = Math.round(performance.now() - t);
out.rss_mb_before_after_1000_actions = [rss0, mb()];
out.json_bytes_per_action = Math.round(JSON.stringify(sealed.records).length / 1000);
out.json_bytes_per_action_shareable = Math.round(JSON.stringify(sealed.shareable).length / 1000);

// real Chromium loop: fill and click, bare vs signed
function loadPw(): any { for (const base of [import.meta.url, "file:///opt/node22/lib/node_modules/"]) { try { return createRequire(base)("playwright"); } catch { /* next */ } } return null; }
const pw = loadPw();
if (pw) {
  const site = await startSite(); const browser = await pw.chromium.launch();
  try {
    const N = 40;
    const bare = await browser.newPage(); await bare.goto(site.url + "/login");
    const a: number[] = []; for (let i = 0; i < N; i++) { const s = performance.now(); await bare.fill("#email", "v" + i); a.push(performance.now() - s); }
    const pg = await browser.newPage(); await pg.goto(site.url + "/login");
    const sp = signedPage(pg, { agent: await createIdentity() });
    const b: number[] = []; for (let i = 0; i < N; i++) { const s = performance.now(); await sp.type("#email", "v" + i); b.push(performance.now() - s); }
    const bc: number[] = []; for (let i = 0; i < N; i++) { const s = performance.now(); await sp.click("#email"); bc.push(performance.now() - s); }
    const pc: number[] = []; for (let i = 0; i < N; i++) { const s = performance.now(); await bare.click("#email"); pc.push(performance.now() - s); }
    out.chromium_fill_ms_median = { bare: +med(a).toFixed(1), signed: +med(b).toFixed(1) };
    out.chromium_click_ms_median = { bare: +med(pc).toFixed(1), signed: +med(bc).toFixed(1) };
    const s = performance.now(); await pg.screenshot({ type: "png" }); out.chromium_screenshot_ms = Math.round(performance.now() - s);
    await sp.finish();
  } finally { await browser.close(); await site.close(); }
}
console.log(JSON.stringify(out, null, 2));
