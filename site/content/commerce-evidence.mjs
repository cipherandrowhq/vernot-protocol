// The public specs of dev.vernot.commerce.evidence for UCP and ACP. Shops name these two addresses and the two schema
// files in their profiles, so the paths, the names and the schema $id values are fixed: change them only with
// src/vernot/commerce/{ucp,acp}.ts.
import { readFileSync } from "node:fs";

const c = s => `<code>${s}</code>`;
const pre = o => `<pre><code>${JSON.stringify(o, null, 2).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

const EXT = "dev.vernot.commerce.evidence";
/** Served path -> the schema file it is copied from. */
export const COMMERCE_SCHEMAS = {
  "ucp/schemas/commerce_evidence.json": new URL("../../docs/spec/commerce/schemas/ucp-commerce-evidence.json", import.meta.url),
  "acp/schemas/commerce_evidence.json": new URL("../../docs/spec/commerce/schemas/acp-commerce-evidence.json", import.meta.url),
};
export const readSchema = path => readFileSync(COMMERCE_SCHEMAS[path], "utf8");
// UCP asks for Cache-Control: public with a max-age of at least 60 seconds, on the page and the schema.
export const commerceHeaders = () => Object.keys(COMMERCE_SCHEMAS).map(p => `/${p}\n  ! Cache-Control\n  Cache-Control: public, max-age=3600\n  Content-Type: application/schema+json\n  Access-Control-Allow-Origin: *\n`).join("")
  + ["/ucp/commerce-evidence", "/acp/commerce-evidence"].map(p => `${p}\n  ! Cache-Control\n  Cache-Control: public, max-age=3600\n`).join("");
const UCP_SCHEMA = JSON.parse(readSchema("ucp/schemas/commerce_evidence.json"));

const record = (protocol, version, artifact, links, outcome) => `<h2 id="record">The evidence record</h2>
<p>The record is a small JSON object, serialized with JCS (RFC 8785) and signed as the ${c("content")} of a VERNOT message of type ${c("document_verification")}, with ${c("metadata.vernot_ext")} set to ${c("commerce-evidence/1")}.</p>
${pre({ v: 1, protocol, protocol_version: version, artifact, digest: "<base64url SHA-256>", signatures: [{ role: protocol === "ucp" ? "merchant" : "agent", alg: "ES256", jkt: "<RFC 7638 thumbprint>", kid: null, result: "pass", quantum_safe: false }], links, outcome })}
<p>It holds hashes and check results only: no items, prices, names, addresses or card data. An identifier is hashed with a namespace, ${c('idRef(ns, id)')} = base64url SHA-256 of ${c('ns ":" id')}, so two records about one checkout join without showing its id.</p>`;

const status = tested => `<h2 id="status">Status</h2>
<p>Draft, published by Cipher &amp; Row. ${tested} No live shop uses it yet, and it has not been proposed to, adopted by or endorsed by the project it extends. Questions and fixes: see <a href="/community.html">Community</a>.</p>`;

export const ucpEvidence = {
  path: "ucp/commerce-evidence.html", side: true,
  title: "UCP capability: dev.vernot.commerce.evidence",
  seoTitle: "UCP commerce evidence: a quantum safe signature on every checkout",
  description: "The spec of dev.vernot.commerce.evidence for UCP: a VERNOT signature on every checkout response, how a platform checks it, and an optional evidence record.",
  schema: ["org", "techarticle"], crumbs: [["Extensions", "/extensions.html"], ["UCP evidence"]],
  body: `
<h1>Commerce evidence for UCP</h1>
<p class="lede">A UCP capability that puts a quantum safe signature on every checkout. The shop signs what it offered, the platform checks it, and either side can keep a record that still checks years later.</p>
${table(["", ""], [["Capability", c(EXT)], ["Version", c(UCP_SCHEMA.version)], ["Extends", c("dev.ucp.shopping.checkout")], ["UCP release", `${c(UCP_SCHEMA.requires.protocol.min)} or later`], ["Schema", `<a href="/ucp/schemas/commerce_evidence.json">commerce_evidence.json</a>`]]).replace(/<thead>.*?<\/thead>/, "")}
<p>Nothing changes for a shop or platform that does not negotiate it.</p>

