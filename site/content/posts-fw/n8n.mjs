// Claims follow kit/vernot-n8n (README.md, nodes/Vernot/Vernot.node.ts, test/vernot.node.test.ts). Not published.
import { SITE } from "../site.mjs";
import { d, pre, PILOT, rows } from "./_shared.mjs";

const ROWS = [
  ["Tool name, arguments, result", "Each item's tool call and result, signed with the agent's key into a hash chained record"],
  ["Credential left empty", "Signing and a checked trail only. Free, no account"],
  ["VERNOT Cloud API key set", "The node registers the agent's public key, then stamps each record and returns the receipt in the item"],
  ["Stop If Stamping Fails", "Fails the item when a record could not be stamped, so the nodes after it do not run"],
  ["Item output", "A <code>vernot</code> field: trail id, signer, <code>verified</code>, and per record its kind, sequence number, hash and stamp, plus the signed records and the public key to keep"],
];

const CODE = `{
  "toolName": "issue_refund",
  "toolArguments": "={{ JSON.stringify($json.toolInput) }}",
  "toolResult":    "={{ JSON.stringify($json.result) }}"
}`;

export default {
  slug: "n8n-ai-agent-signed-tool-calls-vernot-cloud",
  title: "An n8n node that signs and stamps your AI agent's tool calls",
  seoTitle: "n8n community node: signed tool calls and VERNOT Cloud receipts for AI agents",
  description: "An n8n community node that signs an AI agent's tool call and result, checks the chain, and can stamp it with VERNOT Cloud. Run inside a real n8n; not released yet.",
  summary: "Put one node after the step that ran a tool, and the item carries a signed record and a receipt from a log you do not run.",
  date: d,
  tldr: `<p>The <code>n8n-nodes-vernot</code> package adds one node to n8n. Give it a tool name, the arguments and the result, and it signs the call and the result with the agent's own post-quantum key, checks the chain, and adds a <code>vernot</code> field to the item. Add a <a href="${SITE.cloud}/">VERNOT Cloud</a> API key to the credential and each record is also stamped by a receipt log you do not run, so a customer or auditor can check it without your workflow's logs. Without a key it signs and checks for free, no account. It has run inside a real self-hosted n8n. It is not on npm yet, and not submitted to n8n.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need VERNOT Cloud?", "No. Signing and checking a trail is free and needs no account. VERNOT Cloud adds the receipt, a stamp from a log you do not run."],
    ["Can it block a tool call that could not be stamped?", "Yes, if you put the node before the tool. Leave Result empty and turn on Stop If Stamping Fails, which needs a VERNOT Cloud key: when the call cannot be stamped the workflow stops there. After the tool, the node only records what happened."],
    ["Where is the signing key kept?", "In the file named in the credential's Agent Key File, created on first run. Keep it on a persistent volume, or the agent looks like a new one after every restart."],
    ["What does VERNOT Cloud receive?", "The agent's public key with a proof of possession, then for each record a digest and its signature. Not your arguments or results."],
    ["Does it work on n8n Cloud?", "Not tested. It writes a key file, so it is meant for self-hosted n8n."],
  ],
  body: `
<h2>What it does</h2>
<p>n8n workflows call tools and APIs for an AI agent, and the run history stays in your own n8n. This node turns one tool call into a record someone else can check: a signed call, a signed result chained to it, and with VERNOT Cloud a receipt for each. A person who gets the record and the agent's public key can verify it offline.</p>
<p>Fill in three fields on the node, after the step that ran the tool:</p>
${pre(CODE)}
<p>Do not name the field <code>arguments</code>: n8n refuses any expression that reads a field with that name. The package has two example workflows, one with the node after the tool and one with it before.</p>

<h2>Why add VERNOT Cloud</h2>
<p>A signed record shows who signed what and that it was not reordered. It cannot show when, because the signer holds the clock. A VERNOT Cloud receipt is a stamp from a log run by someone else. <a href="${SITE.cloud}/">Get a VERNOT Cloud key at cipherandrow.com</a>, put it in the Vernot API credential, and the node registers the agent's public key and stamps each record. Stamps are blind: VERNOT Cloud sees a digest and a signature, not the arguments.</p>

<h2>How we tested it</h2>
<p>We installed the node in n8n 2.50.18 on Node 24, imported both example workflows and ran them from the command line. The first signed a call and its result and checked the chain. The second, with no API key and a stamp required, stopped before the tool ran.</p>
<p>Eight more tests run offline with Node's test runner, against a hand-made n8n execution context and a fake VERNOT Cloud: a call and result are signed and the trail verifies, the item's own data passes through, a call with no result is reported as unanswered, the same key file gives the same signer on the next run, with an API key the key is registered and each record stamped, a refused stamp fails the item (or is reported when Continue On Fail is on), and bad JSON names its field. The package also compiles with TypeScript, and the built files load with <code>require</code>.</p>

<h2>Limits</h2>
<ul>
<li>Not tested: the n8n editor screens, the live VERNOT Cloud service from inside n8n, or n8n Cloud.</li>
<li>Each item is its own trail. It does not chain separate n8n executions together, and it does not sit inside the AI Agent node: you pass it the tool call.</li>
<li>The SDK is ES module only and n8n loads nodes as CommonJS, so the node loads it with a dynamic <code>import()</code>.</li>
<li>Not on npm yet, and not submitted to the n8n community nodes list.</li>
</ul>
${PILOT}`,
};
