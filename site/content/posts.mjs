import { API_KEYS_POSTS } from "./posts-api-keys.mjs";
import { UNLIMITED_AGENTS_POSTS } from "./posts-unlimited-agents.mjs";
import { SITE } from "./site.mjs";
import { LAUNCH_POSTS } from "./posts-launch.mjs";
import { USECASE_POSTS } from "./posts-usecases.mjs";
import { COMMERCE_POSTS } from "./posts-commerce.mjs";
import { BUILD_POSTS } from "./posts-build.mjs";
import { FEATURE_POSTS } from "./posts-features.mjs";
import { SEO_POSTS, SEO_FEATURE_POSTS } from "./posts-seo.mjs";
import { MORE_INDUSTRY_POSTS } from "./posts-industry-more.mjs";
import { LAUNCH_DAY_POSTS } from "./posts-launch-day.mjs";
import { VS_POSTS } from "./posts-vs-a2a-mcp.mjs";
import { CRYPTO_AGILITY_POSTS } from "./posts-crypto-agility.mjs";
import { TWILIO_POSTS } from "./posts-twilio.mjs";
import { AGENTJAM_POSTS } from "./posts-agentjam.mjs";
import { RECORDS_POSTS } from "./records.mjs";
import { EMAIL_POSTS } from "./email.mjs";
import { POSTS_020 } from "./posts-020.mjs";
import { GAP_POSTS } from "./posts-gaps.mjs";
import { STAMP_POSTS } from "./posts-stamps.mjs";
import { POSTS_030 } from "./posts-030.mjs";
import { POSTS_040 } from "./posts-040.mjs";
import { INTEGRATION_POSTS } from "./posts-integrations.mjs";
import { EVIDENCE_POSTS } from "./posts-evidence.mjs";
import { FLIGHTLOG_POSTS } from "./posts-flightlog.mjs";
import { GROK_POSTS } from "./posts-grok.mjs";
import { RECOVERY_POSTS } from "./posts-recovery.mjs";
import { VERCEL_POSTS } from "./posts-vercel.mjs";
import { BROWSER_POSTS } from "./posts-browser.mjs";
import { HEALTH_POSTS } from "./posts-health.mjs";
import { BENCHMARK_POSTS } from "./posts-benchmarks.mjs";
import { CLAUDE_DIRECTORY_POSTS } from "./posts-claude-directory.mjs";
import { POSTS_060 } from "./posts-060.mjs";
import { POSTS_070 } from "./posts-070.mjs";
import { CHECK_KIT_POSTS } from "./check-kit.mjs";
import { REGISTRY_BADGE_POSTS } from "./posts-registry-badge.mjs";
import { POSTS_1217 } from "./posts-1217.mjs";
import { FRAMEWORK_POSTS } from "./posts-fw/index.mjs";
import { PIPECAT_POSTS } from "./pipecat.mjs";
import { CHAT_SETUP_POSTS } from "./chat-setup.mjs";
import { CODING_TOOLS_POSTS } from "./coding-tools.mjs";
import { REALTIME_POSTS } from "./openai-realtime.mjs";
import { FIELD_POSTS } from "./posts-field.mjs";
import { ROBOT_PLATFORM_POSTS } from "./posts-robot-platforms.mjs";
import { DROPPED_POSTS } from "./posts-dropped-connections.mjs";
import { MANAGED_AGENTS_POSTS } from "./managed-agents.mjs";
import { FLEET_POSTS } from "./posts-fleets.mjs";
import { CONNECT_AGENT_POSTS } from "./posts-connect-agent.mjs";
import { VERIFY_POSTS } from "./posts-verify.mjs";
import { AEO_POSTS } from "./posts-aeo.mjs";
import { QUESTION_POSTS } from "./posts-questions.mjs";
import { HIRING_POSTS } from "./posts-hiring.mjs";
import { VS_CLOUD_POSTS } from "./vs-cloud.mjs";
import { STARTUP_POSTS } from "./posts-startups.mjs";
import { ANALYTICS_POSTS } from "./posts-analytics.mjs";
import { COMPLIANCE_POSTS } from "./posts-compliance.mjs";
import { existsSync } from "node:fs";
import { isDue } from "../lib/due.mjs";

// Unreleased posts (Phase 2 features, RFC 9421 API signing). They stay out of the open export
// (manifest siteCopy.excludePatterns), so load them only when the file is here.
const later = async (file, name) => existsSync(new URL(file, import.meta.url)) ? (await import(file))[name] : [];
const PHASE2_POSTS = await later("./posts-features-phase2.mjs", "PHASE2_POSTS");
const API_SIGNING_POSTS = await later("./posts-api-signing.mjs", "API_SIGNING_POSTS");
const AGENT_CONTROLS_POSTS = await later("./posts-agent-controls.mjs", "AGENT_CONTROLS_POSTS");
const SCHEDULED_POSTS = (await later("./posts-scheduled.mjs", "SCHEDULED_POSTS")).filter(p => isDue(p.date));

