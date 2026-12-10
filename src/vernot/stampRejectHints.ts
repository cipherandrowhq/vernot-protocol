/**
 * The next step for a refused stamp (HTTP 422 from POST /v1/stamp), so an agent can fix
 * the request without a person. Keyed by the reject reason the attester returns.
 */
const HINTS: Record<string, string> = {
  key_unknown: "Register this agent's public key with your account before stamping: registerAgentKey() in the SDK, or POST /v1/keys with an API key that has the keys permission. See https://cipherandrow.com/stamping.html.",
  key_revoked: "This signing key is revoked. Make a new identity, register it, and sign again.",
  key_expired: "This signing key has expired. Register a new key and sign again.",
  key_mismatch: "The message was signed with a different algorithm than the key registered under this key id. Register the key you sign with.",
  bad_signature: "The signature does not match the bytes sent. Stamp the exact signed wire (envelope.wire), unchanged, and for a blind stamp pass the signer's own public key.",
  stale: "The message is too old to stamp. Sign it again and stamp it soon after signing.",
  replay: "This exact message was stamped before. Sign a new message for a new stamp.",
};

export function stampRejectNext(reason: string): string {
  return HINTS[reason] ?? "Check the reject_reason, fix the message and sign it again. Codes: https://vernot.dev/errors.html.";
}
