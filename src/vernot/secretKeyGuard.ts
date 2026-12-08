/**
 * Secret keys never leave the agent. Returns the name of the first field or
 * header that looks like secret key material, or null.
 *
 * Checks names (any case style: snake, kebab, camel) and shapes: a value that
 * decodes to the length of an ML-DSA-44 or ML-KEM-768 secret key is refused
 * wherever it appears. X-Wing secret keys are 32-byte seeds and can only be
 * caught by name.
 */
const SECRET_HEADER = /^x-vernot-.*(-sk|secret|private|seed).*$/i;
const MAX_DEPTH = 64;
/** ML-DSA-44 secret key, ML-KEM-768 decapsulation key, ML-DSA-65 secret key. */
const SECRET_LENGTHS = new Set([2560, 2400, 4032]);

function tokens(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function secretName(name: string): boolean {
  const t = tokens(name);
  const joined = t.join("");
  if (/(secretkey|privatekey|privkey|signingkey$|decapsulationkey)/.test(joined)) return true;
  return t.some((x, i) =>
    x === "sk" || x === "seed" || x === "secretkey" || x === "privatekey" || x === "privkey" ||
    ((x === "secret" || x === "private" || x === "priv") && (t[i + 1] === "key" || t[i + 1] === undefined)));
}

function decodedLength(s: string): number | null {
  const v = s.trim();
  if (/^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0) return v.length / 2;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return Math.floor((v.replace(/=+$/, "").length * 3) / 4);
  return null;
}

/** Version bytes of VERNOT wires, which can share a secret key's length. */
const WIRE_FIRST_BYTES = new Set([0x02, 0x03, 0x08, 0x0a, 0x0e, 0x0f, 0x11]);

function firstByte(s: string): number {
  const v = s.trim();
  if (/^[0-9a-fA-F]{2}/.test(v) && /^[0-9a-fA-F]+$/.test(v)) return parseInt(v.slice(0, 2), 16);
  try { return atob(v.slice(0, 4).replace(/-/g, "+").replace(/_/g, "/")).charCodeAt(0); } catch { return -1; }
}

const WIRE_FIELDS = new Set(["data", "wire"]);

/** A string that decodes to a secret key's length, unless it sits in a wire field and starts with a version byte. */
const secretShaped = (s: string, field = ""): boolean =>
  s.length >= 3000 && SECRET_LENGTHS.has(decodedLength(s) ?? -1) &&
  !(WIRE_FIELDS.has(field) && WIRE_FIRST_BYTES.has(firstByte(s)));

export function findSecretKeyMaterial(body: unknown, headers: Headers): string | null {
  for (const [name, value] of headers) {
    if (SECRET_HEADER.test(name) || secretShaped(value)) return name.toLowerCase();
  }
  return scan(body, 0, "body");
}

function scan(v: unknown, depth: number, at: string): string | null {
  if (typeof v === "string") return secretShaped(v, at) ? at : null;
  if (v === null || typeof v !== "object") return null;
  if (depth > MAX_DEPTH) return "nesting too deep to check";
  if (Array.isArray(v)) {
    for (const x of v) { const r = scan(x, depth + 1, at); if (r) return r; }
    return null;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (secretName(k)) return k;
    const r = scan(x, depth + 1, k);
    if (r) return r;
  }
  return null;
}
