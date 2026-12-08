// Sizes and median timings for ML-DSA-44, -65 and -87 with @noble/post-quantum.
// npm i @noble/post-quantum@0.6.1 && node ml-dsa-levels.mjs
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";

const msg = new TextEncoder().encode(JSON.stringify({ type: "agent_output", content: "Quote for 40 seats: $12,000 a year." }));
const median = xs => xs.sort((a, b) => a - b)[xs.length >> 1];
const time = (fn, n) => { for (let i = 0; i < 5; i++) fn(); const t = []; for (let i = 0; i < n; i++) { const s = performance.now(); fn(); t.push(performance.now() - s); } return median(t); };

for (const [name, alg] of [["ML-DSA-44", ml_dsa44], ["ML-DSA-65", ml_dsa65], ["ML-DSA-87", ml_dsa87]]) {
  const { publicKey, secretKey } = alg.keygen();
  const sig = alg.sign(msg, secretKey);
  console.log(JSON.stringify({
    name, publicKey: publicKey.length, secretKey: secretKey.length, signature: sig.length,
    keygenMs: +time(() => alg.keygen(), 50).toFixed(2),
    signMs: +time(() => alg.sign(msg, secretKey), 200).toFixed(2),
    verifyMs: +time(() => alg.verify(sig, msg, publicKey), 200).toFixed(2),
  }));
}
