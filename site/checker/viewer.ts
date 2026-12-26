// Receipt viewer core: reads a VERNOT trail (or one human approval) and explains it in plain words.
// Runs in the browser like the checker. Nothing is uploaded; only key IDs are looked up.
import { verifyTrail, Trail, wireBytes, TRAIL_KEY, type TrailRecord } from "vernot/trail";
import { verifyVernot, StaticKeyResolver, keyRecordStatus, type KeyRecord, type KeyResolver } from "vernot/verifier";
import { isSignedJ, verifySignedJ } from "vernot/signedJ";
import { fromEnvelope } from "vernot/mcpEnvelope";
import { APPROVAL_SKEW_MS, parseApproval, verifyApproval, signApproval, type HumanApproval } from "vernot/approval";
import { parseProvenance, modelProvenance, MODEL_META_KEY, type ModelProvenance } from "vernot/provenance";
import { vernot as makeVernot, createIdentity, keyRecordFromJson, keyRecordToJson, type VernotIdentity } from "vernot/sdk";
import { verifyReceipt, type Receipt } from "vernot/receipts/attestation";
import { ReceiptLog, MemoryLogStore, LocalAttester, RECEIPT_ORIGIN_PLACEHOLDER } from "vernot/receipts/log";
import type { Stamper } from "vernot/stampQueue";
import type { VernotJ } from "vernot/core";
import { askOnce, isTrailRecord, kitOutput, lookupFailure, type Check, type CheckState, type KeySource, type CheckOptions } from "./core";

export type ViewVerdict = "valid" | "review" | "invalid" | "unreadable";
export type InputKind = "trail" | "approval" | "message" | "empty";

export interface Party { keyId: string; agentId?: string; owner?: string; status?: string; source?: string }

export interface ApprovalView {
  decision: "approved" | "denied";
  /** Who approved, as the approval names them (not checked), and how they confirmed. */
  principal?: string; method?: string;
  approver: Party;
  action: string;
  signedAt: string; expiresAt?: string;
  /** pass: signature checks against a known key; warn: could not be checked; fail: does not hold. */
  state: CheckState; detail: string;
  /** The SHA-256 of what was approved. In a trail, the tool call record's fingerprint. */
  target: string;
  reasonSha256?: string;
  /** Signed with a key of the agent it covers, so it does not show that another person decided. */
  ownKey?: boolean;
  /** Signed after the action's result. */
  late?: boolean;
  /** The key could not be confirmed, or could not be looked up. */
  unconfirmed?: boolean;
}

export interface Step {
  seq: number; kind: string; at: string;
  /** One plain sentence: what happened. */
  title: string;
  /** Readable details (tool arguments, output). Values signed only as fingerprints say so. */
  details: [string, string][];
  model?: ModelProvenance;
  approval?: ApprovalView;
  receipt?: { state: CheckState; detail: string; trustedTime?: string };
  state: CheckState; problem?: string;
  fingerprint: string;
}

export interface TrailView {
  kind: "trail";
  verdict: ViewVerdict; headline: string; summary: string;
  trailId?: string; agent?: Party; sealed: boolean; head: string; records: number;
  steps: Step[]; models: ModelProvenance[]; checks: Check[];
  ms: number;
}

export interface ApprovalOnlyView {
  kind: "approval";
  verdict: ViewVerdict; headline: string; summary: string;
  approval?: ApprovalView; agent?: Party; checks: Check[]; ms: number;
}

export type View = TrailView | ApprovalOnlyView;

export interface ViewOptions {
  /** The registry (or sample keys). Keys in the file are used only when this does not know a key. */
  keys: KeySource;
  receiptTrust?: CheckOptions["receiptTrust"];
  now?: () => number;
}

// ---------- reading input ----------

interface Read { kind: InputKind; records?: TrailRecord[]; approval?: unknown; keys: KeyRecord[]; head?: string }

const MAX_CHARS = 4 * 1024 * 1024;

/** What the pasted text looks like: a trail, one approval, a single signed message, or nothing. */
export function inputKind(text: string): InputKind {
  const t = text.trim();
  if (!t) return "empty";
  try { return read(t).kind; } catch { return t.startsWith("{") || t.startsWith("[") ? "trail" : "message"; }
}

const isRecord = (x: unknown): x is TrailRecord => isTrailRecord(x);

