// "Set up with your agent": copy-paste prompts that let a coding agent or chat assistant do the VERNOT setup.
// One source for the vernot.dev page, llms.txt and the Cloud dashboard's Get started page (build.mjs injects
// the Cloud prompts into portal.js). Agents never get a live API key: open setup needs no key at all, and the
// Cloud prompt stamps only on a sandbox account, from a key the person puts in the environment themselves.
import { SITE, esc } from "./site.mjs";

const MCP_PKG = "@vernotprotocol/mcp";
const MCP_JSON = `{\n  "mcpServers": {\n    "vernot": { "command": "npx", "args": ["-y", "${MCP_PKG}"] }\n  }\n}`;

// id, tab label, the tools it covers, whether it can run commands, and how to add the MCP server there.
export const AGENTS = [
  { id: "claude-code", rulesFile: "CLAUDE.md", runNote: "Use your shell tool to run commands.", name: "Claude Code", covers: "Claude Code in a terminal or IDE", shell: true,
    mcp: `claude mcp add vernot -- npx -y ${MCP_PKG}` },
  { id: "cursor", rulesFile: ".cursor/rules/vernot.mdc, starting with a block of ---, alwaysApply: true, ---", runNote: "Run commands in the integrated terminal.", name: "Cursor", covers: "Cursor's agent", shell: true,
    mcp: `add this to the project's Cursor MCP config (.cursor/mcp.json): {"mcpServers":{"vernot":{"command":"npx","args":["-y","${MCP_PKG}"]}}}` },
  { id: "codex", rulesFile: "AGENTS.md", runNote: "Run commands in your sandbox. If network access is off, tell me before the install step instead of working around it.", name: "Codex", covers: "OpenAI Codex CLI and the Codex IDE extension", shell: true,
    mcp: `codex mcp add vernot -- npx -y ${MCP_PKG}` },
  { id: "copilot", rulesFile: ".github/copilot-instructions.md", runNote: "Run commands in the terminal. If you are the Copilot coding agent, open a pull request with the new files rather than pushing to the main branch.", name: "GitHub Copilot", covers: "Copilot agent mode in VS Code and the Copilot coding agent", shell: true,
    mcp: `add this to .vscode/mcp.json: {"servers":{"vernot":{"type":"stdio","command":"npx","args":["-y","${MCP_PKG}"]}}}` },
  { id: "other", rulesFile: "AGENTS.md, or the instructions file this tool reads", runNote: "Use your shell tool to run commands.", name: "Other coding agents", covers: "Gemini CLI, Windsurf, Aider, Cline and any agent that can run commands", shell: true,
    mcp: `add a stdio MCP server named "vernot" that runs: npx -y ${MCP_PKG}` },
  { id: "chat", name: "ChatGPT, Claude or Gemini chat", covers: "chat assistants that cannot run commands on your machine", shell: false },
  { id: "mcp", name: "MCP clients", covers: "Claude Desktop, Windsurf, VS Code and other MCP clients, after you add the server", shell: false, mcpOnly: true },
];

/** Standing rules to keep in the repo, so later agent sessions use VERNOT the same way. */
export function repoRules(site = SITE.url) {
  return `# VERNOT
This project signs agent messages with VERNOT (post quantum, ML-DSA-44).
Read ${site}/llms.txt before changing VERNOT code. Use it, not memory: the API is newer than your training.

- Packages: @vernotprotocol/sdk (TypeScript, Node 20.19+) and vernot (Python 3.10+). Same wire.
- Keys: loadOrCreateIdentity() (Python: load_or_create_identity()) keeps the secret key in ~/.vernot. Never print, log or commit it. Share only publicRecord(me).
- Verify naming the sender you expect: rx.verify(envelope, { from: keyId }) (Python: rx.verify(envelope, from_=key_id)). Act only when the result is actionable.
- A refused message stays refused. Never fall back to an unsigned path, and never resend a message refused as a replay.
- MCP and A2A: use withVernot, vernotFetch and withVernotA2A, not hand built envelopes.
- Records of what an agent did: Trail and verifyTrail() (Python: Trail and verify_trail()). Call seal() at the end.
- Stamping is optional and needs a VERNOT Cloud API key from the VERNOT_API_KEY environment variable. Register each agent key once first with registerAgentKey() (Python: register_agent_key()). Never write an API key into code.${SITE.v070 ? `
- Proof for someone else (a dispute, an audit): vernot pack makes one zip, vernot verify-pack checks it. Guide: ${site}/proof-package.md` : ""}`;
}

