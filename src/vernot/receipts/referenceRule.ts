/** What a receipt reference (an order number) may hold. Shared by the SDK, the API and the dashboard routes. */

/** 1 to 64 letters, digits, spaces and . _ : / # -. No @, so an email address is refused. */
export const REFERENCE_RE = /^[A-Za-z0-9#][A-Za-z0-9 ._:/#-]{0,63}$/;
export const REFERENCE_RULE = "A reference is 1 to 64 letters, numbers, spaces and . _ : / # -, such as an order number. No names or email addresses.";

/** The trimmed reference, or null when it breaks the rule. */
export function cleanReference(x: unknown): string | null {
  const s = typeof x === "string" ? x.trim() : "";
  return REFERENCE_RE.test(s) ? s : null;
}

/** What a search compares: no leading #, one space at a time, any case. "#1042" and "1042" are the same order. */
export const referenceKey = (s: string) => s.trim().replace(/^#+\s*/, "").replace(/\s+/g, " ").toLowerCase();
