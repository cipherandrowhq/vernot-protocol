// VERNOT quickstart: sign what your agent does, then check it anywhere.
// npm start runs this file. Edit the tool call below and run it again.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadOrCreateIdentity, publicRecord, vernot, Trail, verifyTrail, parseTrail,
  registerAgentKey, Stamper, type TrailRecord,
} from "@vernotprotocol/sdk";

const API_URL = process.env.VERNOT_API_URL ?? "https://api.vernot.dev";
const DASH_URL = process.env.VERNOT_DASH_URL ?? "https://dash.vernot.dev/account/";
// The key from the browser sign in (npx create-vernot-app) lives in .vernot/api-key; the env wins.
const keyFile = join(process.cwd(), ".vernot", "api-key");
const API_KEY = process.env.VERNOT_API_KEY || (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "");
const short = (s: string) => (s.length > 20 ? `${s.slice(0, 12)}...${s.slice(-6)}` : s);

// 1. The agent's key. Made on the first run, kept in .vernot/identity.json after that.
const me = await loadOrCreateIdentity(join(process.cwd(), ".vernot", "identity.json"));
console.log(`\n1. Agent key ${me.alg}, key_id ${short(me.keyId)}`);

// 2. Optional: with an API key, register the key once and stamp each record (hosted receipts).
let stamper: Stamper | undefined;
if (API_KEY) {
  const reg = await registerAgentKey({ apiUrl: API_URL, apiKey: API_KEY, identity: me, agentId: "quickstart-agent" });
  if (reg.status === "failed") {
    console.log(`   Could not register the key: ${reg.error}${reg.next ? `\n   ${reg.next}` : ""}`);
  } else {
    stamper = new Stamper({ apiUrl: API_URL, apiKey: API_KEY, signerPublicKey: me.publicKey });
  }
}

// 3. Sign what the agent does: a tool call, its result, then a closing record.
const file = "trail.jsonl";
writeFileSync(file, "");
const trail = new Trail(vernot({ identity: me, peers: [] }), {
  stamper, stamp: stamper ? "required" : "best_effort",
  onRecord: (r) => appendFileSync(file, JSON.stringify(r) + "\n"),
});
await trail.call("c1", "pay_invoice", { invoice: "INV-1042", amount: 1200, currency: "USD" });
await trail.result("c1", { paid: true, reference: "PAY-88213" });
await trail.seal();
await trail.flush();
console.log(`2. Signed ${trail.records.length} records (tool call, result, close) into ${file}`);

// 4. Check the file offline, the way an auditor or partner would. Only the public key is needed.
const records: TrailRecord[] = parseTrail(readFileSync(file, "utf8"));
const report = await verifyTrail(records, [publicRecord(me)], { requireSealed: true });
console.log(`3. Checked offline: ${report.ok ? "OK" : "FAILED " + report.problems.join("; ")}, ${report.records} records, sealed, signed by ${short(report.signer)}`);

// 5. Change one value in a copy. The check refuses it.
const forged = structuredClone(records);
const wire = Buffer.from((forged[0].envelope as { wire: string }).wire, "base64url");
const at = wire.indexOf(Buffer.from("1200"));
if (at >= 0) wire[at] = "9".charCodeAt(0);
(forged[0].envelope as { wire: string }).wire = wire.toString("base64url");
const bad = await verifyTrail(forged, [publicRecord(me)], { requireSealed: true });
console.log(`4. Changed the amount 1200 to 9200 in a copy: ${bad.ok ? "NOT caught" : "rejected, as it should be (" + bad.problems[0] + ")"}`);

// 6. Hosted receipt, when an API key was set.
const stamp = records[0].stamp;
if (stamp?.status === "stamped") {
  const a = (stamp.receipt as { attestation?: Record<string, unknown> }).attestation ?? {};
  const results = (a.results ?? {}) as Record<string, string>;
  const failed = Object.keys(results).filter((k) => results[k] !== "pass");
  console.log(`5. Stamped. Receipt #${a.log_index}: ${failed.length ? "failed " + failed.join(", ") : "all " + Object.keys(results).length + " checks passed"} (saved in ${file}).`);
  console.log(`   Open it: ${DASH_URL}#receipt=${a.log_index}`);
} else if (stamp) {
  console.log(`5. Stamp ${stamp.status}: ${stamp.reason ?? ""}`);
} else {
  console.log("5. No hosted receipt yet: set VERNOT_API_KEY to stamp each record, or run npx create-vernot-app again to sign in.\n   Free sandbox key: https://cipherandrow.com/early-access.html?want=sandbox");
}
console.log("\nNext: https://vernot.dev/quickstart.html\n");
if (!report.ok || bad.ok) process.exit(1);
