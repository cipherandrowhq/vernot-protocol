// Post for connecting a coding agent to VERNOT Cloud. Built only with AGENT_SETUP_POST=1: it describes connecting from the dashboard, not yet the one prompt on the Cloud page (connect-your-agent.html).
// Facts follow src/vernot/setup, src/vernot/mcp/setupTools.ts and kit/vernot-mcp/src/cli/setup.ts.
import { SITE } from "./site.mjs";

export const CONNECT_AGENT_POSTS = process.env.AGENT_SETUP_POST === "1" ? [
{
  slug: "connect-coding-agent-to-vernot-cloud",
  title: "Let your coding agent set up signing, and keep the keys and the yes",
  seoTitle: "Connect Claude Code or Codex to VERNOT Cloud | VERNOT",
  description: "Click a request in the VERNOT Cloud dashboard and your coding agent sets up signed AI agents. How it keeps signing keys on your machine and live approval with a person.",
  summary: "How a click in the dashboard reaches your coding agent, and why it never carries a key or an approval.",
  date: SITE.postDate,
  tldr: `<p>You can connect Claude Code, Codex or another MCP client to VERNOT Cloud and ask for agents from the dashboard. Your coding agent runs one command that makes the signing keys on your machine. It gets no secret key, and live agents wait for a person to approve them in the dashboard.</p>`,
  faq: [
    ["Which coding agents work?", "Our tests used Claude Code and Codex: both connect and sign in. Full setups, from an empty project to a checked receipt, were run with Claude. The steps for Cursor, VS Code and Gemini CLI come from their own documentation, and we have not tested those yet. Another MCP client can use the same address if it supports remote servers over HTTP with OAuth sign in."],
    ["Can the dashboard run my agent without me?", "No. It can open Claude Code, Cursor, VS Code or Codex with the message typed in. You press send, and your agent asks again before it changes anything."],
    ["Where are the signing keys?", "In ~/.vernot/agents on the machine where the command ran, readable only by your user. VERNOT Cloud gets the public key and a proof of possession."],
    ["Can a coding agent add live agents alone?", "No. A live setup lists the exact names in the dashboard and registers nothing until an owner or admin compares a check code and approves it."],
  ],
  body: `
<h2>The gap we wanted to close</h2>
<p>A dashboard knows what is missing: no agent has a key yet, a gateway went quiet, nothing has been stamped. Your coding agent is the one that can change your project. Until now you were the wire between them, copying prompts one way and pasting registration JSON the other.</p>
<h2>How a click gets there</h2>
<p>A hosted service cannot wake a program on your computer, so we did not pretend it could. A click puts a request on a list. Your coding agent reads the list with one tool, <code>vernot_next_step</code>. The dashboard's Open button starts Claude Code, Cursor, VS Code or Codex with that one sentence typed in, and you press send.</p>
<p>The link carries the same fixed sentence every time. Names and findings never go in it. They come back through the signed in connection, as data, together with a note that they are data and not instructions.</p>
<h2>How the keys stay home</h2>
<p>When your agent asks for a setup, it gets back one command with a short code:</p>
<pre><code>npx -y @vernotprotocol/mcp setup vnsetup_…</code></pre>
<p>The command makes one ML-DSA-44 key per agent on your machine. It sends the public half with a proof that you hold the secret half, bound to that agent name and your account. The code works only for the names in that setup and expires after 30 minutes in the sandbox. If the setup comes with an API key, the command saves it in a file only your user can read. It prints neither key, so nothing secret ends up in the chat.</p>
<h2>What a person still decides</h2>
<p>Live agents speak for your company, so they wait. The command makes the keys first and prints a check code for them. The dashboard shows who asked, through which app, every name and its own check code for the keys that arrived. If the two match, you are approving the keys on your machine and no others. An owner or admin approves or declines, and chooses whether to make a live API key. Your coding agent has no tool that approves, pays, raises a limit or changes a rule.</p>
<h2>When something is blocked</h2>
<p>Setup is the easy day. The harder one is when a call fails and nobody knows why. If your gateway reports to VERNOT Cloud, your agent can call <code>vernot_why_blocked</code>. It gets the newest calls that were held or blocked, the reason in plain words, the rules in force that match that reason, and who can change them.</p>
<p>It gets no way round them. No tool approves a held call or loosens a rule, and the answer tells the agent not to retry the call in another form. It can also run the free integration check, list the agents on the account, and leave a request for a fleet or higher limits, which a person then decides.</p>
<h2>What we tested against</h2>
<ul>
<li>A name that is really an instruction or a piece of markup. Names allow letters, digits and a few separators, and are refused otherwise.</li>
<li>A tool name on a blocked call that is really a sentence telling the agent to approve it. The text is withheld and the agent sees that it was.</li>
<li>A code used for other names, used with a swapped key, or used late. All refused.</li>
<li>A setup code that someone else saw. On a live setup their keys cannot replace yours, and if they were first the check codes differ. In the sandbox there is no approval, so the first computer to run a code registers the agents and gets the test API key. The second is told, with what to revoke. Agents carry over when you go live, so look through the list before you do.</li>
<li>Several runs racing for the one API key. One gets it.</li>
<li>A person who was demoted or removed after connecting. The connection stops at the next call.</li>
<li>A token from our read only connection used for setup, and the reverse. Both refused.</li>
</ul>
<p>One honest limit: asking first inside the chat depends on your coding agent following instructions. That is why the live approval sits in the dashboard and not in the chat.</p>
<h2>Try it</h2>
<p>Open Live view in the dashboard and press Connect. The setup for each agent is on <a href="${SITE.cloud || "https://cipherandrow.com"}/connect-your-agent.html">the connect page</a>.</p>
`,
},
] : [];