function read(text: string): Read {
  const t = text.trim();
  if (t.length > MAX_CHARS) throw new Error("That is over 4 MB. The viewer reads trails up to 4 MB.");
  let keys: KeyRecord[] = [];
  const keysFrom = (v: unknown) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) throw new Error("\"keys\" must be a list of key records.");
    keys = v.map((k, i) => { try { return keyRecordFromJson(k); } catch (e) { throw new Error(`Key ${i + 1} in the file is not a valid key record (${(e as Error).message.replace(/^invalid_key_record: /, "")}).`); } });
  };
  // Kits hand back { records, publicKey }: one key record instead of a "keys" list.
  const fromKit = (o: Record<string, unknown>): Read => {
    keysFrom(o.keys ?? (o.publicKey && typeof o.publicKey === "object" ? [o.publicKey] : undefined));
    return { kind: "trail", records: (o.records ?? o.trail) as TrailRecord[], keys, head: typeof o.head === "string" ? o.head : undefined };
  };
  if (t.startsWith("{") && !t.includes("\n{")) {
    let j: Record<string, unknown>;
    try { j = JSON.parse(t); } catch { throw new Error("This looks like JSON but it does not parse. Check for a missing bracket or quote."); }
    if (isRecord(j)) return { kind: "trail", records: [j], keys };
    const kit = kitOutput(j);
    if (kit) return fromKit(kit);
    if (j.vernot_approval !== undefined) return { kind: "approval", approval: j, keys };
    if (j.approval && typeof j.approval === "object" && !Array.isArray(j.records ?? j.trail)) { keysFrom(j.keys); return { kind: "approval", approval: j.approval, keys }; }
    if (Array.isArray(j.records ?? j.trail)) throw new Error("Some entries in \"records\" are not trail records.");
    if (typeof j.wire === "string") return { kind: "message", keys };
    throw new Error("This JSON is not a trail, an approval or a signed message.");
  }
  if (t.startsWith("[")) {
    let a: unknown;
    try { a = JSON.parse(t); } catch { throw new Error("This looks like JSON but it does not parse. Check for a missing bracket or quote."); }
    const kits = Array.isArray(a) ? a.map(kitOutput) : [];
    if (kits.length && kits.every((x) => x !== null)) {
      if (kits.length > 1) throw new Error(`This holds ${kits.length} trails. Open them one at a time.`);
      return fromKit(kits[0]!);
    }
    if (!Array.isArray(a) || !a.every(isRecord)) throw new Error("This list is not a list of trail records.");
    return { kind: "trail", records: a, keys };
  }
  if (t.startsWith("{")) {
    // JSONL: one record per line, as Trail's onRecord writes it.
    const lines = t.split("\n").filter((l) => l.trim());
    const recs = lines.map((l, i) => { try { return JSON.parse(l); } catch { throw new Error(`Line ${i + 1} is not valid JSON. A trail file has one record per line.`); } });
    if (!recs.every(isRecord)) throw new Error("Some lines are not trail records.");
    return { kind: "trail", records: recs, keys };
  }
  return { kind: "message", keys };
}

// ---------- keys ----------

interface Keys { resolver: KeyResolver; source: Map<string, string>; fromFile: Set<string>; name: string; /** Keys whose lookup failed, and why. */ failed: Map<string, string> }

/** Registry first, asked once per key for the whole file. A key the registry does not know falls back to the keys in the file, marked as such. */
function keysFor(src: KeySource, fileKeys: KeyRecord[]): Keys {
  const file = new StaticKeyResolver(fileKeys);
  const source = new Map<string, string>(), fromFile = new Set<string>(), failed = new Map<string, string>();
  const registry = askOnce({ resolve: async (id) => { try { return await src.resolver.resolve(id); } catch (e) { failed.set(id, lookupFailure(e)); throw e; } } });
  const resolver: KeyResolver = {
    async resolve(id: string) {
      const r = await registry.resolve(id);
      if (r) { source.set(id, src.pinnedKeyId === id ? "your pinned key" : src.pinnedKeyId ? "the VERNOT registry" : src.name); return r; }
      const f = await file.resolve(id);
      if (f) { source.set(id, "the file you opened"); fromFile.add(id); }
      return f;
    },
  };
  return { resolver, source, fromFile, failed, name: src.name };
}

async function party(k: Keys, id: string, at: number): Promise<Party> {
  let r: KeyRecord | null = null;
  try { r = (await k.resolver.resolve(id)) as KeyRecord | null; } catch { r = null; }
  if (!r) return { keyId: id, status: "unknown" };
  return { keyId: id, agentId: r.agent_id || undefined, owner: r.owner || undefined, status: keyRecordStatus(r, at), source: k.source.get(id) };
}

export const partyName = (p: Party | undefined): string =>
  !p ? "an unknown agent" : p.agentId ? `${p.agentId}${p.owner ? ` (${p.owner})` : ""}` : `key ${p.keyId.slice(0, 8)}…${p.keyId.slice(-4)}`;

// ---------- plain words ----------

const CODE: Record<string, string> = {
  bad_signature: "The signature does not match. This record was changed after it was signed.",
  key_unknown: "The signer's key is not in the registry or the file, so nobody can say who signed it.",
  key_mismatch: "The key on record does not match the key ID in the record.",
  key_revoked: "The signer's key was revoked before this was signed.",
  key_expired: "The signer's key had expired.",
  recipient_mismatch: "The record is addressed to someone else.",
  truncated: "The record is cut short.",
  invalid_message: "The record is damaged or not a VERNOT message.",
  unavailable: "The key registry did not answer. Try again shortly.",
  format_not_allowed: "The key's owner did not allow this format.",
  "unreadable envelope": "The record's message is damaged.",
};

