// Claims follow kit/vernot-n8n (README.md, nodes/Vernot/Vernot.node.ts, test/vernot.node.test.ts).
import { SITE } from "../site.mjs";
import { d, pre, PILOT, rows } from "./_shared.mjs";

const ROWS = [
  ["Tool name, arguments, result", "Each item's tool call and result, signed with your agent's key into a hash chained record"],
  ["Credential left empty", "Signing and a checked trail only. Free, no account"],
  ["VERNOT Cloud API key set", "The node registers the agent's public key, then stamps each record and returns the receipt in the item"],
  ["Stop If Stamping Fails", "Fails the item when a record could not be stamped, so the nodes after it do not run"],
  ["Item output", "A <code>vernot</code> field: trail id, signer, <code>verified</code>, and per record its kind, sequence number, hash and stamp, plus the signed records and the public key to keep"],
];

const CODE = `{
  "toolName": "issue_refund",
  "toolArguments": "={{ JSON.stringify($json.toolInput) }}",
  "additionalOptions": {
    "toolResult":  "={{ JSON.stringify($json.result) }}"
  }
}`;

const KEY = `npm i @vernotprotocol/sdk
node --input-type=module -e "import('@vernotprotocol/sdk').then((v) => v.loadOrCreateIdentity('agent-key.json'))"`;

export default {
  slug: "n8n-ai-agent-signed-tool-calls-vernot-cloud",
  title: "An n8n node that signs and stamps your AI agent's tool calls",
  seoTitle: "n8n community node: signed tool calls and VERNOT Cloud receipts for AI agents",
  description: "An n8n community node that signs an AI agent's tool call and result, checks the chain, and can stamp it with VERNOT Cloud. Free, MIT, and on npm now.",
  summary: "Put one node after the step that ran a tool, and the item carries a signed record and a receipt from a log you do not run.",
  date: d,
  tldr: `<p>The <code>n8n-nodes-vernot</code> package adds one node to n8n. Give it a tool name, the arguments and the result, and it signs the call and the result with the agent's own post-quantum key, checks the chain, and adds a <code>vernot</code> field to the item. Add a <a href="${SITE.cloud}/">VERNOT Cloud</a> API key to the credential and each record is also stamped by a receipt log you do not run, so a customer or auditor can check it without your workflow's logs. Without a key it signs and checks for free, no account. Install it on a self-hosted n8n from Settings, Community nodes.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need VERNOT Cloud?", "No. Signing and checking a trail is free and needs no account. VERNOT Cloud adds the receipt, a stamp from a log you do not run."],
    ["Can it block a tool call that could not be stamped?", "Yes, if you put the node before the tool. Leave Result out and turn on Stop If Stamping Fails, which needs a VERNOT Cloud key: when the call cannot be stamped the workflow stops there. After the tool, the node only records what happened."],
    ["Where is the signing key kept?", "In n8n's own credential store. You make the key on your machine and paste it into the VERNOT API credential. The node reads no files and no environment variables."],
    ["What does VERNOT Cloud receive?", "The agent's public key with a proof of possession, then for each record a digest and its signature. Not your arguments or results."],
    ["Does it work on n8n Cloud?", "This node does not, because n8n Cloud only takes community nodes that n8n has verified, and this one is not verified yet. For n8n Cloud, sign in to VERNOT Cloud, open Get started and pick n8n. You get a ready made workflow with limits and receipts, and there is nothing to install."],
  ],
  body: `
<h2>What it does</h2>
<p>n8n workflows call tools and APIs for an AI agent, and the run history stays in your own n8n. This node turns one tool call into a record someone else can check: a signed call, a signed result chained to it, and with VERNOT Cloud a receipt for each. A person who gets the record and the agent's public key can verify it offline.</p>
<h2>Set it up</h2>
<p>In n8n, open <b>Settings</b>, <b>Community nodes</b>, choose <b>Install</b> and enter <code>n8n-nodes-vernot</code>. Then make a key on your own machine and keep the file:</p>
${pre(KEY)}
<p>Add a <b>VERNOT API</b> credential and paste the text of <code>agent-key.json</code> into <b>Agent Key</b>. The <b>Test</b> button checks it.</p>
<p>After the step that ran the tool, fill in the tool name and the arguments, then add <b>Result</b> under <b>Additional Options</b>:</p>
${pre(CODE)}
<p>In version 0.1.3 and older, Result and Stop If Stamping Fails sit beside the other fields. Workflows made with those versions keep working after an update.</p>
<p>Do not name the field <code>arguments</code>: n8n refuses any expression that reads a field with that name. The arguments and the result must be JSON, so wrap plain text in <code>JSON.stringify</code> as above. The package has two example workflows, one with the node after the tool and one with it before.</p>

<h2>Why add VERNOT Cloud</h2>
<p>A signed record shows who signed what and that it was not reordered. It cannot show when, because the signer holds the clock. A VERNOT Cloud receipt is a stamp from a log run by someone else. <a href="${SITE.cloud}/">Get a VERNOT Cloud key at cipherandrow.com</a>, put it in the VERNOT API credential, and the node registers the agent's public key and stamps each record. Stamps are blind: VERNOT Cloud sees a digest and a signature, not the arguments.</p>

<h2>How we tested it</h2>
<p>We installed the node in n8n 1.123.112 and 2.50.19 and ran both example workflows. The first signed a call and its result and checked the chain. The second, with a stamp required that could not be had, stopped before the tool ran. In 2.50.19 we also checked the node, its credential and the connection test in the editor.</p>
<p>Nineteen more tests run offline, with a stand-in for VERNOT Cloud. They cover signing, bad keys, expressions and a stamping service that is down. n8n's own package checker passes.</p>

<h2>Limits</h2>
<ul>
<li>This node needs a self hosted n8n. On n8n Cloud, use the ready made workflow from your VERNOT Cloud dashboard.</li>
<li>Not tested: stamping with the live VERNOT Cloud service from inside n8n.</li>
<li>Each item is its own trail. It does not chain separate n8n runs together.</li>
<li>It signs the tool calls you pass to it, not the ones inside the AI Agent node.</li>
<li>n8n has not verified it yet, so you install it by name.</li>
</ul>
${PILOT}`,
};
