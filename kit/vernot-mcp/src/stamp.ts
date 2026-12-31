// SPDX-License-Identifier: Apache-2.0
/** What the CLI's test receipt and the chat's receipt tool share: a receipt's number, and checking it on this computer. */
import { offline, type VernotIdentity } from "./cli/ref.js";

/** A receipt's number as the dashboard and vernot_get_receipt take it: "17", or "s2/17" on a second log. Null when Cloud sent no receipt. */
export function refOf(receipt: unknown): string | null {
  const r = receipt as { attestation?: { log_index?: unknown }; checkpoint?: { origin?: unknown } } | null, index = r?.attestation?.log_index;
  return Number.isSafeInteger(index) ? `${/\/(s\d+)$/.exec(String(r?.checkpoint?.origin ?? ""))?.[1].concat("/") ?? ""}${index}` : null;
}

/** Checks the receipt here, against the bytes this machine sent and Cloud's published keys. Null when it could not be tried. */
export async function checkHere(base: string, receipt: unknown, sent: Uint8Array, id: VernotIdentity, fetchFn: typeof fetch = fetch): Promise<boolean | null> {
  let trust: Awaited<ReturnType<typeof offline.loadTrust>>;
  try {
    const r = await fetchFn(`${base}/api/vernot/trust-keys`, { redirect: "error" });
    if (!r.ok) return null;
    trust = await offline.loadTrust({ ...(await r.json() as object), signers: [{ public_key: Buffer.from(id.publicKey).toString("base64") }] });
  } catch { return null; }
  return (await offline.verifyOne(receipt as never, sent, trust)).status === "ok";
}
