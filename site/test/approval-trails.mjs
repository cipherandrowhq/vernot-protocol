// Trails with approvals signed in ways the receipt viewer must describe with care. Signed with the library in src/vernot.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const out = await build({
  entryPoints: [fileURLToPath(new URL("../../src/vernot/index.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", target: "es2022", write: false, logLevel: "error",
});
export const lib = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].contents).toString("base64"));
const { createIdentity, publicRecord, signApproval, issueGrant, vernot, Trail, StaticKeyResolver } = lib;

const agent = await createIdentity(), jane = await createIdentity(), helper = await createIdentity();
const named = (id, agent_id) => ({ ...publicRecord(id), agent_id, owner: "Example Bank" });
const recs = [named(agent, "payments-agent"), named(jane, "jane-approvals"), named(helper, "helper-agent")];
export const keys = { name: "the test keys", resolver: new StaticKeyResolver(recs) };
export const agentKey = agent.keyId;

/** One tool call and its approval. `by` signs the approval; `signedAfterMs` is how long after the action's result. */
export async function trail({ by = jane, from, decision = "approved", signedAfterMs, result = true } = {}) {
  const start = Date.now() - 60 * 60_000;
  let clock = start;
  const records = [];
  const t = new Trail(vernot({ identity: agent, peers: recs, now: () => (clock += 1_000) }), { onRecord: (r) => { records.push(r); } });
  const call = await t.call("c1", "transfer_funds", { amount: "48,000.00 USD" });
  // The approval record is signed at start + 2 s and the result at start + 3 s.
  const signed = signedAfterMs === undefined ? clock : start + 3_000 + signedAfterMs;
  const action = "mcp:tool:transfer_funds";
  const chain = from ? [await issueGrant(from, { subject: by.keyId, scope: [`approve:${action}`], ttlMs: 3 * 3600_000, now: () => start })] : undefined;
  const approval = await signApproval(by, { agent: agent.keyId, action, target: call.wire_sha256, trail: t.trailId, decision, principal: "mailto:jane@example.com", ...(chain ? { chain } : {}), now: () => signed });
  await t.approval("c1", approval);
  if (result) await t.result("c1", { status: "sent" });
  await t.seal();
  return { text: records.map((r) => JSON.stringify(r)).join("\n"), records, approval };
}
export const people = { agent, jane, helper };
