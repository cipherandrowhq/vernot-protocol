// Runs one agent action under VERNOT: check the limits, sign the call, get a receipt, act, sign the result.
// Server only. No receipt means the action does not run.
import { createIdentity, keyRecordToJson, publicRecord, registerAgentKey, Stamper, Trail } from "@vernotprotocol/sdk";

const API = "https://api.vernot.dev";
type Db = { from(table: string): any; rpc(fn: string, args: Record<string, unknown>): any };
export type Limits = { perCall?: number; perDay?: number };

async function connect() {
  const apiKey = process.env.VERNOT_API_KEY, secret = process.env.VERNOT_AGENT_SECRET;
  if (!apiKey) throw new Error("Add the VERNOT_API_KEY secret");
  if (!secret || secret.length < 24) throw new Error("Add the VERNOT_AGENT_SECRET secret, 24 characters or more");
  const text = new TextEncoder().encode("vernot-agent-key:" + secret);
  const identity = await createIdentity({ seed: new Uint8Array(await crypto.subtle.digest("SHA-256", text)) });
  const added = await registerAgentKey({ apiUrl: API, apiKey, identity, agentId: "lovable-" + identity.keyId.slice(0, 8) });
  if (added.status === "failed") throw new Error("VERNOT did not accept the agent key: " + (added.message ?? added.error));
  return { identity, peers: [publicRecord(identity)], stamper: new Stamper({ apiUrl: API, apiKey, signerPublicKey: identity.publicKey }) };
}
let ready: ReturnType<typeof connect> | undefined;
const agent = () => (ready ??= connect().catch((e) => { ready = undefined; throw e; }));

/** Refuses an amount that is missing, not a number or over a limit. A day is a UTC day. */
async function checkLimits(db: Db, amount: number | undefined, { perCall, perDay }: Limits) {
  if (perCall === undefined && perDay === undefined) return;
  for (const n of [perCall, perDay]) if (n !== undefined && !(Number.isFinite(n) && n >= 0)) throw new Error("A limit must be a number");
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw new Error("Refused: the amount is missing or not a number");
  if (perCall !== undefined && amount > perCall) throw new Error(`Refused: ${amount} is over the limit of ${perCall} for one action`);
  if (perDay === undefined) return;
  const { data, error } = await db.rpc("vernot_spend", { p_amount: amount, p_limit: perDay });
  if (error) throw new Error("Refused: today's total could not be read");
  if (data !== true) throw new Error(`Refused: ${amount} would pass the limit of ${perDay} for one day`);
}

export async function withVernot<T>(o: {
  db: Db; tool: string; args: unknown; amount?: number; limits?: Limits; run: () => Promise<T>;
}): Promise<T> {
  await checkLimits(o.db, o.amount, o.limits ?? {});
  const { identity, peers, stamper } = await agent();
  const trail = new Trail({ identity, peers }, { stamper, stamp: "required" });
  const save = async (records = trail.records) => {
    const { error } = await o.db.from("vernot_records").upsert({
      id: trail.trailId, tool: o.tool, record: { records, keys: peers.map(keyRecordToJson) },
    });
    if (error) throw new Error("The VERNOT record could not be saved");
  };
  await trail.call("action", o.tool, o.args); // throws when there is no receipt, for example after you revoke the key
  await save();
  // The action has happened from here on, so a problem with the paperwork is logged and never looks like a failed action.
  // The closing record covers the result too, so its receipt is the second and last one.
  const finish = async (output: unknown, failed: boolean) => {
    try {
      const end = await Trail.resume({ identity, peers }, trail.records, { stamper, stamp: "ends" });
      await end.result(end.openCalls()[0], output, failed);
      await save(end.records);
      await end.seal();
      await end.flush();
      await save(end.records);
    } catch (e) { console.error("VERNOT record", e); }
  };
  let output: T;
  try { output = await o.run(); } catch (e) { await finish(String((e as Error)?.message ?? e), true); throw e; }
  await finish(output, false);
  return output;
}
