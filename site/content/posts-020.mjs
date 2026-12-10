// VERNOT 0.2.0 posts (John, 10 Dec 2026). One post per feature, added only once that feature is merged on
// main. English first; the 25 language round runs once with the 0.2.0 release PR.
import { existsSync } from "node:fs";
import { SITE } from "./site.mjs";

// A post goes in only when its feature's source is in the tree being built, so no post describes
// code that has not merged.
const has = f => existsSync(new URL(`../../../src/vernot/${f}`, import.meta.url));
const inTree = f => existsSync(new URL(`../../../${f}`, import.meta.url));

const L = SITE.launch;
const d = L ? "2026-12-10" : SITE.postDate;
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const ANCHOR_CHECK = `# 1. The newest anchor
curl -s "https://api.vernot.dev/v1/anchors?limit=1" > anchor.json

# 2. The digest is SHA-256 of the statement in canonical JSON (RFC 8785)
python3 -c 'import json,hashlib; a=json.load(open("anchor.json"))["anchors"][0];
s=json.dumps(a["statement"],sort_keys=True,separators=(",",":"),ensure_ascii=False).encode();
print(hashlib.sha256(s).hexdigest()==a["digest"], a["digest"])'

# 3. An outside authority dated that digest
python3 -c 'import json,base64; a=json.load(open("anchor.json"))["anchors"][0];
open("tsa.der","wb").write(base64.b64decode(a["tsa"][0]["token"]))'
openssl ts -verify -in tsa.der -digest <digest from step 2> -CApath /etc/ssl/certs`;


const PROV_CODE = `import { modelProvenance, promptHash, vernot, Trail, verifyTrail } from "@vernotprotocol/sdk";

// Hash the prompts here; only the hashes are signed.
const model = await modelProvenance({
  provider: "anthropic", model: "claude-opus-5-5", version: "2026-11-01",
  systemPrompt: SYSTEM_PROMPT,
});
const trail = new Trail({ identity: agent, peers, model });   // or vernot({ identity, peers, model })

// The auditor names the model and system prompt that were approved.
const approved = { required: true, provider: "anthropic", model: "claude-opus-5-5",
  systemPromptSha256: await promptHash(SYSTEM_PROMPT) };
const report = await verifyTrail(trail.records, peers, { requireSealed: true, model: approved });`;

const APPROVAL_CODE = `import { signApproval, issueGrant, verifyTrail } from "@vernotprotocol/sdk";

// 1. The agent records the call it wants to make.
const call = await trail.call("c1", "transfer_funds", { to: "acct_9", amount: 900 });

// 2. Jane's approval app signs for her, under a grant that lets it approve, not act.
const grant = await issueGrant(jane, { subject: janeApp.keyId, scope: ["approve:mcp:tool:*"],
  principal: "mailto:jane@acme.example" });
const approval = await signApproval(janeApp, {
  agent: agent.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256,
  reason: "Vendor confirmed by phone", method: "passkey", ttlMs: 15 * 60_000, chain: [grant],
});
await trail.approval("c1", approval);

// 3. The auditor requires an approval from Jane for every transfer.
const report = await verifyTrail(trail.records, peers,
  { requireSealed: true, approvals: { approvers: [jane.keyId], require: ["transfer_funds"] } });`;