function plain(p: string): string {
  const s = p.replace(/^record \d+: /, "");
  if (CODE[s]) return CODE[s];
  if (/^expected seq/.test(s)) return "A record is missing or repeated here. The trail is not complete.";
  if (/comes after the trail's closing record/.test(s)) return "This record was added after the trail was closed.";
  if (/malformed closing record/.test(s)) return "The closing record does not match the records before it.";
  if (/signed by a different key/.test(s)) return "This record was signed by a different agent than the rest.";
  if (/record fields do not match/.test(s)) return "The time or kind shown for this record differs from what was signed.";
  if (/belongs to another trail/.test(s)) return "This record belongs to another trail.";
  if (/signed seq is/.test(s)) return "This record was signed with a different position in the trail.";
  if (/does not follow the previous record/.test(s)) return "This record does not follow the one before it. Records were removed, added or reordered.";
  if (/wire_sha256 does not match/.test(s)) return "The fingerprint listed for this record does not match it.";
  if (/^values\b/.test(s)) return "A value shown beside this record does not match the fingerprint that was signed.";
  if (/message id used twice/.test(s)) return "This record repeats an earlier one.";
  if (/result for a call that is not in the trail/.test(s)) return "A tool result with no matching tool call.";
  if (/second result for one call/.test(s)) return "A second result for the same tool call.";
  if (/ran after a person denied/.test(s)) return "The tool ran after a person said no.";
  if (/ran without a verified human approval/.test(s)) return "The tool ran without a checked human approval.";
  if (/ran after its approval expired/.test(s)) return "The tool ran after its approval had expired.";
  if (/approval/.test(s)) return `The approval does not hold: ${s.replace(/_/g, " ")}.`;
  if (/^provenance_invalid/.test(s)) return "The model details on this record are not well formed.";
  if (/^receipt /.test(s)) return `The receipt does not hold (${s.slice(8).replace(/_/g, " ")}).`;
  if (/not sealed/.test(s)) return "The trail has no closing record, so records could have been cut from the end.";
  if (/expected head/.test(s)) return "The trail does not end where you were told it ends.";
  return s;
}

const TOOL_WORDS: Record<string, string> = { tool_call: "Asked to use a tool", tool_result: "Tool finished", handoff: "Handed off", agent_output: "Gave an answer", task_result: "Closed the trail", approval_granted: "A person approved", approval_denied: "A person said no" };

function show(v: unknown): string {
  if (typeof v === "string") return v;
  const s = JSON.stringify(v, null, 2);
  return s === undefined ? String(v) : s;
}

const isDigest = (v: unknown) => !!v && typeof v === "object" && "vernot_digest" in (v as object);

function bodyDetails(m: VernotJ, rec: TrailRecord): { title: string; details: [string, string][] } {
  let b: Record<string, unknown> = {};
  try { b = JSON.parse(m.content); } catch { return { title: TOOL_WORDS[m.type] ?? m.type, details: [["Content", m.content]] }; }
  const hidden = "Hidden. Only a fingerprint was signed, so the value is not in this copy.";
  const val = (k: string) => rec.values && k in rec.values ? show(rec.values[k]) : isDigest(b[k]) ? hidden : show(b[k]);
  if (isDigest(b) && Object.keys(b).length === 3) return { title: TOOL_WORDS[m.type] ?? m.type, details: [["Content", "Too large to sign in full. Only its fingerprint was signed."]] };
  switch (m.type) {
    case "tool_call": return { title: `Asked to use the tool ${typeof b.name === "string" ? b.name : "(name hidden)"}`, details: [["Inputs", val("arguments")]] };
    case "tool_result": return { title: b.isError === true ? "The tool returned an error" : "The tool finished", details: [["Output", val("output")]] };
    case "handoff": return { title: `Handed the task from ${show(b.from)} to ${show(b.to)}`, details: [] };
    case "agent_output": return { title: `Gave its answer${typeof b.agent === "string" && b.agent ? ` as ${b.agent}` : ""}`, details: [["Answer", val("output")]] };
    case "task_result": return b.trail_end === true ? { title: `Closed the trail after ${show(b.records)} records`, details: [] } : { title: "Task result", details: [["Content", m.content]] };
    case "approval_granted": case "approval_denied": return { title: m.type === "approval_granted" ? "A person approved the action" : "A person said no", details: [] };
    default: return { title: m.type, details: [["Content", m.content]] };
  }
}

const fmt = (t: string | number) => new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");

const OWN_KEY = "The record shows this was signed with the agent's own key, so it does not show that someone else decided.";
const OWN_GRANT = "The record shows the agent's own key gave this approver the right to decide, so it does not show that someone else decided.";
const LATE = "The record shows this was signed after the action ran.";

/** `ranAt` is when the trail says the action's result came back, if it did. */
async function approvalView(a: HumanApproval, k: Keys, at: number, actionAt: number, ranAt?: number): Promise<ApprovalView> {
  const approver = await party(k, a.approver, at);
  // The viewer does not know who may approve, so any key it can find counts; it names that key
  // so the reader can judge. Expiry is judged at the time the tool ran.
  const r = await verifyApproval(a, { resolver: k.resolver, approvers: () => true, at, actionAt });
  let state: CheckState, detail: string;
  if (r.ok) {
    state = k.fromFile.has(a.approver) ? "warn" : "pass";
    detail = `Signed by ${partyName(approver)}. Signature checks out.${state === "warn" ? ` The key came with the file, not from a registry${a.approver === a.agent ? "" : ", so confirm it belongs to this person"}.` : ""}`;
  } else if (r.reason === "approval_untrusted" && approver.status === "unknown") {
    state = "warn"; detail = "The approver's key is not in the registry or the file, so the signature cannot be checked.";
  } else if (r.reason === "unavailable") {
    state = "warn"; detail = CODE.unavailable;
  } else {
    state = "fail";
    detail = r.reason === "approval_signature" ? "The approval's signature does not match. It was changed after signing."
      : r.reason === "approval_expired" ? (r.detail === "signed in the future" ? "The approval is dated in the future." : `The approval had expired (${a.expires_at ? fmt(a.expires_at) : ""}) before the tool ran.`)
      : r.reason === "approval_untrusted" ? `The approver's key cannot approve this (${r.detail ?? "not trusted"}).`
      : `The approval is not well formed (${r.detail ?? r.reason}).`;
  }
  // True statements about whose key signed and when. They never turn a fault into less than a fault.
  const ownKey = a.approver === a.agent || !!a.chain?.some((g) => g.issuer === a.agent);
  const late = ranAt !== undefined && Date.parse(a.signed_at) > ranAt + APPROVAL_SKEW_MS;
  const unconfirmed = state === "warn";
  if (state !== "fail" && (ownKey || late)) {
    state = "warn";
    detail += [ownKey ? ` ${a.approver === a.agent ? OWN_KEY : OWN_GRANT}` : "", late ? ` ${LATE}` : ""].join("");
  }
  return {
    decision: a.decision, principal: r.ok ? r.principal ?? a.principal : a.principal, method: a.method, approver, action: a.action,
    signedAt: a.signed_at, expiresAt: a.expires_at, state, detail, target: a.target, reasonSha256: a.reason_sha256,
    ...(ownKey ? { ownKey } : {}), ...(late ? { late } : {}), ...(unconfirmed ? { unconfirmed } : {}),
  };
}

// ---------- the trail ----------

/** Reads and checks a trail or one approval. Returns null when the text is a single signed message (use check()). */
export async function view(text: string, o: ViewOptions): Promise<View | null> {
  const t0 = performance.now();
  const now = (o.now ?? Date.now)();
  const checks: Check[] = [];
  const add = (id: string, label: string, state: CheckState, detail: string) => checks.push({ id, label, state, detail });
  let r: Read;
  try { r = read(text); } catch (e) {
    add("read", "Read the file", "fail", (e as Error).message);
    return { kind: "trail", verdict: "unreadable", headline: "Can't read this", summary: (e as Error).message, sealed: false, head: "", records: 0, steps: [], models: [], checks, ms: Math.round(performance.now() - t0) };
  }
  if (r.kind === "message" || r.kind === "empty") return null;
  const k = keysFor(o.keys, r.keys);
  if (r.kind === "approval") return approvalOnly(r, k, now, checks, t0);

  const recs = [...r.records!].sort((a, b) => a.seq - b.seq);
  add("read", "Read the file", "pass", `${recs.length} record${recs.length === 1 ? "" : "s"}${r.keys.length ? `, plus ${r.keys.length} key${r.keys.length === 1 ? "" : "s"}` : ""}.`);
  const receipts = o.receiptTrust ? { resolver: o.receiptTrust.attester, logs: [{ publicKey: o.receiptTrust.logPk, origin: o.receiptTrust.origin }] } : undefined;
  let rep: Awaited<ReturnType<typeof verifyTrail>>;
  try { rep = await verifyTrail(recs, k.resolver, { ...(receipts ? { receipts } : {}), ...(r.head ? { head: r.head } : {}) }); } catch (e) {
    add("chain", "Records", "fail", `The trail could not be checked (${(e as Error).message}).`);
    return { kind: "trail", verdict: "invalid", headline: "Can't check this trail", summary: "Something in the file is damaged.", sealed: false, head: "", records: recs.length, steps: [], models: [], checks, ms: Math.round(performance.now() - t0) };
  }
  // The library stopped before checking anything: a position in the file is not a whole number.
  if (rep.problems.some((p) => /^line \d+: /.test(p))) {
    const why = "A record's position is not a whole number, so the order can't be checked. The file was changed or damaged.";
    add("chain", "Order", "fail", why);
    return { kind: "trail", verdict: "invalid", headline: "This trail does not hold", summary: why, sealed: false, head: "", records: recs.length, steps: [], models: [], checks, ms: Math.round(performance.now() - t0) };
  }
  // Everything the library refused, apart from lookups that got no answer.
  const faults = rep.problems.filter((p) => !(k.failed.size && NO_ANSWER.test(p)));
  const bySeq = new Map<number, string>();
  const general: string[] = [];
  const stopSeqs = new Set<number>();
  for (const p of rep.problems) {
    const m = /^record (\d+): /.exec(p);
    if (m && !GOES_ON.test(p)) stopSeqs.add(+m[1]);
    if (m && !bySeq.has(+m[1])) bySeq.set(+m[1], plain(p)); else if (!m) general.push(plain(p));
  }

  // Decode each record for display. A record that does not verify is still listed, marked, and its content hidden.
  const steps: Step[] = [];
  const resultTime = new Map<string, number>();
  const decoded: (VernotJ | null)[] = [];
  for (const rec of recs) {
    let m: VernotJ | null = null;
    try {
      const env = rec.envelope as unknown as { key_id?: string };
      const vo = { mode: "archive" as const, resolver: k.resolver, recipientKeyIds: [env?.key_id ?? ""] };
      const open = (o: typeof vo & { trustedTime?: string }) => (isSignedJ(rec.envelope) ? verifySignedJ(rec.envelope, o) : verifyVernot(fromEnvelope(rec.envelope), o));
      let v = await open(vo);
      // A key that ended later still vouches for what its receipt dates from before.
      if (!v.verified && receipts && rec.stamp?.receipt !== undefined) {
        const rv = await verifyReceipt(rec.stamp.receipt as Receipt, wireBytes(rec.envelope), { ...receipts, signerResolver: k.resolver });
        if (rv.ok) v = await open({ ...vo, trustedTime: rv.trustedTime });
      }
      if (v.verified) m = v.msg;
    } catch { m = null; }
    decoded.push(m);
    if (m?.type === "tool_result" && typeof m.metadata.in_reply_to === "string") resultTime.set(m.metadata.in_reply_to, Date.parse(m.timestamp));
  }
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i], m = decoded[i];
    const problem = bySeq.get(rec.seq);
    // Values that don't match what was signed are never shown.
    const shown = rep.problems.some((p) => p.startsWith(`record ${rec.seq}: values`)) ? { ...rec, values: undefined } : rec;
    const step: Step = { seq: rec.seq, kind: rec.kind, at: m?.timestamp ?? rec.signed_at, title: TOOL_WORDS[rec.kind] ?? rec.kind, details: [], state: problem ? "fail" : m ? "pass" : "warn", fingerprint: rec.wire_sha256, ...(problem ? { problem } : {}) };
    if (m) {
      const d = bodyDetails(m, shown);
      step.title = d.title; step.details = d.details;
      const pv = parseProvenance(m.metadata[MODEL_META_KEY]);
      if (pv) step.model = pv;
      const ap = rec.approval !== undefined ? parseApproval(rec.approval) : null;
      if (ap) {
        const ref = typeof m.metadata.in_reply_to === "string" ? m.metadata.in_reply_to : "";
        const ranAt = resultTime.get(ref);
        step.approval = await approvalView(ap, k, now, ranAt ?? Date.parse(ap.signed_at), ranAt);
        step.title = decided(ap, step.approval);
        if (problem && /approval/i.test(problem)) step.approval = { ...step.approval, state: "fail", detail: problem };
        if (step.state === "pass" && step.approval.state !== "pass") step.state = step.approval.state;
      }
    } else if (!problem) {
      step.problem = "This record could not be read.";
    }
    const st = rec.stamp;
    if (st?.receipt !== undefined) {
      step.receipt = !receipts ? { state: "warn", detail: "A receipt is attached, but this page has no receipt log set up to check it." }
        : problem && /receipt/.test(problem) ? { state: "fail", detail: problem }
        : problem ? { state: "skip", detail: "Not checked: the record above did not hold." }
        : { state: "pass", detail: "Logged in the receipt log, so the time is independent of the agent." };
    } else if (st) {
      step.receipt = { state: "skip", detail: ["pending", "rejected", "error", "cap_reached", "queue_full"].includes(st.status) ? `No receipt (stamp ${st.status.replace(/_/g, " ")}).` : "No receipt." };
    }
    steps.push(step);
  }

  // Where verifyTrail stopped. It looked at nothing after that.
  const stopAt = steps.findIndex((s) => stopSeqs.has(s.seq));
  if (stopAt >= 0) for (const [i, s] of steps.entries()) if (i >= stopAt) {
    // Nothing beside these records was checked, so none of it is shown as if it were.
    s.details = [];
    if (s.approval) { s.title = TOOL_WORDS[s.kind] ?? s.kind; s.approval = { ...s.approval, state: "skip", detail: "Not checked against this trail, because of the problem above." }; }
    if (s.receipt && s.receipt.state !== "fail") s.receipt = { state: "skip", detail: "Not checked, because of the problem above." };
    if (i > stopAt) { s.state = "skip"; s.problem = "Not checked in order, because of a step above."; if (s.receipt) s.receipt.state = "skip"; }
  }
  const hardStop = stopAt >= 0;
  const closed = rep.sealed;
  const models: ModelProvenance[] = [];
  for (const st of steps) if (st.model && !models.some((x) => JSON.stringify(x) === JSON.stringify(st.model))) models.push(st.model);

  // No answer is not a fault of the record.
  for (const s of steps) if (k.failed.size && s.problem === CODE.unavailable) s.state = "warn";

  const named = (recs[0]?.envelope as unknown as { key_id?: unknown })?.key_id;
  const agentId = typeof named === "string" && named ? named : rep.signer;
  const agent = agentId ? await party(k, agentId, now) : undefined;
  const trailId = recs[0]?.trail;
  const firstFail = steps.find((s) => s.state === "fail");

  // Summary checks.
  if (agent && k.failed.has(agent.keyId)) add("key", "Agent's key", "skip", k.failed.get(agent.keyId)!);
  else if (!agent || agent.status === "unknown") add("key", "Agent's key", "fail", `Not found in ${k.name} or in the file. Nobody can say who signed this trail.`);
  else if (k.fromFile.has(agent.keyId)) add("key", "Agent's key", "warn", `${partyName(agent)}. The key came with the file, not from a registry. Confirm the key ID with the agent's owner.`);
  else add("key", "Agent's key", "pass", `${partyName(agent)}, found in ${agent.source}.`);
  if (agent && o.keys.pinnedKeyId === agent.keyId) add("status", "Key status now", "warn", "Pinned by you, so not checked against the registry. A revoked key would still pass here.");
  else if (agent && agent.status && agent.status !== "active" && agent.status !== "unknown") add("status", "Key status now", rep.stamped ? "warn" : "fail", `The key is ${agent.status}.${rep.stamped ? " Stamped records are judged at their receipt time." : ""}`);
  const sigBad = steps.filter((s) => s.problem && /signature|changed/.test(s.problem)).length;
  add("sigs", "Signatures", sigBad ? "fail" : hardStop ? "skip" : "pass", sigBad ? `${sigBad} record${sigBad === 1 ? " was" : "s were"} changed after signing.` : hardStop ? "Checked up to the first problem." : `All ${recs.length} records are signed and unchanged.`);
  const chainBad = steps.some((s) => s.problem && /missing|follow|repeat|another trail|position|added after|closing record does not/.test(s.problem));
  add("chain", "Order", chainBad ? "fail" : hardStop ? "skip" : "pass", chainBad ? "Records were removed, added or reordered." : hardStop ? "Checked up to the first problem." : "Every record follows the one before it. None removed or reordered.");
  if (general.some((g) => /expected head|not end where/.test(g))) add("head", "Ends where expected", "fail", general.find((g) => /not end where/.test(g))!);
  add("sealed", "Complete", hardStop ? "skip" : closed ? "pass" : "warn", hardStop ? "Not checked, because of the problem above." : closed ? "The trail is closed with a signed final record, so nothing was cut from the end." : "No signed closing record. Records could have been cut from the end. Ask for the full trail or its last fingerprint.");
  const aps = steps.filter((s) => s.approval);
  let unchecked = false;
  if (aps.length) {
    const st: CheckState = aps.some((s) => s.approval!.state === "fail") ? "fail" : aps.some((s) => s.approval!.state === "warn") ? "warn" : "pass";
    const own = aps.filter((s) => s.approval!.ownKey).length, late = aps.filter((s) => s.approval!.late).length;
    unchecked = aps.some((s) => s.approval!.unconfirmed);
    const granted = aps.filter((s) => s.approval!.decision === "approved").length;
    add("approvals", "Human approvals", st, `${granted} approved, ${aps.length - granted} declined.${st === "pass" ? " Each is signed by a known key and tied to its tool call." : st === "fail" ? " Some do not hold." : `${unchecked ? " Some could not be fully checked." : ""}${own ? ` ${own} under the agent's own key.` : ""}${late ? ` ${late} signed after the action ran.` : ""}`}`);
  } else {
    add("approvals", "Human approvals", "skip", "None recorded in this trail.");
  }
  const denied = steps.some((s) => s.problem && /said no|without a checked|approval had expired/.test(s.problem));
  if (denied) add("followed", "Approvals followed", "fail", steps.find((s) => s.problem && /said no|without a checked|approval had expired/.test(s.problem))!.problem!);
  add("model", "Model", models.length ? "pass" : "skip", models.length ? models.map((p) => `${p.provider} ${p.model}${p.version ? ` (${p.version})` : ""}`).join(", ") + ". Signed into each record." : "No model details were signed.");
  const stampedRecs = recs.filter((x) => x.stamp?.receipt !== undefined).length;
  add("receipts", "Receipts", !stampedRecs ? "skip" : !receipts ? "warn" : rep.stamped === stampedRecs ? "pass" : hardStop && !steps.some((x) => x.receipt?.state === "fail") ? "skip" : "fail",
    !stampedRecs ? "No receipts attached. Times come from the agent's own clock." : !receipts ? `${stampedRecs} receipts attached. This page has no receipt log set up to check them.` : `${rep.stamped} of ${recs.length} records have a checked receipt.`);

  // The library's verdict decides: nothing it refused may check out, whichever line above it falls under.
  if (faults.length && !checks.some((c) => c.state === "fail")) add("records", "Records", "fail", plain(faults[0]));

  const fails = checks.filter((c) => c.state === "fail"), warns = checks.filter((c) => c.state === "warn");
  const ms = Math.round(performance.now() - t0);
  const name = partyName(agent);
  let verdict: ViewVerdict, headline: string, summary: string;
  const outage = [...k.failed.values()][0];
  // A lookup that got no answer says nothing about the trail, unless a fault was proven without it.
  const proven = faults.length > 0 || fails.some((c) => c.id === "status" || c.id === "approvals");
  if (outage && !proven) {
    verdict = "unreadable"; headline = "Can't check right now"; summary = cantCheck(outage, "trail");
  } else if (fails.length) {
    verdict = "invalid";
    const f = fails[0];
    headline = f.id === "key" ? "Unknown agent" : f.id === "followed" ? "An approval was not followed" : f.id === "approvals" ? "An approval does not hold" : f.id === "status" ? "Agent's key is no longer trusted" : "This trail does not hold";
    summary = firstFail?.problem ?? f.detail;
    const okBefore = firstFail ? steps.indexOf(firstFail) : 0;
    if (firstFail && f.id !== "key") summary = `Step ${firstFail.seq + 1}: ${firstFail.problem ?? firstFail.approval?.detail ?? f.detail}${okBefore === 1 ? " Step 1 checks out." : okBefore > 1 ? ` Steps 1 to ${okBefore} check out.` : ""}`;
  } else if (warns.length) {
    verdict = "review";
    const w = warns[0];
    headline = w.id === "sealed" ? "Authentic, but may be incomplete" : w.id === "key" ? "Authentic, if the key is right" : w.id === "approvals" ? (unchecked ? "Authentic, approvals not fully checked" : "Authentic, with a note on approvals") : "Authentic, with a caution";
    summary = w.detail;
  } else {
    verdict = "valid";
    headline = "Trail checks out";
    summary = `${recs.length} steps by ${name}, signed, unchanged, in order and complete.${aps.length ? ` ${aps.length} human approval${aps.length === 1 ? "" : "s"} checked.` : ""}`;
  }
  return { kind: "trail", verdict, headline, summary, trailId, agent, sealed: closed && !hardStop, head: rep.head, records: recs.length, steps, models, checks, ms };
}

