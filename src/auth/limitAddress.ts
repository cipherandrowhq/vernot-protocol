/**
 * The address a limit counts. One IPv6 customer holds a whole /64, so its addresses count as one. For limits only:
 * allowlists, records and logs keep the address as it came.
 * Twin: site/cipherandrow/lib/limit-address.js; its nodetest compares the two.
 */
export function limitAddress(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  if (!ip.includes(":") || ip.includes(".") || /^::ffff:/i.test(ip)) return ip;
  const [a, b] = ip.toLowerCase().split("::"), left = a ? a.split(":") : [], right = b ? b.split(":") : [];
  const all = b === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
