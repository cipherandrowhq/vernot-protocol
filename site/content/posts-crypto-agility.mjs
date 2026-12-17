// Crypto-agility post (15 Dec 2026). Every claim checked against docs/spec/VERNOT-SPEC.md (5.5, 8.8, 8.9, 10.4, 18),
// src/vernot/mlDsaLevels.ts, src/vernot/receipts and docs/spec/formats-frozen.json. SLH-DSA is in the SDKs only:
// the hosted registry, receipts and the browser checker do not handle it yet.
import { SITE } from "./site.mjs";

const d = SITE.launch ? "2026-12-15" : SITE.postDate;

export const CRYPTO_AGILITY_POSTS = [
{
  slug: "crypto-agility-post-quantum-roadmap",
  title: "What happens to VERNOT signatures if ML-DSA is ever broken?",
  seoTitle: "Crypto-agility for AI agent signatures: ML-DSA, SLH-DSA and what is built today",
  description: "How VERNOT keeps old signed messages valid while the algorithms change: version bytes, key records, ML-DSA-65 and 87, the SLH-DSA backup, and what is not built yet.",
  summary: "Today versus roadmap: which algorithms VERNOT signs with, what an upgrade costs, and the parts that do not exist yet.",
  date: d,
  tldr: `<p>Every VERNOT message names its algorithm in its version byte, and every key record names its key's algorithm, so a new algorithm is added next to the old ones and old messages keep verifying. Today the SDKs sign with ML-DSA-44 by default, optionally ML-DSA-65, ML-DSA-87 or an ML-DSA-44 plus Ed25519 pair, and, from the SDK release after 0.3.0, SLH-DSA-SHAKE-128f, a hash-based backup. SLH-DSA is not yet accepted by VERNOT Cloud's registry, receipts or the browser checker.</p>`,
  faq: [
    ["Can VERNOT switch signature algorithms without breaking old messages?", "Yes. The version byte of every signed message and the algorithm in every key record select the algorithm, so a verifier handles ML-DSA-44, -65, -87, the composite and SLH-DSA side by side. Since 0.2.0 the wire formats are frozen: a later version only adds."],
    ["What if ML-DSA is broken?", "Every ML-DSA level would fall together, because they share one assumption. The optional SLH-DSA key (FIPS 205) rests only on hash functions, so it is the backup. It is not built into VERNOT Cloud yet, and a signature made before a break would need a trusted time (a receipt) to still count."],
    ["Is SLH-DSA stronger than ML-DSA?", "No. SLH-DSA-SHAKE-128f is NIST category 1, below ML-DSA-44's category 2. It is a different bet, not a bigger one: a signature is 17,088 bytes and takes about 0.45 s to make in the JavaScript reference code."],
    ["Does VERNOT offer ML-KEM-1024 or dual-signed checkpoints?", "No. Encryption uses X-Wing (X25519 with ML-KEM-768). Log checkpoints are signed with ML-DSA-44 only. Both are roadmap items, not built."],
    ["Is VERNOT FIPS validated or CNSA 2.0 compliant?", "No. The reference code uses @noble/post-quantum, which has had no independent audit and is not a FIPS 140-3 validated module. It passes NIST ACVP test vectors on NIST's demo server, which is not a certificate. ML-DSA-87 is available, ML-KEM-1024 is not, so it is not CNSA 2.0 compliant."],
  ],
  body: `
<h2>How can the algorithm change without breaking old messages?</h2>
<p>Nothing in a VERNOT message assumes one algorithm. The first byte of a signed wire is a version byte: <code>0x11</code> is ML-DSA-44, <code>0x16</code> ML-DSA-65, <code>0x17</code> ML-DSA-87, <code>0x13</code> the ML-DSA-44 plus Ed25519 pair, and so on. Each version signs under its own context string, and each key record names its key's algorithm. A verifier refuses a wire whose version does not match the key's algorithm, so a relabelled message fails.</p>
<p>Since 0.2.0 these identifiers are frozen (spec section 18): existing ones are never redefined, and a later version only adds. A message signed in 2026 keeps verifying beside one signed with a newer algorithm in 2027.</p>

<h2>What is built today</h2>
<table>
<thead><tr><th>Layer</th><th>Built today</th></tr></thead>
<tbody>
<tr><td>Message signatures</td><td>ML-DSA-44 by default. Optional ML-DSA-65 and ML-DSA-87 keys (spec 8.8), and an ML-DSA-44 plus Ed25519 pair (8.5).</td></tr>
<tr><td>Hash-based backup</td><td>Optional SLH-DSA-SHAKE-128f key, NQ version 7 (spec 8.9), in the TypeScript and Python SDKs from the release after 0.3.0. Tested against each other; the Python side needs the optional <code>slh-dsa</code> package.</td></tr>
<tr><td>Encryption</td><td>X-Wing (X25519 with ML-KEM-768) and AES-256-GCM.</td></tr>
<tr><td>Receipt log</td><td>An append-only Merkle log (RFC 9162 hashing) with signed checkpoints, anchored hourly to public timestamp services. A receipt fixes when a message was first seen, which is what lets an old signature count later.</td></tr>
<tr><td>Keys</td><td>Software keys, or an AWS KMS signer for ML-DSA-44 in the SDK. VERNOT Cloud holds its own signing keys in AWS KMS.</td></tr>
<tr><td>Testing</td><td>Passes NIST ACVP test vectors (demo server). Not a NIST validation and not a FIPS 140-3 module.</td></tr>
</tbody>
</table>

<h2>What SLH-DSA costs</h2>
<p>SLH-DSA depends only on hash functions. If lattice cryptography were broken, ML-DSA at every level would fall together and SLH-DSA would not. The price is size and time: the key is 32 bytes, but a signature is 17,088 bytes (seven times ML-DSA-44's) and the reference code makes one in about 0.45 s and checks it in about 27 ms, against 3.8 ms and 1.2 ms for ML-DSA-44. It signs only its own version and readable signed JSON. It has no encrypted, batch or stream form. It is category 1, so it is a backup, not an upgrade.</p>

<h2>What is not built</h2>
<ul>
<li><b>SLH-DSA in VERNOT Cloud.</b> The hosted registry does not register SLH-DSA keys, stamps and receipts do not cover them, and the browser checker handles ML-DSA-44 only. A verifier with the key pinned can check them.</li>
<li><b>Dual-signed checkpoints</b> (ML-DSA plus SLH-DSA). Checkpoints use ML-DSA-44 today.</li>
<li><b>ML-KEM-1024</b> for encryption.</li>
<li><b>A FIPS 140-3 validated module.</b> The signing code is open source and not independently audited.</li>
</ul>
<p>We add these when a customer's policy asks for them, not before.</p>

<h2>What a break would mean in practice</h2>
<p>A signature made before a break is only worth something if you can show it existed before. That is the job of the receipt: its time comes from a log that was anchored to outside timestamp services, not from the signature. After a break, new messages would move to a surviving algorithm, and old ones would be trusted through their receipts. Anything without a receipt rests on the old algorithm alone. VERNOT does not make a company quantum safe; it signs the messages your agents send.</p>
<p>See the <a href="/security.html#crypto-agility">security page</a>, the <a href="/spec.html">spec</a> (sections 8.8, 8.9, 18) and <a href="/standards.html">standards</a>.</p>
<p class="small">VERNOT is not yet at 1.0, has had internal review only and no outside audit. It is not NIST certified.</p>
`,
},
];
