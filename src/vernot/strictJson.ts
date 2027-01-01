/**
 * Strict JSON for received plaintext (spec 9.2, 9.3): fatal UTF-8, no byte order mark, and I-JSON as in
 * Section 4, so no duplicate members, rounded numbers or nesting past 256. Throws on any problem.
 */
import { parseIJson } from "./ijson";

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const parseStrictJson = (bytes: Uint8Array): unknown => parseIJson(fatalUtf8.decode(bytes));