<h2 id="discovery">Add it to your profile</h2>
${pre({ [EXT]: [{ version: UCP_SCHEMA.version, spec: "https://vernot.dev/ucp/commerce-evidence", schema: UCP_SCHEMA.$id, extends: "dev.ucp.shopping.checkout", config: { cosign_algs: ["ML-DSA-44", "MLDSA44-Ed25519"], log: "log.example/receipts/v1" } }] })}
<p>List the capability in ${c("ucp.capabilities")} of each checkout response too, before signing. VERNOT keys are not JWKs, so they do not go in the profile's ${c("keys")}. See <a href="/keys.html">how keys are found</a>.</p>

<h2 id="response">The checkout response</h2>
<pre><code>{
  "id": "chk_abc123",
  "status": "ready_for_complete",
  "totals": [ ... ],
  "vernot": {
    "version": 1,
    "cosignature": {
      "vernot": 1, "format": "SJ1", "alg": "ML-DSA-44",
      "key_id": "...", "to": "000...0", "message": { ... }, "sig": "..."
    },
    "receipt": "log.example/receipts/v1#1042"
  },
  "ap2": { "merchant_authorization": "eyJhbGciOiJFUzI1NiIs..sig" }
}</code></pre>
<p>${c("cosignature")} is an SJ1 envelope (<a href="/spec.html">VERNOT specification</a> 6.6). Its message has type ${c("document_verification")}, ${c("metadata.vernot_ext")} set to the capability name, and this ${c("content")}, serialized with JCS:</p>
<pre><code>{ "ctx": "vernot-ucp-checkout/1", "checkout_sha256": H }</code></pre>
<p>H is the base64url SHA-256 of the JCS of the checkout without ${c("ap2")} and without ${c("vernot")}. ${c("receipt")} is optional and says where the evidence record is logged.</p>

<h2 id="shop">What the shop does</h2>
<ol>
<li>Build the checkout without ${c("ap2")} and ${c("vernot")}, and cosign it.</li>
<li>Add ${c("vernot")}.</li>
<li>If AP2 Mandates are active, compute ${c("ap2.merchant_authorization")} as AP2 says. It then covers ${c("vernot")} as well.</li>
<li>Sign once per checkout state and keep the signed copy. The signatures are randomized, and UCP expects the same body when a request is retried with the same ${c("Idempotency-Key")}.</li>
</ol>

<h2 id="platform">What the platform checks</h2>
<ol>
<li>Verify ${c("ap2.merchant_authorization")}, if present, as AP2 says.</li>
<li>Verify the cosignature with the shop's VERNOT key, and compute H yourself to see that it matches.</li>
<li>If the capability was negotiated, refuse a checkout whose cosignature fails or is missing. Without this rule, someone could strip the cosignature and leave only the older signature.</li>
</ol>

${record("ucp", UCP_SCHEMA.requires.protocol.min, "checkout", { checkout_hash: "<base64url SHA-256>", checkout_ref: "<base64url SHA-256>" }, "ready_for_complete")}
<p>${c("digest")} is the SHA-256 of the JCS of the full checkout, and ${c("outcome")} is its status. ${c("checkout_ref")} is ${c('idRef("ucp:&lt;shop origin&gt;:checkout", id)')}. When AP2 is active, ${c("checkout_hash")} is the hash the AP2 mandates carry, so the checkout and its mandates join.</p>

