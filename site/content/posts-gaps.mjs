// Content gap posts (John, 9 Dec 2026): what a security reviewer asks first, and how to prove one agent
// action to a partner. Every claim was run against the published @vernotprotocol/sdk 0.1.0
// (content/code/partner-proof.mjs). Blind stamping is mentioned only in LAUNCH_FEATURES builds.
import { SITE } from "./site.mjs";

const L = SITE.launch;
const d = L ? "2026-12-10" : SITE.postDate;
const F = SITE.features;
const V2 = SITE.v020;

const TRAIL_CODE = `import { createIdentity, Trail } from "@vernotprotocol/sdk";

const agent = await createIdentity();          // the key stays on this machine
const trail = new Trail({ identity: agent, peers: [] }, { redactable: true });

await trail.call("c1", "check_eligibility", { member_id: "M-55102", dob: "1961-04-02" });
await trail.result("c1", { eligible: true });
await trail.flush();
// trail.records: signed records you store where you already keep audit data`;

const SIGNED_CONTENT = `{"name":"check_eligibility",
 "arguments":{"vernot_digest":"sha256-salted-jcs","sha256":"952a6dc7...0722"}}`;

const SHARE_CODE = `// Company A: keep the call's arguments, drop the result's values
import { writeFileSync } from "node:fs";
import { publicRecord, keyRecordToJson } from "@vernotprotocol/sdk";

const share = trail.records.map(r =>
  r.kind === "tool_result" ? (({ values, salts, ...rest }) => rest)(r) : r);
writeFileSync("share.jsonl", share.map(r => JSON.stringify(r)).join("\\n"));
writeFileSync("company-a-key.json",
  JSON.stringify(keyRecordToJson(publicRecord(agent, "refund-agent", "company-a"))));`;

const VERIFY_CODE = `// Company B: two files, no account, no network
import { readFileSync } from "node:fs";
import { keyRecordFromJson, parseTrail, verifyTrail } from "@vernotprotocol/sdk";

const peers = [keyRecordFromJson(JSON.parse(readFileSync("company-a-key.json", "utf8")))];
const report = await verifyTrail(parseTrail(readFileSync("share.jsonl", "utf8")), peers);
console.log(report.ok, report.problems, report.unansweredCalls);`;

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

