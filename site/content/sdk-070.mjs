// Pages for what SDK 0.7.0 adds: proof packages, key custody, file timestamps, several approvers, and the CNSA 2.0 mapping.
// Built only with SITE.v070. Facts follow src/vernot/pack, src/vernot/custody*.ts, src/vernot/selfAnchor.ts and
// src/vernot/approvalQuorum.ts with their tests, and spec 12.2.1 and 12.10. The approval sample was run as written.
import { SITE } from "./site.mjs";

const foot = `<p class="small">By John Nowlan, Cipher &amp; Row. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`;
const table = (head, rows) => `<div class="scroll"><table>
<thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>
${rows.map(([h, ...c]) => `<tr><th scope="row">${h}</th>${c.map(x => `<td>${x}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;

const CLOUD_TOOLS = "The server lists them once you connect VERNOT Cloud from the chat, or set <code>VERNOT_CLOUD=1</code> or an API key.";

export const proofPackagePage = {
  path: "proof-package.html", side: true,
  title: "Proof packages: evidence of what an AI agent did, in one file",
  description: "Put receipts, signed messages, files, keys and outside timestamps into one zip with a plain-English cover page. The other side checks it in a browser or offline, with no account.",
  schema: ["org", "techarticle"], crumbs: [["Proof packages"]],
  body: `
<h1>Proof packages</h1>
<p class="lede">When someone disputes what an agent sent or agreed to, you need to hand over evidence that a lawyer or a business partner can read and an engineer can check. A proof package is one zip that does both.</p>

<h2>What is inside</h2>
${table(["Part", "What it is for"], [
  ["Cover page (HTML and PDF)", "Says in plain English what each receipt shows, and what it does not."],
  ["Receipts", "Which key signed, when it was stamped, and its place in the receipt log."],
  ["Signed messages", "The exact messages you kept. Leave one out and its receipt shows as a fingerprint only."],
  ["Files", "Any file that a stamped record lists, matched by its hash."],
  ["Keys and outside timestamps", "What a checker needs to verify everything offline."],
])}

<h2>Make one</h2>
<p><b>In the dashboard:</b> open Audit log, choose Make a proof package, pick receipts or dates, and add your messages and files. The zip is built in your browser. Your messages and files are not sent to us. Every plan has it.</p>
<p><b>From a terminal</b>, with a VERNOT Cloud API key in <code>VERNOT_API_KEY</code>:</p>
<pre><code>npx -p @vernotprotocol/sdk vernot pack \\
  --from 2026-12-01 --to 2026-12-07 \\
  --messages wires/ --files files/ \\
  --title "Purchase order 4471" --out proof.zip</code></pre>
<p>To pick receipts by number use <code>--receipts 17,18</code>. To work from receipts you already saved, with no account, pass the folder and a trust file instead.</p>
<p>The trust file holds our public keys and the agents' keys. Save ours, save the signed key record of each agent whose receipts you use, and put those records in the trust file under <code>signers</code>. Without them the command stops with <code>signer_key_unknown</code>:</p>
<pre><code>curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys
curl "https://api.vernot.dev/api/vernot/public-keys/&lt;key_id&gt;?signed=1"
# add what that prints to trust.json:  "signers": [ { "record": { ... }, "issued_at": "...", "signature": "..." } ]
npx -p @vernotprotocol/sdk vernot pack receipts/ --trust trust.json \\
  --messages wires/ --title "Purchase order 4471" --out proof.zip</code></pre>
<p><b>From an agent:</b> the MCP server has <code>vernot_proof_package_make</code> and <code>vernot_proof_package_check</code>, so an agent can put the evidence together without a person. ${CLOUD_TOOLS}</p>

<h2>Check one</h2>
<p><a class="btn" href="/verify.html?sample=proof-package">Try a sample package</a></p>
<p>The sample opens on the Verify page, where you can read its cover and see each check. A <a href="/verify.html?sample=proof-package-changed">copy with one number changed</a> shows what a refusal looks like.</p>
<p>To check your own, drop the zip on <a href="/verify.html">the Verify page</a>. It is checked in your browser and never uploaded. Or check it offline, in TypeScript or Python:</p>
<pre><code>npx -p @vernotprotocol/sdk vernot verify-pack proof.zip
pip install vernot &amp;&amp; vernot verify-pack proof.zip</code></pre>
<p>The check covers every signature, log proof and timestamp. It also rebuilds the cover page from the evidence, so a cover that claims more than the receipts show is refused.</p>
<p>The keys inside a package are the sender's copy. If it matters whose keys they are, save the trust file yourself from VERNOT Cloud and pass it with <code>--trust</code>.</p>

<h2>What it does not show</h2>
<ul>
<li>A receipt covers a signed message, not a loose file. A file counts only when a stamped record lists it.</li>
<li>It shows which key signed and that nothing changed since. It does not show that the message was true or that a person meant it.</li>
<li>Whether a court accepts it is for the court. It is evidence, not legal advice.</li>
</ul>
<p>Read <a href="/blog/evidence-package-ai-agent-dispute.html">how a package is used in a dispute</a>, or <a href="/receipts.html">open a receipt</a> to see what one holds.</p>
${foot}`,
};

export const exportsPage = {
  path: "audit-exports.html", side: true,
  title: "Scheduled audit exports: AI agent records sent to your auditor",
  description: "VERNOT Cloud sends each finished day, week or month of agent receipts to a bucket or a URL your auditor controls. One command checks that every file arrived and every receipt is real. Enterprise.",
  schema: ["org", "techarticle"], crumbs: [["Audit exports"]],
  body: `
<h1>Scheduled audit exports</h1>
<p class="lede">An auditor should not have to ask you for the log. VERNOT Cloud can send the record of what your agents signed straight to a place the auditor controls, on a schedule, and the auditor can check it without us.</p>

<h2>What arrives</h2>
${table(["File", "What it is"], [
  ["<code>vernot-audit-pack-...-part-001.zip</code>", "Up to 2,000 receipts with the proofs to check them, and a PDF summary."],
  ["<code>vernot-audit-export-....json</code>", "The index. It lists every file of the period with its SHA-256 and is sent last, so when it is there the export is whole."],
])}
<p>Receipts hold fingerprints of messages. The messages themselves are not in the export unless you send them yourself in a <a href="/proof-package.html">proof package</a>.</p>

<h2>Set it up</h2>
<ol>
<li>In the dashboard open Audit log and go to Scheduled exports. An owner or admin does this once.</li>
<li>Pick a day, a week or a month, in UTC.</li>
<li>Pick where it goes: a bucket that speaks S3 (AWS S3, Cloudflare R2, MinIO) or an https address. For a bucket, use a key that can only write.</li>
<li>Send a test file.</li>
</ol>
<p>A period goes out two hours after it ends. If the destination refuses it, we try again every hour from the file that failed and email your owners and admins. No period is skipped.</p>
<p>To an https address, each file is a POST signed with a secret you see once: <code>X-Vernot-Signature: sha256=...</code> is an HMAC of the exact body.</p>

<h2>Check what arrived</h2>
<p>The auditor saves our public keys once, then points one command at the folder. It runs offline:</p>
<pre><code>curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys
npx -p @vernotprotocol/sdk vernot verify-pack ./exports --trust trust.json</code></pre>
<p>It checks that every listed file is there and unchanged, checks every receipt's signature and place in the log, and names any days that no export covers. A single pack can also be dropped on <a href="/verify.html">the Verify page</a>, where it is checked in the browser and never uploaded.</p>${SITE.checkKit ? `
<p>Each export also carries our public keys and an offline checker, so it can be <a href="/check-without-vernot.html">checked without us</a>, even if VERNOT Cloud is gone.</p>` : ""}

<h2>Past dates, and agents</h2>
<p>Any past range of up to 366 days can be sent once, from the dashboard, the API, a terminal or an agent:</p>
<pre><code>npx -p @vernotprotocol/sdk vernot exports
npx -p @vernotprotocol/sdk vernot exports --from 2026-10-01 --to 2026-12-31</code></pre>
<p>The first line shows how exports are going. The MCP tools are <code>vernot_audit_exports_status</code> and <code>vernot_audit_export_send</code>. Neither a key nor an agent can change where exports go.</p>

<h2>What it does not show</h2>
<ul>
<li>Which receipts belong to your account is what VERNOT Cloud says. The check shows each one is real and that no listed file is missing. It cannot show that a receipt was left off the list.</li>
<li>It covers messages your agents stamped, and nothing they did without stamping.</li>
<li>It supports evidence for an audit. It is not an audit opinion and does not make a system compliant by itself.</li>
</ul>
<p>Scheduled exports are part of <a href="${SITE.cloud}/pricing.html">VERNOT Cloud Enterprise</a>. Checking one is free and needs no account. Read <a href="/blog/send-ai-agent-audit-logs-to-your-auditor-s3.html">why the auditor should hold the copy</a>.</p>
${foot}`,
};

export const custodyPage = {
  path: "key-custody.html", side: true,
  title: "Key custody: show where an AI agent's signing key is held",
  description: "A registered VERNOT key can say it is held in a KMS, an HSM, a phone's secure chip or a TPM. Android StrongBox, Apple App Attest and TPM 2.0 proofs are checked, and receipts carry the result.",
  schema: ["org", "techarticle"], crumbs: [["Key custody"]],
  body: `
<h1>Key custody</h1>
<p class="lede">A signature shows which key signed. The next question is where that key is kept. With key custody, an agent's registered key says so, and where the hardware maker offers a proof we check, the record says it was checked.</p>

<h2>Three classes</h2>
${table(["Class", "What it means"], [
  ["<code>resident</code>", "The signing key was made in the hardware and signs there."],
  ["<code>bound</code>", "The hardware holds another key, made for this signing key. The signing key itself can still be read from memory while the agent runs."],
  ["<code>software</code>", "No hardware claim."],
])}

<h2>What is checked</h2>
${table(["Where the key is held", "Proof", "Result"], [
  ["Android StrongBox", "Key attestation, against Google's roots and revocation list", "Checked. <code>resident</code> or <code>bound</code>"],
  ["iPhone or iPad", "App Attest, against Apple's root", "Checked. <code>bound</code> only, because these keys are P-256"],
  ["TPM 2.0", "TPM2_Certify, against a chip maker's root", "Checked. <code>bound</code> only. Virtual TPMs are refused"],
  ["KMS or HSM", "None that a third party can check on its own", "Recorded as your own statement"],
])}
<p>A checked result says <code>verified: true</code>. Your own statement says <code>verified: false</code>, and the dashboard and the receipt show the difference. A proof that fails is refused, so it never turns into a statement by accident.</p>

<h2>Register a key with custody</h2>
<pre><code>import { registerAgentKey } from "@vernotprotocol/sdk";

await registerAgentKey({
  apiUrl: "https://api.vernot.dev", apiKey, identity,
  agentId: \`payments-agent-\${identity.keyId.slice(0, 8)}\`,  // names are shared by every account, so make yours unique
  // your own statement: no proof given
  custody: { class: "resident", kind: "kms" },
});</code></pre>
<p><code>kind</code> is <code>kms</code>, <code>hsm</code>, <code>secure_enclave</code> (iPhone or iPad), <code>strongbox</code> (Android) or <code>tpm2</code>. Leave it out for <code>software</code>.</p>
<p>For a phone or a TPM, pass a function that returns the maker's proof. Here <code>askPhone</code> is your own code, which sends the challenge to your Android app and gets back the certificate chain from <code>setAttestationChallenge</code>:</p>
<pre><code>custody: async ({ challenge }) =&gt; ({
  class: "bound", kind: "strongbox",
  evidence: { format: "android-key", x5c: await askPhone(challenge("bound")) },
}),</code></pre>
<p>An iPhone returns <code>{ format: "apple", attestation_object }</code>, and a TPM returns <code>{ format: "tpm2-certify", x5c, cert_info, pub_area, signature }</code>. Every value is base64. If a proof is refused, the result has a <code>reason</code> and a <code>message</code> that say why.</p>
<p>The function gets the 32 byte challenge the hardware must sign over, and returns the proof. The challenge names your account, the agent and the key, so a proof made for one key cannot be reused for another. An agent can do the same with the MCP tools <code>vernot_key_custody_challenge</code> and <code>vernot_key_register</code>.</p>
<p>The result is signed into the key record and copied into each new receipt. Set <code>hide_in_receipts</code> to keep it out of receipts.</p>

<h2>Checked proofs go in a public log</h2>
<p>When we check a maker's proof, we also add an entry to the same public log that carries key revocations. The entry is a hash of the result and a time. It names no key, agent, company or device, so nobody can read the log to list who uses secure hardware. Anyone who has your key's record can match it to its entry. If the record were changed later, it would no longer match.</p>
<p>Look up any key with one call. It checks our signature on the record and the log's proof on your machine, and needs no API key:</p>
<pre><code>import { lookupCustody, describeCustody } from "@vernotprotocol/sdk";

const r = await lookupCustody({ base: "https://api.vernot.dev", keyId });
if (r.ok) console.log(describeCustody(r.custody, r.log));</code></pre>
<p>From a terminal it is <code>npx @vernotprotocol/mcp cloud custody &lt;key_id&gt;</code>, and an agent can use the MCP tool <code>vernot_key_custody_check</code>. The <a href="/verify">Verify page</a> shows it too when the signer's key has custody.</p>

<h2>What it does not show</h2>
<ul>
<li>The log shows that we said we checked a proof, and by when. It does not hold the proof itself. You can fetch your own keys' proofs and check them again.</li>
<li>Custody shows where a key is held. It does not show that the agent behaved, that its software is unmodified or that nobody misused the device.</li>
<li>The makers' proofs are mostly signed with RSA or ECDSA today. They add to a key's record. No VERNOT signature depends on them.</li>
<li>Tested on a real iPhone 15 Pro, and with proofs from Google's and Apple's own samples, one real TPM statement, and made-up ones for each way to cheat.</li>
</ul>
<p>Read <a href="/blog/where-is-your-ai-agents-signing-key-kept.html">why the place a key is kept matters</a>, and <a href="/keys.html">how keys are found</a>.</p>
${foot}`,
};

export const anchorPage = {
  path: "file-timestamps.html", side: true,
  title: "Timestamp any file yourself, with no account: vernot anchor",
  description: "vernot anchor sends only a file's SHA-256 to public RFC 3161 time-stamp authorities and to Bitcoin through OpenTimestamps. Check the record offline. Free, and no VERNOT server is involved.",
  schema: ["org", "techarticle"], crumbs: [["File timestamps"]],
  body: `
<h1>Timestamp any file yourself</h1>
<p class="lede">One command dates a file with outside services, straight from your machine. No account, no VERNOT server, and only the file's hash leaves.</p>

<h2>Use it</h2>
<pre><code>npx -p @vernotprotocol/sdk vernot anchor report.pdf
npx -p @vernotprotocol/sdk vernot anchor --finish report.pdf.anchor.json
npx -p @vernotprotocol/sdk vernot verify-anchor report.pdf</code></pre>
<p>The first command writes <code>report.pdf.anchor.json</code>. Run the second some hours later: it fetches the finished Bitcoin proof. Until then the record rests on the time-stamp authorities alone, and the check says so. Keep the record next to the file.</p>

<h2>Two kinds of proof in one record</h2>
${table(["Proof", "Who vouches for the time", "What it rests on"], [
  ["RFC 3161 tokens", "Public time-stamp authorities, two by default", "Their signatures, usually RSA today"],
  ["OpenTimestamps", "The Bitcoin block the hash ends up in", "SHA-256 hashes only"],
])}
<p>If RSA signatures are broken one day, the Bitcoin proof still stands, because it does not use one. Tokens signed with ML-DSA or SLH-DSA are accepted too. We tested that with tokens we made, since we know of no public authority that offers them yet.</p>

<h2>Your own authority</h2>
<p>If your company has a time-stamp service, use it with <code>--tsa &lt;url&gt; --tsa-cert &lt;cert.pem&gt;</code>. The record holds an ordinary RFC 3161 token and an ordinary <code>.ots</code> proof, so <code>openssl</code> and the <code>ots</code> tool can check them without us.</p>

<h2>For agents</h2>
<p>The MCP server has <code>vernot_file_anchor_make</code> and <code>vernot_file_anchor_check</code>. Neither needs an account. ${CLOUD_TOOLS}</p>

<h2>What it does not show</h2>
<p>A record shows this exact file existed by a date. It does not show who made it or that it is true. To show who, sign the file as a <a href="/records.html">stamped record</a>. VERNOT Cloud dates its own receipt log the same way, every hour.</p>
<p>Making a record is TypeScript only for now. Python checks one: <code>vernot verify-anchor</code>, or <code>check_file_anchor</code> in code. Read <a href="/blog/timestamp-a-file-rfc-3161-opentimestamps-command-line.html">how the two proofs work</a>.</p>
${foot}`,
};

export const approversPage = {
  path: "several-approvers.html", side: true,
  title: "Require two people to approve an AI agent's action",
  description: "Hold an agent's action until enough different people out of a named set have signed a yes. One person counts once, one denial ends it, and anyone can check the approvals later.",
  schema: ["org", "techarticle"], crumbs: [["Several approvers"]],
  body: `
<h1>Several approvers</h1>
<p class="lede">Some actions should need more than one person: a large transfer, a deletion, a change to production. Each person signs their own yes, and the action goes ahead only when enough different people have.</p>

<h2>Check it in code</h2>
<pre><code>import { actionTarget, checkApprovalQuorum, signApproval, StaticKeyResolver } from "@vernotprotocol/sdk";

const what = {
  agent: agent.keyId, action: "pay:transfer",
  target: actionTarget("pay:transfer", { to: "ACME-GMBH", amount: 48000 }),
};
const approvals = [await signApproval(jane, what), await signApproval(omar, what)];

const r = await checkApprovalQuorum(approvals,
  { n: 2, of: [jane.keyId, omar.keyId, lee.keyId] },
  { resolver: new StaticKeyResolver(peers), expect: what });
// { ok: true, approvers: [ ...two key ids ] }</code></pre>
<p>Python has the same check as <code>check_approval_quorum</code>. Both give the same answer on 18 shared test cases, and nothing on the wire changed.</p>

<h2>The rules</h2>
<ul>
<li>Every approval must be for the same agent, the same action and the same exact arguments.</li>
<li>A person counts once. Two keys that hold a grant from one person are one person, and one key that holds grants from two people is one person.</li>
<li>One valid denial ends it, whoever else said yes.</li>
<li>An edited or expired approval, or one from somebody outside the set, is not counted.</li>
<li>If an approval's key cannot be looked up, the check fails, because that approval may be a denial.</li>
</ul>

<h2>Hold the call in the gateway</h2>
<p>With VERNOT Cloud's agent controls, set <code>approvals.required: 2</code> for every held call, or <code>requiredFor: { "pay:transfer": 2 }</code> for one tool. The gateway holds the call, the approval page shows how many have answered, and the call is released only when enough people said yes. The hold lasts five minutes by default, so raise <code>ttlSeconds</code> when people are away from their desks. Every plan has it.</p>
<p>Slack approvals are signed with one key, so all of Slack counts as one approver.</p>

<h2>What it does not show</h2>
<p>It shows that different keys you named each signed a yes for this exact action. Whether those people are independent of each other depends on who you put in the set.</p>
<p>Read <a href="/blog/two-person-approval-ai-agent-payments.html">two people, one payment</a> for a worked example.</p>
${foot}`,
};

export const cnsaPage = {
  path: "cnsa-2-0.html", side: true,
  title: "CNSA 2.0 and VERNOT: what lines up and what does not",
  description: "A line by line comparison of the NSA's CNSA 2.0 algorithms with what VERNOT uses. ML-DSA-87 signing and AES-256 line up. Encryption, hashing, stamps and module validation do not yet.",
  schema: ["org", "techarticle"], crumbs: [["CNSA 2.0"]],
  body: `
<h1>CNSA 2.0 and VERNOT</h1>
<p class="lede">CNSA 2.0 is the NSA's list of algorithms for US national security systems. VERNOT is not CNSA 2.0 compliant. This page shows which parts line up with its algorithm choices and which do not, so you can decide for yourself.</p>
${table(["Job", "CNSA 2.0 names", "VERNOT", "Lines up?"], [
  ["Signing messages", "ML-DSA-87", "ML-DSA-44 by default. ML-DSA-87 is optional per key", "Yes, with an ML-DSA-87 key"],
  ["Key exchange", "ML-KEM-1024", "X-Wing: X25519 with ML-KEM-768", "No"],
  ["Encrypting content", "AES-256", "AES-256-GCM", "Yes"],
  ["Hashing", "SHA-384 or SHA-512", "SHA-256 in receipts, trails and the receipt log", "No"],
  ["VERNOT Cloud stamps", "ML-DSA-87", "ML-DSA-44, with keys in AWS KMS", "No"],
  ["Validated module", "Validated products are required", "Not FIPS 140-3 validated. Passes NIST's public ACVP test vectors, which is not a certificate", "No"],
])}

<h2>Sign with ML-DSA-87</h2>
<pre><code>import { createIdentity } from "@vernotprotocol/sdk";
const me = await createIdentity({ alg: "ML-DSA-87" });</code></pre>
<p>Signatures grow from 2,420 to 4,627 bytes. Everything else works the same way, and a receiver that knows your key checks it with no change. That lines up the message signature only, not the rest of the table.</p>

<h2>Who needs this</h2>
<p>CNSA 2.0 applies to US national security systems and the products bought for them. Most companies are not covered by it. For them ML-DSA-44 is a NIST standard (FIPS 204, security category 2) and keeps messages small.</p>
<p>If you build for national security systems, do not use VERNOT there today. Read the NSA's own <a href="https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF">CNSA 2.0 FAQ (PDF)</a> and write to <a href="mailto:${SITE.contact}">us</a> about what you need.</p>
<p>Related: <a href="/blog/crypto-agility-post-quantum-roadmap.html">how VERNOT changes algorithms</a> and <a href="/standards.html">the standards it is built on</a>.</p>
${foot}`,
};

export const PAGES_070 = SITE.v070 ? [proofPackagePage, exportsPage, custodyPage, anchorPage, approversPage, cnsaPage] : [];
