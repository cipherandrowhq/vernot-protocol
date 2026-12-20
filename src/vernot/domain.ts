/**
 * The launch domain, read from one setting (VERNOT_DOMAIN, a plain var) so the
 * revocation log origin and the site's CORS origins can't drift apart.
 * Unset = DEFAULT_VERNOT_DOMAIN. A value that is not a bare lowercase hostname is
 * refused (null) rather than guessed: the log origin is signed into every checkpoint.
 */
export const DEFAULT_VERNOT_DOMAIN = "vernot.dev";

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function parseVernotDomain(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return DEFAULT_VERNOT_DOMAIN;
  const v = value.trim();
  return HOST.test(v) ? v : null;
}

/** Checkpoint origin of the revocation log (spec 12.4). Fixed for life once the log has entries. */
export const revocationLogOrigin = (domain: string) => `${domain}/revocations`;

/** Browser origins of the VERNOT site (apex and www), for CORS. */
export const siteOrigins = (domain: string) => [`https://${domain}`, `https://www.${domain}`];