${status("Tested against the official UCP sample shop and conformance suite on release 2026-04-08. On 24 December 2026 the samples for 2026-08-25 were not out yet.")}
<p class="next"><a href="/acp/commerce-evidence.html">Next: commerce evidence for ACP →</a></p>`,
};

export const acpEvidence = {
  path: "acp/commerce-evidence.html", side: true,
  title: "ACP extension: dev.vernot.commerce.evidence",
  seoTitle: "ACP commerce evidence: signed records for agentic checkout",
  description: "The spec of dev.vernot.commerce.evidence for ACP: signed evidence records for checkout requests and delegated payment tokens, and where the checkout session points to them.",
  schema: ["org", "techarticle"], crumbs: [["Extensions", "/extensions.html"], ["ACP evidence"]],
  body: `
<h1>Commerce evidence for ACP</h1>
<p class="lede">An ACP extension that keeps proof of an agent's purchase: which request was signed, by which key, and which checkout the payment token was for. The merchant records what it verified and points to the record in the checkout session.</p>
${table(["", ""], [["Extension", c(EXT)], ["Extends", c("$.CheckoutSession.vernot")], ["Schema", `<a href="/acp/schemas/commerce_evidence.json">commerce_evidence.json</a>`]]).replace(/<thead>.*?<\/thead>/, "")}
<p>It is optional. An agent that does not declare it sees no change, and ACP's own checks still decide whether a request is accepted.</p>

<h2 id="declare">Declare it</h2>
${pre({ name: EXT, extends: ["$.CheckoutSession.vernot"], schema: "https://vernot.dev/acp/schemas/commerce_evidence.json", spec: "https://vernot.dev/acp/commerce-evidence" })}
<p>ACP's ${c("CheckoutSession")} schema is closed, so a session with ${c("vernot")} validates only against a schema composed with this one.</p>

<h2 id="session">The checkout session</h2>
${pre({ vernot: { version: 1, records: [{ artifact: "checkout_complete", log: "log.example/receipts/v1", index: 2207 }] } })}
<p>Each entry names a record and its place in a receipt log. Anyone can run a log.</p>

<h2 id="signature">What the signature covers</h2>
<p>ACP signs "canonical JSON" without naming a scheme. This extension reads the ${c("Signature")} header as covering the UTF-8 bytes of the JCS (RFC 8785) form of the request body. ${c("Timestamp")} must be within 300 seconds of the verifier's clock.</p>

<h2 id="requests">What gets recorded</h2>
<p>After it verifies one of these, the merchant or payment provider may write a record:</p>
${table(["Request", "Artifact", "Links"], [
  [c("POST /checkout_sessions"), c("checkout_create"), c("session_ref")],
  [c("POST /checkout_sessions/{id}"), c("checkout_update"), c("session_ref")],
  [c("POST /checkout_sessions/{id}/complete"), c("checkout_complete"), `${c("session_ref")} ${c("payment_ref")}`],
  [c("POST /agentic_commerce/delegate_payment"), c("delegate_payment"), c("session_ref")],
  ["Its response", c("delegate_payment_response"), `${c("session_ref")} ${c("payment_ref")}`],
])}
<p>${c("session_ref")} is ${c('idRef("acp:&lt;merchant&gt;:checkout_session", id)')} and ${c("payment_ref")} is ${c('idRef("acp:&lt;merchant&gt;:payment_token", token)')}. The shared values join the token to the checkout it paid for.</p>
<ul>
<li>For ${c("delegate_payment")}, the session id is ${c("allowance.checkout_session_id")}.</li>
<li>The payment token is the ${c("id")} in the ${c("delegate_payment")} response, and ${c("payment_data.instrument.credential.token")} in ${c("checkout_complete")}.</li>
</ul>

${record("acp", "2026-04-17", "checkout_complete", { session_ref: "<base64url SHA-256>", payment_ref: "<base64url SHA-256>" }, null)}
<p>${c("digest")} is the SHA-256 of the JCS of the request or response body.</p>

${status("Tested against the official ACP schemas and examples (2026-04-17). ACP has no public test service, so there has been no live run.")}
<p class="next"><a href="/ucp/commerce-evidence.html">Commerce evidence for UCP →</a></p>`,
};