// Posts, newest first. __CODE:name:a-b__ inlines lines a..b of content/code/<name>.mjs,
// so the tutorial shows the exact file we ran.
const NSA_PR = "https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/";
const JOINT = "https://www.anthropic.com/news/joint-statement-post-quantum-cryptography";
const SECMAG = "https://www.securitymagazine.com/articles/102759-nsa-urges-immediate-transition-to-post-quantum-cryptography";

const BASE = [
{
  slug: "nsa-post-quantum-advisory-ai-agents",
  title: "The NSA says move to post-quantum now. What it means for AI agent messages.",
  seoTitle: "NSA post-quantum advisory (Dec 2026): what it means for AI agents",
  description: "On 2 Dec 2026 the NSA urged an immediate move to post-quantum cryptography and nine tech companies backed it. What it means for AI agent builders.",
  summary: "What the 2 December advisory and the joint industry statement mean for anyone building AI agents, and the gap they leave open.",
  date: SITE.postDate,
  tldr: `<p>On 2 December 2026 the NSA told owners and vendors of US national security systems to move to post-quantum cryptography now, and nine companies that run much of the internet's infrastructure publicly backed the move. The guidance covers connections, certificates and code. It does not mention the messages AI agents send, which now quote prices, place orders and change records. This post maps the NSA's six actions onto agents, and explains what we built for the gap.</p>`,
  faq: [
    ["What did the NSA advisory of 2 December 2026 say?", "The NSA's advisory \"Immediate Actions to Push Toward Post-Quantum\" (PP-26-4956) urges owners, operators and vendors of national security systems to speed up their move to post-quantum cryptography. It lists six actions, from inventorying cryptography to upgrading TLS, certificates, code signing and products, and points to the CNSA 2.0 algorithms, including ML-KEM-1024 and ML-DSA-87."],
    ["Which companies signed the joint post-quantum statement?", "Amazon, Anthropic, Apple, Cloudflare, Google, Meta, Microsoft, OpenAI and Oracle published a joint statement on 2 December 2026. It backs the US government's guidance to move to NIST's post-quantum standards and to speed up the migration."],
    ["Do AI agents need post-quantum cryptography?", "Yes, if anything an agent sends has to stay private or provable for more than a few years. Agent messages signed with classic keys such as Ed25519 or ECDSA could be forged once a large quantum computer exists, and encrypted transcripts recorded today could be read."],
  ],
  body: `
<h2>What happened on 2 December</h2>
<p>The NSA published a cybersecurity advisory titled "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956; the PDF is dated 1 December) and <a href="${NSA_PR}">announced it on 2 December</a>. It tells national security system owners, operators and vendors to "immediately accelerate the transition to post-quantum cryptography". <a href="${SECMAG}">Security Magazine reports</a> that the guidance follows discoveries, shared with the US government by AI companies, that affect the security of some cryptographic systems in use today. The government has not said publicly what those discoveries are.</p>
<p>The advisory lists six actions. In short:</p>
<ol>
<li>Inventory where you use cryptography.</li>
<li>Move TLS to TLS 1.3 with approved settings, using post-quantum ones where available.</li>
<li>Stand up post-quantum certificate authorities and roots of trust.</li>
<li>Reissue certificates and sign software and firmware again.</li>
<li>Update software and firmware to turn on post-quantum support, and ask vendors when theirs will have it.</li>
<li>Segment what can't be upgraded yet, and watch live traffic for weak, legacy cryptography.</li>
</ol>
<p>The algorithms it points to are the CNSA 2.0 suite, built on NIST's post-quantum standards: ML-KEM-1024 for key exchange and ML-DSA-87 for signatures. The <a href="https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF">full advisory (PDF)</a> has the details.</p>
<p>The same day, Amazon, Anthropic, Apple, Cloudflare, Google, Meta, Microsoft, OpenAI and Oracle published a <a href="${JOINT}">two sentence joint statement</a>. The first sentence backs the US government's guidance to move to the algorithms in NIST's post-quantum standards and "accelerate the migration as soon as possible". The second reads: "We are working to support organizations and governments in implementing this change across the internet."</p>
<p>The statement sets no shared deadline and no technical plan. What it does is put the companies that run much of the internet's infrastructure on record behind the move.</p>

<h2>What the guidance covers, and what it leaves out</h2>
<p>All six actions are about infrastructure: connections, certificates, code and products. That is the right place to start, and if you run servers you should do them.</p>
<p>But look at what an AI agent produces. A support agent issues a refund. A procurement agent accepts a quote. A coding agent approves a change. These messages commit someone to something, and they are increasingly sent from one agent to another with no person reading them.</p>
<p>In our experience, most agent frameworks do not sign these messages by default. They travel over TLS, land in a log, and that's it. If a customer later says "your agent promised me 40% off", the only evidence is a log file that the agent's owner controls. Where agent messages are signed at all, it is usually with classic keys such as Ed25519 or ECDSA, the kind of keys the advisory tells national security systems to move away from.</p>

<h2>The six actions, translated for agents</h2>
<p>The left column is the NSA's. The right column is our reading of what each one means for a team running agents; the advisory itself does not mention agents.</p>
<div class="scroll"><table class="stack">
<thead><tr><th>NSA action</th><th>Our reading for an agent</th></tr></thead>
<tbody>
<tr><td data-l="NSA action">Inventory cryptography</td><td data-l="For an agent">List every key your agent holds: API keys, signing keys, the libraries that use them, and where each message is stored.</td></tr>
<tr><td data-l="NSA action">TLS 1.3, post-quantum where available</td><td data-l="For an agent">Make sure every model, tool and agent endpoint you call negotiates a hybrid post-quantum key exchange.</td></tr>
<tr><td data-l="NSA action">PQ certificate authorities</td><td data-l="For an agent">Give each agent its own post-quantum identity key, registered somewhere others can look it up.</td></tr>
<tr><td data-l="NSA action">Reissue certificates, sign code again</td><td data-l="For an agent">Reissue the certificates your agents present and sign the agent code you ship again. Then go one step further than the advisory: sign the messages themselves with ML-DSA, so the proof lives in the message, not in the connection.</td></tr>
<tr><td data-l="NSA action">Update software and firmware to enable PQC</td><td data-l="For an agent">Update to SDKs and frameworks that can sign and verify post-quantum signatures, and ask each vendor when theirs will.</td></tr>
<tr><td data-l="NSA action">Segment what can't upgrade</td><td data-l="For an agent">Don't let an agent that can't sign post-quantum send messages that commit money or data.</td></tr>
</tbody></table></div>

<h2>Why agents can't wait for the quantum computer</h2>
<p>Nobody knows the year a quantum computer large enough to break today's keys will exist. That uncertainty is the point. Two things can go wrong long before anyone announces one:</p>
<ul>
<li><strong>Harvest now, decrypt later.</strong> Encrypted agent traffic recorded today can be read the day the key exchange falls. Transcripts full of customer data and tool secrets are worth recording.</li>
<li><strong>Proof that expires.</strong> A message signed with Ed25519 today proves much less once Ed25519 can be broken, unless it was also recorded somewhere independent at the time. A contract dispute, an insurance claim or a regulator can arrive years later.</li>
</ul>
<p>We explain both in <a href="/blog/harvest-now-decrypt-later-ai-agents.html">Harvest now, decrypt later: what it means for AI agents</a>.</p>

<h2>What we built: VERNOT</h2>
<p>VERNOT (Verified Notation) is an open protocol for quantum safe messaging between AI agents. An agent signature on every message, plus an optional hosted stamp:</p>
<ol>
<li><strong>Sign.</strong> The agent signs locally with its own ML-DSA-44 key (NIST FIPS 204), with a unique id and timestamp inside the signature. Free, offline, no cap. Private messages are encrypted with X-Wing (X25519 plus ML-KEM-768).</li>
<li><strong>Check and stamp (optional).</strong> Our hosted service verifies the signature, checks the key is still good and applies your own stamp rules. Then it countersigns a stamp with its own ML-DSA key, holding the message hash, key id, results and time. The stamp goes into a receipt log with signed checkpoints, kept at least 7 years. It keeps the hash, not the text.</li>
<li><strong>Verify.</strong> Anyone checks the signature (and any stamp) with public keys and refuses stale or replayed messages.</li>
</ol>
<p>Without the stamp, "it passed the checks" is only the signer's word. With it, a third party can check.</p>

<h2>What it costs, and what we have not done yet</h2>
<p>Signing and verifying are free. Receipts are free up to 10,000 a month, then usage priced; see <a href="/hosted.html#pricing">Pricing</a>.</p>
<p>VERNOT has not had an outside security audit yet, and neither has the <code>@noble/post-quantum</code> library it uses. We test against NIST, Wycheproof and X-Wing vectors, model the protocol in Tamarin, fuzz the decoders and run internal blind reviews. None of that replaces an outside audit. One is planned, and its report will be published here. It is also not CNSA 2.0 compliant: it uses ML-DSA-44 and ML-KEM-768 to keep messages small, where CNSA 2.0 requires ML-DSA-87 and ML-KEM-1024.</p>

<h2>What to do this week, with or without us</h2>
<ol>
<li>List every key your agents hold and every place their messages are stored.</li>
<li>Check that the endpoints your agents call negotiate a hybrid post-quantum key exchange.</li>
<li>Pick the one agent whose messages you would most need to prove in court, and start signing its messages with ML-DSA. Our <a href="/blog/sign-ai-agent-messages-ml-dsa.html">guide</a> does it in about 70 lines.</li>
<li>Run our <a href="/blog/ai-agent-quantum-readiness-checklist.html">10 question readiness checklist</a> against it.</li>
</ol>`,
},
{
  slug: "harvest-now-decrypt-later-ai-agents",
  title: "Harvest now, decrypt later: what it means for AI agents",
  seoTitle: "Harvest now, decrypt later explained for AI agent builders",
  description: "Harvest now, decrypt later explained for AI agent builders: why transcripts and signed messages are at risk before a quantum computer exists.",
  summary: "Why agent transcripts and signatures are at risk years before a large quantum computer exists, explained without the maths.",
  date: SITE.postDate,
  tldr: `<p>Harvest now, decrypt later means someone records your encrypted traffic today and reads it once a quantum computer can break the key exchange. Its twin for signatures is proof that expires: a message signed with today's keys stops proving much once those keys can be forged, unless it was also recorded somewhere independent at the time. AI agents make both worse, because they send far more messages than people do, many of them full of secrets or commitments. The fix is NIST's post-quantum algorithms: ML-KEM for key exchange, ML-DSA for signatures.</p>`,
  faq: [
    ["What is harvest now, decrypt later?", "Harvest now, decrypt later is an attack where encrypted data is collected today and stored until a quantum computer can break the key exchange that protected it. If the years your data must stay secret plus the years you need to migrate add up to more than the years until such a computer exists, copies recorded now are at risk."],
    ["Can a quantum computer break Ed25519 or ECDSA?", "Yes, in principle. Shor's algorithm, run on a large enough fault tolerant quantum computer, can recover the private key behind RSA, ECDSA, Ed25519 and X25519 from the public key. No machine that large exists yet."],
    ["Which algorithms resist quantum computers?", "In August 2024 NIST standardized ML-KEM (FIPS 203, formerly Kyber) for key exchange and ML-DSA (FIPS 204, formerly Dilithium) and SLH-DSA (FIPS 205, formerly SPHINCS+) for signatures. FN-DSA (Falcon) is being standardized as FIPS 206, and in March 2025 NIST picked HQC as a backup key exchange. They are designed to resist both classic and quantum attacks."],
  ],
  body: `
<h2>Why quantum computers break today's keys</h2>
<p>Most of the internet's encryption and signatures rest on two problems that are hard for ordinary computers: factoring large numbers (RSA) and the discrete logarithm on elliptic curves (ECDSA, Ed25519, X25519). In 1994 <a href="https://arxiv.org/abs/quant-ph/9508027">Peter Shor showed</a> that a large enough quantum computer could solve both quickly. Nobody has built that machine yet. Nobody can tell you the year it arrives.</p>
<p>Symmetric cryptography is a different story. Grover's algorithm only halves the effective strength of a key, so AES-256 and SHA-256 stay comfortable. The urgent work is on the public key parts: key exchange and signatures.</p>
<p>That would be fine if data and signatures expired the day you stopped using them. They don't.</p>

<h2>Risk one: harvest now, decrypt later</h2>
<p>Encrypted traffic can be copied off a network and stored cheaply. If the key exchange that protected it is later broken, every stored conversation opens. The attacker doesn't need the quantum computer today. They need a disk.</p>
<p>A rough rule, often called Mosca's inequality, uses three numbers. Call <em>x</em> the years your data must stay secret, <em>y</em> the time your migration will take, and <em>z</em> the time until a large quantum computer exists. If <em>x</em> + <em>y</em> &gt; <em>z</em>, you are already late.</p>

<h2>Risk two: proof that expires</h2>
<p>Signatures have the mirror problem. A signature made with Ed25519 proves who signed only as long as nobody can derive the private key from the public one. Once they can, they can sign anything as you, including messages dated in the past. A classic signature that was also anchored somewhere trusted at the time, such as a hash based transparency log, keeps some value. One that was not becomes much weaker evidence. A classic RFC 3161 timestamp does not help much here: it is signed with RSA or ECDSA, so it shares the same weakness.</p>
<p>This one gets less attention, because there is nothing to steal today. But think about why you sign a message: so that someone can rely on it later. Contracts, approvals, refunds and audit trails are all about later.</p>

<h2>Why AI agents make both worse</h2>
<ul>
<li><strong>Volume.</strong> Agents send messages at machine speed, and every one of them is a record someone might need.</li>
<li><strong>Secrets in transit.</strong> Agent transcripts carry customer data, tool outputs and sometimes credentials. That is exactly what harvesters want.</li>
<li><strong>Commitments with no human in the loop.</strong> When an agent accepts a quote or issues a refund, the message is the only record of the decision. If it can be forged, the decision can be disputed.</li>
<li><strong>Agents talking to agents.</strong> A receiving agent can't phone the sender to check. The message has to prove itself.</li>
</ul>

<h2>What the deadlines look like</h2>
<p>Governments have started setting dates. NIST's <a href="https://csrc.nist.gov/pubs/ir/8547/final">transition plan (IR 8547, final October 2026)</a> deprecates all quantum vulnerable RSA and elliptic curve algorithms, including P-256 and Ed25519, after 2030, and disallows them after 2035. Executive Order 14412 moves the US government's most sensitive systems faster: post-quantum key exchange by the end of 2030 and signatures by the end of 2031. The NSA's <a href="https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF">CNSA 2.0</a> suite sets dates by kind of system, with most using post-quantum algorithms exclusively by 2033 and all by 2035, and on 2 December 2026 the NSA <a href="/blog/nsa-post-quantum-advisory-ai-agents.html">urged those systems to move now</a>.</p>
<p>Your customers' security teams read the same guidance. Expect "what is your post-quantum plan?" on the next questionnaire.</p>

<h2>What to do about it</h2>
<ol>
<li><strong>Key exchange:</strong> use a hybrid, such as X25519 combined with ML-KEM-768. In a properly combined hybrid, if either half holds, the session holds. In TLS 1.3 this is the X25519MLKEM768 group, which Chrome and Cloudflare already use by default.</li>
<li><strong>Signatures:</strong> sign messages that matter with ML-DSA. At ML-DSA's smallest level a signature is about 2.4 KB, which is fine for messages and big for packets.</li>
<li><strong>Replay:</strong> put a unique id and a timestamp inside every signature and refuse duplicates and stale messages.</li>
<li><strong>Records:</strong> keep a record of what was signed, by which key, and when, somewhere the agent itself cannot edit.</li>
</ol>
<p>VERNOT covers the message level parts of all four. Your TLS stack still handles channel key exchange. VERNOT adds hybrid encryption with X-Wing, ML-DSA signatures, and a signed id and timestamp that receivers check. An optional post-quantum stamp records each message's fingerprint, check results and time in a receipt log. See <a href="/how-it-works.html">how it works</a>, or try it yourself with our <a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a>.</p>`,
},
{
  slug: "sign-ai-agent-messages-ml-dsa",
  title: "ML-DSA in JavaScript: sign and verify AI agent messages in Node.js",
  seoTitle: "ML-DSA in JavaScript and TypeScript: sign and verify (Node.js example)",
  description: "A tested JavaScript and TypeScript example: sign an AI agent message with ML-DSA-44 (FIPS 204) using @noble/post-quantum, verify it, and refuse replays. Works in Node.js and browsers.",
  summary: "A working example in about 70 lines: check a message, sign it with ML-DSA-44, verify it, and refuse replays and misdirected messages.",
  date: SITE.postDate,
  howto: true,
  tldr: `<p>Install <code>@noble/post-quantum@0.6.1</code> and give each agent an ML-DSA-44 key pair. Check each message before signing, then sign a fixed encoding of the message with a context string. On the receiving side, verify the signature and refuse stale or repeated message ids. Saved as <code>sign.mjs</code> and run on Node 22, the code below prints the signature length, then <code>ok</code>, <code>replay</code>, <code>bad_signature</code>, <code>wrong_recipient</code>, <code>malformed</code> and a refusal.</p>`,
  faq: [
    ["How do I sign a message with ML-DSA in JavaScript?", "Install @noble/post-quantum, create a key pair with ml_dsa44.keygen(), and call ml_dsa44.sign(messageBytes, secretKey, { context }). Verify with ml_dsa44.verify(signature, messageBytes, publicKey, { context }), using the same context bytes; it returns true or false."],
    ["How big is an ML-DSA-44 signature?", "An ML-DSA-44 signature is 2,420 bytes (3,228 characters in base64). The public key is 1,312 bytes and the secret key 2,560 bytes."],
    ["Does it work in TypeScript and in the browser?", "Yes. @noble/post-quantum is pure JavaScript with TypeScript types, so the same calls run in Node.js, Deno, Bun and browsers. Native ML-DSA in WebCrypto (crypto.subtle) is still arriving: Node.js lists it as active development, Chrome's guide says to feature-detect it and fall back, and Cloudflare Workers has it behind a compatibility flag. Until it is everywhere, a pure JavaScript library is the portable choice."],
    ["Should I use ML-DSA-44, ML-DSA-65 or ML-DSA-87?", "ML-DSA-44 is the smallest and fastest and suits high volume agent messages. ML-DSA-65 and ML-DSA-87 give higher security margins at larger sizes; US national security systems under CNSA 2.0 need ML-DSA-87."],
  ],
  body: `
<p>This walks through the core of what VERNOT does, using only an open source library, so you can see there is no magic in it. The five steps below are one file, in order, and we ran that exact file before publishing.</p>

<h2>What you need</h2>
<ul>
<li>Node.js 20.19 or later (the library's minimum). We tested on Node 22.</li>
<li><code>npm install @noble/post-quantum@0.6.1</code>. <a href="https://github.com/paulmillr/noble-post-quantum">It</a> is a widely used, dependency light implementation of NIST's ML-DSA and ML-KEM by Paul Miller. Pin the version: the argument order of <code>sign</code> and <code>verify</code> has changed between releases. Check its <a href="https://github.com/paulmillr/noble-post-quantum#security">README's security section</a> before production use: at the time of writing this package had not had an independent audit, so weigh that for high value keys.</li>
<li>A file called <code>sign.mjs</code> (the <code>.mjs</code> ending lets Node read the <code>import</code> lines).</li>
</ul>

<h2>Step 1: give each agent its own key pair</h2>
<pre><code>__CODE:sign-agent-message:1-7__</code></pre>
<p>One key per agent, not one per company. If a single agent misbehaves or leaks its key, you want to retire that agent, not everything. Store the 2,560 byte secret key in your secret manager; the 1,312 byte public key can go anywhere. The key id is the SHA-256 hash of the public key. It travels unsigned, so it is only a lookup hint: the receiver must fetch the public key from a source it trusts, such as a registry, and never accept a key sent along with the message.</p>

<h2>Step 2: check the message before you sign it</h2>
<pre><code>__CODE:sign-agent-message:9-17__</code></pre>
<p>A signature says "this agent sent this". Checking first lets it also mean "and it was allowed to". These three rules are only examples, and crude ones: <code>/guaranteed/i</code> also refuses "not guaranteed". In a real agent you would check against your own policy, your pricing limits and known prompt injection phrases. The point is the order: check, then sign.</p>

<h2>Step 3: sign a canonical encoding</h2>
<pre><code>__CODE:sign-agent-message:19-30__</code></pre>
<p>Three details matter here:</p>
<ul>
<li><strong>Fixed bytes.</strong> Sign a fixed encoding of the fields, in a fixed order. Signing <code>JSON.stringify(msg)</code> directly is fragile, because key order and extra fields can change between sender and receiver. A JSON array is fine when both sides run JavaScript; across languages, number formatting and Unicode can differ, so a real protocol specifies the exact bytes.</li>
<li><strong>A recipient.</strong> The <code>to</code> field is inside the signature. Without it, a message signed for one agent could be replayed to another agent that trusts the same sender.</li>
<li><strong>A context string.</strong> FIPS 204 lets you bind a signature to a context. With <code>agent-msg-v1</code>, a signature made for an agent message can't be replayed over something else that happens to have the same bytes. That holds as long as every other use of that key has its own context. Better still, use the key for nothing else.</li>
</ul>

<h2>Step 4: verify, then refuse stale and repeated messages</h2>
<pre><code>__CODE:sign-agent-message:32-51__</code></pre>
<p>Anything that can't be parsed fails closed as <code>malformed</code>, and a message addressed to another agent is refused. A valid signature is not enough. Without a replay check, anyone who saw yesterday's "refund approved" can send it again. The id and timestamp are inside the signature, so they can't be changed, and the receiver refuses anything older than five minutes, more than 30 seconds in the future, or already seen.</p>
<p>The seen-set is keyed by sender and message id together, and entries are dropped once they are past the window. In production, keep it in shared storage (Redis, a Durable Object, a database) so every server sees the same set and a restart does not forget recent ids. Keep each entry for at least the window plus the allowed clock skew (5 minutes 30 seconds here). Use a store with built in expiry rather than scanning the whole set on each message, which a flood of messages turns into CPU cost.</p>
<p>The example's <code>check()</code> only looks at the content and confidence. A real one should also refuse a missing or malformed id, recipient, timestamp or confidence before signing. See <a href="https://csrc.nist.gov/pubs/fips/204/final">FIPS 204</a> for the algorithm itself.</p>

<h2>Step 5: run it</h2>
<pre><code>__CODE:sign-agent-message:53-69__</code></pre>
<p>Run <code>node sign.mjs</code>. Output:</p>
<pre><code>3228 base64 chars
ok
replay
bad_signature
wrong_recipient
malformed
refused: banned:guaranteed</code></pre>


<h2>What this leaves out</h2>
<p>This example is the heart of the idea, not a product. In a real deployment you also need:</p>
<ul>
<li>A way for receivers to find the right public key for an agent, and to learn when a key has been retired.</li>
<li>A record of what was signed, so you can prove it later even if your own logs are lost.</li>
<li>Encryption for messages that must stay private, ideally hybrid: X25519 plus ML-KEM-768.</li>
<li>A wire format other teams can implement without reading your code.</li>
</ul>
<p>That is what VERNOT adds: a key registry with a signed revocation feed, a hosted check and post-quantum stamp kept in a receipt log, X-Wing encryption, a spec and a test kit. <a href="/quickstart.html">See the docs</a>.</p>`,
},
{
  slug: "ai-agent-quantum-readiness-checklist",
  title: "Is your AI agent quantum ready? A 10 question checklist",
  seoTitle: "AI agent post-quantum readiness checklist (10 questions)",
  description: "Ten yes or no questions that show whether an AI agent's signatures, encryption, keys and records will hold up against a quantum attacker.",
  summary: "Ten yes or no questions, each with a clear pass, to find where your agent would fail a post-quantum review.",
  date: SITE.postDate,
  tldr: `<p>An AI agent is quantum ready when five things are true. Every message it sends is signed with a post-quantum algorithm such as ML-DSA. Every channel and forwarded message uses hybrid post-quantum key exchange. Each agent has its own key, and messages carry replay protection. And there is a record of what was signed that the agent cannot edit. The ten questions below each have a clear pass.</p>`,
  faq: [
    ["What makes an AI agent quantum ready?", "An AI agent is quantum ready when its message signatures use a NIST post-quantum algorithm such as ML-DSA. Its connections and forwarded messages use hybrid post-quantum key exchange, such as X25519 with ML-KEM-768. Each agent has its own key, and messages carry replay protection. A record the agent cannot edit shows what was signed and when."],
    ["How do I answer the post-quantum question in a security questionnaire?", "Name the algorithms you use for signatures and key exchange, and say which data is covered. Give your migration date for anything still on RSA or elliptic curves. Attach evidence such as a test report. Vague answers like \"we follow industry best practice\" usually get a follow up."],
  ],
  body: `
<p>Use this on one agent at a time, starting with the one whose messages you would most need to defend. Answer yes only if you can show it.</p>

<div class="scroll"><table class="stack">
<thead><tr><th>#</th><th>Question</th><th>A pass looks like</th></tr></thead>
<tbody>
<tr><td data-l="#">1</td><td data-l="Question">Can you list every key and certificate this agent uses?</td><td data-l="Pass">A written inventory: key, algorithm, where it is stored, who can read it, when it expires.</td></tr>
<tr><td data-l="#">2</td><td data-l="Question">Do the messages themselves carry a signature?</td><td data-l="Pass">Each message has a signature a receiver can check without trusting your logs.</td></tr>
<tr><td data-l="#">3</td><td data-l="Question">Is that signature post-quantum?</td><td data-l="Pass">ML-DSA (FIPS 204) or SLH-DSA (FIPS 205), alone or in a hybrid with a classic signature. Ed25519, ECDSA or RSA alone is a fail.</td></tr>
<tr><td data-l="#">4</td><td data-l="Question">Does each agent have its own key?</td><td data-l="Pass">One key per agent, so one leak doesn't let someone speak as all of them.</td></tr>
<tr><td data-l="#">5</td><td data-l="Question">Is every connection protected by hybrid post-quantum key exchange?</td><td data-l="Pass">TLS 1.3 negotiating X25519MLKEM768 or similar, to models, tools and other agents.</td></tr>
<tr><td data-l="#">6</td><td data-l="Question">Are stored and forwarded messages safe from harvest now, decrypt later?</td><td data-l="Pass">Stored data under AES-256 whose keys are not wrapped with RSA or elliptic curve keys. Anything forwarded between parties encrypted with a hybrid such as X-Wing (X25519 + ML-KEM-768).</td></tr>
<tr><td data-l="#">7</td><td data-l="Question">Are replayed messages refused?</td><td data-l="Pass">A unique id, a timestamp and the intended recipient inside the signature, and receivers refuse duplicates, stale messages and messages meant for someone else.</td></tr>
<tr><td data-l="#">8</td><td data-l="Question">Can you swap an agent's algorithm or key without a rewrite?</td><td data-l="Pass">Algorithm and key are configuration, not code, and you have rotated a key at least once, so you know how long it takes. Standards will keep moving, so this is what makes the next change cheap.</td></tr>
<tr><td data-l="#">9</td><td data-l="Question">Could you prove in five years what this agent sent today?</td><td data-l="Pass">A record of signed messages kept outside the agent's own logs, where the agent cannot edit it.</td></tr>
<tr><td data-l="#">10</td><td data-l="Question">Do you have a date for retiring classic only crypto?</td><td data-l="Pass">A written date for every remaining RSA or elliptic curve use, set against NIST's transition plan (<a href="https://csrc.nist.gov/pubs/ir/8547/final">IR 8547</a>). It deprecates all quantum vulnerable algorithms after 2030 and disallows them after 2035.</td></tr>
</tbody></table></div>

<h2>How to use your answers</h2>
<ul>
<li><strong>Every no is a work item.</strong> Write each one down with an owner and a date.</li>
<li><strong>Start with question 1.</strong> You can't move what you haven't listed.</li>
<li><strong>Watch questions 2, 3 and 9.</strong> Teams that already use TLS everywhere often find these are the gaps, because TLS protects connections, not messages.</li>
<li><strong>Keep the evidence.</strong> Your answers, with proof, are what a customer's security review will ask for.</li>
<li><strong>Reading the result.</strong> Ten yeses means you have covered the agent relevant parts of the NSA's actions and NIST's IR 8547 dates. US national security systems also need the larger CNSA 2.0 parameter sets (ML-DSA-87 and ML-KEM-1024).</li>
</ul>

<h2>Why these ten</h2>
<p>Questions 1 and 5 follow the inventory and TLS steps in the NSA's <a href="/blog/nsa-post-quantum-advisory-ai-agents.html">2 December 2026 advisory</a>, question 8 follows the general advice to keep cryptography swappable, and question 10 follows NIST's IR 8547 dates. Questions 2, 3, 4, 7 and 9 are the agent specific part: they treat each message as a record someone will rely on later, which is what makes agents different from ordinary web traffic. Question 6 covers <a href="/blog/harvest-now-decrypt-later-ai-agents.html">harvest now, decrypt later</a>.</p>

<h2>Getting to ten</h2>
<p>Our <a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a> covers questions 2 and 3 in an afternoon. It covers question 7 once its seen-set is in shared storage, and question 4 once you give each agent its own key pair. You still need a way for receivers to get each agent's public key. VERNOT covers questions 2, 3, 4, 7 and 9 for every message your agent sends, and question 6 for messages it encrypts with X-Wing, starting free.</p>
<p>Need to show a customer you set up VERNOT right? Our <a href="/integration-review.html">integration review</a> checks your keys, replay protection, reply binding and revocation. It runs the test vectors and the checker, and gives you a written report. It covers your VERNOT setup only. It is not a security audit or a certification.</p>`,
},
];