const PROVENANCE_POST = {
  slug: "model-provenance-which-model-signed-ai-agent-messages",
  title: "Model provenance: which model wrote each agent message",
  seoTitle: "Model provenance for AI agents: sign the model, version and prompt hash into every message",
  description: "From VERNOT 0.2.0, an agent can sign the provider, model ID, version and the SHA-256 of its prompts into every message. An auditor checks each record against the model and system prompt that were approved. Prompts are never carried.",
  summary: "Which model, which version, which system prompt. Signed into every message, checked by the auditor, prompts never sent.",
  date: d,
  tldr: `<p>When an agent's behaviour is questioned, the first question is often which model produced it, and under which instructions. From VERNOT 0.2.0, the agent signs a small model record into each message: provider, model ID, version, and the SHA-256 of the prompt and system prompt. The prompts themselves are never carried. An auditor names the approved model and system prompt, and <code>verifyTrail</code> refuses any record that does not match.</p>`,
  faq: [
    ["Are prompts sent or stored?", "No. Only their SHA-256 is signed. The prompt text stays with you."],
    ["Can the model record be changed later?", "No. It sits in the signed metadata, so changing, adding or removing it breaks the agent's signature, and a receipt over the message covers it too."],
    ["What does a mismatch look like?", "verifyTrail reports provenance_mismatch and names the field, for example system_prompt_sha256 when the system prompt changed."],
    ["Does it prove the model really ran?", "No. It is what the agent's key signed. It proves which model the agent declared and that nobody changed that record afterwards, not what ran inside the provider."],
    ["Is it in Python?", "Yes: model_provenance, Vernot(model=...), check_provenance and verify_trail(model=...)."],
  ],
  body: `
<h2>What is signed</h2>
<p>Each message carries a record under <code>vernot.model</code>: provider, model ID, an optional version, and the SHA-256 of the prompt and system prompt. A prompt that is a list of messages is hashed in canonical JSON (RFC 8785).</p>

<h2>Sign it, then check it</h2>
${pre(PROV_CODE)}
<p>When the agent ran on the approved model and system prompt, <code>report.ok</code> is true and <code>report.models</code> lists what was seen. Change one word of the system prompt and the same check fails with <code>provenance_mismatch (system_prompt_sha256)</code>. For single messages, the receiver calls <code>checkProvenance(msg, approved)</code> after verifying.</p>

<h2>Where it helps</h2>
<ul>
<li>A finance or claims agent whose system prompt holds the rules: show that every action ran under the approved prompt.</li>
<li>A model upgrade: the trail shows which records came from which version.</li>
<li>A dispute: the partner sees the model and the prompt hashes, not the prompts.</li>
</ul>

<h2>Limits</h2>
<ul>
<li>It records what the agent declared. A compromised agent key could declare anything; protect it like any signing key.</li>
<li>A short or common prompt can be guessed from its hash. Keep system prompts specific to you.</li>
</ul>
<p>See also: <a href="/blog/human-approval-receipts-ai-agent-actions.html">human approvals</a> · <a href="/blog/prove-ai-agent-action-to-partner-offline.html">prove an action to a partner</a>.</p>`,
};

const APPROVAL_POST = {
  slug: "human-approval-receipts-ai-agent-actions",
  title: "Human approvals: a signed sign off on one exact agent action",
  seoTitle: "Human in the loop approvals for AI agents: signed, bound to one tool call, checked offline",
  description: "From VERNOT 0.2.0, a person can sign an approval for one exact tool call. It names the agent, the action and the hash of that call, holds no arguments or note text, and goes into the agent's signed trail. An auditor can require one for every payment.",
  summary: "An approval that names one exact call, cannot be moved to another, and an auditor can require.",
  date: d,
  tldr: `<p>"A person approved it" is usually a line in a log. From VERNOT 0.2.0 it can be a signature. The approver's key signs an approval naming the agent, the action and the SHA-256 of exactly the tool call shown to them. It goes into the agent's trail next to the call. An auditor runs <code>verifyTrail</code> with a policy, for example "every transfer needs an approval from Jane", and a call that ran without one fails. An approval moved onto a different call is refused.</p>`,
  faq: [
    ["What does an approval contain?", "The approver's key id, the agent's key id, the action, the SHA-256 of the approved call, a decision, a time, an expiry and an optional reason and method. Hashes only: no arguments and no note text."],
    ["Can an approval be reused for another call?", "No. It names the hash of one call. Attaching it to any other call is refused with approval_mismatch."],
    ["Can the agent approve its own actions?", "Not with a grant to act. Approving needs a grant whose scope starts with approve:, so a key allowed to act cannot approve."],
    ["Does it prove a person pressed the button?", "It proves the approver key signed. Whether a person was behind it depends on how that key is held, for example behind a passkey on the person's device."],
    ["How long is an approval valid?", "You set it, typically minutes. The most an approval can last is 7 days."],
  ],
  body: `
<h2>How it fits in a trail</h2>
${pre(APPROVAL_CODE)}
<p>With the approval in place, <code>report.ok</code> is true and <code>report.approvals</code> lists who approved which call. Run the same transfer without one and the audit reports <code>the tool ran without a verified human approval</code>. Try to attach Jane's approval to a different transfer and it is refused: <code>the approval's target is not this call's wire_sha256</code>.</p>

<h2>Approving through an app</h2>
<p>People rarely hold signing keys directly. Jane issues a grant to her approval app with scope <code>approve:...</code>. The app signs for her, the grant travels with the approval, and the auditor checks both. A grant to act does not let a key approve.</p>

<h2>Outside a trail</h2>
<p><code>verifyApproval</code> checks a single approval, and <code>actionTarget(action, args)</code> builds the hash to approve when there is no trail. Python has the same: <code>sign_approval</code>, <code>Trail.approval</code> and <code>verify_trail(approvals=...)</code>.</p>

<h2>Limits</h2>
<ul>
<li>The signature proves the approver key signed, not that a person read the screen. Hold approver keys behind a passkey or similar.</li>
<li>Approvals are checked against approver keys you name. Keep that list in your own policy, not in the trail.</li>
</ul>`,
};

