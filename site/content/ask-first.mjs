// Words that change on the day the package release with connect() is on npm and PyPI and VERNOT_ASK=on is live.
// ASK_FIRST=1 shows them, here and on cipherandrow.com. Set the version and the date first.
import { SITE } from "./site.mjs";
export const ASK_FIRST = process.env.ASK_FIRST === "1";
/** Ask first for n8n, Vapi and Claude Code (docs/vernot/ASK-FIRST.md has the release steps). Set the post's date on the day. */
export const ASK_TOOLS = ASK_FIRST && process.env.ASK_TOOLS === "1";
export const ASK_TOOLS_DATE = "2027-02-09";
export const ASK_VERSION = "0.7.7", ASK_DATE = "27 December 2026";
/** What a tool call waits for before it runs, in the framework guides. */
export const STOP_WAIT = ASK_FIRST
  ? "Before a tool runs, the package asks VERNOT Cloud if you stopped the agent. The answer normally takes well under half a second, and the package waits 2 seconds at most. If Cloud can't be reached, the tool runs."
  : "From 0.7.5, a tool call waits up to 2 seconds for its receipt, so Stop in the dashboard can halt the agent before the tool runs. If Cloud can't be reached, the tool runs.";
export const RELEASE_ASK = ASK_FIRST ? [
  ["Ask me first", "`connect()` puts an agent's tools under rules its owner sets in the VERNOT Cloud dashboard: do it, ask me (above an amount), never, limits for a day or for each customer. Ready-made rules to start from, such as refunds up to $500 or read only. No gateway. One secret, `VERNOT_KEY`."],
  ["Block if unsure", "`blockIfUnsure` (Python `block_if_unsure`) names risky tools, such as payments. They never run while VERNOT Cloud can't say that the agent may work."],
  ["Quicker Stop", "Before a tool runs, a trail asks VERNOT Cloud if the agent was stopped, and no longer waits for its receipt."],
] : [];
const page = `${SITE.cloud}/ask-me-first.html`;
export const ASK_SDKS = ASK_FIRST ? `<h2 id="ask-first">Let your agent ask you first</h2>
<p>Choose in the VERNOT Cloud dashboard what each tool may do: do it, ask you, or never. Set an amount, a limit for a day or a limit for each customer, or start from a ready-made rule, such as refunds up to $500 or read only. A new rule works at once, with no new version of your app. No gateway is needed.</p>
<p><b>TypeScript</b></p>
<pre><code>import { connect } from "@vernotprotocol/sdk";
const vernot = connect(); // reads VERNOT_KEY, from Get started

const refund = vernot.tool("refund_guest", refundGuest, {
  amount: "amount", unit: "dollars",
  says: (a) =&gt; \`Refund \${a.amount} dollars on \${a.booking}\`,
});</code></pre>
<p><b>Python</b></p>
<pre><code>from vernot import connect
vernot = connect()  # reads VERNOT_KEY, from Get started

@vernot.tool(
    amount="amount", unit="dollars",
    says=lambda booking, amount: f"Refund {amount} dollars on {booking}",
)
def refund_guest(booking: str, amount: float) -&gt; str:
    ...  # your code</code></pre>
<p>A call that needs you waits, and you get an email. After your yes it runs once. The model hears a sentence such as NOT DONE YET. Every option, web apps and what happens when Cloud can't be reached: <a href="${page}">Ask me first</a>.</p>
${ASK_TOOLS ? `<p>No code of your own? <a href="${SITE.cloud}/ask-me-first-tools.html">n8n, Vapi and Claude Code can ask you first too</a>.</p>` : ""}
` : "";
export const ASK_NEWS = ASK_FIRST ? `<h2>Previous release: ${ASK_VERSION}${ASK_DATE ? ` (${ASK_DATE})` : ""}</h2>
<p>${ASK_VERSION} changes no wire format. It adds:</p>
<ul>
<li><b>Your agent asks you first.</b> <code>connect()</code> puts your agent's tools under rules you set in the VERNOT Cloud dashboard: do it, ask me, or never. Add an amount, a limit for a day or a limit for each customer. No gateway. One secret, <code>VERNOT_KEY</code>. TypeScript and Python. <a href="${page}">How to use it</a>.</li>
<li><b>Ready-made rules</b>, added to the dashboard after this release. Start from one and change what you like: refunds up to $500, one yes for each purchase, read before it sends, ask before every change, or read only. If you use the gateway, its setup offers the ones that fit your tool.</li>
<li><b>Block if unsure.</b> Name your risky tools, such as payments, with <code>blockIfUnsure</code> (Python <code>block_if_unsure</code>). They never run while VERNOT Cloud can't say that the agent may work. Off unless you set it.</li>
</ul>
<p>Changed: before a tool runs, a <code>Trail</code> with a <code>Stamper</code> asks VERNOT Cloud if the agent was stopped, and no longer waits for its receipt. That normally takes well under half a second, and a Stop holds the very next call. If Cloud can't be reached within 2 seconds, the tool runs.</p>
` : "";