// The NSA post leads; the launch set follows it, then the original guides.
// The ROS 2 post waits until the vernot_ros2 package is released.
// VERNOT Cloud for Startups posts: in previews, and in the launch build with STARTUPS=1.
export const POSTS = [...RECOVERY_POSTS, ...ANALYTICS_POSTS, ...API_KEYS_POSTS, ...UNLIMITED_AGENTS_POSTS, ...CHECK_KIT_POSTS, ...MANAGED_AGENTS_POSTS, ...SCHEDULED_POSTS, ...POSTS_070, ...VS_CLOUD_POSTS, ...COMPLIANCE_POSTS, ...POSTS_060, ...BENCHMARK_POSTS, ...(!SITE.launch || process.env.STARTUPS === "1" ? STARTUP_POSTS : []), ...POSTS_040, ...FRAMEWORK_POSTS, ...POSTS_1217, ...CRYPTO_AGILITY_POSTS, ...HEALTH_POSTS, ...CLAUDE_DIRECTORY_POSTS, ...REGISTRY_BADGE_POSTS, ...FLIGHTLOG_POSTS, ...GROK_POSTS, ...VERCEL_POSTS, ...EVIDENCE_POSTS, ...DROPPED_POSTS, ...ROBOT_PLATFORM_POSTS, ...FIELD_POSTS, ...FLEET_POSTS, ...CONNECT_AGENT_POSTS, ...CHAT_SETUP_POSTS, ...CODING_TOOLS_POSTS, ...INTEGRATION_POSTS, ...BROWSER_POSTS, ...VERIFY_POSTS, ...AEO_POSTS, ...HIRING_POSTS, ...QUESTION_POSTS, ...AGENTJAM_POSTS, ...POSTS_030, ...STAMP_POSTS, ...POSTS_020, ...AGENT_CONTROLS_POSTS, ...GAP_POSTS, ...LAUNCH_DAY_POSTS, BASE[0], ...BUILD_POSTS, ...LAUNCH_POSTS.filter(p => p.slug !== "signed-ros2-commands"), ...(SITE.features ? [...FEATURE_POSTS, ...SEO_FEATURE_POSTS, ...PHASE2_POSTS] : []), ...API_SIGNING_POSTS, ...SEO_POSTS, ...VS_POSTS, ...TWILIO_POSTS, ...RECORDS_POSTS, ...EMAIL_POSTS, ...PIPECAT_POSTS, ...REALTIME_POSTS, ...COMMERCE_POSTS, ...USECASE_POSTS, ...MORE_INDUSTRY_POSTS, ...BASE.slice(1)];
