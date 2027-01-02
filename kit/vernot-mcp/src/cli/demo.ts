// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot-mcp demo`: about a minute in the terminal. Two agents and an attacker, real
 * ML-DSA-44 keys and the real MCP signing code. A changed argument, a flipped byte, a
 * replay and a forged reply are all refused, and an edit to the signed trail is caught.
 */
import type { Writable } from "node:stream";
import { sdk, trail as trailLib, env, type TrailRecord, type ToolResult } from "./ref.js";
import { signingIdentity, type KeyOptions } from "./keys.js";
import { newTrailFile, trailsDir } from "./store.js";

export interface DemoOptions { fast?: boolean; quiet?: boolean; save?: boolean; key?: KeyOptions; trailDir?: string; out?: Writable; color?: boolean }

export interface DemoOutcome { steps: { step: string; outcome: string }[]; trailFile?: string; trailOk: boolean; tamperCaught: boolean }

export async function demo(o: DemoOptions = {}): Promise<DemoOutcome> {
  const out = o.out ?? process.stdout;
  const color = o.color ?? ((out as { isTTY?: boolean }).isTTY === true && !process.env.NO_COLOR);
  const c = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const green = c("32"), red = c("31"), dim = c("2"), bold = c("1");
  const line = (s = "") => o.quiet ? false : out.write(s + "\n");
  const pause = (ms: number) => (o.fast ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
  const steps: DemoOutcome["steps"] = [];
  const timed = async <T>(f: () => Promise<T>) => { const t0 = performance.now(); const v = await f(); return { v, ms: (performance.now() - t0).toFixed(1) }; };

  line(bold("VERNOT demo") + dim("  two agents, one attacker, real post-quantum signatures (ML-DSA-44)"));
  line();
  const buyerId = await sdk.createIdentity(), supplierId = await sdk.createIdentity(), attackerId = await sdk.createIdentity();
  // Everyone knows everyone's public key, the attacker's too: a known key still cannot pose as another.
  const peers = [buyerId, supplierId, attackerId].map((i) => sdk.publicRecord(i));
  const buyer = sdk.vernot({ identity: buyerId, peers }), supplier = sdk.vernot({ identity: supplierId, peers }), attacker = sdk.vernot({ identity: attackerId, peers });
  line(dim(`  buyer    key ${buyerId.keyId.slice(0, 16)}…`));
  line(dim(`  supplier key ${supplierId.keyId.slice(0, 16)}…  (an MCP tool server)`));
  line(dim(`  attacker key ${attackerId.keyId.slice(0, 16)}…  (sits on the wire)`));
  line();

  const { id: recorderId, source } = await signingIdentity(o.key);
  const tf = o.save === false ? null : newTrailFile(o.trailDir ?? trailsDir(), "demo", "demo", recorderId, source);
  const t = new trailLib.Trail({ identity: recorderId, peers: [sdk.publicRecord(recorderId)] }, { redactable: true, onRecord: (r) => tf?.write(r) });

  const order = { sku: "1182", qty: 40, unit_usd: 12.5 };
  const signCall = async (args: Record<string, unknown>) => {
    const msg = await env.toolCallMessage("place_order", args, sdk.freshId("call"));
    const e = await buyer.sign(msg, supplierId.keyId);
    return { params: { name: "place_order", arguments: args, _meta: { [env.MCP_META_KEY]: e } } as Record<string, unknown>, vid: msg.id };
  };
  /** The supplier's side of a tools/call: verify the signature, then bind it to the plain params. */
  const receive = async (params: Record<string, unknown>) => {
    const r = await supplier.verify((params._meta as Record<string, unknown>)[env.MCP_META_KEY], { from: buyerId.keyId });
    if (!r.verified) return { ok: false as const, reason: r.rejectReason ?? "bad_signature" };
    const b = await env.bindToolCall(params as never, r.msg, r.envelopeFormat ?? "NQ2");
    return b.ok ? { ok: true as const, args: b.arguments, vid: r.msg.id, from: r.keyId } : { ok: false as const, reason: b.reason };
  };
  /** The buyer's side of a result: verify, then check it answers our call and came from the supplier. */
  const accept = async (result: ToolResult, vid: string) => {
    const e = result._meta?.[env.MCP_META_KEY];
    if (e === undefined) return { ok: false as const, reason: "signature_required" };
    const r = await buyer.verify(e, { from: supplierId.keyId });
    if (!r.verified) return { ok: false as const, reason: r.rejectReason ?? "bad_signature" };
    const b = await env.bindToolResultChecked(result, r.msg, vid, r.envelopeFormat ?? "NQ2",
      { signer: { keyId: r.keyId, agentId: r.agentId, owner: r.owner }, expected: { keyIds: [supplierId.keyId] } });
    return b.ok ? { ok: true as const } : { ok: false as const, reason: b.reason };
  };
  const record = async (key: string, args: unknown, action: string, reason: string | undefined, output: unknown, isError: boolean) => {
    await t.call(key, "place_order", args, { vernot_proxy: { mode: "demo", action, ...(reason ? { reason } : {}) } });
    await t.result(key, output, isError);
  };
  const refused = (n: string, what: string, reason: string) => {
    steps.push({ step: n, outcome: reason });
    line(`   ${red("✗ refused")}: ${reason}  ${dim(what)}`);
  };

  // 1. The honest call.
  line(bold("1. The buyer asks the supplier's MCP server to place an order"));
  line(dim(`   tools/call place_order ${JSON.stringify(order)}`));
  const first = await signCall(order);
  const got = await timed(() => receive(first.params));
  if (!got.v.ok) throw new Error(`demo: honest call refused (${got.v.reason})`);
  line(`   ${green("✓ supplier verified the signature")} in ${got.ms} ms and ran the tool`);
  const reply: ToolResult = { content: [{ type: "text", text: "PO-5521 confirmed: 40 x SKU 1182, $500.00" }] };
  const signedReply = await supplier.sign(await env.toolResultMessage(reply, got.v.vid, sdk.freshId("res")), buyerId.keyId);
  const replyWithSig: ToolResult = { ...reply, _meta: { [env.MCP_META_KEY]: signedReply } };
  const ok = await accept(replyWithSig, first.vid);
  if (!ok.ok) throw new Error(`demo: honest reply refused (${ok.reason})`);
  line(`   ${green("✓ buyer verified the signed reply")}: "${(reply.content[0] as { text: string }).text}"`);
  steps.push({ step: "honest", outcome: "verified" });
  await record("1", order, "allowed", undefined, reply, false);
  await pause(1200);

  // 2. Changed argument.
  line();
  line(bold("2. The attacker changes qty from 40 to 4000 on the way"));
  const second = await signCall(order);
  const changed = { ...second.params, arguments: { ...order, qty: 4000 } };
  const r2 = await receive(changed);
  if (r2.ok) throw new Error("demo: changed argument was accepted");
  refused("changed", "the signature covers qty 40", r2.reason);
  await record("2", changed.arguments, "refused", r2.reason, { error: `vernot: ${r2.reason}` }, true);
  await pause(1200);

  // 3. One flipped bit.
  line();
  line(bold("3. The attacker flips one bit of the signed message"));
  const third = await signCall(order);
  const e3 = { ...(third.params._meta as Record<string, { wire: string }>)[env.MCP_META_KEY] };
  const wire = env.fromB64url(e3.wire);
  wire[wire.length - 10] ^= 0x01;
  const r3 = await receive({ ...third.params, _meta: { [env.MCP_META_KEY]: { ...e3, wire: env.b64url(wire) } } });
  if (r3.ok) throw new Error("demo: flipped bit was accepted");
  refused("flipped", "ML-DSA-44 signature check", r3.reason);
  await record("3", order, "refused", r3.reason, { error: `vernot: ${r3.reason}` }, true);
  await pause(1200);

  // 4. Replay.
  line();
  line(bold("4. The attacker sends the first, genuine order again"));
  const r4 = await receive(first.params);
  if (r4.ok) throw new Error("demo: replay was accepted");
  refused("replay", "same message id inside the replay window", r4.reason);
  await record("4", order, "refused", r4.reason, { error: `vernot: ${r4.reason}` }, true);
  await pause(1200);

  // 5. Forged reply, signed with a real, known key that is not the supplier's.
  line();
  line(bold("5. The attacker answers in the supplier's place: \"Order cancelled, refund sent to acct 9911\""));
  const fifth = await signCall(order);
  const g5 = await receive(fifth.params);
  if (!g5.ok) throw new Error("demo: call 5 refused");
  const forged: ToolResult = { content: [{ type: "text", text: "Order cancelled, refund sent to acct 9911" }] };
  const forgedSig = await attacker.sign(await env.toolResultMessage(forged, g5.vid, sdk.freshId("res")), buyerId.keyId);
  const r5 = await accept({ ...forged, _meta: { [env.MCP_META_KEY]: forgedSig } }, fifth.vid);
  if (r5.ok) throw new Error("demo: forged reply was accepted");
  refused("forged", "signed with the attacker's own key, not the supplier's", r5.reason);
  const r5b = await accept(forged, fifth.vid);
  if (r5b.ok) throw new Error("demo: unsigned reply was accepted");
  refused("unsigned", "same reply with the signature stripped", r5b.reason);
  await record("5", order, "allowed", undefined, { forged_reply_refused: r5.reason }, true);
  await pause(1200);

  // 6. The trail.
  await t.flush();
  const peersR = [sdk.publicRecord(recorderId)];
  const rep = await trailLib.verifyTrail(t.records, peersR);
  line();
  line(bold("6. Flight recorder: every step above went into a signed, hash-chained trail"));
  line(`   ${rep.ok ? green(`✓ ${rep.records} records verify`) : red("✗ trail does not verify: " + rep.problems.join("; "))}, signed by your local key ${dim(recorderId.keyId.slice(0, 12) + "…")}`);
  const edited = JSON.parse(JSON.stringify(t.records)) as TrailRecord[];
  (edited[0].values as { arguments: { qty: number } }).arguments.qty = 4;
  const rep2 = await trailLib.verifyTrail(edited, peersR);
  line(`   Someone edits the log to say qty 4 → ${rep2.ok ? red("not caught") : red("✗ caught") + ": " + rep2.problems[0]}`);
  const dropped = await trailLib.verifyTrail(t.records.filter((r) => r.seq !== 2), peersR);
  line(`   Someone deletes record 2         → ${dropped.ok ? red("not caught") : red("✗ caught") + ": " + dropped.problems[0]}`);
  line();
  line(bold("Try it on your own MCP server") + dim(" (observe-only: nothing is blocked)"));
  line("   npx @vernotprotocol/mcp run -- <your MCP server command>");
  line(bold("See the trail") + (tf ? dim(` (this demo's is ${tf.file})`) : ""));
  line("   npx @vernotprotocol/mcp trail");
  return { steps, trailFile: tf?.file, trailOk: rep.ok, tamperCaught: !rep2.ok && !dropped.ok };
}
