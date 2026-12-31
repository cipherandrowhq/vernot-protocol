// VERNOT quickstart: sign what your agent does, then check it anywhere.
// npm start runs this file. Edit the tool call below and run it again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  loadOrCreateIdentity, publicRecord, vernot, Trail, TrailFile, verifyTrail, loadTrail,
  registerAgentKey, Stamper, type TrailRecord,
} from "@vernotprotocol/sdk";

const API_URL = process.env.VERNOT_API_URL ?? "https://api.vernot.dev";
// Every call below carries the API key, so it only goes over https (plain http only on this machine).
{
  let u: URL | null = null;
  try { u = new URL(API_URL); } catch { /* refused below */ }
  if (!u || !(u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)))) {
    console.error("VERNOT_API_URL must be https (http only for localhost). Unset it to use https://api.vernot.dev.");
    process.exit(1);
  }
}
const DASH_URL = process.env.VERNOT_DASH_URL ?? "https://dash.vernot.dev/account/";
// The key from the browser sign in (npx create-vernot-app): VERNOT_API_KEY wins, then the key that
// --cloud saved for this user outside the project, then .vernot/api-key in this folder. Your own key
// comes before the folder's, so a key file in a repo you cloned cannot send your records elsewhere.
const env = process.env;
const userKeyDir = env.VERNOT_CONFIG_DIR
  || (process.platform === "win32" && env.APPDATA ? join(env.APPDATA, "vernot") : join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "vernot"));
const readKey = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim() : "");
// A saved key goes only to VERNOT Cloud or this computer. For any other address, set VERNOT_API_KEY.
const savedKeyOk = new URL(API_URL).origin === "https://api.vernot.dev" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(API_URL).hostname);
// Made with --offline: nothing goes to VERNOT Cloud from this folder, whatever key is around.
const OFFLINE = existsSync(join(process.cwd(), ".vernot", "offline"));
const API_KEY = OFFLINE ? "" : env.VERNOT_API_KEY || (savedKeyOk ? readKey(join(userKeyDir, "api-key")) || readKey(join(process.cwd(), ".vernot", "api-key")) : "");
const short = (s: string) => (s.length > 20 ? `${s.slice(0, 12)}...${s.slice(-6)}` : s);

// 1. The agent's key. Made on the first run, kept in .vernot/identity.json after that.
const me = await loadOrCreateIdentity(join(process.cwd(), ".vernot", "identity.json"));
console.log(`\n1. Agent key ${me.alg}, key_id ${short(me.keyId)}`);

// 2. Optional: with an API key, register the key once and stamp each record (hosted receipts).
let stamper: Stamper | undefined;
if (API_KEY) {
  // Agent names are global across every VERNOT account, so each project gets its own: a fixed name
  // would belong to whoever ran the starter first and fail for everyone else.
  const reg = await registerAgentKey({ apiUrl: API_URL, apiKey: API_KEY, identity: me, agentId: `quickstart-${me.keyId.slice(0, 12)}` });
  if (reg.status === "failed") {
    console.log(`   Could not register the key: ${reg.error}${reg.next ? `\n   ${reg.next}` : ""}`);
  } else {
    stamper = new Stamper({ apiUrl: API_URL, apiKey: API_KEY, signerPublicKey: me.publicKey });
  }
}

// 3. Sign what the agent does: a tool call, its result, then a closing record.
const file = "trail.jsonl";
writeFileSync(file, "");
const saved = new TrailFile(file); // keeps each signed record even if the program stops before its stamp comes back
const trail = new Trail(vernot({ identity: me, peers: [] }), {
  stamper, stamp: stamper ? "required" : "best_effort",
  onSigned: saved.signed, onRecord: saved.add,
});
await trail.call("c1", "pay_invoice", { invoice: "INV-1042", amount: 1200, currency: "USD" });
await trail.result("c1", { paid: true, reference: "PAY-88213" });
await trail.seal();
await trail.flush();
saved.flush(); // throws if a record could not be saved
console.log(`2. Signed ${trail.records.length} records (tool call, result, close) into ${file}`);

// 4. Check the file offline, the way an auditor or partner would. Only the public key is needed.
const records: TrailRecord[] = loadTrail(file);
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

// 6. Hosted receipts, when an API key was set: one per record (tool call, result, close).
const stamps = records.map((r) => r.stamp).filter(Boolean) as NonNullable<TrailRecord["stamp"]>[];
const stamped = stamps.filter((s) => s.status === "stamped").map((s) => (s.receipt as { attestation?: Record<string, unknown> }).attestation ?? {});
if (stamped.length) {
  const failed = stamped.flatMap((a) => Object.entries((a.results ?? {}) as Record<string, string>).filter(([, v]) => v !== "pass").map(([k]) => `#${a.log_index} ${k}`));
  console.log(`5. Stamped ${stamped.length} of ${records.length} records. Receipts ${stamped.map((a) => "#" + a.log_index).join(", ")}: ${failed.length ? "failed " + failed.join(", ") : "every check passed"} (saved in ${file}).`);
  console.log(`   Open the first: ${DASH_URL}#${API_KEY.startsWith("vn_test_") ? "test-" : ""}receipt=${stamped[0].log_index}`);
  for (const s of stamps.filter((x) => x.status !== "stamped")) console.log(`   Not stamped: ${s.status} ${s.reason ?? ""}`);
} else if (stamps.length) {
  console.log(`5. Stamp ${stamps[0].status}: ${stamps[0].reason ?? ""}`);
} else if (API_KEY) {
  console.log("5. No hosted receipt: you are signed in, but the agent key was not registered (see step 1).");
} else if (OFFLINE) {
  console.log("5. Offline: nothing was sent to VERNOT Cloud. For hosted receipts, delete the file .vernot/offline and run this again.");
} else {
  console.log("5. No hosted receipt yet: set VERNOT_API_KEY to stamp each record, or sign in once with npx create-vernot-app --cloud.\n   Free account, no card: https://dash.vernot.dev/account/");
}
console.log("\nNext: https://vernot.dev/quickstart.html\n");
if (!report.ok || bad.ok) process.exit(1);
