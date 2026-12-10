// Model provenance: every message an agent signs names the model that produced it (provider,
// model ID, version) and the SHA-256 of its prompts, never the prompts. The record sits in signed
// metadata, so it cannot be added, removed or changed later, and a receipt over the message covers it.
// Run from the repo root:
//   npm ci && npm run example:provenance
import { createIdentity, publicRecord } from "../src/vernot/sdk";
import { Trail, verifyTrail } from "../src/vernot/trail";
import { modelProvenance, promptHash } from "../src/vernot/provenance";

const SYSTEM_PROMPT = "You are the refunds agent for Acme. Refund at most $500 without a person.";

const agent = await createIdentity();
const peers = [publicRecord(agent)];

// Hash the prompts here; only the hashes are signed.
const model = await modelProvenance({ provider: "anthropic", model: "claude-opus-5-5", version: "2026-11-01", systemPrompt: SYSTEM_PROMPT });
console.log("signed model record:", model);

// Every record of this trail carries it.
const trail = new Trail({ identity: agent, peers, model });
await trail.call("c1", "refund", { order: "A-1009", amount: 120 });
await trail.result("c1", { refunded: true });
await trail.seal();

// An auditor who knows which model and system prompt were approved checks every record against them.
const approved = { required: true, provider: "anthropic", model: "claude-opus-5-5", systemPromptSha256: await promptHash(SYSTEM_PROMPT) };
const report = await verifyTrail(trail.records, peers, { requireSealed: true, model: approved });
console.log("trail verifies:", report.ok, "models seen:", report.models.map((m) => `${m.provider}/${m.model}@${m.version}`));

// A run on another system prompt (here, one with the $500 rule removed) does not pass.
const drifted = new Trail({ identity: agent, peers, model: await modelProvenance({ provider: "anthropic", model: "claude-opus-5-5", version: "2026-11-01", systemPrompt: "You are the refunds agent for Acme." }) });
await drifted.output("done");
await drifted.seal();
const bad = await verifyTrail(drifted.records, peers, { requireSealed: true, model: approved });
console.log("drifted system prompt refused:", !bad.ok, bad.problems[0]);

// Plain messages carry it the same way: vernot({ identity, peers, model }) signs it into each one,
// and the receiver checks it with checkProvenance(msg, approved) after verifying.
if (!report.ok || bad.ok) process.exit(1);
