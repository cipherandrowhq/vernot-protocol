// The checks behind the home page's live code panel: the open VERNOT SDK, in the browser, with sample keys from fixed
// public seeds. Bundled into ../assets/live-lab.js by build.mjs. Nothing here is sent anywhere.
import { createIdentity, publicRecord, vernot } from "vernot/sdk";
import { StaticKeyResolver, type KeyRecord } from "vernot/verifier";
import { issueGrant, checkMessageDelegation } from "vernot/delegation";
import { Trail, verifyTrail, type TrailRecord } from "vernot/trail";
import { signApproval } from "vernot/approval";
import { bytesToHex } from "vernot/codebook";
import type { VernotJ } from "vernot/core";

const seed = (n: number) => { const s = new Uint8Array(32); s.fill(n); s[0] = 0x56; return s; };
const HOUR = 3600_000, ACTION = "mcp:tool:pay_invoice";

export async function createLab() {
  const [jane, agent, bot, globex] = await Promise.all([1, 2, 3, 4].map((n) => createIdentity({ seed: seed(n) })));
  const recs = { jane: publicRecord(jane, "jane", "acme"), agent: publicRecord(agent, "procurement-agent", "acme"), bot: publicRecord(bot, "invoice-bot", "acme"), globex: publicRecord(globex, "globex-billing", "globex") };
  const all = Object.values(recs);

  /** Jane grants the agent `first`, the agent hands `second` to the bot, the bot asks for `amount`, Globex checks. */
  async function delegation(first: number, second: number, amount: number, revoked: boolean) {
    const to = { type: "to", key_ids: [globex.keyId] }, max = (value: number) => ({ type: "max", field: "/amount", value });
    const a = await issueGrant(jane, { subject: agent.keyId, scope: [ACTION], caveats: [max(first), to], ttlMs: HOUR });
    const b = await issueGrant(agent, { subject: bot.keyId, scope: [ACTION], caveats: [max(second), to], ttlMs: HOUR - 1000, parent: a });
    const args = { amount }, msg = { id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))), type: "task_request", content: JSON.stringify(args), confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" } as VernotJ;
    const env = await vernot({ identity: bot, peers: all, delegation: [a, b] }).sign(msg, globex.keyId);
    const resolver = new StaticKeyResolver(revoked ? all.map((r) => (r === recs.agent ? { ...r, revoked_at: new Date(Date.now() - 1000).toISOString() } as KeyRecord : r)) : all);
    const t = performance.now(), m = await vernot({ identity: globex, peers: resolver }).verify(env as never, { from: bot.keyId });
    if (!m.verified) return { ok: false, reason: m.rejectReason ?? "message", detail: "", ms: performance.now() - t };
    const r = await checkMessageDelegation(m.msg, m.keyId, { action: ACTION, args, recipient: globex.keyId }, { resolver, trustedRoots: [jane.keyId], required: true, grantStatus: "off" }) as { ok: boolean; reason?: string; detail?: string };
    return { ok: r.ok, reason: r.reason ?? "", detail: r.detail ?? "", ms: performance.now() - t };
  }

  let trail: TrailRecord[] = [];
  /** Records one run and seals it. Returns what to show for each record. */
  async function handoffs() {
    const t = new Trail({ identity: agent, peers: all, format: "json" }); // the readable form, so an edit is one word
    await t.call("q", "get_quote", { lane: "Chicago to Dallas" });
    await t.result("q", { rate: "$2.41 per mile" });
    await t.handoff("planner-agent", "booking-agent");
    await t.seal();
    trail = t.records;
    return trail.map((r) => ({ kind: r.kind, hash: r.wire_sha256 }));
  }
  /** Checks a copy of the run after somebody has changed it. */
  async function checkRun(how: "" | "edit" | "remove" | "swap" | "cut") {
    let c = structuredClone(trail);
    if (how === "edit") c[1] = JSON.parse(JSON.stringify(c[1]).replace("$2.41", "$1.41"));
    if (how === "remove") c.splice(1, 1);
    if (how === "swap") { const [a, b] = [c[1], c[2]]; c[1] = { ...b, seq: 1 }; c[2] = { ...a, seq: 2 }; }
    if (how === "cut") c = c.slice(0, -1);
    const t = performance.now(), r = await verifyTrail(c, all, { requireSealed: true });
    return { ok: r.ok, problems: r.problems, records: r.records, ms: performance.now() - t };
  }

  /** The agent asks to pay, Jane says yes, says no, or is never asked, and the tool runs anyway. */
  async function approval(decision: "approved" | "denied" | "none") {
    const t = new Trail({ identity: agent, peers: all }), call = await t.call("p", "pay_invoice", { amount: 12400 });
    if (decision !== "none") await t.approval("p", await signApproval(jane, { agent: agent.keyId, action: ACTION, target: call.wire_sha256, trail: t.trailId, decision }));
    await t.result("p", "paid");
    const s = performance.now(), r = await verifyTrail(t.records, all, { approvals: { approvers: [jane.keyId], require: ["pay_invoice"] } });
    return { ok: r.ok, problems: r.problems, records: r.records, hashes: t.records.map((x) => x.wire_sha256), ms: performance.now() - s };
  }
  return { delegation, handoffs, checkRun, approval };
}