/** How verifyTrail reports a lookup that got no answer. */
/** Faults verifyTrail notes and reads on. After any other it stops, so a reason not listed here counts as a stop. */
const GOES_ON = /^record \d+: (malformed closing|signed by a different key|record fields do not|belongs to another|signed seq is|does not follow|wire_sha256 does|values\b|provenance_|model_|message id used|result for a call|second result|the tool ran|approval )/;
const NO_ANSWER = /^record \d+: (receipt )?unavailable$/;
const cantCheck = (why: string, what: string) => `Can't check right now. ${why} The ${what} is neither confirmed nor refused.`;
const who = (principal: string) => principal.replace(/^mailto:/, "");
/** Who decided what, as a title. Under the agent's own key the name in the approval is only what the agent wrote, so it is left out. */
const decided = (a: HumanApproval, v: ApprovalView) => v.ownKey
  ? `${a.decision === "approved" ? "Approval" : "Refusal"} of ${actionWords(a.action)}, ${a.approver === a.agent ? "signed with" : "under"} the agent's own key`
  : `${a.principal ? who(a.principal) : "A person"} ${a.decision === "approved" ? "approved" : "said no to"} ${actionWords(a.action)}`;
const actionWords = (action: string) => {
  const m = /^mcp:tool:(.+)$/.exec(action);
  return m ? `the tool ${m[1]}` : action;
};

