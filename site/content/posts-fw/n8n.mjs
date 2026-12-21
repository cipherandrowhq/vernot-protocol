// Claims follow kit/vernot-n8n (README.md, nodes/Vernot/Vernot.node.ts, test/vernot.node.test.ts). A private draft: not published.
import { SITE } from "../site.mjs";
import { d, pre, PILOT, rows } from "./_shared.mjs";

const ROWS = [
  ["Tool name, arguments, result", "Each item's tool call and result, signed with the agent's key into a hash chained record"],
  ["Credential left empty", "Signing and a checked trail only. Free, no account"],
  ["Vernot Cloud API key set", "The node registers the agent's public key, then stamps each record and returns the receipt in the item"],
  ["Stop If Stamping Fails", "Fails the item when a record could not be stamped, so the nodes after it do not run"],
  ["Item output", "A <code>vernot</code> field: trail id, signer, <code>verified</code>, and per record its kind, sequence number, hash and stamp"],
];

const CODE = `{
  "toolName": "issue_refund",
  "toolArguments": "={{ JSON.stringify($json.arguments) }}",
  "toolResult":    "={{ JSON.stringify($json.result) }}"
}`;

export default {
  slug: "n8n-ai-agent-signed-tool-calls-vernot-cloud",
  title: "An n8n node that signs and stamps your AI agent's tool calls",
  seoTitle: "n8n community node: signed tool calls and Vernot Cloud receipts for AI agents",
  description: "An n8n community node (private draft) that signs an AI agent's tool call and result with Vernot, checks the chain, and stamps it with Vernot Cloud. Seven offline tests; not yet run in n8n.",
  summary: "Put one node after the step that ran a tool, and the item carries a signed record and a receipt from a log you do not run.",
  date: d,
  tldr: `<p>The <code>n8n-nodes-vernot</code> package adds one node to n8n. Give it a tool name, the arguments and the result, and it signs the call and the result with the agent's own post-quantum key, checks the chain, and adds a <code>vernot</code> field to the item. Add a <a href="${SITE.cloud}/">Vernot Cloud</a> API key to the credential and each record is also stamped by a receipt log you do not run, so a customer or auditor can check it without your workflow's logs. Without a key it signs and checks for free, no account. It is a private draft: not on npm, not submitted to n8n, and not yet run inside a real n8n.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need Vernot Cloud?", "No. Signing and checking a trail is free and needs no account. Vernot Cloud adds the receipt, a stamp from a log you do not run."],
    ["Can it block a tool call that could not be stamped?", "Not by itself. The node runs after the tool, so it records what happened. Stop If Stamping Fails stops the nodes that come after it. To refuse a call before the tool runs, use a wrapper such as vernotTools in the Vercel AI SDK."],
    ["Where is the signing key kept?", "In the file named in the credential's Agent Key File, created on first run. Keep it on a persistent volume, or the agent looks like a new one after every restart."],
    ["What does Vernot Cloud receive?", "The agent's public key with a proof of possession, then for each record a digest and its signature. Not your arguments or results."],
    ["Does it work on n8n Cloud?", "Not tested. It writes a key file, so it is meant for self-hosted n8n."],
  ],
  body: `
<h2>What it does</h2>
<p>n8n workflows call tools and APIs for an AI agent, and the run history stays in your own n8n. This node turns one tool call into a record someone else can check: a signed call, a signed result chained to it, and with Vernot Cloud a receipt for each. A person who gets the record and the agent's public key can verify it offline.</p>
<p>Fill in three fields on the node, after the step that ran the tool:</p>
${pre(CODE)}
<p>The package includes an example workflow, <code>kit/vernot-n8n/examples/refund-agent-workflow.json</code>, with stand-ins for the agent's tool call and the tool.</p>

<h2>Why add Vernot Cloud</h2>
<p>A signed record shows who signed what and that it was not reordered. It cannot show when, because the signer holds the clock. A Vernot Cloud receipt is a stamp from a log run by someone else. <a href="${SITE.cloud}/">Get a Vernot Cloud key at cipherandrow.com</a>, put it in the Vernot API credential, and the node registers the agent's public key and stamps each record. Stamps are blind: Vernot Cloud sees a digest and a signature, not the arguments.</p>

<h2>How we tested it</h2>
<p>Seven tests run offline with Node's test runner, against a hand-made n8n execution context and a fake Vernot Cloud: a call and result are signed and the trail verifies, the item's own data passes through, a call with no result is reported as unanswered, the same key file gives the same signer on the next run, with an API key the key is registered and each record stamped, a refused stamp fails the item (or is reported when Continue On Fail is on), and bad JSON names its field. The package also compiles with TypeScript, and the built files load with <code>require</code>.</p>

<h2>Limits</h2>
<ul>
<li>Not run inside a real n8n: loading the package, the editor, importing the example workflow. Not run against the live Vernot Cloud service.</li>
<li>It signs after the tool ran, so it records and cannot stop the tool.</li>
<li>Each item is its own trail. It does not chain separate n8n executions together, and it does not sit inside the AI Agent node: you pass it the tool call.</li>
<li>The SDK is ES module only and n8n loads nodes as CommonJS, so the node loads it with a dynamic <code>import()</code>. Checked on Node 22 only.</li>
<li>A private draft: not published to npm and not submitted to the n8n community nodes list.</li>
</ul>
${PILOT}`,
};
