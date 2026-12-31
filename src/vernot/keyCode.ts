/**
 * A key id short enough to read out: its first 125 bits as five groups of five letters and digits. Making another key
 * with the same code takes about 2^125 tries, about as hard as forging the signature itself, so it stands in for the id.
 */
const ABC = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const HEX64 = /^[0-9a-f]{64}$/;

export function keyCode(keyId: string): string {
  if (!HEX64.test(keyId)) throw new TypeError("keyCode: a key id has 64 characters, 0-9 and a-f");
  let bits = BigInt(`0x${keyId.slice(0, 32)}`) >> 3n, out = "";
  for (let i = 0; i < 25; i++) { out = ABC[Number(bits & 31n)] + out; bits >>= 5n; }
  return out.match(/.{5}/g)!.join("-");
}
/** What somebody typed: a whole key id, or its code with any spaces, dashes and case. O reads as 0, I and L as 1. Null when it is neither. */
export function readKeyWord(x: string): { id: string } | { code: string } | null {
  const id = x.trim().toLowerCase();
  if (HEX64.test(id)) return { id };
  const c = x.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return c.length === 25 && [...c].every((y) => ABC.includes(y)) ? { code: c.match(/.{5}/g)!.join("-") } : null;
}
/** Whether a typed key id or code names this key. */
export function namesKey(x: string, keyId: string): boolean {
  const w = readKeyWord(x);
  return !!w && ("id" in w ? w.id === keyId : w.code === keyCode(keyId));
}