async function approvalOnly(r: Read, k: Keys, now: number, checks: Check[], t0: number): Promise<ApprovalOnlyView> {
  const add = (id: string, label: string, state: CheckState, detail: string) => checks.push({ id, label, state, detail });
  const done = (v: Omit<ApprovalOnlyView, "kind" | "checks" | "ms">): ApprovalOnlyView => ({ kind: "approval", ...v, checks, ms: Math.round(performance.now() - t0) });
  const a = parseApproval(r.approval);
  if (!a) {
    add("read", "Read the approval", "fail", "This is not a well formed VERNOT approval.");
    return done({ verdict: "unreadable", headline: "Can't read this approval", summary: "A field is missing or has the wrong form." });
  }
  add("read", "Read the approval", "pass", `${a.decision === "approved" ? "Approval" : "Refusal"} ${a.id}.`);
  const av = await approvalView(a, k, now, Math.min(now, a.expires_at ? Date.parse(a.expires_at) - 1 : now));
  const agent = await party(k, a.agent, now);
  const outage = [...k.failed.values()][0];
  if (outage && av.state !== "fail") {
    add("approver", "Approver", "warn", outage);
    return done({ verdict: "unreadable", headline: "Can't check right now", summary: cantCheck(outage, "approval") });
  }
  add("approver", "Approver", av.state, av.detail);
  add("expiry", "Time limit", a.expires_at ? (Date.parse(a.expires_at) > now ? "pass" : "warn") : "skip", a.expires_at ? (Date.parse(a.expires_at) > now ? `Usable until ${fmt(a.expires_at)}.` : `Expired ${fmt(a.expires_at)}. It covered actions taken before then.`) : "No time limit set.");
  add("target", "What it covers", "pass", `Exactly one action by ${partyName(agent)}: the request with fingerprint ${a.target.slice(0, 12)}…. It cannot be reused for another.`);
  const verdict: ViewVerdict = checks.some((c) => c.state === "fail") ? "invalid" : checks.some((c) => c.state === "warn") ? "review" : "valid";
  return done({
    verdict, agent, approval: av,
    headline: verdict === "invalid" ? "This approval does not hold" : `${verdict === "review" ? "Check needed: " : ""}${decided(a, av)}`,
    summary: verdict === "invalid" ? av.detail : `For ${partyName(agent)}, signed ${fmt(a.signed_at)}${a.method ? ` with ${a.method.replace(/_/g, " ")}` : ""}. ${av.detail}`,
  });
}