export const GAP_POSTS = [
{
  slug: "audit-ai-agents-without-exposing-pii-phi",
  title: "Audit AI agents without sending out PII or PHI",
  seoTitle: "How to audit AI agents without exposing PII or PHI: what leaves your network with VERNOT",
  description: "Signing and verifying run inside your network. A redactable trail signs salted digests of tool arguments and outputs, so the record you keep or share holds no raw values. What a security reviewer should check, and the limits.",
  summary: "The first question in a security review is what leaves the building. With VERNOT the answer can be: nothing, or a salted digest.",
  date: d,
  tldr: `<p>VERNOT signs and verifies agent messages inside your own process. No account, no network call, and the signing key stays on your machine or in AWS KMS. Turn on a redactable trail and each tool call is signed over a salted SHA-256 digest of its arguments and output, not the values. The values stay in your storage. A copy of the trail with the values removed still verifies, so you can keep or share proof of what an agent did without the PII or PHI in it.</p>`,
  faq: [
    ["Does VERNOT send my data anywhere?", "Not unless you ask it to. Signing, verifying and trails run in your process. Only a stamp from VERNOT Cloud, which is optional, sends anything out."],
    ["What does a redactable trail sign?", "The tool name, the order of calls, errors, and a salted SHA-256 digest of the arguments and the output. The values and their salts stay beside each record in your storage."],
    ["Why salt the digest?", "An amount, a date of birth or a member ID is easy to guess. A random 128 bit salt per value means nobody holding only the digest can test guesses against it."],
    ["Is VERNOT SOC 2 certified?", "No. Cipher &amp; Row has no SOC 2 report yet, and VERNOT has not had an outside audit. The open protocol runs in your environment, so your own controls apply to it."],
    ["What still appears in the clear?", "Tool names, the order of calls, error flags, timestamps and key ids. Do not put PII or PHI in a tool name."],
  ],
  body: `
<h2>What runs where</h2>
<div class="scroll"><table><thead><tr><th scope="col">Step</th><th scope="col">Where it runs</th><th scope="col">What leaves your network</th></tr></thead><tbody>
<tr><td>Sign a message or trail record</td><td>Your process. Key on disk or in AWS KMS</td><td>Nothing</td></tr>
<tr><td>Verify a message or trail</td><td>Your process, against key records you trust</td><td>Nothing</td></tr>
<tr><td>Keep the trail</td><td>Your storage, as JSON lines</td><td>Nothing</td></tr>
<tr><td>Share proof with a partner</td><td>A file you choose to send</td><td>Only the records and values you keep in it</td></tr>
<tr><td>Stamp with VERNOT Cloud (optional)</td><td>Our service</td><td>By default a key id, a 64 byte digest and the signature. If the account owner turns on full stamps, the signed message too. The receipt log keeps hashes, key ids, check results and time, never the message text</td></tr>
</tbody></table></div>

<h2>Sign digests, keep the values</h2>
<p>A trail records each tool call, result, handoff and final answer as a signed message, chained by hash so a dropped or reordered record shows up. With <code>redactable: true</code>, the signed content holds a salted digest in place of the arguments and output.</p>
${pre(TRAIL_CODE)}
<p>What gets signed for that call:</p>
${pre(SIGNED_CONTENT)}
<p>The digest is SHA-256 over a random 128 bit salt and the value in canonical JSON (RFC 8785). The salt stays with the value in your storage. SD-JWT uses the same idea for credentials.</p>

<h2>If you stamp</h2>
<p>A stamp adds the time VERNOT Cloud first saw it and a place in a tamper evident receipt log. A blind stamp is the default; a full stamp, if the account owner turns it on, sends us the signed message. On a redactable trail that message holds digests, so we see the tool name and a digest, not the member ID.${F ? ` Blind stamping goes further: only the key id, a 64 byte ML-DSA digest and the signature leave your network. See <a href="/blog/blind-stamping-only-a-fingerprint-leaves.html">blind stamping</a>.` : ""}${SITE.cloudOpen ? " Everything here also runs with no service at all." : ` VERNOT Cloud opens soon; until then everything here runs with no service at all.`}</p>

<h2>What to hand your security reviewer</h2>
<ul>
<li>Data flow: the table above. Nothing leaves unless you stamp.</li>
<li>Keys: generated locally, or held in AWS KMS with <code>kmsIdentity</code>. The secret key never enters the SDK in KMS mode.</li>
<li>Algorithms: ML-DSA-44 (NIST FIPS 204) signatures, SHA-256 digests, RFC 8785 canonical JSON.</li>
<li>Code: Apache 2.0, open source, ${L && SITE.repo ? `<a href="${SITE.repo}">on GitHub</a>` : "public on GitHub"}, with test vectors.</li>
<li>A sample trail with values removed, and the result of <code>verifyTrail</code> on it.</li>
</ul>

<h2>Limits to state up front</h2>
<ul>
<li>No SOC 2 report and no outside audit yet. See <a href="/security.html">security</a>.</li>
<li>The reference code uses <code>@noble/post-quantum</code>, which is not a FIPS 140-3 validated module.</li>
<li>Tool names, call order, errors and timestamps are signed in the clear.</li>
<li>A digest protects a value only while its salt stays private. Share a salt and you disclose the value.</li>
${V2 ? `<li>Redactable trails are in both SDKs from 0.2.0: <code>redactTrail</code> in TypeScript, <code>Trail(redactable=True)</code> and <code>redact_trail</code> in Python. See <a href="/sdks.html">SDKs</a>.</li>` : `<li>Redactable trails are in the TypeScript SDK only for now; the Python SDK signs trails without digests. See <a href="/sdks.html">SDKs</a>.</li>`}
</ul>
<p>Next: <a href="/blog/prove-ai-agent-action-to-partner-offline.html">prove one agent action to a partner, offline</a>.</p>`,
},
{
  slug: "prove-ai-agent-action-to-partner-offline",
  title: "Prove an AI agent action to a partner, offline",
  seoTitle: "Proving an AI agent action to a counterparty offline: share a signed VERNOT trail",
  description: "Months after a dispute starts, Company A sends a signed trail file and a public key record. Company B checks every signature and the chain on its own machine, with no account and no network. A walkthrough with code, what fails, and the limits.",
  summary: "Two files and one function call. The partner checks the proof on its own machine and sees only what you chose to share.",
  date: d,
  tldr: `<p>An agent at Company A approved a refund. A year later Company B disputes it. Company A sends two files: the signed trail of that agent's calls, with the values it chooses to disclose, and its agent's public key record. Company B runs <code>verifyTrail</code> on its own machine. It learns which key signed each record, in what order, and that the disclosed values match what was signed. Values left out stay private, and the trail still verifies.</p>`,
  faq: [
    ["Does Company B need a VERNOT account?", "No. It installs the open SDK and runs verifyTrail on the two files. No account and no network."],
    ["Can Company A share some values and hide others?", "Yes, per field. Each record keeps its arguments or output as a separate value with its own salt. Remove a value and its salt and the record still verifies. Keep it and the checker confirms it matches what was signed."],
    ["What if a value was changed before sharing?", "verifyTrail reports that the value does not match its signed digest."],
    ["How does Company B know the key is really Company A's?", "Not from the file alone. Get the key record from a source you already trust: Company A's published /.well-known/vernot-keys.json, a registry, or your onboarding records."],
    ["Does this prove a person approved it?", "No. It proves which agent key signed each record and in what order. Who controlled that key is a separate question."],
  ],
  body: `
<h2>The setup</h2>
<p>Company A runs a refund agent with a redactable trail (see <a href="/blog/audit-ai-agents-without-exposing-pii-phi.html">how that works</a>). Each tool call and result is a signed record, chained by hash, stored as JSON lines in Company A's own storage.</p>

<h2>Step 1: Company A picks what to disclose</h2>
<p>For the dispute, Company A keeps the refund call's arguments (order and amount) and drops the values of the result. It exports its agent's public key record.</p>
${pre(SHARE_CODE)}

<h2>Step 2: Company B checks it, offline</h2>
${pre(VERIFY_CODE)}
<p>On the shared copy this prints <code>true [] []</code>. Every signature checks, the records are in order, and the disclosed arguments match their signed digest.</p>

<h2>What makes it fail</h2>
<div class="scroll"><table><thead><tr><th scope="col">Change</th><th scope="col">What verifyTrail reports</th></tr></thead><tbody>
<tr><td>Amount edited from 1800 to 180</td><td><code>values.arguments does not match its signed digest</code></td></tr>
<tr><td>First record removed</td><td><code>expected seq 0 (record missing or duplicated)</code></td></tr>
<tr><td>Wrong public key</td><td><code>key_unknown</code></td></tr>
<tr><td>Result record left off the end</td><td><code>ok</code> is true, but the call is listed in <code>unansweredCalls</code></td></tr>
<tr><td>Every value removed</td><td>Still verifies. Names, order and keys are proved; no values are disclosed</td></tr>
</tbody></table></div>

<h2>Limits</h2>
<ul>
${V2 ? `<li>A copy cut short at the end verifies only if the trail was not sealed. Call <code>seal()</code> when the run ends and check with <code>requireSealed: true</code>, which refuses a shortened copy.</li>` : `<li>A copy cut short at the end still verifies. Say how many records you sent, or stamp them so the receipt log shows the rest existed.</li>`}
<li>The signatures prove which key signed, and when the agent's clock said. A time the signer does not set needs a stamp from VERNOT Cloud${SITE.cloudOpen ? "" : `, which opens soon`}.</li>
<li>A key revoked since then no longer verifies the trail, unless its records carry stamp receipts from before the revocation and you pass the receipt settings to verifyTrail.</li>
<li>Disclosure is per field (arguments or output), not per item inside one.</li>
</ul>
<p>Try it: <code>npm install @vernotprotocol/sdk</code>, then the <a href="/quickstart.html">quickstart</a>. For the wider picture, read <a href="/blog/non-repudiation-for-ai-agents.html">what a signature proves, and what it does not</a>.</p>`,
},
];
