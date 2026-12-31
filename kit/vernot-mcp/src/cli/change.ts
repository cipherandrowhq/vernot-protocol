// SPDX-License-Identifier: Apache-2.0
/**
 * `renew`, `live` and `test`: a new key for an agent that is already set up here, under the name it has. The key it has now
 * signs the request, so only this machine can ask, and a person approves it in the browser as they do for `setup`
 * (install.ts). The old key's file stays where it is.
 */
import { existsSync } from "node:fs";
import { keyInProject } from "./add.js";
import { NPX, side } from "./wire.js";
import { approval, type InstallIo } from "./install.js";
import { approvedHere, CLOUD, dayOf, fileFor, loadKey, oneHere, registeredHere, serverUrl, whyFrom, type Change } from "./setup.js";
import { proof } from "./ref.js";

/** A second run this soon after a renewal is the same one, repeated. */
const JUST_NOW_MS = 60 * 60_000;

export async function change(kind: Change, agent: string | undefined, api: string | undefined, browser: boolean, given: InstallIo = {}): Promise<number> {
  const word = kind === "renew" ? "renew" : kind === "go_live" ? "live" : "test", server = serverUrl(api, given.env ?? process.env), cwd = given.cwd ?? process.cwd();
  /** The key the agent has now, once that is known. The project changes over only when it signs with that one. */
  let old: string | null = null;
  const o: InstallIo = { ...given, add: async () => old !== null && keyInProject(cwd) === old };
  const { say, base, home, ask, now, DROPPED, begin, settle, waited, carryOn } = approval(api, browser, o, (name) => `${NPX} ${word} --agent ${name}${server === CLOUD ? "" : ` --api ${server}`}`);
  // An agent changes sides. Its name can be on both, so the side it goes to and the one it comes from are said.
  const to = kind === "go_live" ? "live" : "sandbox", was_on = kind === "go_live" ? "sandbox" : "live", moves = kind !== "renew";
  const want = agent && moves ? agent.replace(kind === "go_live" ? /^(sandbox|test)\// : /^live\//, "").replace(/^test\//, "sandbox/") : agent;
  const there = kind === "go_live" ? "is live already" : "is on Test already", signAs = (n: string) => ` To make a project sign as the ${kind === "go_live" ? "live" : "test"} one: ${NPX} add --agent ${side(to)}/${n}${kind === "go_live" ? "" : " --replace"}`;
  const all = registeredHere(home), named = (n: string, mode?: string) => !want || want === n || want === `${mode}/${n}`;

  const was = await waited((x) => {
    if (x.change !== kind || !(agent ? named(x.name, x.mode) : x.cwd === cwd)) return false;
    old = x.before ?? null;
    return true;
  });
  if (typeof was === "number") return was;

  // Approved and cut off: the key may be registered already, so this comes before "live already" and "a moment ago".
  for (const x of approvedHere(home).filter((x) => x.change === kind)) {
    const name = Object.keys(x.keys)[0], now = all.find((a) => a.key_id === x.keys[name] || a.key_id === x.before);
    if (!name || !now || !(agent ? named(name, now.mode) || (moves && want === name) : keyInProject(cwd) === x.before || all.length === 1)) continue;
    old = x.before ?? null;
    const cut = await carryOn(name, (y) => y === x || y.setup === x.setup);
    if (cut !== null) return cut;
  }

  if (moves && want && !all.some((a) => a.mode === was_on && a.agent_id === want)) {
    const on = all.find((a) => a.mode === to && named(a.agent_id, to));
    if (on) { say(`${on.agent_id} ${there}.${kind === "go_live" ? "" : signAs(on.agent_id)}`); return 0; }
  }
  const it = await oneHere(moves && want && !want.includes("/") ? `${was_on}/${want}` : want ?? (was ? all.find((a) => a.key_id === old)?.agent_id : undefined), base, home, word, o);
  if (!it) return 1;
  const { a } = it, name = a.agent_id;
  if (moves && (a.mode === to || all.some((x) => x.mode === to && x.agent_id === name))) {
    say(`${name} ${there}.${a.mode === to ? "" : signAs(name)}`);
    return 0;
  }
  /** What is left after a renewal, in the order that keeps the agent running. */
  const next = (x: typeof a) => (keyInProject(cwd) === x.key_id ? `Does the agent also run on a server or in CI? Deploy the helper file first, then put the new key there: ${NPX} host <github, vercel, fly or file> --agent ${side(x.mode)}/${name}. To see which key it signs with: ${NPX} check --agent ${side(x.mode)}/${name}` : `This folder's project does not sign with the new key yet. In the folder of the agent's project, run: ${NPX} add --agent ${side(x.mode)}/${name}`);
  // The helper file takes the new key and the one before it. A third would shut out a server that still has the first.
  if (kind === "renew" && Date.parse(String(a.until)) > now() && now() - (a.renewed_at ?? 0) >= JUST_NOW_MS) { say(`${name} (${side(a.mode)}) was renewed on ${dayOf(new Date(a.renewed_at!).toISOString())}, so nothing was changed. The key before it works until ${dayOf(a.until!)}. ${next(a)}`); return 0; }
  if (kind === "renew" && a.renewed_at && now() - a.renewed_at < JUST_NOW_MS) { say(`${name} (${side(a.mode)}) was renewed a moment ago, so nothing was changed. ${next(a)}`); return 0; }
  old = a.key_id;

  // Kept apart until a person approves it. One left by an attempt nobody approved is used again.
  const staged = fileFor(home, "new", `${kind}/${a.mode}/${name}`), again = existsSync(staged);
  let key_id: string, from: () => Promise<unknown>;
  try {
    const id = await loadKey(a.file), next = await loadKey(staged);
    if (id.keyId !== a.key_id) throw new Error(`${JSON.stringify(a.file)} does not hold the key registered for ${name}. Put the right file back.`);
    if (next.alg !== "ML-DSA-44") throw new Error(`${staged}: not an ML-DSA-44 key`);
    key_id = next.keyId;
    // Good for this new key only: its id stands where a registration names the owner.
    from = async () => {
      const p = await proof.proveRegistration({ public_key: id.publicKey, algorithm: "ML-DSA-44", agent_id: name, owner: `${kind}:${key_id}`, secretKey: id.secretKey, issued_at: new Date(now()).toISOString() });
      return { change: kind, key: { agent_id: name, public_key_b64: Buffer.from(id.publicKey).toString("base64"), pop: { issued_at: p.issued_at, signature_b64: Buffer.from(p.signature).toString("base64") } } };
    };
  } catch (x) { say(`Stopped: ${(x as Error).message}`); return 1; }
  if (!again && (ask || o.wait)) say(kind === "renew" ? `A new key for ${name} (${side(a.mode)}), under the same name.` : kind === "go_live" ? `Taking ${name} live, under the same name. The test agent stays.` : `Moving ${name} to Test, under the same name. The live agent stays as it is.`);
  const start = await begin(name, key_id, from);
  if (!start) { say(`${DROPPED} Then run the same command again.`); return 1; }
  if (!start.ok) { say(`Stopped: ${whyFrom(base)(start)}`); return 1; }
  return settle(start, name, key_id, { change: kind, staged, before: a.key_id, mode: a.mode });
}
