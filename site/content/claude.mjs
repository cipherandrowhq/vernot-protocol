// Guide: VERNOT in Claude. The hosted MCP connector (src/vernot/mcp/hosted.ts, src/vernot/oauth/) and the Claude
// plugin (kit/vernot-claude-plugin). This page is the docs URL for the Claude directory listing, so it must say
// what the connector does, how to connect and disconnect, what data it reads and sends, and how to get help.
// Tool names and limits mirror TOOLS in src/vernot/mcp/hosted.ts; the token lifetimes mirror ACCESS_TTL_S and the
// refresh TTL in src/vernot/oauth/server.ts. Claude steps checked on 17 Dec 2026 against
// claude.com/docs/connectors and code.claude.com/docs/en/mcp. English only, like the other docs pages.
import { esc } from "./site.mjs";

const URL_MCP = "https://api.vernot.dev/mcp";
const pre = (s) => `<pre><code>${esc(s)}</code></pre>`;

// [tool, what it reads, example question]
const TOOLS = [
  ["vernot_list_agents", "Your agents: which are active or stopped, their last receipt and this month's calls", "Show my agents."],
  ["vernot_held_calls", "Calls your gateway held for a person, and where to decide", "What needs my approval?"],
  ["vernot_why_blocked", "Why a call was held or blocked, in plain words, and who can change it", "Why was that call blocked?"],
  ["vernot_limits", "Receipts used against your limit, charges so far, and each gateway's guard and firewall", "How close are we to our limit?"],
  ["vernot_verify_message", "Checks a signed message against the VERNOT key registry: valid or not, which key signed it, and whether that key is active", "Is this signed message genuine?"],
  ["vernot_lookup_agent_key", "One agent key's public record: algorithm, agent id, status, validity dates", "Is key id 3f9a... still active?"],
  ["vernot_search_registry", "The public VERNOT registry, by name, website or summary", "Is Northwind Agents in the VERNOT registry?"],
  ["vernot_registry_entry", "One organization's public registry entry and badge state", "Which agents does northwind-agents list?"],
  ["vernot_account_usage", "Your account's receipts, plan, monthly cap and charge so far", "How many receipts have we used this month?"],
  ["vernot_list_receipt_links", "Receipt links you shared with partners, their expiry and acknowledgements. Never the link keys", "Which partners acknowledged our receipt links?"],
  ["vernot_get_receipt", "One of your receipts, with the proof that it is in the log", "Show receipt 17 and its proof."],
  ["vernot_receipt_shards", "Which receipt logs hold your receipts, and where to read each checkpoint", "Which logs hold our receipts?"],
  ["vernot_list_fleets", "Your fleets (groups of API keys), their limits and waiting requests", "Are any fleet requests waiting for a decision?"],
  ["vernot_recent_activity", "Your account's audit log: sign ins, keys, agents, plan changes", "Who signed in to our VERNOT account this week?"],
];

const SKILLS = [
  ["verify-message", "Checks a signed message or key id and says plainly what the check does not prove (freshness and replay)."],
  ["account-check", "Usage, receipts, fleets, receipt links and activity, with a short health check that flags only what needs attention."],
  ["registry-lookup", "Finds organizations and agents in the registry and explains badge and unclaimed states."],
  ["add-signing", "In Claude Code: adds VERNOT signing and verifying to your TypeScript or Python agent code, asking before it installs anything."],
];