/** Where each tool reads standing project instructions. */
export const RULE_FILES = [
  ["Claude Code", "CLAUDE.md"],
  ["Cursor", ".cursor/rules/vernot.mdc (add a first block: ---, alwaysApply: true, ---)"],
  ["GitHub Copilot", ".github/copilot-instructions.md"],
  ["Codex, Gemini CLI and others", "AGENTS.md"],
];

const docs = (site) => `${site}/llms.txt, then ${site}/quickstart.md`;

function rules({ cloud, sandbox, shell = false }) {
  return [
    cloud
      ? (sandbox
        ? "The only VERNOT API key you may use is the sandbox key I put in the VERNOT_API_KEY environment variable. Never ask me to paste a key into this chat. Never print it, log it or write it to a file."
        : "Do not use or ask for a VERNOT API key. Live keys stay in my own deployment secrets.")
      : "Signing and verifying run locally and need no account and no API key. Do not ask me for one.",
    "Never print, log, commit or paste a secret signing key. Keep ~/.vernot out of the repo.",
    "Do not sign up for anything, accept terms or pay. If something needs an account, prepare it and let me confirm.",
    "Put new code in new files. Ask before you change existing code (the install adding the package to package.json or requirements is fine).",
    shell
      ? "If a package will not install, stop and use the \"not working yet\" message from the last step, with the error in What happened. Do not swap in another library."
      : "If a package will not install, stop and show me the error. Do not swap in another library.",
  ];
}

const list = (xs) => xs.map((x) => `- ${x}`).join("\n");
const numbered = (xs) => xs.map((x, i) => `${i + 1}. ${x}`).join("\n");

/**
 * The prompt for one agent. `cloud` adds VERNOT Cloud steps for the dashboard: `owner` is the account's owner id,
 * `api` the API base, and `sandbox` allows the stamp step (paid accounts never hand an agent a key).
 */
