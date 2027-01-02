// llms.txt: what AI tools and coding agents read about VERNOT. Facts first, then links. English only.
// Say only what is live. The steps for VERNOT Cloud are in llms-cloud.txt.
import { CHAT_SETUP_LINE } from "./chat-setup.mjs";
import { SITE, PRICE, OPEN_AS } from "./site.mjs";
import { OPTIMIZED_LINE } from "./levels.mjs";
import { AGENT_RULE } from "./openapi.mjs";
import { release070 } from "./release-070.mjs";
import { ASK_TOOLS, ASK_VERSION, RELEASE_ASK } from "./ask-first.mjs";
import { AGREEMENTS, AGREEMENTS_LLMS } from "./agreements.mjs";

const U = SITE.url, C = SITE.cloud;
const n = x => x.toLocaleString("en-US"), money = x => `$${x.toFixed(2)}`;
const lines = (...l) => l.filter(Boolean).map(x => `- ${x}`).join("\n");

// Pages listed with their description; every other page and post is listed by title.
const MAIN = ["quickstart.html", "agent-setup.html", "how-it-works.html", "capabilities.html", "sdks.html", "integrations.html", "delegation.html", "agreements.html", "bring-your-own-stack.html", "gateway.html", "receipts.html", "verify.html", "spec.html", "security.html", "faq.html"];

export function llmsTxt({ pages, posts, mdPath, api }) {
  const live = SITE.apiLive;
  const link = p => `[${p.title}](${U}/${mdPath(p.path)})`;
  const main = pages.filter(p => MAIN.includes(p.path)).sort((a, b) => MAIN.indexOf(a.path) - MAIN.indexOf(b.path));
  const rest = pages.filter(p => !MAIN.includes(p.path));
  return `# VERNOT

> VERNOT is an open protocol and free SDK that signs the messages an AI agent sends, so anyone can check later which key signed them, who allowed them and that nothing changed. It is quantum safe by default. VERNOT Cloud is the optional paid service built on it: limits on what agents can do, approvals, a Stop, and receipts kept 7 years (${C}/llms.txt). Cipher & Row makes both.

## What do you want to do?
${lines(
    `Sign and verify agent messages in code (free, local, no account, no API key): the quickstart below, then ${U}/quickstart.md`,
    `Set VERNOT up in a project for a person: follow ${U}/agent-setup.md`,
    `Limit, approve or stop what agents do, get receipts, register agent keys, or sign a person up for VERNOT Cloud: ${U}/llms-cloud.txt`,
    `Sign MCP tool calls, A2A messages or x402 paid requests: ${U}/how-to-use.md and ${U}/sdks.md`,
    `Sign in a system with no MCP or A2A, or from Java, Go or .NET: ${U}/bring-your-own-stack.md`,
    `Check a message or receipt someone sent you: ${U}/verify.md, ${U}/receipts.md, or offline with the SDK`,
    `Answer a partner's service that said signature_required: ${U}/partner.md`,
    `Test your own implementation: ${U}/test-vectors.md`,
    `Look up an error code: ${U}/errors.md (machine list ${U}/errors.json)`)}

