// Guide, post and crawler lines for connecting VERNOT Cloud from a chat: approving adds the agent and its first receipt.
// ON since package 0.7.9, the first with vernot_receipt_create. CHAT_SETUP=0 takes the guide, the post and every mention out again.
// DATE is the day 0.7.9 came out. Facts follow kit/vernot-mcp/src/connect.ts and receipt.ts, and harness/agent-setup/first-time.mjs.
import { SITE } from "./site.mjs";

export const CHAT_SETUP_ON = process.env.CHAT_SETUP !== "0";
/** The day 0.7.9 came out: What's new uses it too. */
export const DATE = process.env.CHAT_SETUP_DATE || "2026-12-31";
if (CHAT_SETUP_ON && !/^\d{4}-\d{2}-\d{2}$/.test(DATE)) throw new Error("CHAT_SETUP is on without a release date: set DATE in content/chat-setup.mjs, or CHAT_SETUP_DATE for a trial build");

const pre = s => `<pre><code>${s}</code></pre>`;
const SLUG = "connect-claude-first-receipt-ai-agent", GUIDE = "connect-from-a-chat.html";
const ADD = "claude mcp add --scope user vernot -- npx -y @vernotprotocol/mcp@latest";
const GATEWAY = `${SITE.cloud}/agent-controls/quick-start.html`;

const FAQ = [
  ["What does pressing Approve do?", "It makes an API key for that computer, adds the chat as an agent on your account, and makes one receipt for a short test message. The page lists all three before you press. If it cannot add the agent, for example because its name is taken, the page says so and only connects."],
  ["Does the first receipt cost anything?", "On Live it counts as 1 receipt in your plan's monthly amount. On Test it is free."],
  ["Does the chat make receipts on its own?", "No. Your agent makes one when you ask, or when you have agreed a rule for when."],
  ["Does VERNOT Cloud see my messages?", "No, not with the default setting. Your computer sends a fingerprint of the message and its signature. The message stays with you, saved next to its receipt in ~/.vernot/receipts. Keep that folder, because we cannot give the message back."],
  ["Does stamping a file upload it?", "No. The file is read on your computer. Its name and fingerprint are signed there, and VERNOT Cloud gets only a fingerprint of that signed record and the signature. The record is saved beside the file."],
  ["Is my agent protected once it is connected?", "No. Connecting lets you see the agent, stop its receipts and prove what it signed. To check its tool calls before they run, put the VERNOT Cloud gateway in front of its tools. Only calls sent through the gateway are covered."],
  ["Can the agent approve itself?", "No. A person signs in, accepts the terms and presses Approve in the browser. The chat has no tool that does any of that, and it never shows the API key."],
  ["Can I connect without adding an agent?", "Yes. Tell the chat to only connect. It gives you a new link, and that page offers only the connection."],
];
const RECEIPTS = `<p>Signing a message and getting a receipt are two steps. <code>vernot_sign</code> signs on your computer and makes no receipt. <code>vernot_receipt_create</code> signs the message, or takes one you signed before, and gets one receipt with a time and a place in the log. The same signed message never counts twice.</p>`;

const FILES = `<p>The chat reads the file on your computer, signs its name and fingerprint, and gets one receipt. The record is saved beside it as <code>offer.pdf.vernot-record.json</code>, and the file itself is never sent. Change one character of the file and it no longer matches the record. Stamp the same file again and you get the receipt it already has, at no charge.</p>
<p>To let someone else check it, send them the file and its record. They run <code>vernot verify record</code> from <code>@vernotprotocol/sdk</code> with your agent's public key, and need no account.</p>`;
const STARTER = `<p>Building an agent of your own? This makes a small working one in a new folder, with the sign in the chat just saved:</p>
${pre("npx create-vernot-app my-agent --cloud")}
<p>It adds an agent of its own, and its first run makes a few receipts. Add <code>--python</code> for Python.</p>`;