// Witnesses are built (PR 252) but cosign nothing until operators add the log. WITNESSES=1 once they do.
const WITNESS_POST = {
  slug: "receipt-log-outside-witnesses-cosign-checkpoints",
  title: "Outside witnesses now cosign our receipt log",
  seoTitle: "Outside witness cosigning for the VERNOT receipt log: catching a forked log",
  description: "Hourly anchoring dates our receipt log but cannot catch two versions of it shown to different people in the same hour. Independent witnesses can: each cosigns a new checkpoint only if it extends the last one it saw.",
  summary: "Anchoring dates the log. Witnesses make sure everyone sees the same log.",
  date: d,
  tldr: `<p>Our receipt log is anchored hourly to outside timestamp services, but those services do not publish what they stamp, so two versions of the log made in the same hour would both get dated. Outside witnesses close that gap. Each witness keeps the last checkpoint it cosigned for our log and cosigns a new one only with a consistency proof from it. A client that requires cosignatures from a quorum of independent witnesses cannot be shown a forked log unless those witnesses are in on it.</p>`,
  faq: [
    ["What does a witness check?", "That the new checkpoint extends the last one it cosigned for our log, by a consistency proof. It never sees receipts or messages."],
    ["Which protocol?", "The C2SP tlog witness and cosignature specs, the same ones used by public transparency logs."],
    ["Does a cosignature replace the log's signature?", "No. A checkpoint is valid only with the log's own ML-DSA-44 signature. Cosignatures are extra evidence."],
    ["Are the witness signatures post-quantum?", "Not all. Witnesses that sign with Ed25519 add no post-quantum assurance; ML-DSA-44 cosignatures do."],
    ["What if a witness is down?", "The hourly anchor still goes out, without that cosignature, and we are alerted."],
  ],
  body: `
<h2>The gap anchoring leaves</h2>
<p>An RFC 3161 authority signs a hash and keeps no public list of what it signed. So if a log operator built two versions of its log in the same hour and showed one to you and one to your partner, both could be anchored. Witnesses are how transparency logs catch that.</p>

<h2>How cosigning works</h2>
<ul>
<li>Every hour we send the receipt log's checkpoint to each witness, with a consistency proof from the last one that witness cosigned.</li>
<li>The witness checks the proof and cosigns, or refuses if the log does not extend what it saw.</li>
<li>The cosignatures go into the hourly anchor record, and the witnesses' keys are published with the log's keys.</li>
</ul>

<h2>Limits</h2>
<ul>
<li>A quorum only helps if the witnesses are independent of us and of each other. We publish which witnesses we use and the quorum we suggest.</li>
<li>Witnesses check the log's shape, not the messages in it.</li>
</ul>
<p>See also: <a href="/blog/receipt-log-anchored-hourly-outside-timestamps.html">hourly anchoring</a>.</p>`,
};

const CVA_CODE = `npx create-vernot-app my-agent            # TypeScript, Node 20.19+
npx create-vernot-app my-agent --python   # Python 3.10+
cd my-agent && npm start`;

const CVA_OUT = `1. Agent key ML-DSA-44, key_id ...
2. Signed 3 records (tool call, result, close) into trail.jsonl
3. Checked offline: OK, 3 records, sealed, signed by ...
4. Changed the amount 1200 to 9200 in a copy: refused (...)`;

