/**
 * Strict JSON for received plaintext: fatal UTF-8, and duplicate object members are
 * rejected (JSON.parse silently keeps the last one). Throws on any problem.
 */
const fatalUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function parseStrictJson(bytes: Uint8Array): unknown {
  const text = fatalUtf8.decode(bytes);
  const value = JSON.parse(text); // syntax check
  assertNoDuplicateKeys(text);
  return value;
}

/** Scan the (already valid) JSON text and fail if any object repeats a member name. */
function assertNoDuplicateKeys(text: string): void {
  const stack: Array<Set<string> | null> = []; // null = array
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") { stack.push(new Set()); expectKey = true; }
    else if (c === "[") { stack.push(null); expectKey = false; }
    else if (c === "}" || c === "]") { stack.pop(); expectKey = false; }
    else if (c === ",") { expectKey = stack[stack.length - 1] instanceof Set; }
    else if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (expectKey) {
        const name = JSON.parse(text.slice(i, j + 1)) as string;
        const seen = stack[stack.length - 1] as Set<string>;
        if (seen.has(name)) throw new Error(`duplicate member "${name}"`);
        seen.add(name);
        expectKey = false;
      }
      i = j;
    }
  }
}
