// Claims follow the READMEs and tests of kit/vernot-{py,pi,flowise,activepieces,dify,actions,extension} and src/vernot/wrap/kaiban.ts.
import { SITE } from "../site.mjs";
import { pre, post, rows } from "./_shared.mjs";

const PY = `from haystack.components.agents import Agent
from vernot import Vernot, load_or_create_identity, public_record
from vernot.haystack import vernot_tools
from vernot.trail import Trail

me = load_or_create_identity()
trail = Trail(Vernot(me, [public_record(me)]), path="trail.jsonl")
agent = Agent(chat_generator=llm, tools=vernot_tools([refund], trail))`;

const KAIBAN = `import { Trail, vernotKaibanTools } from "@vernotprotocol/sdk";

const agent = new Agent({ name, role, goal, background,
  tools: vernotKaibanTools([search, refund], trail) });`;

const CHATBASE = `import { chatbaseActions } from "@vernotprotocol/actions";

const handle = chatbaseActions({
  identity, secret, onRecord: save,
  actions: { issue_refund: ({ orderId }) => refund(orderId) },
});
export default { fetch: handle };`;

const ATTIO = `import { attioWebhook } from "@vernotprotocol/actions";

const handle = attioWebhook({ identity, secret, onRecord: save });`;

const LANGFLOW = `mkdir -p components/vernot
echo "from vernot.langflow import VernotSignedTools" > components/vernot/signed_tools.py
langflow run --components-path components`;

const table = (head, list) => `<div class="scroll"><table>
<thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>
${list.map(([a, ...r]) => `<tr><th scope="row">${a}</th>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;