const CREATE_APP_POST = {
  slug: "create-vernot-app-signed-agent-in-two-minutes",
  title: "A signed agent in two minutes: npx create-vernot-app",
  seoTitle: "npx create-vernot-app: a working VERNOT agent in one command, TypeScript or Python",
  description: "One command makes a small agent that signs a tool call, its result and a closing record with ML-DSA-44, checks the trail offline with only the public key, and refuses a copy with one changed value. No account needed.",
  summary: "One command, one npm start, and you have a signed, checked agent trail on your machine.",
  date: d,
  tldr: `<p><code>npx create-vernot-app my-agent</code> writes a small TypeScript project (add <code>--python</code> for Python). <code>npm start</code> makes the agent a key, signs a tool call, its result and a closing record, checks the trail offline with only the public key, and shows a copy with one changed amount being refused. It needs no account and no API key. Add a free sandbox key and it also stamps each record with VERNOT Cloud.</p>`,
  faq: [
    ["Do I need an account?", "No. Signing and checking run on your machine. A sandbox key is only needed for hosted stamps."],
    ["What does it install?", "The VERNOT SDK and nothing else. The agent's key is kept in .vernot/identity.json."],
    ["Can I try it without installing anything?", "Yes. The TypeScript starter runs in StackBlitz and GitHub Codespaces from the quickstart page."],
    ["Is it open source?", "Yes, Apache 2.0."],
  ],
  body: `
<h2>Run it</h2>
${pre(CVA_CODE)}
<p>What you see:</p>
${pre(CVA_OUT)}

<h2>What the starter shows</h2>
<ul>
<li>A key made on the first run and kept for the next.</li>
<li>A trail of three signed records: the tool call, its result and a closing record, so a shortened copy is refused.</li>
<li>An offline check with only the public key, the way a partner or auditor would run it.</li>
<li>One changed value caught.</li>
</ul>
<p>Edit the tool call in <code>agent.ts</code> (or <code>agent.py</code>) and run it again. Set <code>VERNOT_API_KEY</code> to a <a href="${SITE.cloud}/early-access.html">free sandbox key</a> and the starter registers the agent's key and stamps each record, so you see a hosted receipt.</p>
<p>Next: <a href="/quickstart.html">quickstart</a> · <a href="/blog/python-agent-frameworks-signed-trails.html">framework wrappers</a> · <a href="/receipts.html">receipt viewer</a>.</p>`,
};

const VIEWER_POST = {
  slug: "receipt-viewer-see-what-an-ai-agent-did",
  title: "The receipt viewer: see what an AI agent did, without code",
  seoTitle: "VERNOT receipt viewer: open an AI agent's signed trail in the browser",
  description: "Open a VERNOT trail, an approval or a signed message in the browser and read it in plain words: each step, who approved it, which model ran, and whether every signature holds. Nothing is uploaded.",
  summary: "For the person who has to read the trail, not write the code.",
  date: d,
  tldr: `<p>A signed trail is proof, but it is a file of records most people cannot read. The <a href="/receipts.html">receipt viewer</a> on vernot.dev opens a trail, an approval or a single signed message and explains it: each step the agent took, every person's approval or refusal, the model the agent signed in, and whether the signatures, the order and the closing record all hold. It checks in your browser and never uploads the file.</p>`,
  faq: [
    ["Is my file uploaded?", "No. Checking runs in your browser. Only key ids are looked up, and a share link keeps the file after the #, which browsers do not send."],
    ["What can it open?", "A trail file (one record per line), a JSON bundle with records and keys, an approval, or a signed message in hex or base64."],
    ["Does it show hidden values?", "No. Values the agent signed only as fingerprints stay hidden."],
    ["Can I check against my own key?", "Yes. Paste an ML-DSA-44 public key to check a trail before its key is registered. A pinned key has no revocation status."],
  ],
  body: `
<h2>What it shows</h2>
<ul>
<li><strong>Who did what.</strong> Each signed step in order: the tools used, what came back, and the answer.</li>
<li><strong>Who approved it.</strong> Every yes or no, how the person confirmed, and the one action it covers.</li>
<li><strong>Which model.</strong> The model and version signed into each step. Prompts appear only as fingerprints.</li>
<li><strong>Whether it holds.</strong> Every signature, the order, a closing record so nothing was cut, and receipts when attached.</li>
</ul>

<h2>Try the samples</h2>
<p>The page has five: an approved payment, a trail edited after signing, a tool that ran after a no, a trail missing its end, and a single approval. Each shows what a pass and a failure look like.</p>

<h2>For developers</h2>
<p>The viewer uses the same checks as <code>verifyTrail</code> in the SDK. For one message in detail, use the <a href="/checker.html">checker</a>.</p>`,
};

