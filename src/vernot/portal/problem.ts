/**
 * Error bodies for the Vernot Cloud API, in the RFC 9457 problem details shape.
 *
 * Every error carries a stable `error` code an agent can branch on, a `message` a person can read,
 * a `next` step and `retryable` (true when sending the same request again later can work). `type` links to the code's entry on vernot.dev/errors.html,
 * and the full list is served as JSON at vernot.dev/errors.json, built from errors.json here.
 * `error` and `message` are kept beside `detail` so older clients keep working.
 */

import catalog from "./errors.json";

export const ERRORS_PAGE = "https://vernot.dev/errors.html";
export const PROBLEM_TYPE = "application/problem+json";

export interface ErrorEntry { status: number; title: string; next: string; retry?: boolean }

export const ERROR_CATALOG: Record<string, ErrorEntry> = catalog;

const BY_STATUS: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 402: "payment_required", 403: "forbidden", 404: "not_found", 405: "method_not_allowed", 409: "conflict", 410: "gone", 413: "payload_too_large", 415: "unsupported_media_type", 422: "stamp_rejected", 429: "rate_limited", 500: "internal_error", 502: "email_failed", 503: "unavailable" };

/**
 * The next step for a code that is not in errors.json yet, by status. Kept general on purpose:
 * the catalog entry for the status default (e.g. forbidden: "Ask an account owner for the role")
 * would point the caller the wrong way for an unrelated 403.
 */
const NEXT_BY_STATUS: Record<number, string> = {
  400: "Fix the request as message says and send it again.",
  401: "Sign in again, or send a valid VERNOT API key.",
  402: "An owner or Billing member can sort out payment in the dashboard under Plan and billing.",
  403: "Read message for what this caller is missing, then try again with the right key, role or plan.",
  404: "Check the path and id.",
  405: "Check the HTTP method for this path.",
  409: "Read the current state and try again.",
  410: "This no longer exists. Make a new one.",
  413: "Send a smaller body.",
  415: "Send Content-Type: application/json.",
  422: "Read message, fix the request and send it again.",
  429: "Wait the seconds in Retry-After, then try again.",
};
const GENERIC_NEXT = "Read message. If it does not say what to do, write to support@vernot.dev.";

/** Whether retrying the same request later can work, for a code that is not in errors.json. */
function retryByStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status !== 501);
}

const CODE = /^[a-z][a-z0-9_]{1,40}$/;

/** The catalog code used for a status when a handler gave none (400 invalid_request, 401 unauthorized, ...). */
export function codeForStatus(status: number): string {
  return BY_STATUS[status] ?? (status >= 500 ? "internal_error" : "invalid_request");
}

/**
 * Builds a problem body. `what` is a code ("not_open") or, in older call sites, a sentence;
 * a sentence becomes the message and the code comes from extra.error, then the status.
 */
export function problem(what: string, status: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const { error: given, message: givenMsg, ...rest } = extra;
  const isCode = CODE.test(what);
  const code = isCode ? what : typeof given === "string" && CODE.test(given) ? given : BY_STATUS[status] ?? (status >= 500 ? "internal_error" : "invalid_request");
  const entry = ERROR_CATALOG[code] ?? (status >= 500 ? ERROR_CATALOG[BY_STATUS[status] ?? "internal_error"] : undefined);
  const message = typeof givenMsg === "string" ? givenMsg : !isCode ? what : entry?.title ?? code.replace(/_/g, " ");
  // Every body carries next and retryable, so an agent never has to guess: a code not in errors.json
  // gets a general next step and retryable from its status.
  const next = entry?.next ?? NEXT_BY_STATUS[status] ?? (status >= 500 ? ERROR_CATALOG.internal_error.next : GENERIC_NEXT);
  const retryable = entry ? entry.retry === true : retryByStatus(status);
  return {
    type: `${ERRORS_PAGE}#${code}`, title: entry?.title ?? message, status, detail: message,
    error: code, message, next, retryable, ...rest,
  };
}