## Quickstart
Signing and verifying are local: no account, no API key.
\`\`\`
npm install @vernotprotocol/sdk   # TypeScript and JavaScript, Node 20.19+
pip install vernot                # Python 3.10+
claude mcp add --scope user vernot -- npx -y @vernotprotocol/mcp
\`\`\`
\`\`\`ts
import { createIdentity, newMessage, publicRecord, vernot } from "@vernotprotocol/sdk";
const me = await createIdentity(), them = await createIdentity(); // in real use the other agent makes its own key
const peers = [publicRecord(me, "my-agent", "my-company"), publicRecord(them, "their-agent", "their-company")];
const sender = vernot({ identity: me, peers }), receiver = vernot({ identity: them, peers });
const envelope = await sender.sign(newMessage("task_request", "Order 40 units of SKU 1182 at $12.50"), them.keyId);
const result = await receiver.verify(envelope, { from: me.keyId }); // result.actionable === true; again and rejectReason is "replay"
\`\`\`
Python: \`from vernot import Vernot, create_identity, new_message, public_record\`, then \`Vernot(me, peers).sign(new_message(type, text), them.key_id)\` and \`Vernot(them, peers).verify(envelope, from_=me.key_id)\`. Act only when \`actionable\` is true; it needs the expected sender.

## Key facts
${lines(
    `Signatures: ML-DSA-44 (NIST FIPS 204) by default. Optional per key: ML-DSA-65, ML-DSA-87, a hybrid with Ed25519, and SLH-DSA-SHAKE-128f (FIPS 205) in the SDKs.`,
    `Every message has a signed recipient, a link to the message it answers, and replay protection: messages older than 5 minutes (default) or seen before are refused.`,
    `Encryption, optional: X-Wing (X25519 with ML-KEM-768, FIPS 203) and AES-256-GCM, against "harvest now, decrypt later".`,
    `Delegation: a person or company signs what an agent key may do (amount, recipients, tools, time, at most 7 days). Up to 8 links, each only narrower. The other company checks the chain itself, with no shared login. By default it asks VERNOT Cloud only whether a grant was cancelled (no account; grantStatus "off" turns it off). A grant can be used once, capped by a budget, or revoked on its own. ${U}/delegation.md`,
    AGREEMENTS && AGREEMENTS_LLMS,
    `Approvals: a person's signed yes or no on one action, linked into the agent's trail. Several people can be required.`,
    `Spending limit, free and with no account: cap what an agent can spend per call, per day and per month, in the package. ${U}/sdks.md`,
    ASK_TOOLS && `Ask first without code: n8n and Vapi agents, and Claude Code itself, wait for a person's yes in VERNOT Cloud: ${C}/ask-me-first-tools.md`,
    `Audit trail: messages, tool calls and results, chained by hash and signed, so a changed, missing or moved step shows. Each message can name the model that made it. \`vernot pack\` puts the evidence for a dispute in one zip anyone can check.`,
    `Counterparties need no account, no plan and none of our software to check a receipt: ${U}/receipts.html or the free SDK, offline.`,
    `Works with MCP, A2A and x402 (draft), and more than 50 agent frameworks, coding agents, voice services and workflow tools. The list says how each was tested: ${U}/integrations.md`,
    `Agent payments: draft bindings record x402, AP2, UCP and ACP purchases as one evidence trail. Tested against the x402, AP2 and UCP software and the official ACP schemas. ${SITE.cloud}/industries/payments.md`,
    `Signing kits, each its own package: \`@vernotprotocol/voice\`, \`@vernotprotocol/twilio\`, \`@vernotprotocol/browser\`, \`@vernotprotocol/chat\`, \`@vernotprotocol/email\`, and in Python \`vernot-evidence\` (robots and vehicles, with adapters for LeRobot, Isaac Lab, Viam, Formant and DJI Cloud API) and \`vernot-mavlink\` (drones), tested in simulation or with stand-ins, never on a physical robot or drone. ${U}/kits.md`,
    `Speed: signing and verifying run locally, in a few milliseconds. ${OPTIMIZED_LINE} ${U}/high-volume.md`,
    `License: spec, SDKs, test kit and open gateway are Apache 2.0, with a royalty free patent pledge. Verifying is always free.${SITE.repo ? ` Source: ${SITE.repo}` : ""}`,
    `Spec: version 0.1, also an individual IETF Internet-Draft (${SITE.ietf}). It is not an IETF standard or RFC. The SDK is at ${SITE.sdkPublished}${SITE.v020 ? `: ${U}/whats-new.md` : "."}`,
    RELEASE_ASK.length && `New in 0.8.0: a receiver asks VERNOT Cloud by default whether a delegation was cancelled (Node, Python, gateway; \`grantStatus\`). The gateway follows no redirect to another address and limits what it reads back. \`connect()\` keeps unsent receipts for the next run, takes \`askedBy\`, and \`redactable\` lets you take personal details out of a record later.`,
    RELEASE_ASK.length && `New in 0.7.12: a security fix for the Node package. One very long number in a JSON message could keep a gateway, or code that reads signed JSON or agent cards, busy for seconds or minutes. Update to 0.7.12. Node and Python now give the same answer on broken input.`,
    RELEASE_ASK.length && `New in 0.7.11: \`vernot stamp --agent <name>\` signs as an agent you set up on this computer${AGREEMENTS ? "; VERNOT Agreements in the Activepieces piece, settings for them in the Claude Desktop file, and a witness in Python (`vernot.agreement_witness`)" : ""}.`,
    RELEASE_ASK.length && `New in 0.7.10: receipts that wait survive a restart (TypeScript \`fileStampStore\`, Python \`JsonFileStampStore\`), \`onConnection\` / \`on_connection\` say when the connection drops and comes back, and an outage costs one timeout instead of one for each receipt.`,
    RELEASE_ASK.length && `New in 0.7.9: stamp a file from a chat ("stamp this file", \`@vernotprotocol/mcp\`; the file is never uploaded), Live or Test when you connect, faster signing, and \`create-vernot-app --offline\` that sends nothing: ${U}/whats-new.md`,
    RELEASE_ASK.length && `New in 0.7.8: signed trails for Codex, GitHub Copilot CLI, OpenCode and OpenClaw (\`vernot hooks install codex\`, Python): ${U}/coding-agent-trails.md`,
    RELEASE_ASK.length && `New in ${ASK_VERSION}: ${RELEASE_ASK.map(([h, p]) => `${h}: ${p}`).join(" ")} ${U}/whats-new.md`,
    release070().length && `New in 0.7.0: ${release070().map(([h]) => h.toLowerCase()).join(", ")}. ${U}/blog/whats-new-in-vernot-sdk-0-7-0.md`,
    `VERNOT stands for Verified Notation. Say it ver·NOH; the T is silent.`)}