const CONFORMANCE_CODE = `# TypeScript reference
npm run conformance

# Your implementation, in any language
node conformance/run.mjs -- <command that starts your adapter>`;

const CONFORMANCE_OUT = `  verify                 required     20/20  pass
  merkle.inclusion       required     21/21  pass
  merkle.consistency     required     13/13  pass
  checkpoint.verify      required      6/6  pass
  receipt_header.parse   recommended  12/12  pass
  trail.verify           recommended   7/7  pass

Every required area passed.`;

const CONFORMANCE_POST = {
  slug: "vernot-conformance-suite-test-your-implementation",
  title: "A public conformance suite for VERNOT",
  seoTitle: "VERNOT conformance suite: test any implementation in any language",
  description: "One case format, one runner, any language. Write a small adapter, run the suite and get a result anyone can reproduce: which areas pass, which fail and why. The TypeScript reference and the Python kit both pass every required area.",
  summary: "An open protocol needs a test anyone can run. Here it is.",
  date: d,
  tldr: `<p>The VERNOT conformance suite checks behaviour, not just bytes: given these bytes and these settings, what does a verifier decide? It covers message verification, Merkle inclusion and consistency proofs, signed checkpoints, the receipt header and signed trails. Write an adapter that reads JSON lines and answers them, in any language, and the runner reports each area. Both reference implementations, TypeScript and Python, pass every required area.</p>`,
  faq: [
    ["What does a conformance claim mean?", "For a given version, every required area passes. Recommended areas are reported, and an adapter may answer unsupported for them."],
    ["What language must my implementation be in?", "Any. The runner needs Node 20 or newer; your adapter talks JSON lines over stdin and stdout."],
    ["How is this different from the test vectors?", "The test vectors pin the bytes. The suite checks decisions: replay, key status, recipient, freshness, tampering and framing."],
    ["How do I know the cases were not changed?", "suite.json lists every file with its case count and SHA-256, the protocol version and the error codes allowed."],
  ],
  body: `
<h2>Run it</h2>
${pre(CONFORMANCE_CODE)}
<p>The TypeScript reference today:</p>
${pre(CONFORMANCE_OUT)}
<p>The Python kit passes every required area too, and does not yet offer the receipt header parser.</p>

<h2>What it covers</h2>
<ul>
<li><strong>Verify</strong> (required): signed binary, signed JSON and encrypted messages in live mode. Every failure must name a spec Section 14 error code.</li>
<li><strong>Receipts</strong> (required): RFC 9162 inclusion and consistency proofs, and signed checkpoints.</li>
<li><strong>Receipt header</strong> (recommended): the <code>Vernot-Receipt</code> HTTP header.</li>
<li><strong>Trails</strong> (recommended): dropped, swapped, edited and cut records.</li>
</ul>

<h2>Writing an adapter</h2>
<p>The runner starts your command, writes one JSON request per line and reads one JSON response per line. Answer with a result, <code>unsupported</code>, or an error. The suite and runner are in the <a href="${SITE.repo || "/sdks.html"}">open repo</a> under <code>conformance/</code>.</p>`,
};

const PY_CODE = `from vernot.openai_agents import VernotRunHooks
result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))

from vernot.crewai import VernotCrewHooks
with VernotCrewHooks(v, path="trail.jsonl") as hooks:
    out = crew.kickoff(inputs={...})
    hooks.output(out.raw)

from vernot.adk import VernotAdkPlugin
runner = Runner(agent=agent, app_name="rates", session_service=sessions,
                plugins=[VernotAdkPlugin(v, path="trail.jsonl")])

from vernot.llamaindex import vernot_tools
agent = FunctionAgent(tools=vernot_tools([quote_tool, search_tool], trail), llm=llm)

from vernot.autogen import vernot_stream
async for m in vernot_stream(agent.run_stream(task="Quote Chicago to Dallas"), trail):
    ...`;

const TS_CODE = `import { Trail, vernotTools } from "@vernotprotocol/sdk";
const trail = new Trail({ identity, peers: [] });
const result = await generateText({ model, tools: vernotTools({ quote, search }, trail), prompt });
await trail.output(result.text);`;

