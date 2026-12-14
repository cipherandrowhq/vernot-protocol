/** RFC 8785 JSON Canonicalization Scheme. */

/** RFC 8785 canonical JSON. Throws on values JSON cannot carry. */
export function jcs(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("jcs: non-finite number");
    // I-JSON (RFC 7493): an integer beyond +-(2^53 - 1) has already been rounded by the time
    // JavaScript holds it (9007199254740993 reads as ...992), so hashing it would commit to a
    // number nobody sent. Refuse it, as the Python SDK does. Send such values as strings.
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new RangeError("not_ijson: integer beyond 2^53 - 1; pass 64-bit counts, offsets and IDs as decimal strings");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    // Default sort compares UTF-16 code units, which is what RFC 8785 asks for.
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(o[k])}`).join(",")}}`;
  }
  throw new TypeError(`jcs: cannot encode ${typeof value}`);
}