export const chatSetupPage = {
  path: GUIDE, side: true,
  title: "Connect VERNOT Cloud from a chat",
  seoTitle: "Connect Claude to VERNOT Cloud and get a first signed receipt | VERNOT",
  description: "Add the VERNOT MCP server to Claude Code or another MCP client, press Approve once, and get a named agent with its first tamper-evident receipt. No key to copy.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Connect from a chat"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>Connect VERNOT Cloud from a chat</h1>
<p class="lede">Press Approve once. Your chat becomes a named agent on your account, with a first tamper-evident receipt you can open.</p>

<h2 id="add">1. Add the MCP server</h2>
<p>You need package version 0.7.9 or newer. For Claude Code:</p>
${pre(ADD)}
<p>Other MCP clients start the same command: <code>npx -y @vernotprotocol/mcp@latest</code>. The <a href="/sdks.html#mcp">MCP server guide</a> has the settings for each one. You need Node.js.</p>

<h2 id="connect">2. Ask it to connect</h2>
${pre("Connect VERNOT Cloud.")}
<p>The chat shows a link and a code. Open the link and sign in, or sign up free with your email.</p>

<h2 id="approve">3. Check the code and press Approve</h2>
<p>The page shows the same code as your chat, and what that computer will do:</p>
<ul>
<li>Get an API key, so the chat can show and stop your agents. The key is saved on that computer and never shown in the chat. It lasts 90 days.</li>
<li>Add the chat as an agent, with a name such as <code>claude-code-7f3a2c</code>. To choose your own name, tell the chat before you open the link.</li>
<li>Sign a test message and make its first receipt, which counts as 1 receipt in your plan.</li>
</ul>
<p>Pick <strong>Live</strong> for real work or <strong>Test</strong> to try it. Test has its own agents, keys and receipts, and they are free.</p>
<p>Never approve from a link someone else sent you. Then go back to the chat and say you approved it.</p>

<h2 id="see">4. See your agent and its receipt</h2>
<p>Both are in your dashboard. You can also ask in the chat: "show my agents". Each answer about your account names the account and says Live or Test, so two connections are easy to tell apart.</p>

<h2 id="files">Stamp a file</h2>
${pre('Stamp this file: offer.pdf')}
${FILES}

<h2 id="receipts">Make a receipt for a message</h2>
${pre('Make a receipt for "Order 40 units of SKU 1182".')}
${RECEIPTS}

<h2 id="code">Add it to your own code</h2>
${STARTER}

<h2 id="protect">Connected is not protected</h2>
<p>After connecting, the chat tells you that nothing checks its tool calls yet, and offers to set up a gateway. The gateway applies your rules, holds calls for your approval and refuses the calls of an agent you stopped. It needs an approval of its own. Read <a href="${GATEWAY}">how the gateway works</a>.</p>

<h2 id="tested">How it was tested</h2>
<p>We ran the whole path as a new person on a local copy of VERNOT Cloud: sign up, terms, approval, first receipt, a stamped file, the starter app and gateway setup, on Live and on Test. We ran it in the real Claude Code too. A script chose the tools in place of a live model.</p>
__FAQ__
<p class="next"><a href="/agent-setup.html">Next: add signing to your own agent →</a></p>`,
};

export const CHAT_SETUP_POSTS = CHAT_SETUP_ON ? [
{
  slug: SLUG,
  title: "Connect Claude to VERNOT Cloud and leave with a receipt",
  seoTitle: "Connect Claude and get a signed receipt for your AI agent | VERNOT",
  description: "One approval now connects Claude to VERNOT Cloud, adds it as a named agent and makes its first tamper-evident receipt. What the page asks, and what stays on your computer.",
  summary: "Connecting used to end at \"connected\". Now one approval leaves you with an agent and a receipt you can open.",
  date: DATE,
  tldr: `<p>Add the VERNOT MCP server to Claude Code or another MCP client and say "connect VERNOT Cloud". When you press Approve, the chat is added to your account as an agent and gets its first tamper-evident receipt. The page says so before you press. The receipt counts as 1 in your plan, and the message stays on your computer.</p>`,
  faq: FAQ,
  body: `
<h2>Connected to what?</h2>
<p>Connecting a chat to VERNOT Cloud was easy, and then nothing happened. You had an API key, an empty list of agents and no receipts. To get further you had to know that signing makes no receipt, and that connecting does not add an agent. A new user should not have to know that.</p>

<h2>One approval, three things</h2>
<p>The approval page now lists what that computer will do: get an API key, add the chat as an agent, and make one receipt for a test message. Press Approve, go back to the chat, and the agent and its receipt are in your dashboard.</p>
<p>We put this on the page and not only in the chat, because the page is where a person decides. The server hands the chat that permission only if the page showed it. If the name is taken, or a person stopped that agent before, the page says that approving will only connect.</p>

<h2>A tool for receipts</h2>
${RECEIPTS}
<h2>"Stamp this file"</h2>
${FILES}
<p>Every Live receipt counts in your plan, so the chat does not make them on its own. You ask for one, or agree a rule for when.</p>
<p>The message is saved on your computer before anything is sent. If the connection drops and the answer is lost, asking again with the same signed message gets the same receipt, not a second one.</p>

<h2>Connected is not protected</h2>
<p>A receipt proves what an agent signed. It does not check what the agent is about to do. So the chat now says it plainly: "Connected, but not protected yet". It then offers to set up a gateway, which can apply your rules, hold calls for your approval and block calls after a stop. That is your choice, with an approval of its own.</p>

<h2>Which account is this?</h2>
<p>People have more than one connection, sometimes on different accounts. Answers about your account now name it and say Live or Test.</p>

<p>The approval page now has a Live and Test switch as well. Test has its own agents, keys and receipts, and they are free.</p>

<h2>Then your own agent</h2>
${STARTER}

<h2>Limits</h2>
<ul>
<li>Only calls sent through a gateway are checked before they run.</li>
<li>The signing key is on the same computer as the chat. A receipt shows that this key signed the message. It does not show who was at the keyboard.</li>
<li>VERNOT Cloud never has the message by default. If you lose the saved file, the receipt remains but nobody can show what it was for.</li>
<li>A stamped file shows who signed which bytes, and when. It does not show that what the file says is true.</li>
<li>We tested the path on a local copy of VERNOT Cloud, in the real Claude Code, with a script in place of a live model.</li>
</ul>
<h2>Try it</h2>
${pre(ADD)}
<p>Then say "connect VERNOT Cloud".</p>
<p class="next"><a href="/${GUIDE}">Next: the step by step guide →</a></p>`,
},
] : [];

/** Said in llms.txt and llms-cloud.txt while the switch is on. */
export const CHAT_SETUP_LINE = CHAT_SETUP_ON ? ` Approving vernot_cloud_connect also adds the chat as an agent and makes one receipt, which counts in the plan; the page says so first. vernot_receipt_create makes one receipt when the person asks, for a message or for files ("stamp this file"; files are never uploaded): vernot_sign alone makes none. Connecting does not protect an agent: offer vernot_gateway_setup and wait for a yes. Guide: ${SITE.url}/${GUIDE.replace(".html", ".md")}` : "";