export function agentPrompt(id, { site = SITE.url, launch = SITE.launch, cloud = false, sandbox = false, owner = "", api = "" } = {}) {
  const a = AGENTS.find((x) => x.id === id);
  if (!a) throw new Error(`unknown agent ${id}`);
  const intro = "VERNOT signs AI agent messages with post-quantum keys (ML-DSA-44, NIST FIPS 204), so the receiver can check which agent sent a message and that nothing in it changed.";
  const unpublished = launch ? "" : `\nVERNOT is in private preview. If ${"`npm install`"} or ${"`pip install`"} says the package does not exist, it is not published yet: stop and tell me.`;

  if (a.mcpOnly) {
    return `I just added the VERNOT MCP server (${MCP_PKG}). Check that it works.
${intro}

1. Read the resource vernot://keys/public and show me my signing_key_id. The server makes my keys on first use and keeps the secret halves in ~/.vernot/keys.json; no tool returns them.
2. Use vernot_sign to sign an agent_message saying "Hello from VERNOT", addressed to my own signing_key_id.
3. Use vernot_verify on that wire_b64 with my signing_public_key_b64. It should say verified: true.
4. Verify the same wire_b64 again. It should be refused as a replay.
5. Change one character in the middle of wire_b64 and verify it. It should be refused, with no message fields.
6. Tell me in two lines what each check showed, then point me to ${site}/sdks.md for signing in my own code.

Rules:
${list(rules({ cloud: false }).slice(0, 3))}`;
  }

  if (!a.shell) {
    return `Help me set up VERNOT in my project. You cannot run commands on my machine, so guide me step by step.
${intro}

1. Read ${docs(site)}. Use those pages, not memory: the package names and APIs are newer than your training. If you cannot open links, tell me and I will paste the quickstart.
2. Ask me whether my project is TypeScript (Node 20.19+) or Python (3.10+).
3. Give me the install command and one complete file to save: it loads a signing key with loadOrCreateIdentity() (Python: load_or_create_identity()), makes a second identity for a pretend receiver, signs a task_request to it, verifies it, then shows that a copy with one character changed and a second delivery of the same message are both refused.
4. When I paste the output back, tell me whether it worked and what to fix if not.
5. Then suggest the next step that fits my project: MCP or A2A wrappers, or LangChain and OpenAI Agents hooks (${site}/sdks.md).
To try VERNOT before installing anything, I can use ${site}/playground.html.${unpublished}

Rules:
${list(rules({ cloud: false }))}`;
  }

  const steps = [
    `Read ${docs(site)}. Use those pages, not memory: the package names and APIs are newer than your training.`,
    `Pick the SDK from this project: TypeScript or JavaScript (package.json) gets ${"`npm install @vernotprotocol/sdk`"} (Node 20.19+); Python (pyproject.toml or requirements.txt) gets ${"`pip install vernot`"} (Python 3.10+). If there is neither, ask me which.`,
    `Write one small script in a new file, vernot-hello.ts or vernot_hello.py, that:
   - loads this agent's signing key with loadOrCreateIdentity() (Python: load_or_create_identity()); it is made on first run in ~/.vernot/identity.json, outside the repo,
   - makes a second identity for a pretend receiver with createIdentity(),
   - signs a task_request to the receiver and verifies it as the receiver,
   - shows that a copy with one byte changed is refused (decode the envelope's wire from base64url, flip one byte in the middle, encode it again, and verify that), and that the same message delivered twice is refused as a replay.`,
    "Run it. A .ts file runs on Node 22.6+ with `node --experimental-strip-types vernot-hello.ts`; otherwise write it as .mjs.",
  ];
  if (cloud) {
    steps.push(`Register this agent's signing key with VERNOT Cloud. Write register-agent.mjs (Node, also in Python projects: proveRegistration is in the TypeScript SDK only for now). It loads the same key with loadOrCreateIdentity(), makes a proof with proveRegistration({ public_key, algorithm, agent_id, owner: "${owner}", secretKey }) and prints one line of JSON: {"agent_id","algorithm","public_key_b64","pop":{"issued_at","signature_b64"}}. Ask me for the agent_id. I paste the JSON on the Agents page of my dashboard myself; do not call the registry API.`);
    if (sandbox) steps.push(`If VERNOT_API_KEY is set in the environment, stamp the message signed in step 3: decode the envelope's wire (base64url) to bytes and pass them to the SDK's Stamper (apiUrl "${api}", apiKey read from VERNOT_API_KEY). Show me the outcome's status, and the receipt if it was stamped. If it is not set, skip this and tell me how to set it from my sandbox dashboard.`);
    else steps.push("Do not stamp. Stamping uses a live API key, so I wire it into my own deployment later.");
  }
  const optional = [
    a.rulesFile ? `say "save the VERNOT rules" and I'll add them to ${a.rulesFile}` : "",
    `say "add the VERNOT tools" and I'll give you the command to run`,
  ].filter(Boolean).join(", or ");
  steps.push(`End with ONE short message for someone who has never used VERNOT, and never end it with a question. Say "installed and working" only if every check above really passed.
   If it worked, write exactly three lines:
     VERNOT is installed and working. You don't need to do anything else.
     I tested it: a real message was accepted, a changed copy was refused, and a repeated message was refused.
     Optional, whenever you like: ${optional}. Next steps for real agents: ${site}/sdks.md
   If anything failed, write:
     VERNOT is not working yet.
     What happened: <the cause in plain words, and why it matters>
     What to do: <the exact step or command, for example "install Node 22 from https://nodejs.org" when Node is older than 20.19, or "install Python 3.12 from https://python.org" when Python is older than 3.10>, then tell me "try again".
   If the cause is on VERNOT's side (the package is missing or a check gives the wrong result after a clean install), say so, say I don't need to change anything, and point me to https://github.com/cipherandrowhq/vernot-protocol/issues.
   Do not list key ids, file sizes or other details unless I ask.
   Later, if I say "save the VERNOT rules", add the text from ${site}/agent-setup.md (section "Keep the rules in your repo")${a.rulesFile ? ` to ${a.rulesFile}` : ""}. If I say "add the VERNOT tools", give me this command to run myself: ${a.mcp}`);

  return `Set up VERNOT in this project${cloud ? " and connect it to my VERNOT Cloud account" : ""}. You are working in ${a.name}. ${a.runNote}
${intro}

${numbered(steps)}${unpublished}

Rules:
${list(rules({ cloud, sandbox, shell: true }))}`;
}

