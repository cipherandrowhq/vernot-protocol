// Three worked records on the published SDK: a lab result, a hiring recommendation, wiring instructions.
//   npm install @vernotprotocol/sdk && node record-examples.mjs [out.json ...]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createIdentity, newMessage, publicRecord, vernot } from "@vernotprotocol/sdk";

const sha256 = data => createHash("sha256").update(data).digest("hex");
const names = ["lab-agent", "qa-reviewer", "screening-agent", "recruiter", "title-agent", "lender-agent", "stranger"];
const id = Object.fromEntries(await Promise.all(names.map(async n => [n, await createIdentity()])));
const peers = names.filter(n => n !== "stranger").map(n => publicRecord(id[n], n)); // the stranger's key is on nobody's list
const as = n => vernot({ identity: id[n], peers });
const read = (n, wire, from) => as(n).verify(wire, { from: id[from].keyId });
const bytes = envelope => Buffer.from(envelope.wire, "base64url");
const flip = envelope => { const b = bytes(envelope); b[20] ^= 1; return { ...envelope, wire: b.toString("base64url") }; };

// Hiring. The recruiter's tool asks, the agent recommends, the recruiter decides.
const application = "Application 7F3K, as received"; // stays in your system; only its hash is signed
const ask = newMessage("task_request", "Screen application 7F3K against criteria v4.", {
  metadata: { application: "7F3K", application_sha256: sha256(application), criteria: "support-lead-v4" },
});
const askWire = await as("recruiter").sign(ask, id["screening-agent"].keyId);
const asked = await read("screening-agent", askWire, "recruiter");
if (!asked.actionable) throw new Error(asked.rejectReason);

const advice = newMessage("approval_request", "Recommend interview: meets 5 of 6 criteria. Needs a recruiter's decision.", {
  metadata: { ...asked.msg.metadata, in_reply_to: asked.msg.id, model: "screener-2026-11", recommendation: "interview" },
});
const adviceWire = await as("screening-agent").sign(advice, id.recruiter.keyId);
const advised = await read("recruiter", adviceWire, "screening-agent");
if (!advised.actionable) throw new Error(advised.rejectReason);

const decision = newMessage("approval_granted", "Interview approved. Criterion 6 checked by hand.", {
  metadata: { application: "7F3K", in_reply_to: advised.msg.id, decided_by: "recruiter" },
});
const decided = await read("screening-agent", await as("recruiter").sign(decision, id["screening-agent"].keyId), "recruiter");
const linked = decided.actionable && decided.msg.metadata.in_reply_to === advice.id && advice.metadata.in_reply_to === ask.id;
const sameFile = text => sha256(text) === advised.msg.metadata.application_sha256;

// Pharma and lab work. The agent signs its summary with the hash of the instrument file it read.
const instrumentFile = "sample,assay_pct\nB-2207-1,99.1\nB-2207-2,98.7\nB-2207-3,99.4\n";
const result = newMessage("task_result", "Assay summary for batch B-2207: 3 of 3 samples within 95.0 to 105.0 percent, mean 99.1. Ready for QA review.", {
  metadata: { batch: "B-2207", method: "HPLC-014 v3", instrument_file_sha256: sha256(instrumentFile), status: "ready_for_review" },
});
const resultWire = await as("lab-agent").sign(result, id["qa-reviewer"].keyId);

// Real estate. The title company's agent sends the account; the lender's agent checks before funding.
const wiring = newMessage("task_request", "Wire $412,300.00 for file 26-1184 to Example Savings Bank, account ending 4471. Confirm by phone before sending.", {
  metadata: { closing_file: "26-1184", amount_usd: 412300, bank: "Example Savings Bank", account_last4: "4471", confirm_by: "phone_on_file" },
});
const wiringWire = await as("title-agent").sign(wiring, id["lender-agent"].keyId);
const spoof = newMessage("task_request", wiring.content.replace("4471", "9026"), { metadata: { ...wiring.metadata, account_last4: "9026" } });
const spoofed = await read("lender-agent", await as("stranger").sign(spoof, id["lender-agent"].keyId), "title-agent");

// Every record: verify, change one byte, send to the wrong agent.
async function check(key, msg, wire, from, to, wrongTo, extra) {
  const bad = await read(to, flip(wire), from), wrong = await read(wrongTo, wire, from);
  const good = await read(to, wire, from);
  const { signature, ...message } = msg;
  return { key, message, json_bytes: JSON.stringify(message).length, signed_bytes: bytes(wire).length, verified: good.actionable,
    tampered: bad.rejectReason, wrong_recipient: wrong.rejectReason, extra };
}
const examples = [
  await check("pharma", result, resultWire, "lab-agent", "qa-reviewer", "lender-agent", {
    file_matches: sha256(instrumentFile) === result.metadata.instrument_file_sha256,
    edited_file_matches: sha256(instrumentFile.replace("98.7", "99.7")) === result.metadata.instrument_file_sha256 }),
  await check("hiring", advice, adviceWire, "screening-agent", "recruiter", "qa-reviewer", {
    linked, file_matches: sameFile(application), edited_file_matches: sameFile(application + ".") }),
  await check("real-estate", wiring, wiringWire, "title-agent", "lender-agent", "qa-reviewer", { spoofed: spoofed.rejectReason }),
];
console.log(JSON.stringify(examples, null, 1));
const sdk = JSON.parse(readFileSync(new URL(import.meta.resolve("@vernotprotocol/sdk").replace(/dist\/.*$/, "package.json")), "utf8")).version;
for (const out of process.argv.slice(2)) writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), sdk, examples }, null, 1) + "\n");
