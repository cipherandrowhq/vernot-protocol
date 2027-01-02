/**
 * What a receiver does about cancelled grants (spec 12.8.1) when it was not given a status source.
 * DEFAULT_GRANT_STATUS is the one line that decides it. The Python package has the same line in
 * vernot/grant_status_default.py.
 */
import { registryLookup, type RegistryGrantStatusOptions } from "./grantRevocation";
import { fromB64url } from "./mcpEnvelope";
import type { DelegatedAction, DelegationGrant, GrantStatusCheck } from "./delegation";

/**
 * every: ask VERNOT Cloud about every grant of every delegated call.
 * risky: the same, only for A2A messages and for calls that look like they move money or cannot be undone (looksRisky).
 * warn:  do not ask; say so once on the console.
 * off:   do not ask.
 */
export type GrantStatusMode = "every" | "risky" | "warn" | "off";
export const DEFAULT_GRANT_STATUS: GrantStatusMode = "every";
export const GRANT_STATUS_MODES: readonly GrantStatusMode[] = ["every", "risky", "warn", "off"];

export const CLOUD_REGISTRY_URL = "https://api.vernot.dev";
/** VERNOT Cloud's registry key, as GET /api/vernot/trust-keys publishes it. */
const CLOUD_REGISTRY_PUBLIC_KEY =
  "p4DOcGQ3Ap3T39iFB--R2VhtgEteNL3Wfr3eSLregvQUPQNMAGZeTbWuJj7MLa-8pVnezFA7H1Qpx5BYFKpV7hp0sdHsGb72sP0UCQeSj90eIz" +
  "Mmj0TEOhLWrntdp0k_RsJW-gYOGUeBgo8dpmvj9cTK27cOXfcZ6iqgjREPkN6KS4p3AxJSDa0AK-5ulCsuzDQMDl2c5yzxSR_GrJmtj0BWJ5UV" +
  "wRqgWjZgwvxlJgT6UMTj2sGS5UO-mCTmbI1qNATBslADBbj8pB-VPV1uwjrw3t-cPNrouls9VVjfPcy745kImTqS62tjsgGV3MRZAJgg3lK4Am" +
  "ftxkFLen1Q7wYuxMT4axtc5I5SRtIjdXsFvk05ySTn6CmS0C-VtV7G8RIr_4aQrIqxgkI6M_CIlLyEt6CDMHAnX_6aIgCllVkmuQsR3byh1TLS" +
  "c_DYiprFLDsxGtGzc5re0MV5K5JsyevLLsDwzRnl1zhInmNm18LCIN-qifjFg2nOtAZNXQDG8IAdVxc1AM-yfDYo7FxdtRSozBVeC5_tx0rE8j" +
  "F12VbVsooz5Hq-iKIuv2GOIYSZeILeVhHMnz8ztU_Jm_xsMZLtVaS6jBSHYRUmXN_Zp8e6onq_6F6NvJvaJ98LYEI97jK9x337lIrU-ObRdUiv" +
  "pI0K6Lfybo7YBYTSjmqJheuKUQ45Zpq80TNR2ZYMUjyJt70_akx_FhQO_1etqD_Kspf7NsYW23UtNEWMDdbJUHmJMiNOx6yIwxeCr84Giwji2m" +
  "-fA4V92F6qQf9m6ajCEnEzE_amHIgRK6S4j1JwuF49KwFLzpJttljMVqMMemgDdn0JYo6QT5kVuDiUzHPDbx1eDseOtxCfvTjzIdHMg_h4svxP" +
  "yu68XhRE0fAn8SKea3-5pVaFr_vGIlzbONmcw4iQd1dOl8WIQuSTZ5X8PbngkO0S9pFLStlXpD9beZW4I66lmawJJH6hlNr7WxRIL4o7sUFNYJ" +
  "EMs49wjg5u2qT54RS37b8SY2qlS21uShEv3qDW7o8FHyRAkfGr-rN0IAk0Q3oMhFCNucxeFoFGdX90XOmZEjDbL6apQhXZ4nebinOmgDZrI0LN" +
  "KrBrMLPPKT87v2a3a3hSHOp2W--_6N_WuBqw4foTrj9p8FxmVY3QhkpACjqwcZpODM-Lirze_lySPhioe8pLbNCD9ydDqyShpOreAnAZqc4X4I" +
  "RajvIFjqug_RZNJ2ac-SRA3kkWDV6a8otofUB6rdympz-QfjEejKEbqoRJpN0Kl0OAHHLNu_-1uJQC8PptcBcz0g5DC-fuk3pQD5EiD0PP1GT4" +
  "oF4FqP82cOpz-YRFW6zpWCrROZ00JME0hFFDoKoOTf8Ec4322563zH5rESKFFzsgOHt2CLR-sjTE3zvwjq-BSNr3dX4CFSdm5LEE5zO_TUWYLR" +
  "RESRt11acuCyNmcZoQ66dfVzVdTtuSyjTOkZ-y4hIK4LAvbguZFSEq8xSyXQ8SwJmrgXISR7zD9owgLak5yx7WgeABg5aO2o1l18-bc8SIy-cO" +
  "SMDQFPMFz-qa8JMzAp25W1eXAeIDgiuEXn1QYtxUqpyO_GEdibcVS5jpIjxJN6K92GP3J-Y91HUs7iV7pRsSMu73EUjbCSRsRgHp8bnYOj4o8g" +
  "ZB2IVGFJmpSeS8YJgKJ9Etn9LFsZ7HxpwjoZAH1OS5cQJ1nZgFWpDvBWOUd9flS9o7w6O-2ZjyuVB2Ra96KzUORuryc_m_HbsHQg";