const FRAMEWORKS_POST = {
  slug: "python-agent-frameworks-signed-trails",
  title: "Signed trails for OpenAI Agents, CrewAI, Google ADK, LlamaIndex, AutoGen and the Vercel AI SDK",
  seoTitle: "Sign AI agent tool calls in OpenAI Agents SDK, CrewAI, Google ADK, LlamaIndex, AutoGen and Vercel AI SDK",
  description: "One line per framework: every tool call, tool result and final answer is signed by the agent's ML-DSA-44 key, chained, and optionally stamped. Python wrappers for OpenAI Agents, CrewAI, Google ADK, LlamaIndex, AutoGen and LangChain; TypeScript for the Vercel AI SDK.",
  summary: "Keep your framework. Add one line and every tool call is signed.",
  date: d,
  tldr: `<p>From VERNOT 0.2.0, the Python SDK has one line wrappers for the OpenAI Agents SDK, CrewAI, Google's Agent Development Kit, LlamaIndex, AutoGen and LangChain, and the TypeScript SDK adds the Vercel AI SDK. Each records every tool call, tool result and final answer as a signed, chained trail record. With <code>stamp="required"</code>, most of them stop a tool from running when its call could not be stamped.</p>`,
  faq: [
    ["Which frameworks?", "Python: OpenAI Agents SDK, CrewAI, Google ADK, LlamaIndex, AutoGen AgentChat 0.4 and later, and LangChain and LangGraph. TypeScript: Vercel AI SDK v5 and later, LangChain.js and the OpenAI Agents SDK."],
    ["Do I change my agent code?", "No. Each wrapper is a hook, plugin, callback or tool wrapper that the framework already supports."],
    ["Can it stop a tool from running?", "Yes, with stamp=\"required\", for every wrapper except AutoGen. AutoGen is recorded from its message stream, which cannot stop a tool before it runs; wrap the tool functions with signed_tool for that."],
    ["How do I check a trail?", "verify_trail in Python or verifyTrail in TypeScript, offline, with the agent's public key."],
  ],
  body: `
<h2>Python</h2>
${pre(PY_CODE)}
<p>Each writes the same signed trail format, so a trail from any framework checks with <code>verify_trail</code>. CrewAI's hooks are process wide: while installed they see every crew in the process.</p>

<h2>TypeScript: Vercel AI SDK</h2>
${pre(TS_CODE)}
<p>Each tool's <code>execute</code> is wrapped, so the call is signed before the tool runs. Tools without <code>execute</code> pass through.</p>

<h2>What gets signed</h2>
<ul>
<li>Every tool call and its arguments, every result or error, handoffs where the framework has them, and the final answer.</li>
<li>Each record names the previous one by hash, so a dropped or reordered record shows up.</li>
<li>Add <code>redactable=True</code> to sign digests instead of values, as in <a href="/blog/audit-ai-agents-without-exposing-pii-phi.html">auditing without PII</a>.</li>
</ul>
<p>Start with <code>pip install vernot</code> or <code>npx create-vernot-app my-agent --python</code>.</p>`,
};

const STORAGE_POST = {
  slug: "vernot-cloud-receipt-log-no-storage-limit",
  title: "No storage limit on the receipt log",
  seoTitle: "VERNOT Cloud receipt log: no storage ceiling, receipts kept at least 7 years",
  description: "VERNOT Cloud's receipt log no longer has a storage ceiling. Receipts and their proofs keep working and are kept at least 7 years. A repeat of the same message within 7 days returns the same receipt and is not billed.",
  summary: "Stamp as much as you need. Every receipt stays provable for 7 years.",
  date: d,
  tldr: `<p>The receipt log behind VERNOT Cloud now has no storage ceiling. Nothing changes in the API or the SDKs: receipts, inclusion proofs and checkpoints work as before, and receipts are kept at least 7 years. One thing you may notice: sending the same signed message again within 7 days returns the same receipt and is not billed. After 7 days it is stamped again as a new, billed stamp.</p>`,
  faq: [
    ["Do I need to change anything?", "No. The API and SDKs are the same."],
    ["How long are receipts kept?", "At least 7 years."],
    ["What happens if I send the same message twice?", "Within 7 days you get the same receipt back and it is not billed. After that it is a new stamp."],
  ],
  body: `
<h2>What changed</h2>
<p>The log used to hold its tree in one place with a fixed size. It now stores the tree in tiles in object storage, with hourly upkeep, so it can keep growing. Checkpoints, inclusion proofs and consistency proofs are computed the same way, so receipts you already hold keep verifying.</p>
<h2>Repeats</h2>
<p>A wire stamped twice within 7 days gets the original receipt, not a second entry, and counts once.</p>
<p>More: <a href="/blog/receipt-log-anchored-hourly-outside-timestamps.html">hourly anchoring</a> · <a href="${SITE.cloud}/pricing.html">pricing</a>.</p>`,
};


