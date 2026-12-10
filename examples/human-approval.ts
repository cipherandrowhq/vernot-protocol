// Human approval: a person signs off on one tool call, and the sign-off goes into the agent's
// signed trail. The approval names the agent, the action and the hash of exactly that call, so it
// cannot be reused for another call. It holds hashes only: no arguments, no note text.
// An auditor checks it offline from key records alone.
// Run from the repo root:
//   npm ci && npm run example:approval
import { createIdentity, publicRecord } from "../src/vernot/sdk";
import { Trail, verifyTrail } from "../src/vernot/trail";
import { issueGrant } from "../src/vernot/delegation";
import { signApproval } from "../src/vernot/approval";

const agent = await createIdentity();     // the payments agent
const jane = await createIdentity();      // the person who approves payments (her passkey-backed key)
const janeApp = await createIdentity();   // her approval app, which signs for her under a grant
const peers = [publicRecord(agent), publicRecord(jane), publicRecord(janeApp)];
const policy = { approvers: [jane.keyId], require: ["transfer_funds"] };

// 1. The agent records the call it wants to make. Its wire hash is what Jane approves.
const trail = new Trail({ identity: agent, peers });
const call = await trail.call("c1", "transfer_funds", { to: "acct_9", amount: 900 });

// 2. Jane's app shows her the call; she approves. Her grant lets the app approve, not act.
const grant = await issueGrant(jane, { subject: janeApp.keyId, scope: ["approve:mcp:tool:*"], principal: "mailto:jane@acme.example" });
const approval = await signApproval(janeApp, {
  agent: agent.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256, trail: trail.trailId,
  reason: "Vendor confirmed by phone", method: "passkey", ttlMs: 15 * 60_000, chain: [grant],
});
await trail.approval("c1", approval);

// 3. The tool runs, the agent records the result and seals the trail.
await trail.result("c1", { ok: true });
await trail.seal();

const report = await verifyTrail(trail.records, peers, { requireSealed: true, approvals: policy });
console.log("trail verifies:", report.ok, report.approvals);

// 4. Without an approval, the same tool call fails the audit.
const skipped = new Trail({ identity: agent, peers });
await skipped.call("c1", "transfer_funds", { to: "acct_9", amount: 900 });
await skipped.result("c1", { ok: true });
const bad = await verifyTrail(skipped.records, peers, { approvals: policy });
console.log("ran without approval:", bad.problems);

// 5. Jane's approval cannot be moved onto another call.
const other = new Trail({ identity: agent, peers });
await other.call("c1", "transfer_funds", { to: "acct_666", amount: 9000 });
const moved = await other.approval("c1", approval).then(() => "accepted", (e: Error) => e.message);
console.log("approval moved to another call:", moved);

if (!report.ok || bad.ok || moved === "accepted") process.exit(1);