export default {
  slug: "signed-tool-calls-haystack-dify-flowise-langflow-pi",
  title: "Signed tool calls for Haystack, Dify, Flowise, Langflow, Pi and 10 more",
  seoTitle: "Sign AI agent tool calls in Haystack, Dify, Flowise, Langflow, DSPy, smolagents and Pi",
  description: "Fifteen more places to sign what an AI agent did: Python frameworks, no-code builders, the Pi coding agent, Chatbase, Attio and a Chrome extension.",
  summary: "One signed record per tool call, in fifteen more tools. What each one signs, whether it can stop a call, and how we tested it.",
  date: "2026-12-24",
  tldr: `<p>VERNOT signs an AI agent's tool calls and results with a key you hold, so anyone can check later that the record was not edited. It now works in fifteen more tools. You can install all of them today.</p>
${rows([
    ["Python frameworks", "Haystack, smolagents, DSPy, Instructor, Upsonic, Letta"],
    ["TypeScript and coding agents", "KaibanJS, Pi"],
    ["No-code builders", "Flowise, Langflow, Dify, Activepieces"],
    ["Hosted services", "Chatbase custom actions, Attio webhooks"],
    ["Your browser", "A Chrome extension that signs the text of a chat or page"],
  ])}`,
  faq: [
    ["Can I install these today?", "Yes, all of them: from PyPI, npm, Dify's marketplace or the Chrome Web Store."],
    ["Can they stop a tool call?", "Most can refuse a call that could not be signed or stamped, because they sign before the tool runs. Letta's own server-side tools, Attio events and the Chrome extension only record. None of them judges whether a call is a good idea; that is what agent controls are for."],
    ["Do I need VERNOT Cloud?", "No. Signing and checking are free and need no account. VERNOT Cloud adds a receipt that a record existed at a given time, from a log you do not run."],
    ["Did you test them with live models?", "No. We ran the real frameworks and tools with scripted models, so a test gives the same result every time. For Chatbase and Attio we used requests made from their public documentation, not live accounts."],
    ["Are these official plugins?", "No. They are made by Cipher & Row. The projects named here have not reviewed or endorsed them."],
  ],
  body: `
<h2 id="python">Python frameworks</h2>
<p>Install <code>vernot</code> with the name of your framework: <code>haystack</code>, <code>smolagents</code>, <code>dspy</code>, <code>instructor</code>, <code>upsonic</code> or <code>letta</code>.</p>
${pre(`pip install "vernot[haystack]"`)}
<p>For Haystack, smolagents, DSPy and Upsonic you wrap the tools, or the agent, and keep the rest of your code. The call is signed before the tool runs and its result after.</p>
${pre(PY)}
${table(["Tool", "What is signed", "Good to know"], [
    ["Haystack", "Each tool call and result", "<code>vernot_tools</code>"],
    ["smolagents", "Each tool call and result", "<code>vernot_agent</code>. Local runs only; it refuses a remote executor, where the wrapped tools would not be the ones that run"],
    ["DSPy", "Each tool call and result", "<code>vernot_tools</code>, for <code>dspy.ReAct</code>"],
    ["Upsonic", "Each tool call and result", "<code>vernot_tools</code>"],
    ["Instructor", "Each request, and the answer after it passed your schema", "<code>vernot_instructor</code>. There are no tools here, so it signs the extraction itself"],
    ["Letta", "Tool calls and results from the server's reply", "<code>VernotLetta</code>. Letta runs its tools on its own server, so these are signed after the fact. Tools your process runs are signed first"],
  ])}

<h2 id="kaibanjs">KaibanJS</h2>
<p>Wrap the tools you give an agent. Every tool call the team makes goes into one trail. It is in the TypeScript SDK.</p>
${pre("npm i @vernotprotocol/sdk kaibanjs")}
${pre(KAIBAN)}

<h2 id="pi">The Pi coding agent</h2>
<p>An extension signs every bash command, file edit and MCP call Pi makes, one trail per session. A call that cannot be signed never runs. With <code>VERNOT_STAMP=required</code>, neither does one that could not be stamped, and the model is told why. Type <code>/vernot</code> to check the session's trail.</p>
${pre("pi install npm:@vernotprotocol/pi")}

<h2 id="builders">Flowise, Langflow, Dify and Activepieces</h2>
<p>These come in two shapes. A <b>node between the tools and the agent</b> signs every call on its way through. A <b>step in the workflow</b> signs the one call you give it: after a tool it records, and before a tool, with a stamp required, it stops the flow when the call cannot be stamped.</p>
${table(["Builder", "Between tools and agent", "As a step", "Install"], [
    ["Flowise", "Yes, in chatflows", "Yes, in agentflows", "Self-hosted only. Copy the files of <code>@vernotprotocol/flowise</code> into it and restart"],
    ["Langflow", "Yes", "No", "The commands below"],
    ["Dify", "No", "Yes", 'From the <a href="https://marketplace.dify.ai/plugin/cipherandrow/vernot">Dify marketplace</a>'],
    ["Activepieces", "No", "Yes", "Settings, My Pieces, Install Piece: <code>@vernotprotocol/piece-vernot</code>"],
  ])}
<p>For Langflow, install <code>vernot[langflow]</code> beside it, then add the component:</p>
${pre(LANGFLOW)}
<p>Building in n8n? It has ${post("n8n-ai-agent-signed-tool-calls-vernot-cloud", "a node of its own")}.</p>

<h2 id="hosted">Chatbase and Attio</h2>
<p>These run on their own servers, so there is nothing to wrap there. The place to sign is where they call yours. One package has both handlers.</p>
${pre("npm i @vernotprotocol/actions")}
<p>A Chatbase custom action calls a URL of yours. This handler checks the shared secret, signs the call, runs your function, signs the answer and sends it back. Your own API keys stay on your server.</p>
${pre(CHATBASE)}
<p>Attio sends a webhook when something changes in your CRM. This handler checks Attio's signature, then signs the event as it arrived, once, even when Attio sends it again. You keep a record of who changed what that shows any later edit. It cannot stop a change.</p>
${pre(ATTIO)}

<h2 id="extension">A Chrome extension</h2>
<p><a href="https://chromewebstore.google.com/detail/vernot-sign-what-this-pag/cejgdbobhblbmoklkdnfbeeofdldhloh">Add it from the Chrome Web Store</a>. It is for the chats no code of yours touches. Click the button, sign the whole page or only the text you selected, and download a small file. If one word of the copy changes later, the check fails. Nothing leaves your computer, and the extension reads a page only when you click it.</p>
<p>Be clear about what that shows. The copy has not changed since it was signed, and which key signed it. It does not show that the site really said it, because the person signing could have edited the page first, and the time is their own computer's clock.</p>

<h2 id="tested">How we tested</h2>
<ul>
<li><b>Haystack, smolagents, DSPy, Instructor, Upsonic, Letta, KaibanJS, Langflow:</b> the real packages, with scripted models or server replies.</li>
<li><b>Pi:</b> the real command line tool with a scripted model, including a command that was blocked because its stamp was refused.</li>
<li><b>Flowise:</b> a real server lists both nodes; the agent and the agentflow step ran signed tools.</li>
<li><b>Dify:</b> packaged with Dify's own tool and run in its local plugin runner, not inside a full Dify server.</li>
<li><b>Activepieces:</b> run with its real piece framework, not inside a full server.</li>
<li><b>Chatbase and Attio:</b> requests made from their public documentation, not live accounts.</li>
<li><b>Chrome extension:</b> loaded in a real Chromium, where it signed a page, checked the file, and refused it after one amount was changed.</li>
</ul>
<p class="next"><a href="/integrations.html">See every integration →</a></p>`,
};
