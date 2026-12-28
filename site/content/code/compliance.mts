// Run from the repo root: npx tsx site/vernot/content/code/compliance.mts
// It imports the SDK's source; @vernotprotocol/sdk exports the same names. The compliance guides cut their
// code from this file by line range (content/compliance-data.mjs), so keep line numbers stable.
import { createIdentity, publicRecord, vernot, Trail, Stamper, redactTrail, verifyTrail, parseTrail,
  signApproval, modelProvenance, newMessage, generateBQERecipientKeyPair } from "../../../../src/vernot/index";

// Keys: one for the agent and one for each person who approves, made and kept on your machines.
// Model provenance: provider, model and a hash of the system prompt, signed into every message.
const agent = await createIdentity();
const reviewer = await createIdentity();
const peers = [publicRecord(agent, "records-agent", "acme"), publicRecord(reviewer, "reviewer-1", "acme")];
const model = await modelProvenance({ provider: "anthropic", model: "claude-opus-5-5", systemPrompt: "You update records." });
const v = vernot({ identity: agent, peers, model });

// Arguments and outputs are signed as salted SHA-256 digests. The values sit beside each
// record, outside the signature, so they can be removed later and the record still verifies.
const trail = new Trail(v, { redactable: true });
const call = await trail.call("c1", "update_record", { record: "MRN 448812", field: "status", value: "approved" });

// The approver's own key signs a decision on this exact call (its record's hash).
// The reason is kept only as an unsalted SHA-256 hash, so keep it out of guessable short text.
const yes = await signApproval(reviewer, {
  agent: agent.keyId, action: "update_record", target: call.wire_sha256,
  trail: trail.trailId, reason: "Checked against the source document, ticket 7781.",
});
await trail.approval("c1", yes);

// The result, then the closing record: after it nothing can be added or cut from the end unnoticed.
await trail.result("c1", { ok: true });
await trail.seal();

// One call checks every signature, the order, the approval before the result, and the model record.
const report = await verifyTrail(trail.records, peers, {
  requireSealed: true,
  approvals: { approvers: [reviewer.keyId], require: ["update_record"] },
  model: { required: true },
});
console.log(report.ok, report.sealed, report.approvals[0].verified, report.models[0].model);

// Drop the values. An auditor or partner checks the copy offline and never sees the data.
const shared = redactTrail(trail.records);
const copy = await verifyTrail(parseTrail(shared.map((r) => JSON.stringify(r)).join("\n")), peers, { requireSealed: true });
console.log(copy.ok, JSON.stringify(shared).includes("MRN 448812"));

// Hand over one record's value and salt. It is checked against the digest signed at the time.
const one = [{ ...shared[0], values: trail.records[0].values, salts: trail.records[0].salts }, ...shared.slice(1)];
console.log((await verifyTrail(one, peers)).ok);
const edited = [{ ...one[0], values: { arguments: { record: "MRN 448812", field: "status", value: "denied" } } }, ...shared.slice(1)];
console.log((await verifyTrail(edited, peers)).ok); // false: the value does not match its signed digest

// Delete the kept value and its salt. The trail still verifies; the value cannot be recovered
// from the salted digest. Other fields (key ids, tool names, times) stay, so keep them free of personal data.
const kept = trail.records[0];
delete kept.values; delete kept.salts;
console.log((await verifyTrail(trail.records, peers)).ok);

// Optional: stamp with VERNOT Cloud. Blind by default: only the key id, a 64 byte digest and the
// signature leave your machine. "required" holds each call until its receipt is back.
if (process.env.VERNOT_API_KEY) {
  const stamper = new Stamper({ apiUrl: "https://api.vernot.dev", apiKey: process.env.VERNOT_API_KEY, signerPublicKey: agent.publicKey });
  const stamped = new Trail(v, { redactable: true, stamper, stamp: "required" });
  await stamped.call("c2", "update_record", { record: "MRN 448812", field: "status", value: "closed" });
  await stamped.seal();
}

// Encrypt a private message to one recipient: X-Wing (X25519 plus ML-KEM-768) and AES-256-GCM,
// signed with ML-DSA-44. Only the holder of the recipient's X-Wing secret key can read it.
const clinic = await createIdentity();
const clinicXwing = generateBQERecipientKeyPair();
const rx = vernot({ identity: clinic, peers, xwingSecretKey: clinicXwing.secretKey });
const sealed = await v.encrypt(newMessage("task_request", "Results for MRN 448812 are ready."), clinicXwing.publicKey);
const opened = await rx.verify(sealed, { from: agent.keyId });
console.log(sealed.format, opened.verified, opened.decrypted, JSON.stringify(sealed).includes("448812"));