export const claudePage = {
  path: "claude.html", side: true,
  title: "VERNOT in Claude: connector and plugin",
  seoTitle: "Connect VERNOT to Claude: read only connector and plugin | VERNOT",
  description: "Connect Claude to VERNOT Cloud to check signed agent messages, look up agent keys and the registry, and read your usage and account activity. Read only, OAuth, disconnect any time.",
  schema: ["org", "techarticle"], crumbs: [["VERNOT in Claude"]],
  body: `
<h1>VERNOT in Claude</h1>
<p class="lede">Ask Claude to show your agents and what needs your approval, whether an agent message is genuine, who signed it, how many receipts you have used this month or who signed in to your account. The connector only reads, and you can disconnect it at any time.</p>

<h2 id="connect-claude">Connect in Claude</h2>
<ol>
<li>Open <a href="https://claude.ai/directory/vernot-cloud">VERNOT Cloud in the Claude directory</a> and choose Add.</li>
<li>Claude opens the VERNOT Cloud sign in. Sign in, check the app name and where it returns you, and choose Approve.</li>
</ol>
<p>To add it by hand instead, open Settings, then Connectors, add a custom connector and paste this URL:</p>
${pre(URL_MCP)}
<p>Owners and admins of a team can approve. A free account works. On Team and Enterprise plans, an organization owner adds the connector first, then each person connects with their own VERNOT account.</p>

<h2 id="claude-code">Connect in Claude Code</h2>
${pre(`claude mcp add --scope user --transport http vernot \\
  ${URL_MCP}`)}
<p>Then run <code>/mcp</code> in Claude Code and choose vernot to sign in.</p>

<h2 id="plugin">Install the plugin</h2>
<p>The plugin adds the same connector plus four skills that tell Claude how to use it well. In Claude Code:</p>
${pre("/plugin marketplace add cipherandrowhq/vernot-protocol\n/plugin install vernot@vernot-protocol")}
<div class="scroll"><table>
<thead><tr><th>Skill</th><th>What it does</th></tr></thead>
<tbody>
${SKILLS.map(([n, d]) => `<tr><td><code>${n}</code></td><td>${d}</td></tr>`).join("\n")}
</tbody></table></div>
<p>The plugin's source is in <a href="https://github.com/cipherandrowhq/vernot-protocol/tree/main/kit/vernot-claude-plugin">kit/vernot-claude-plugin</a>. It runs no scripts or hooks of its own.</p>

<h2 id="tools">Tools</h2>
<p>All fourteen tools only read. Each is marked read only for Claude.</p>
<div class="scroll"><table>
<thead><tr><th>Tool</th><th>Reads</th></tr></thead>
<tbody>
${TOOLS.map(([n, d]) => `<tr><td><code>${n}</code></td><td>${d}</td></tr>`).join("\n")}
</tbody></table></div>
<p>Try asking:</p>
<ul>
${TOOLS.map(([, , q]) => `<li>${esc(q)}</li>`).join("\n")}
</ul>
<p>A message check does not cover freshness or replay, so a valid result never authorizes an action by itself. The agent that receives a message verifies it with the SDK before it acts (<a href="/quickstart.html">Quickstart</a>).</p>

<h2 id="cannot">What it cannot do</h2>
<p>The connector cannot stamp messages, stop or start agents, approve a held call, make or revoke API keys, invite people, or change limits, settings or billing. It never sees your API keys or secret signing keys. Do those in your <a href="https://dash.vernot.dev/account/">dashboard</a>.</p>

<h2 id="data">Data and security</h2>
<ul>
<li><b>What Claude sends us.</b> The inputs of the tools it calls: a message's wire bytes, a key id, a search term, a month or a count. We answer with what VERNOT Cloud holds. A message check does not keep the message.</li>
<li><b>What we keep.</b> The app's name, the address it returns you to, who approved it and when, and one way hashes of its tokens.</li>
<li><b>Sign in.</b> OAuth 2.0 with PKCE. Access tokens last one hour; refresh tokens last 90 days and change on every use. A token works only for the read only routes the tools use.</li>
<li><b>Alerts.</b> Connecting or disconnecting an app sends your team a security alert and goes in your audit log.</li>
<li><b>Privacy.</b> Our <a href="https://cipherandrow.com/legal">privacy policy</a> covers the connector. What Claude does with the answers is covered by Anthropic's terms.</li>
</ul>

<h2 id="disconnect">Disconnect</h2>
<p>In your dashboard, open API keys, then Connected apps, and choose Disconnect. Claude loses access at once. You can also remove the connector in Claude's settings.</p>

<h2 id="trouble">If something goes wrong</h2>
<ul>
<li><b>"This connection request expired."</b> Requests last ten minutes. Start again from Claude.</li>
<li><b>"This needs the admin role."</b> Viewers and billing members cannot approve apps. Ask an owner or admin.</li>
<li><b>Claude says the token expired or the app was disconnected.</b> Connect again from Claude's connector settings.</li>
<li><b>A tool answers with an error.</b> The message says what to fix, such as a key id that is not 64 hex characters.</li>
</ul>
<p>Help: <a href="mailto:support@vernot.dev">support@vernot.dev</a>. We answer within one business day.</p>
<p class="next"><a href="/claude-opentelemetry.html">Next: Claude and OpenTelemetry →</a></p>`,
};