/** Half of what the registry allows one address (GRANT_STATUS_PER_MINUTE), so that no one grant uses up the lookups of the rest. */
const PER_ROOT_PER_MINUTE = 300;
/** After a failed lookup, how long until the next try. Longer while VERNOT Cloud was never reached (an offline receiver). */
const RETRY_MS = 2_000;
const RETRY_OFFLINE_MS = 60_000;
/** A check as of a time longer ago than this is a check of a record, not of a live call. */
const PAST_MS = 300_000;

const RISKY_WORDS = new Set([
  "pay", "payment", "payout", "transfer", "refund", "purchase", "buy", "order", "checkout", "wire", "withdraw", "withdrawal",
  "charge", "invoice", "send", "delete", "remove", "drop", "destroy", "wipe", "cancel", "deploy", "revoke",
]);
const MONEY = /(^|_)(amount|price|total|cost)s?(_?(cents|usd|eur))?$/;
/** camelCase as snake_case, in lower case. */
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** A guess, from the action's name, its top-level arguments and the grants' own limits. An A2A action names no tool, so it always counts. */
export function looksRisky(action: DelegatedAction, chain: DelegationGrant[]): boolean {
  if (action.action.startsWith("a2a:")) return true;
  const words = snake(action.action).split(/[^a-z0-9]+/);
  if (words.some((w) => RISKY_WORDS.has(w) || RISKY_WORDS.has(w.replace(/s$/, "")))) return true;
  const a = action.args;
  if (a && typeof a === "object" && !Array.isArray(a) && Object.keys(a).some((k) => MONEY.test(snake(k)))) return true;
  return chain.some((g) => g.caveats.some((c) => c.type === "budget" || c.type === "once"
    || ((c.type === "max" || c.type === "min") && typeof c.field === "string" && MONEY.test(snake(c.field.split("/").pop()!)))));
}

export interface CloudGrantStatusOptions extends Partial<Omit<RegistryGrantStatusOptions, "staleMs" | "retryMs" | "perRootPerMinute">> {
  /**
   * What to do while VERNOT Cloud has never answered this process. false: refuse. true: let the call pass, as
   * before this check existed, and say so once. Either way, after the first answer an unreachable registry refuses.
   */
  passUntilReached?: boolean;
  onWarn?: (message: string) => void;
}

