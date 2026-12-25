/** Tells a request that never left from one whose answer was lost. */

/** Connection failures from before anything was sent. Any other failure may have come after the far end acted. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",
  // The far end's certificate was refused in the handshake, before the request was written.
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_REVOKED", "CERT_UNTRUSTED", "CERT_REJECTED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"]);
/** These two can also break a connection that was open, so they count only when connecting failed. */
const NOT_SENT_CONNECTING = new Set(["ENETUNREACH", "EHOSTUNREACH"]);
export const neverSent = (e: unknown): boolean => {
  const failed = (x: { code?: unknown; syscall?: unknown; errors?: unknown } | null | undefined): boolean =>
    // A host with several addresses fails with one error for each address tried.
    Array.isArray(x?.errors) ? x.errors.length > 0 && x.errors.every(failed)
      : typeof x?.code === "string" && (NOT_SENT.has(x.code) || (NOT_SENT_CONNECTING.has(x.code) && x.syscall === "connect"));
  return failed((e as { cause?: Record<string, unknown> } | null)?.cause);
};