const AUDIT_PACK_POST = {
  slug: "ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence",
  title: "One zip for your auditor: the VERNOT Cloud audit pack",
  seoTitle: "AI agent audit evidence: an offline checkable pack mapped to EU AI Act, DORA and SOC 2",
  description: "Pick two dates in the VERNOT Cloud dashboard and download one zip: a PDF summary and every receipt in the range with proofs, signed checkpoints and outside timestamps. Hashes only, checkable offline. It supports evidence; it is not a certification.",
  summary: "Every receipt in a date range, with proofs and outside timestamps, in one zip an auditor can check offline.",
  date: d,
  tldr: `<p>In the VERNOT Cloud dashboard, open Audit log, pick From and To dates and click <b>Download audit pack</b>. You get one zip: a PDF summary, a bundle of every receipt stamped in those dates with inclusion proofs, signed checkpoints, consistency proofs and daily outside timestamps, a hash manifest and a README with offline checking steps. It holds hashes only, no message content. It maps the records to EU AI Act, DORA and SOC 2 areas they support evidence for. It is not a certification.</p>`,
  faq: [
    ["Does the pack make us compliant?", "No. It supports evidence for the record keeping and transparency controls it lists. It is not a certification, an audit opinion or legal advice, and your auditor decides what evidence is enough."],
    ["Does the auditor have to trust VERNOT?", "No. Every receipt, proof and checkpoint can be checked offline against public keys and outside timestamps. The README gives the steps."],
    ["Does it contain our messages?", "No. Hashes only."],
    ["Who can download it?", "Account owners and admins, from the dashboard. A pack covers up to 366 days."],
  ],
  body: `
<h2>What is in the zip</h2>
<ul>
<li>A PDF summary for the person reading it first.</li>
<li><code>bundle.json</code>: every receipt stamped in the range, each with its inclusion proof, plus signed checkpoints, consistency proofs between them and daily outside timestamps (RFC 3161 and OpenTimestamps).</li>
<li>A hash manifest of every file in the zip.</li>
<li>A README with the offline checking steps.</li>
</ul>

<h2>What it maps to</h2>
<p>Each row starts with "Supports evidence for" and also lists what the records do not show.</p>
<ul>
<li>EU AI Act: Articles 12, 19, 26(6) and 50(2).</li>
<li>DORA: Articles 9, 10, 17 and 28.</li>
<li>SOC 2: CC6.1, CC6.7, CC7.2, CC7.3 and PI1.5.</li>
</ul>

<h2>Why it holds up</h2>
<p>An auditor does not need to take our word for anything in the pack. Receipts check against our public keys, inclusion proofs tie each receipt to a signed checkpoint, consistency proofs show the log only grew, and the outside timestamps show when each checkpoint existed. All of it runs offline.</p>

<h2>Limits</h2>
<ul>
<li>It shows what was stamped. Messages your agents never stamped are not in it.</li>
<li>Hashes only: to show what a record said, you disclose that record yourself, for example with a <a href="/blog/prove-ai-agent-action-to-partner-offline.html">redactable trail</a>.</li>
<li>A very busy range comes in more than one pack.</li>
</ul>
<p>The audit pack is part of <a href="${SITE.cloud}/">VERNOT Cloud</a>, which opens ${SITE.cloudOpens}.</p>`,
};