/**
 * Asks VERNOT Cloud whether a grant was cancelled. Open to anyone: no account, no key. An `active` answer is used for
 * 30 seconds, and for up to 5 minutes (the spec's limit) while the registry cannot be reached. Then calls are refused.
 */
export function cloudGrantStatus(o: CloudGrantStatusOptions = {}): GrantStatusCheck {
  const { passUntilReached = false, onWarn = (m: string) => console.warn(m), ...rest } = o;
  const now = o.now ?? Date.now;
  let reached = false, warned = false, offlineUntil = -Infinity;
  const ask = registryLookup({
    baseUrl: CLOUD_REGISTRY_URL, registryPublicKey: fromB64url(CLOUD_REGISTRY_PUBLIC_KEY), staleMs: 300_000, retryMs: RETRY_MS,
    perRootPerMinute: PER_ROOT_PER_MINUTE,
    fetch: (...a: Parameters<typeof fetch>) => fetch(...a), ...rest,
  });
  return async (issuer, grantId, opts) => {
    // live_status is the issuer asking for a real answer: it never passes without one.
    const lenient = passUntilReached && !reached && !opts.fresh;
    if (lenient && now() < offlineUntil) return "active";
    const { s, down, answered } = await ask(issuer, grantId, opts);
    if (s !== "unavailable" || answered) { reached = true; return s; }
    if (!lenient || reached) return s;
    if (down) offlineUntil = now() + RETRY_OFFLINE_MS;
    if (!warned) {
      warned = true;
      onWarn(`VERNOT: cannot reach ${o.baseUrl ?? CLOUD_REGISTRY_URL} to ask whether a delegation was cancelled. Delegated calls still pass, `
        + 'and a cancelled one is not noticed until it ends. Set grantStatus to "off" if this is on purpose, or to "every" to refuse instead.');
    }
    return "active";
  };
}

let byDefault: GrantStatusCheck | undefined, strict: GrantStatusCheck | undefined, warnedOff = false;

/** Throws on a mode that does not exist, so that a misspelling is found at start and never turns the check off. */
export function checkGrantStatusSetting(setting: GrantStatusCheck | GrantStatusMode | undefined): void {
  if (setting !== undefined && typeof setting !== "function" && !GRANT_STATUS_MODES.includes(setting)) {
    throw new TypeError(`grantStatus must be a function or one of ${GRANT_STATUS_MODES.join(", ")}`);
  }
}

/** The status source for one call: the receiver's own, the one its mode names, or none. Throws on an unknown mode. */
export function grantStatusFor(
  setting: GrantStatusCheck | GrantStatusMode | undefined, action: DelegatedAction, chain: DelegationGrant[], at?: number,
): GrantStatusCheck | undefined {
  if (typeof setting === "function") return setting;
  // A record judged as of some past time: whether the grant was cancelled since says nothing about it.
  if (setting === undefined && at !== undefined && at < Date.now() - PAST_MS) return undefined;
  checkGrantStatusSetting(setting);
  const mode = setting ?? DEFAULT_GRANT_STATUS;
  if (mode === "warn" && !warnedOff) {
    warnedOff = true;
    console.warn('VERNOT: this receiver does not ask whether a delegation was cancelled. Set grantStatus to "every" to ask, or "off" to hide this.');
  }
  const live = chain.some((g) => g.caveats.some((c) => c.type === "live_status"));
  if (mode === "off" || mode === "warn" || (mode === "risky" && !live && !looksRisky(action, chain))) return undefined;
  // Only a receiver that chose the check is refused before the first answer: nobody who works offline is stopped by an upgrade.
  return setting === undefined ? byDefault ??= cloudGrantStatus({ passUntilReached: true }) : strict ??= cloudGrantStatus();
}
