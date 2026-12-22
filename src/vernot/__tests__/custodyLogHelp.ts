// A trust file with one signed key record and the registry's feed, with or without its custody entry.
import { generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyCustody } from "../custody";
import { custodyLogEntry } from "../custodyLog";
import { b64url } from "../mcpEnvelope";
import { loadTrust, type Trust } from "../receipts/offlineVerify";
import { buildFeed, signRecord } from "../registryAuthority";
import { MemoryLogStore, TransparencyLog } from "../transparencyLog";

const fixed = generateMLDSA44KeyPair();
export async function loadFeedTrust(custody: KeyCustody, logged: boolean): Promise<Trust> {
  const [registry, attester, receiptLog] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair())), k = await fixed;
  const t = Date.parse(custody.verified_at!);
  const feed = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(4), "co.example/revocations", () => t + 3600_000);
  if (logged) await feed.append(custodyLogEntry(k.keyId, custody, t));
  let pk = "";
  for (const x of k.publicKey) pk += String.fromCharCode(x);
  const at = new Date(t).toISOString();
  const signer = signRecord({ key_id: k.keyId, public_key_b64: btoa(pk), algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: at, expires_at: new Date(t + 86_400_000).toISOString(), revoked_at: null, vernot_custody: custody }, registry.secretKey, t);
  return loadTrust({
    attester: { public_key: b64url(attester.publicKey) }, receipt_log: { public_key: b64url(receiptLog.publicKey), origin: "co.example/receipts" },
    registry: { public_key: b64url(registry.publicKey) }, revocation_log: { public_key: b64url(feed.publicKey), origin: "co.example/revocations" },
    signers: [signer], revocation_feed: await buildFeed(feed, 0),
  });
}
export const publicKeyJson = (t: Trust) => [...t.signers.values()].map((r) => ({ key_id: r.key_id, revoked_at: r.revoked_at }));
