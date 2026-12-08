// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for delegation grants (tests/test_delegation_interop.py runs it).
 *   npx tsx kit/vernot-py/scripts/delegation-interop.ts issue           -> a two-grant chain issued by TypeScript
 *   npx tsx kit/vernot-py/scripts/delegation-interop.ts verify <file>   -> checks a chain issued by Python
 * Identities come from fixed seeds so both sides derive the same keys.
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import { issueGrant, verifyDelegation, type DelegationGrant } from "../../../src/vernot/delegation";

const seed = (b: number, n: number) => new Uint8Array(n).fill(b);
const T0 = Date.parse("2026-12-06T10:00:00.000Z");

async function main() {
  const [mode, file] = process.argv.slice(2);
  const person = await createIdentity({ hybrid: true, seed: seed(0x41, 64) });
  const agent = await createIdentity({ seed: seed(0x42, 32) });
  const sub = await createIdentity({ seed: seed(0x43, 32) });
  const resolver = new StaticKeyResolver([publicRecord(person), publicRecord(agent), publicRecord(sub)]);
  if (mode === "issue") {
    const g1 = await issueGrant(person, { subject: agent.keyId, principal: "did:web:acme.example:users:jane", scope: ["mcp:tool:*"], caveats: [{ type: "max", field: "/amount", value: 1000 }], now: () => T0 });
    const g2 = await issueGrant(agent, { subject: sub.keyId, parent: g1, scope: ["mcp:tool:transfer_funds"], caveats: [{ type: "eq", field: "/currency", value: "USD" }], ttlMs: 600_000, now: () => T0 });
    process.stdout.write(JSON.stringify({ chain: [g1, g2], person: person.keyId, sub: sub.keyId }));
    return;
  }
  const { chain } = JSON.parse(readFileSync(file, "utf8")) as { chain: DelegationGrant[] };
  const check = (amount: number, currency = "USD") => verifyDelegation(chain, sub.keyId, { action: "mcp:tool:transfer_funds", args: { amount, currency } }, { resolver, trustedRoots: [person.keyId], at: T0 + 1000 });
  process.stdout.write(JSON.stringify({ ok: await check(500), over: await check(5000), eur: await check(5, "EUR") }));
}
main().catch((e) => { console.error(e); process.exit(1); });