// ---------- share links ----------
// The trail goes in the part of the link after #, which browsers never send to a server.

const SHARE_PREFIX = "v1.";
/** Longest link we make. Longer trails are shared as a file. */
export const SHARE_MAX = 120_000;

const b64u = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function pipe(b: Uint8Array, t: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([b as BlobPart]).stream().pipeThrough(t));
  return new Uint8Array(await out.arrayBuffer());
}

/** The fragment for a share link (without the #), or null when the text is too large for a link. */
export async function shareFragment(text: string): Promise<string | null> {
  const z = await pipe(new TextEncoder().encode(text.trim()), new CompressionStream("deflate-raw"));
  const f = SHARE_PREFIX + b64u(z);
  return f.length > SHARE_MAX ? null : f;
}

/** The text a share fragment holds. Throws on a damaged link. */
export async function readFragment(fragment: string): Promise<string> {
  const f = fragment.replace(/^#/, "");
  if (!f.startsWith(SHARE_PREFIX)) throw new Error("This link is not a VERNOT viewer link.");
  if (f.length > SHARE_MAX + 16) throw new Error("This link is too long.");
  let raw: Uint8Array;
  try { raw = await pipe(unb64u(f.slice(SHARE_PREFIX.length)), new DecompressionStream("deflate-raw")); } catch { throw new Error("This link is damaged. Copy the whole link and try again."); }
  if (raw.length > MAX_CHARS) throw new Error("This link holds more than 4 MB.");
  return new TextDecoder().decode(raw);
}

// ---------- samples ----------
// Sample keys come from fixed public seeds, so anyone can see how each result looks. They are
// not real agents or people and the page says so.

export interface ViewerDemo {
  keys: KeySource; receiptTrust: NonNullable<CheckOptions["receiptTrust"]>;
  samples: () => Promise<Record<string, string>>;
}

const seed = (n: number) => { const s = new Uint8Array(32); s.fill(n); s[0] = 0x56; s[1] = 0x57; return s; };

export async function makeViewerDemo(nowFn: () => number = Date.now): Promise<ViewerDemo> {
  const day = 86_400_000;
  const t = nowFn();
  const [agentId, jane, attesterId, logId] = await Promise.all([60, 61, 62, 63].map((n) => createIdentity({ seed: seed(n) })));
  const rec = (id: VernotIdentity, agent: string, owner: string): KeyRecord => ({
    key_id: id.keyId, public_key: id.publicKey, algorithm: "ML-DSA-44", agent_id: agent, owner,
    registered_at: new Date(t - 60 * day).toISOString(), expires_at: new Date(t + 300 * day).toISOString(), revoked_at: null,
  });
  const agentRec = rec(agentId, "payments-agent", "Example Bank"), janeRec = rec(jane, "jane-approvals", "Example Bank");
  const resolver = new StaticKeyResolver([agentRec, janeRec]);
  const keys: KeySource = { name: "the sample keys built into this page", resolver };
  const receiptTrust = {
    logPk: logId.publicKey, origin: RECEIPT_ORIGIN_PLACEHOLDER,
    attester: new StaticKeyResolver([rec(attesterId, "receipt-attester", "Cipher & Row (preview)")]),
  };
  const model = await modelProvenance({ provider: "example-ai", model: "example-model-2", version: "2026-11", systemPrompt: "You move money only with a person's approval." });

  const run = async (o: { deny?: boolean; seal?: boolean; stamp?: boolean }) => {
    let clock = nowFn() - 20 * 60_000;
    const now = () => (clock += 7_000);
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: RECEIPT_ORIGIN_PLACEHOLDER, logKey: logId, attester: new LocalAttester({ keyPair: attesterId, resolver, now: () => clock }), now: () => clock });
    const stamper = { stamp: async (wire: Uint8Array) => ({ status: "stamped" as const, receipt: await log.attest(wire) }) } as unknown as Stamper;
    const v = makeVernot({ identity: agentId, peers: [agentRec, janeRec], model, now });
    const records: TrailRecord[] = [];
    const trail = new Trail(v, { ...(o.stamp ? { stamper, stamp: "required" as const } : {}), onRecord: (r) => { records.push(r); } });
    const call = await trail.call("c1", "transfer_funds", { amount: "48,000.00 USD", to: "Acme Supplies, account ending 2291", invoice: "INV-1042" });
    const ap = await signApproval(jane, {
      agent: agentId.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256, trail: trail.trailId,
      decision: o.deny ? "denied" : "approved", principal: "mailto:jane@example.com", method: "passkey", ttlMs: 15 * 60_000, reason: "Matches the signed invoice.", now,
    });
    await trail.approval("c1", ap);
    await trail.result("c1", { status: "sent", reference: "TX-88231" });
    await trail.output("Paid invoice INV-1042: 48,000.00 USD to Acme Supplies.");
    if (o.seal !== false) await trail.seal();
    await trail.flush();
    return records;
  };
  const jsonl = (rs: TrailRecord[]) => rs.map((r) => JSON.stringify(r)).join("\n");

  const samples = async () => {
    const approved = await run({ stamp: true });
    const edited = (await run({})).map((r) => ({ ...r, envelope: { ...r.envelope } as typeof r.envelope }));
    // Edited: the amount in the tool call changed after signing. One byte of the signed wire.
    const env = edited[0].envelope as unknown as { wire: string };
    const w = wireBytes(edited[0].envelope);
    const at = indexOf(w, new TextEncoder().encode("48,000.00"));
    w[at >= 0 ? at : Math.floor(w.length / 3)] = "9".charCodeAt(0);
    env.wire = b64u(w);
    const denied = await run({ deny: true });
    const open = await run({ seal: false });
    const keysFile = { records: await run({}), keys: [keyRecordToJson(agentRec), keyRecordToJson(janeRec)] };
    const call = approved[0];
    const onlyApproval = await signApproval(jane, {
      agent: agentId.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256, trail: call.trail,
      principal: "mailto:jane@example.com", method: "passkey", ttlMs: 15 * 60_000, reason: "Matches the signed invoice.", now: nowFn,
    });
    return {
      approved: jsonl(approved),
      edited: jsonl(edited),
      denied: jsonl(denied),
      open: jsonl(open),
      approval: JSON.stringify(onlyApproval, null, 2),
      withkeys: JSON.stringify(keysFile),
    };
  };
  return { keys, receiptTrust, samples };
}

function indexOf(h: Uint8Array, n: Uint8Array): number {
  outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; }
  return -1;
}

export { TRAIL_KEY };
