// Post for the VERNOT Cloud listing in the Claude directory (live 20 Dec 2026). Facts follow content/claude.mjs
// and src/vernot/mcp/hosted.ts: seven read only tools. Stamping from Claude is a separate, unreleased opt in.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const CLAUDE_DIRECTORY_POSTS = [
{
  slug: "vernot-cloud-in-the-claude-directory",
  title: "VERNOT Cloud is in the Claude directory",
  seoTitle: "VERNOT Cloud in the Claude directory: check signed agent messages from Claude | VERNOT",
  description: "Add VERNOT Cloud to Claude from the Claude directory. Seven read only tools check signed agent messages, look up agent keys and the registry, and read your receipts and usage.",
  summary: "Add the VERNOT connector to Claude in a few clicks and ask it to check signed messages and read your account. It only reads.",
  date: d,
  tldr: `<p>VERNOT Cloud now has a listing in the Claude directory. Add it, sign in with your VERNOT Cloud account, and Claude can check whether a signed agent message is genuine, look up an agent key or a registry entry, and read your receipt links, usage and account activity. It only reads today. VERNOT Cloud is in early access, open now by request.</p>`,
  faq: [
    ["Where do I find it?", "In the Claude directory at claude.ai/directory/vernot-cloud. You can also add the server by hand as a custom connector: https://api.vernot.dev/mcp."],
    ["Does it need a VERNOT Cloud account?", "Yes. Claude sends you to the VERNOT Cloud sign in, and an owner or admin approves the app. VERNOT Cloud is in early access, open now by request."],
    ["Can Claude change anything in my account?", "No. All seven tools only read, and each is marked read only for Claude. The connector cannot stamp, make or revoke keys, invite people or change billing. Stamp tools are planned for later and are not part of this listing."],
    ["Does it see my private keys?", "No. It never sees your API keys or secret signing keys."],
    ["How do I remove it?", "In your VERNOT dashboard, open API keys, then Connected apps, and choose Disconnect. Claude loses access at once. You can also remove the connector in Claude's settings."],
  ],
  body: `
<h2>What you can ask Claude</h2>
<p>Once connected, you can ask in plain words. Claude picks the right tool, reads VERNOT Cloud and tells you what came back.</p>
<div class="scroll"><table><thead><tr><th scope="col">Tool</th><th scope="col">What it reads</th></tr></thead><tbody>
<tr><td><code>vernot_verify_message</code></td><td>Checks a signed message against the key registry: valid or not, which key signed it, whether that key is active</td></tr>
<tr><td><code>vernot_lookup_agent_key</code></td><td>One agent key's public record: algorithm, agent id, status, validity dates</td></tr>
<tr><td><code>vernot_search_registry</code></td><td>The public registry, by name, website or summary</td></tr>
<tr><td><code>vernot_registry_entry</code></td><td>One organization's public registry entry and badge state</td></tr>
<tr><td><code>vernot_account_usage</code></td><td>Your receipts, plan, monthly cap and charge so far</td></tr>
<tr><td><code>vernot_list_receipt_links</code></td><td>Receipt links you shared with partners, their expiry and acknowledgements (never the link keys)</td></tr>
<tr><td><code>vernot_recent_activity</code></td><td>Your account's audit log: sign ins, keys, agents, plan changes</td></tr>
</tbody></table></div>
<p>For example: "Is this signed message genuine?", "How many receipts have we used this month?" or "Who signed in to our VERNOT account this week?"</p>

<h2>Add it</h2>
<ol>
<li>Open <a href="https://claude.ai/directory/vernot-cloud">VERNOT Cloud in the Claude directory</a> and choose Add.</li>
<li>Claude opens the VERNOT Cloud sign in. Sign in, check the app name and where it returns you, and approve.</li>
<li>Ask Claude a question about a signed message or your account.</li>
</ol>
<p>Prefer to add it by hand, or use Claude Code? The server address is <code>https://api.vernot.dev/mcp</code>, and the steps are on <a href="/claude.html">VERNOT in Claude</a>.</p>

<h2>What it is built to do, and not do</h2>
<ul>
<li><b>It only reads.</b> Every tool is marked read only. It cannot stamp, make or revoke keys, invite people or change limits or billing.</li>
<li><b>You stay in control.</b> Sign in uses OAuth with PKCE. Access tokens last one hour. Connecting or disconnecting an app sends your team a security alert and goes in your audit log.</li>
<li><b>A valid check is not permission.</b> A message check does not cover freshness or replay, so a valid result never authorizes an action by itself. The agent that receives a message verifies it with the SDK before it acts.</li>
</ul>

<h2>What comes later</h2>
<p>We are working on opt in stamp tools, so Claude could send an already signed message to VERNOT Cloud for a receipt. They are not live and are not part of the directory listing today. When they ship, they will be off unless you tick a box when you approve the app.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