export const POSTS_020 = [
{
  slug: "receipt-log-anchored-hourly-outside-timestamps",
  title: "Every hour, outside clocks date our receipt log",
  seoTitle: "Hourly anchoring of the VERNOT receipt log to RFC 3161 timestamp authorities and OpenTimestamps",
  description: "Every hour VERNOT Cloud hashes the receipt log's signed checkpoint and has outside timestamp services date it: two RFC 3161 authorities and OpenTimestamps. How to check one yourself, and what anchoring does not catch.",
  summary: "A stamp is timed by VERNOT Cloud. Every hour, outside timestamp services date the log it sits in, so we cannot quietly rewrite the past.",
  date: d,
  tldr: `<p>A VERNOT Cloud stamp carries our time. To stop that time resting on our word alone, every hour we hash the receipt log's current signed checkpoint, plus the revocation feed's, and send the hash to two public RFC 3161 timestamp authorities and to OpenTimestamps, which records it in Bitcoin. The tokens are public. Anyone can check that a checkpoint existed by a given hour, which means we cannot later rewrite history before it.</p>`,
  faq: [
    ["What is anchored?", "One statement per hour holding the receipt log's signed checkpoint and the revocation feed's. Only its SHA-256 goes to the outside services. No message, receipt or customer data."],
    ["Who dates it?", "Two public RFC 3161 timestamp authorities, with a spare if one fails, and OpenTimestamps calendars, which record the hash in Bitcoin."],
    ["What does an anchor prove?", "That this exact checkpoint existed by the time the authority signed. A receipt under that checkpoint was in the log by then, and we cannot fork the log before it without the fork showing."],
    ["What does it not catch?", "Timestamp authorities do not publish what they stamp, so two different logs anchored in the same hour are not caught by anchoring alone. Independent witnesses cosigning checkpoints close that gap."],
    ["Do I need VERNOT Cloud to check an anchor?", "No. The anchors are public, and openssl checks an RFC 3161 token offline."],
  ],
  body: `
<h2>Why anchor</h2>
<p>A stamp says when VERNOT Cloud saw a signed message, and the receipt log makes later edits visible. Both still rest on our clock and our keys. Anchoring adds clocks we do not run. Once an outside authority has dated a checkpoint, a receipt under it cannot be backdated past that hour, and we cannot swap in a different history before it.</p>

<h2>What happens every hour</h2>
<ul>
<li>We build one statement: the receipt log's signed checkpoint and the revocation feed's.</li>
<li>We send its SHA-256 to two RFC 3161 timestamp authorities, keyed to pinned certificates, with a spare if one fails.</li>
<li>We send the same hash to OpenTimestamps calendars, which commit it to Bitcoin.</li>
<li>We store the tokens and the <code>.ots</code> proof and publish them at <code>/v1/anchors</code>.</li>
</ul>

<h2>Check one yourself</h2>
${pre(ANCHOR_CHECK)}
<p>Step 2 prints <code>True</code> and step 3 prints <code>Verification: OK</code>. The token also shows the authority's time, within seconds of the checkpoint time.</p>

<h2>Limits</h2>
<ul>
<li>Two forks anchored in the same hour are not caught by anchoring alone, because timestamp authorities do not publish what they stamp. Outside witnesses cosigning our checkpoints close that.</li>
<li>Anchors are hourly. A receipt from the last hour is covered by the next anchor, not the last one.</li>
<li>An RFC 3161 token is only as good as the authority's key. We pin the certificates we expect and add the new one before an authority rotates.</li>
</ul>
<p>More: <a href="${SITE.cloud}/learn/signature-proves-who-not-when.html">a signature proves who, not when</a> · <a href="/blog/agent-receipts-proof-of-request-and-delivery.html">receipts</a>.</p>`,
},
  ...(has("provenance.ts") ? [PROVENANCE_POST] : []),
  ...(has("approval.ts") ? [APPROVAL_POST] : []),
  ...(inTree("kit/create-vernot-app/index.mjs") ? [CREATE_APP_POST] : []),
  ...(inTree("site/vernot/content/receipts.mjs") ? [VIEWER_POST] : []),
  ...(inTree("conformance/suite.json") ? [CONFORMANCE_POST] : []),
  ...(inTree("kit/vernot-py/vernot/crewai.py") && has("wrap/vercelAi.ts") ? [FRAMEWORKS_POST] : []),
  STORAGE_POST,
  ...(has("portal/auditPack.ts") ? [AUDIT_PACK_POST] : []),
  ...(has("receipts/witness.ts") && process.env.WITNESSES === "1" ? [WITNESS_POST] : []),
];