## What it does not do
${lines(
    `A signature proves which key signed the exact bytes, not that the content is true. VERNOT does not detect prompt injection.`,
    `No outside security audit yet, only internal blind reviews. The cryptography library, @noble/post-quantum, has had no independent audit. It passes NIST ACVP, Wycheproof and X-Wing test vectors, which is not a NIST validation or FIPS 140-3.`,
    `It does not meet CNSA 2.0 by default. ML-KEM-1024, SHA-384 and a budget shared across receivers are not built. The hosted registry and receipts do not take SLH-DSA keys.`)}

## VERNOT Cloud, optional
${lines(
    `Status: ${SITE.cloudOpen ? `${OPEN_AS} for self sign up, free plan, no card` : "on a waitlist, opens soon"}. ${n(PRICE.free)} receipts a month free, then ${money(PRICE.base)} per 1,000, less at volume: ${C}/pricing.md`,
    SITE.agentControls && `Agent controls: limits, approvals, a Stop and a 10 to 60 second undo hold, in a gateway the customer runs. Only calls sent through it are checked. With no gateway, a Stop pressed in the dashboard still reaches an agent that uses the SDK with receipts on, in about a minute, before its next tool runs. In shadow mode it only records what it would have refused; an agent only watched in shadow mode is free${SITE.launch ? ` (${U}/blog/shadow-mode-test-ai-agent-guardrails-without-blocking.md)` : ""}.`,
    SITE.agentControls && `Two gateways, pick the right one. To hold, limit, approve or stop your own agents' calls: the VERNOT Cloud gateway, one file from the dashboard, set up with "node gateway.mjs setup" and linked to the dashboard with "node gateway.mjs link" (${C}/agent-controls/quick-start.md). To sign and check messages between two parties: the open gateway in the public repository, which has no rules, approvals or Stop (${U}/gateway.md).`,
    `Receipts: Cipher & Row countersigns a message with the time and a place in an append only log (RFC 9162), kept at least 7 years and checkable offline. Blind by default: we get a key id, a digest and the signature, never the message.`,
    SITE.anchoring && `Every hour, outside services timestamp that log (DigiCert, FreeTSA, OpenTimestamps and Sigstore Rekor), and seven outside witnesses cosign it (Markovian Protocol, Mullvad's test witness, TrustFabric, Geomys, IPng Networks, GDB Security and idgipa). The witness network is still in staging, so count the witnesses as extra evidence. They confirm the log's history, not the time.`,
    `SOC 2 isn't in place yet. It is on our roadmap. ${C}/trust.md`,
    `How VERNOT compares with other agent trust tools: ${C}/how-vernot-compares.md`)}

