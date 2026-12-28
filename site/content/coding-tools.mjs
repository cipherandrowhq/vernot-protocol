// Guide and post: signed trails for Codex, GitHub Copilot CLI, OpenCode and OpenClaw, next to Claude Code and Cursor.
// Built only with CODING_TOOLS=1 until a `vernot` with `vernot hooks install` is on PyPI. Claims follow kit/vernot-py/vernot/hooks.py,
// its tests, and one run of each real tool with a scripted model (22 Dec 2026).
import { SITE } from "./site.mjs";

export const CODING_TOOLS_ON = process.env.CODING_TOOLS === "1";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`;
const table = (head, rows) => `<div class="scroll"><table>
<thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>
${rows.map(([a, ...r]) => `<tr><th scope="row">${a}</th>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;

const START = `pip install vernot
vernot hooks serve`;

export const CHECK = `from pathlib import Path
from vernot import load_or_create_identity, public_record
from vernot.trail import load_trail, verify_trail

me = public_record(load_or_create_identity())
for f in sorted((Path.home() / ".vernot" / "trails").glob("*.jsonl")):
    report = verify_trail(load_trail(str(f)), [me])
    state = "ok, complete" if report.sealed else "ok, still open"
    print(f.name, state if report.ok else report.problems)`;

const NOT_SEEN = [
  ["Codex", "Tools OpenAI runs itself, such as web search. Codex does not call hooks for them. It does not send a command's exit code either."],
  ["GitHub Copilot CLI", "A call you refuse shows as a call with no result. The Copilot cloud agent and VS Code are not covered."],
  ["OpenCode", "OpenCode 1 reports a failed or refused call as an error, without partial output."],
  ["OpenClaw", "Messages in and out. Only tool calls and their results are recorded."],
];
const TESTED = [
  ["Codex", "codex-cli 0.179.0"],
  ["GitHub Copilot CLI", "1.0.129"],
  ["OpenCode", "1.19.6 and 2.6.7"],
  ["OpenClaw", "2026.12.18"],
];

const FAQ = [
  ["Can it stop my coding agent from doing something?", "No. It records. Every hook answers with nothing, so the tool's own permission settings decide. If the recorder is not running, the agent carries on and those calls are not recorded. Holds and approvals are part of agent controls in VERNOT Cloud."],
  ["Does anything leave my computer?", "No. The recorder listens on 127.0.0.1 only and writes files to your disk. The hooks skip any HTTP proxy you have set. You do not need a VERNOT Cloud account."],
  ["Are my commands and file contents in the trail?", "Yes, in full, so treat the files like any log that may hold secrets. Start the recorder with --redactable to sign salted digests as well. You can then share a copy with the values removed, and it still verifies."],
  ["Will it overwrite hooks I already have?", "No. For Codex it adds three entries to your hooks.json, keeps the rest and saves a copy of the old file. For Copilot CLI and OpenCode it writes one file of its own. For OpenClaw it prints the commands and you run them."],
  ["Can I use it with a team?", "Each computer signs with its own key and keeps its own files. To check a colleague's trail you need their public record."],
];

export const codingToolsPage = {
  path: "coding-agent-trails.html", side: true,
  title: "Keep a signed record of what your coding agent did",
  seoTitle: "Signed audit trail for Codex, GitHub Copilot CLI, OpenCode, OpenClaw and Claude Code | VERNOT",
  description: "Record every tool call your coding agent makes, and its result, in a tamper-evident signed file on your own computer. For Codex, GitHub Copilot CLI, OpenCode, OpenClaw, Claude Code and Cursor.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Coding agent trails"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>Keep a signed record of what your coding agent did</h1>
<p class="lede">Every command, file edit and result goes into one tamper-evident file per session, signed on your own computer. It only records. Your agent works as before.</p>

<h2 id="start">1. Start the recorder</h2>
${pre(START)}
<p>Leave it running. It makes a signing key if you have none, and writes one file per session to <code>~/.vernot/trails</code>.</p>

<h2 id="connect">2. Connect your tool</h2>
<h3 id="codex">Codex</h3>
${pre("vernot hooks install codex")}
<p>Then start Codex, open <code>/hooks</code> and approve the three VERNOT hooks. Codex skips new hooks until you do.</p>
<h3 id="copilot">GitHub Copilot CLI</h3>
${pre("vernot hooks install copilot")}
<p>It applies from the next time you start Copilot CLI.</p>
<h3 id="opencode">OpenCode</h3>
${pre("vernot hooks install opencode")}
<p>One plugin file works with OpenCode 1 and 2. It applies from the next time you start OpenCode.</p>
<h3 id="openclaw">OpenClaw</h3>
${pre("vernot hooks install openclaw")}
<p>This prints two <code>openclaw</code> commands for you to run. OpenClaw asks you to accept what a plugin can do, so we leave that step to you.</p>
<h3 id="claude-code">Claude Code and Cursor</h3>
<p>These use the same recorder. The settings to paste are in <a href="/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html">this post</a>.</p>

<h2 id="check">3. Check a session</h2>
${pre(CHECK)}
<p>Change one character in a record and its line says what no longer matches. "Still open" means the session has no closing record, so later records may be missing. The check is offline.</p>

<h2 id="record">What is in the record</h2>
<ul>
<li>Each tool call with its arguments, then its result or error, in order.</li>
<li>Each record is signed with ML-DSA-44 and holds the hash of the one before, so an edit, a gap or a swap shows.</li>
<li>When your tool reports that a session ended, a closing record states the count. A copy of that file with the end cut off no longer has it.</li>
<li>If another OpenCode or OpenClaw plugin changes a call before it runs, both versions are recorded.</li>
</ul>

<h2 id="limits">What it does not see</h2>
${table(["Tool", "Not in the record"], NOT_SEEN)}
<p>For every tool: a shell command that ends with an error code is recorded with its output, but only a failure the tool itself reports is marked as an error. One event over 4 MB is not recorded.</p>
<p>The key is on the same computer as the agent. The record shows that nobody changed the file without that key. An agent with full access to your account could reach the key too, so for a stronger record run the agent under a user of its own.</p>

<h2 id="tested">How it was tested</h2>
<p>We ran each real program with a scripted model that asked for two shell commands, one of which failed or was refused, then checked the signed file. We also ran each one with the recorder off, and the tools kept working. No live model was used.</p>
${table(["Tool", "Version"], TESTED)}
__FAQ__
<p class="small">Names and logos belong to their owners. None of these companies has reviewed or endorsed this.</p>
<p class="next"><a href="/integrations.html">Next: all integrations →</a></p>`,
};

export const CODING_TOOLS_POSTS = CODING_TOOLS_ON ? [
{
  slug: "signed-record-coding-agents-codex-copilot-opencode-openclaw",
  title: "What did your coding agent run? Signed records for Codex, Copilot CLI, OpenCode and OpenClaw",
  seoTitle: "Codex, GitHub Copilot CLI, OpenCode and OpenClaw: signed tool call records | VERNOT",
  description: "One command connects Codex, GitHub Copilot CLI, OpenCode or OpenClaw to a local recorder that signs every tool call and result into a tamper-evident file you can check offline.",
  summary: "A coding agent runs commands on your machine all day. This keeps a signed, checkable file of each one, for four more tools.",
  date: SITE.postDate,
  tldr: `<p><code>vernot hooks serve</code> already kept signed trails for Claude Code and Cursor. It now does the same for Codex, GitHub Copilot CLI, OpenCode and OpenClaw. Start the recorder, run <code>vernot hooks install</code> with the name of your tool, and every tool call and result is signed with ML-DSA-44 into one tamper-evident file per session. It stays on your computer, needs no account and never blocks a call.</p>`,
  faq: FAQ,
  body: `
<h2>The question after a bad afternoon</h2>
<p>A file is gone, a branch was force-pushed, or a config changed. A coding agent was running. What did it run, and in what order? The tool's own history is a plain file on the same disk, and the agent has a shell. An edited line looks like any other line.</p>
<p>A signed trail answers that better. Each record holds the hash of the one before and a signature over the whole thing. Change one, drop one or swap two, and the check fails at that spot.</p>

<h2>Two commands</h2>
${pre(START.split("\n")[1] + "\nvernot hooks install codex     # or copilot, opencode, openclaw")}
<p>The recorder is one small process on 127.0.0.1. The tools send it events and it does the signing. That split matters, because hooks run as short-lived processes and a chain needs one writer.</p>

<h2>Four tools, four ways to listen</h2>
${table(["Tool", "How it connects", "What you do"], [
    ["Codex", "Command hooks in <code>~/.codex/hooks.json</code>, next to any you already have", "Approve them once in <code>/hooks</code>"],
    ["GitHub Copilot CLI", "Its own file in <code>~/.copilot/hooks</code>", "Restart Copilot CLI"],
    ["OpenCode 1 and 2", "One plugin file", "Restart OpenCode"],
    ["OpenClaw", "A plugin that OpenClaw installs", "Run the two printed commands and accept the plugin"],
  ])}

<h2>It must never get in the way</h2>
<p>Copilot CLI refuses a tool call when a hook in front of it fails, and OpenClaw blocks the tool when a plugin throws or takes too long. A recorder that crashes should not stop your work. So our Codex and Copilot hooks always report success, and the plugins give up after about five seconds. We ran all four tools with the recorder switched off, and the commands still ran.</p>
<p>The price is that a call made while the recorder is off is not in the record. OpenCode 1 and OpenClaw print a warning when that happens. Codex, Copilot CLI and OpenCode 2 did not show one in our runs.</p>

<h2>Limits</h2>
<ul>
<li>Codex does not call hooks for tools that OpenAI runs, such as web search, so those are missing.</li>
<li>The signing key is on the same computer. The record shows the file was not changed without the key. An agent with full access to your account could reach that key.</li>
<li>Commands and output are stored in full, up to 4 MB for one event, unless you start the recorder with <code>--redactable</code> and share a redacted copy.</li>
<li>We tested the real programs with a scripted model, not a live one: ${TESTED.map(([t, v]) => `${t}${t === "Codex" ? ` (${v})` : ` ${v}`}`).join(", ")}.</li>
<li>These are not official plugins, and none of these companies has reviewed them.</li>
</ul>
<p class="next"><a href="/coding-agent-trails.html">Next: the setup guide →</a></p>`,
},
] : [];
