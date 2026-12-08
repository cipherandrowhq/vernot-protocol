// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for signed Agent Cards (tests/test_a2a_card.py runs it).
 *   npx tsx kit/vernot-py/scripts/card-interop.ts sign            -> a card signed by TypeScript
 *   npx tsx kit/vernot-py/scripts/card-interop.ts verify <file>   -> verifies a card signed by Python
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import { signAgentCard, verifyAgentCard } from "../../../src/vernot/a2aCard";

const card = { name: "Acme billing agent — café ✓", version: "1.0.0", capabilities: { streaming: true }, skills: [{ id: "refund", name: "Refund" }] };

async function main() {
  const [mode, file] = process.argv.slice(2);
  const ts = await createIdentity({ seed: new Uint8Array(32).fill(0x51) });
  const py = await createIdentity({ seed: new Uint8Array(32).fill(0x52) });
  if (mode === "sign") { process.stdout.write(JSON.stringify(await signAgentCard(card, ts))); return; }
  const signed = JSON.parse(readFileSync(file, "utf8"));
  process.stdout.write(JSON.stringify(await verifyAgentCard(signed, new StaticKeyResolver([publicRecord(py, "py", "acme")]), { keyIds: [py.keyId] })));
}
main().catch((e) => { console.error(e); process.exit(1); });