## For agents
${live ? lines(
    `[OpenAPI description](${U}/openapi.json): open endpoints at ${api}, no API key, 60 requests a minute per IP. Also listed at ${U}/.well-known/api-catalog (RFC 9727).`,
    `Look up a key: GET ${api}/api/vernot/public-keys/{key_id}?signed=1 returns the registry signed record.`,
    `Trust file for checking receipts offline: GET ${api}/api/vernot/trust-keys. Free public checkpoint monitor: POST ${api}/api/vernot/monitor/checkpoint, GET ${api}/api/vernot/monitor/evidence.`,
    `Check a signed message as a third party: POST ${api}/api/vernot/verify with {"wire":"<base64url>"}. It does not check freshness or replay, so it never authorizes an action; the receiving agent still verifies locally.`,
    `Check or publish a revoked grant: ${api}/api/vernot/grant-revocations. Open, no API key, never charged.`)
    : `- VERNOT Cloud API (${api}): available when VERNOT Cloud opens (soon; early access list now). It is not live yet, so do not call it. Signing and verifying never need it: use the SDK or the MCP server locally.`}
${lines(
    `Setting VERNOT up for a person: follow ${U}/agent-setup.md. Never ask for a key, never print or commit a secret key, and never sign up, accept terms or pay.`,
    process.env.API_KEYS_PAGE !== "0" && `API keys in the dashboard, on every plan: when each was last used, an end date (7 days to a year, or never), up to 20 allowed addresses or ranges, and rotation where the old key keeps working for 1 hour to 7 days. An API key only asks for stamps and signs nothing, so rotating it changes no signature or receipt: ${C}/api-keys.md`,
    `MCP server: vernot_sign, vernot_verify, vernot_encrypt and vernot_check work offline and keys stay local. vernot_cloud_connect gives a link a person approves, then vernot_list_agents, vernot_held_calls, vernot_why_blocked, vernot_limits, vernot_stop_agent and vernot_lower_limit appear. Nothing goes to VERNOT Cloud before that. These tools can't start an agent again, raise a limit or approve a held call: a person does that.${CHAT_SETUP_LINE}${SITE.launch ? "" : " Not published yet."}`,
    `VERNOT Cloud, every step (sign a person up, API key, register keys, stamp, check receipts, plan changes): ${U}/llms-cloud.txt. ${AGENT_RULE}`)}

## For implementers
${lines(
    `Two encodings, J (readable JSON) and N (compact binary), at three levels: signed (the default), signed and stamped, signed and encrypted. Code and models read J.`,
    `JSON envelope: {"vernot":1,"format":"NQ"|"NQ2"|"NQ3"|"NQ4"|"NQ5"|"NQ6"|"BQE"|"SJ1","key_id":"<hex>","wire":"<base64url>"}. The envelope is unsigned, wire is signed. The SDK sends NQ2 by default, NQ4 for a hybrid key, NQ5 and NQ6 for ML-DSA-65 and 87, and SJ1 (readable signed JSON) with format "json".`,
    `Carried in MCP params._meta["vernot/envelope"] or A2A 1.0 message metadata["vernot/envelope"]. In A2A the messageId, role, contextId, taskId and the message replied to are signed too.`,
    `Keys: confirm them from a trusted registry, a pinned key or the owner domain file, never from the message. ${U}/keys.md`,
    `Delegation is spec 12.8, revoking a grant 12.8.1, use limits 12.8.2, approvals 12.10, signed acceptance 12.12.`,
    `Signed webhooks: ML-DSA-44 in the Standard Webhooks headers, no shared secret. ${U}/signed-webhooks.md`,
    `Conformance suite for any language: \`${SITE.conformanceCli ? "npx @vernotprotocol/conformance test <program or URL>" : "node conformance/run.mjs -- <your adapter>"}\`. ${U}/test-vectors.md`)}

## Main pages
${main.map(p => `- ${link(p)}: ${p.description}`).join("\n")}

## More pages
${rest.map(p => `- ${link(p)}`).join("\n")}

## Blog
${posts.map(p => `- ${link(p)}`).join("\n")}

## Optional
- [Full text of this site for language models](${U}/llms-full.txt)
- [VERNOT Cloud for agents: sign up, keys, stamps, receipts](${U}/llms-cloud.txt)
- [VERNOT Cloud, the hosted service by Cipher & Row](${C}/llms.txt)
${SITE.status ? `- [System status](${SITE.status}/)\n` : ""}`;
}