/** The Cloud dashboard's prompts, keyed by agent id. `__OWNER__` is filled in by the dashboard. */
export function cloudPrompts({ site = SITE.url, launch = SITE.launch, api }) {
  const out = {};
  for (const a of AGENTS.filter((x) => x.shell)) {
    out[a.id] = { name: a.name, covers: a.covers,
      sandbox: agentPrompt(a.id, { site, launch, cloud: true, sandbox: true, owner: "__OWNER__", api }),
      live: agentPrompt(a.id, { site, launch, cloud: true, sandbox: false, owner: "__OWNER__", api }) };
  }
  return out;
}

export const agentSetup = {
  path: "agent-setup.html", side: true,
  title: "Set up VERNOT with your AI agent",
  description: "Copy one prompt into Claude Code, Cursor, GitHub Copilot, Codex, ChatGPT or any MCP client and let your agent install VERNOT and sign its first quantum safe message.",
  schema: ["org", "techarticle"], crumbs: [["Set up with your agent"]],
  body: `
<h1>Set up with your agent</h1>
<p class="lede">Let your AI agent do the setup. Pick the tool you use, copy the prompt and paste it in. The agent reads our docs, installs the SDK, signs a first message and shows you a tampered copy and a replay being refused.</p>
<p>It needs no account and no API key: signing and verifying run on your machine. The prompt tells the agent never to print or commit a secret key, never to sign up or pay for anything, and to ask before it changes your existing code.</p>
${SITE.launch ? "" : `<p class="note"><span class="tag soon">At launch</span> The packages are published at launch. Until then the agent stops at the install step and says so.</p>`}
<div class="tabs" role="tablist" aria-label="Pick your agent">${AGENTS.map((a, i) => `<button type="button" role="tab" id="tab-${a.id}" aria-controls="tp-${a.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(a.name)}</button>`).join("")}</div>
${AGENTS.map((a, i) => `<div class="tabpanel" role="tabpanel" id="tp-${a.id}" aria-labelledby="tab-${a.id}"${i ? " hidden" : ""}>
<h2 id="${a.id}">${esc(a.name)}</h2>
<p class="small">For ${esc(a.covers)}.${a.mcpOnly ? " First add the server, then paste the prompt to check it works." : a.shell ? " Open the agent in your project folder and paste:" : " Paste this into a new chat:"}</p>
${a.mcpOnly ? `<pre><code>${esc(MCP_JSON)}</code></pre><p class="small">Claude Desktop: <code>claude_desktop_config.json</code>. Windsurf: <code>mcp_config.json</code>. VS Code: <code>.vscode/mcp.json</code>, with <code>"servers"</code> in place of <code>"mcpServers"</code> and <code>"type": "stdio"</code>. Restart the client; it should list four <code>vernot_*</code> tools.</p>` : ""}
<pre class="agent-prompt"><code>${esc(agentPrompt(a.id))}</code></pre>
</div>`).join("\n")}
<h2 id="keep-rules">Keep the rules in your repo</h2>
<p>Paste this into the file your tool reads on every session, so later changes use VERNOT the same way.</p>
<table><thead><tr><th>Tool</th><th>File</th></tr></thead><tbody>
${RULE_FILES.map(([t, f]) => `<tr><td>${esc(t)}</td><td><code>${esc(f)}</code></td></tr>`).join("\n")}
</tbody></table>
<pre class="repo-rules agent-prompt" id="repo-rules"><code>${esc(repoRules())}</code></pre>
<h2 id="what-it-does">What the agent will and will not do</h2>
<ul>
<li><b>Will:</b> read <a href="/llms.txt">llms.txt</a> and the <a href="/quickstart.html">quickstart</a>, install <code>@vernotprotocol/sdk</code> or <code>vernot</code>, write one new script and run it.</li>
<li><b>Will not:</b> ask for an API key, print a secret key, sign you up, accept terms or pay. Keys are made on your machine and stay in <code>~/.vernot</code>.</li>
<li><b>VERNOT Cloud:</b> the dashboard's Get started page has its own prompt that also registers your agent's key. An agent only ever gets a sandbox key, from an environment variable you set; live keys stay with you.</li>
</ul>
<p class="small">Prefer to do it yourself? <code>npx create-vernot-app my-agent</code> makes a working example in one command, and the <a href="/quickstart.html">quickstart</a> is five steps.</p>`,
};
