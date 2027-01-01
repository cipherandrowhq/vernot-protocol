/**
 * I-JSON (RFC 7493) checks for the MCP and A2A bindings (spec 6.4, 6.5).
 *
 * JCS hides differences a tool's own parser may still see: duplicate member
 * names, unpaired surrogates and integers beyond 2^53 - 1. A receiver rejects
 * plain JSON with any of them before it computes a JCS form.
 */

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export class IJsonError extends Error {
  constructor(message: string) {
    super(`binding_mismatch: ${message}`);
    this.name = "IJsonError";
  }
}

/**
 * True when an already-parsed value holds nothing outside I-JSON that survives a parse:
 * finite numbers, integers within 2^53 - 1, well-formed strings and member names.
 * Duplicate member names do not survive a parse: use parseIJson on the raw text for those.
 */
export function isIJsonValue(v: unknown, depth = 0): boolean {
  if (depth > 256) return false;
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v));
  if (typeof v === "string") return !LONE_SURROGATE.test(v);
  if (Array.isArray(v)) return v.every((x) => isIJsonValue(x, depth + 1));
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.entries(v as Record<string, unknown>).every(
      ([k, x]) => !LONE_SURROGATE.test(k) && (x === undefined || isIJsonValue(x, depth + 1)),
    );
  }
  return false;
}

/** A number literal as (significant digits, exponent), so equal decimal values give equal keys. */
function decimalKey(lit: string): string {
  const m = /^-?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(lit);
  if (!m) return lit;
  const all = (m[1] ?? "") + (m[2] ?? "");
  const lead = all.length - all.replace(/^0+/, "").length;
  // A loop: /0+$/ takes quadratic time on a long run of zeros that does not end the literal.
  let end = all.length;
  while (end > lead && all[end - 1] === "0") end--;
  const digits = all.slice(lead, end);
  if (digits === "") return "0";
  // Value = 0.digits x 10^(pointPos - lead) where pointPos is the number of integer digits.
  const exp = (m[1] ?? "").length - lead + Number(m[3] ?? 0);
  return `${lit.startsWith("-") ? "-" : ""}${digits}e${exp}`;
}

/**
 * Strict parse of a JSON text as I-JSON: refuses duplicate member names, unpaired
 * surrogates (literal or escaped), non-finite numbers and integers beyond 2^53 - 1.
 * Act on the value this returns, never on a second parse of the same bytes.
 */
export function parseIJson(text: string): unknown {
  if (LONE_SURROGATE.test(text)) throw new IJsonError("unpaired surrogate");
  let i = 0;
  const ws = () => { while (i < text.length && " \t\n\r".includes(text[i])) i++; };
  const fail = (m: string): never => { throw new IJsonError(`${m} at ${i}`); };

  const str = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") i++;
      else if (text.charCodeAt(i) < 0x20) fail("control character in string");
      i++;
    }
    if (i >= text.length) fail("unterminated string");
    i++;
    let s: string;
    try { s = JSON.parse(text.slice(start, i)) as string; } catch { return fail("bad string"); }
    if (LONE_SURROGATE.test(s)) fail("unpaired surrogate");
    return s;
  };

  const num = (): number => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) return fail("bad number");
    i += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) fail("number out of range");
    if (Number.isInteger(n) && !Number.isSafeInteger(n)) fail("integer beyond 2^53 - 1");
    // The literal must be exactly the value JS holds. Otherwise JCS signs the rounded double while a
    // decimal parser in the tool acts on the literal (100.4999999999999999999 signs as 100.5).
    if (decimalKey(m[0]) !== decimalKey(String(n))) fail("number not exactly representable");
    return n;
  };

  const val = (depth: number): unknown => {
    if (depth > 256) fail("too deep");
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const o: Record<string, unknown> = Object.create(null);
      const seen = new Set<string>();
      ws();
      if (text[i] === "}") { i++; return Object.assign({}, o); }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("expected member name");
        const k = str();
        if (seen.has(k)) fail(`duplicate member "${k}"`);
        seen.add(k);
        ws();
        if (text[i] !== ":") fail("expected :");
        i++;
        const v = val(depth + 1);
        Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; break; }
        fail("expected , or }");
      }
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(o)) Object.defineProperty(out, k, { value: o[k], enumerable: true, writable: true, configurable: true });
      return out;
    }
    if (c === "[") {
      i++;
      const a: unknown[] = [];
      ws();
      if (text[i] === "]") { i++; return a; }
      for (;;) {
        a.push(val(depth + 1));
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; break; }
        fail("expected , or ]");
      }
      return a;
    }
    if (c === '"') return str();
    if (text.startsWith("true", i)) { i += 4; return true; }
    if (text.startsWith("false", i)) { i += 5; return false; }
    if (text.startsWith("null", i)) { i += 4; return null; }
    return num();
  };

  const v = val(0);
  ws();
  if (i !== text.length) fail("trailing data");
  return v;
}
