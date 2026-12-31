// A compact JWS signed with ML-DSA-44 as RFC 9964 defines it (alg "ML-DSA-44", empty context).
// npm i @noble/post-quantum@0.6.1 && node jws-ml-dsa.mjs
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "node:crypto";

const b64u = b => Buffer.from(b).toString("base64url");
const seed = randomBytes(32);                       // RFC 9964: the private key is this 32-byte seed
const { publicKey, secretKey } = ml_dsa44.keygen(seed);
const jwk = { kty: "AKP", alg: "ML-DSA-44", pub: b64u(publicKey) }; // public JWK; "priv" would be b64u(seed)

function sign(payload) {
  const input = b64u(JSON.stringify({ alg: "ML-DSA-44", typ: "JWT" })) + "." + b64u(JSON.stringify(payload));
  return input + "." + b64u(ml_dsa44.sign(new TextEncoder().encode(input), secretKey)); // no context: RFC 9964 fixes it empty
}
function verify(jws, key) {
  const [h, p, s] = jws.split(".");
  if (JSON.parse(Buffer.from(h, "base64url")).alg !== key.alg) return false; // never trust alg from the token alone
  try { return ml_dsa44.verify(Buffer.from(s, "base64url"), new TextEncoder().encode(h + "." + p), Buffer.from(key.pub, "base64url")); } catch { return false; } // cut signature
}

const now = Math.floor(Date.now() / 1000);
const token = sign({ sub: "agent:billing", aud: "api.example.com", iat: now, exp: now + 300 });
console.log(token.length, "chars");
console.log(verify(token, jwk));                                  // true
const [h, , s] = token.split(".");
console.log(verify([h, b64u('{"sub":"agent:admin"}'), s].join("."), jwk)); // false
