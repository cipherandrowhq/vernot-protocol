/**
 * The Vernot-Receipt HTTP header (spec 10.4.2): a pointer from an HTTP message to the receipt
 * of each VERNOT wire it carries. An RFC 9651 List of Strings, one per wire:
 *
 *   Vernot-Receipt: "<hex SHA-256 of the wire>";log="<log_id>";index=<log_index>[;blind]
 *
 * The header is not signed and proves nothing. A receiver fetches the receipt it points to and
 * verifies it (spec 10.4) against the wire it holds; a stripped or forged header costs nothing.
 */
import type { Receipt } from "./attestation";

export const RECEIPT_HEADER = "vernot-receipt";
/** Most items one header may carry; a parser refuses more. */
export const MAX_RECEIPT_ITEMS = 16;
/** Longest header value a parser reads (bytes). */
export const MAX_RECEIPT_HEADER_BYTES = 4096;

export interface ReceiptPointer {
  /** hex SHA-256 of the wire: what the receiver hashes to match the item to a wire it holds. */
  message_sha256: string;
  /** The receipt log's log_id (hex SHA-256 of its public key). */
  log_id: string;
  /** The attestation's log_index. */
  log_index: number;
  /** Stamped as a blind request: the attestation holds SHA-256 of mu, not message_sha256. */
  blind?: true;
}

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_INDEX = 999_999_999_999_999; // RFC 9651 Integer limit (15 digits)

function check(p: ReceiptPointer): void {
  if (!HEX64.test(p.message_sha256)) throw new Error("receipt_header: message_sha256 must be 64 lowercase hex");
  if (!HEX64.test(p.log_id)) throw new Error("receipt_header: log_id must be 64 lowercase hex");
  if (!Number.isSafeInteger(p.log_index) || p.log_index < 0 || p.log_index > MAX_INDEX) throw new Error("receipt_header: log_index out of range");
}

/** The pointer for a receipt, given the SHA-256 of the wire it was stamped for. */
export function pointerFor(messageSha256: string, receipt: Receipt, blind = false): ReceiptPointer {
  const p: ReceiptPointer = { message_sha256: messageSha256, log_id: receipt.attestation.log_id, log_index: receipt.attestation.log_index, ...(blind ? { blind: true as const } : {}) };
  check(p);
  return p;
}

/** Serialises pointers as the header value. Throws on bad input or more than 16 items. */
export function formatReceiptHeader(items: ReceiptPointer[]): string {
  if (items.length === 0 || items.length > MAX_RECEIPT_ITEMS) throw new Error("receipt_header: 1 to 16 items");
  return items.map((p) => {
    check(p);
    return `"${p.message_sha256}";log="${p.log_id}";index=${p.log_index}${p.blind ? ";blind" : ""}`;
  }).join(", ");
}

type Bare = string | number | boolean | { token: string };

/** Minimal RFC 9651 List parser: bare items String, Integer, Boolean and Token; no inner lists. */
function parseSfList(s: string): { value: Bare; params: Map<string, Bare> }[] {
  let i = 0;
  const out: { value: Bare; params: Map<string, Bare> }[] = [];
  const fail = (): never => { throw new Error("receipt_header: malformed"); };
  const sp = () => { while (s[i] === " ") i++; };
  const ows = () => { while (s[i] === " " || s[i] === "\t") i++; };
  const key = (): string => {
    const m = /^[a-z*][a-z0-9_\-.*]*/.exec(s.slice(i));
    if (!m) fail();
    i += m![0].length;
    return m![0];
  };
  const bare = (): Bare => {
    const c = s[i];
    if (c === '"') {
      let v = "";
      for (i++; i < s.length; i++) {
        const ch = s[i];
        if (ch === "\\") { const n = s[++i]; if (n !== '"' && n !== "\\") fail(); v += n; continue; }
        if (ch === '"') { i++; return v; }
        const code = ch.charCodeAt(0);
        if (code < 0x20 || code > 0x7e) fail();
        v += ch;
      }
      return fail();
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      const m = /^-?[0-9]{1,15}(?![0-9.])/.exec(s.slice(i));
      if (!m) fail();
      i += m![0].length;
      return Number(m![0]);
    }
    if (c === "?") {
      const b = s[i + 1];
      if (b !== "0" && b !== "1") fail();
      i += 2;
      return b === "1";
    }
    const m = /^[A-Za-z*][A-Za-z0-9!#$%&'*+\-.^_`|~:/]*/.exec(s.slice(i));
    if (!m) fail();
    i += m![0].length;
    return { token: m![0] };
  };
  sp();
  if (i >= s.length) fail();
  while (i < s.length) {
    if (s[i] === "(") fail(); // no inner lists
    const value = bare();
    const params = new Map<string, Bare>();
    while (s[i] === ";") {
      i++; sp();
      const k = key();
      let v: Bare = true;
      if (s[i] === "=") { i++; v = bare(); }
      params.set(k, v); // RFC 9651: a later duplicate overwrites
    }
    out.push({ value, params });
    ows();
    if (i >= s.length) break;
    if (s[i] !== ",") fail();
    i++; ows();
    if (i >= s.length) fail(); // trailing comma
  }
  return out;
}

/**
 * Parses a Vernot-Receipt value (several header lines are joined with ", " first, as fetch does).
 * Throws on anything malformed, too long, or with more than 16 items. Unknown parameters are ignored.
 */
export function parseReceiptHeader(value: string): ReceiptPointer[] {
  if (new TextEncoder().encode(value).length > MAX_RECEIPT_HEADER_BYTES) throw new Error("receipt_header: too long");
  const items = parseSfList(value.replace(/^[ \t]+|[ \t]+$/g, ""));
  if (items.length > MAX_RECEIPT_ITEMS) throw new Error("receipt_header: more than 16 items");
  return items.map(({ value: v, params }) => {
    const log = params.get("log"), index = params.get("index"), blind = params.get("blind");
    if (typeof v !== "string" || typeof log !== "string" || typeof index !== "number") throw new Error("receipt_header: item needs a string, log and index");
    if (blind !== undefined && typeof blind !== "boolean") throw new Error("receipt_header: blind must be a boolean");
    const p: ReceiptPointer = { message_sha256: v, log_id: log, log_index: index, ...(blind === true ? { blind: true as const } : {}) };
    check(p);
    return p;
  });
}
