// SPDX-License-Identifier: Apache-2.0
/**
 * What `setup` and `receipt` print last: how the project in this folder signs with the keys setup just registered.
 * It reads dependency files only and writes nothing. A coding agent shows the change to the person before making it.
 * Everything printed is fixed text, except paths and addresses (always as quoted strings) and checked names.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface WireAgent { name: string; key_id: string; file: string; mode: string; /** The key it had before it was renewed, and the day that one ends. */ before?: string; until?: string }
const BEFORE = (until?: string) => `the key it had before it was renewed, which ends on ${String(until).slice(0, 10)}. Until then this file works with either`;
export interface WireInput { cwd: string; agents: WireAgent[]; api: string; /** The account the agents are registered on. */ owner: string; /** False for any server but VERNOT Cloud: VERNOT_API_KEY is never sent there. */ cloud: boolean; /** Where the API key is saved, or null when it is only in the environment or there is none. */ keyFile: string | null }
type Lang = "ts" | "py";
export interface Found { lang: Lang; kit: string | null; dir: string }

/** One framework: the package that shows it is used, our wrapper for it, and the lines where the agent runs. */
interface Kit { id: string; dep: RegExp; label: string; get: string; use: string[] }
const ts = (id: string, dep: RegExp, label: string, get: string, ...use: string[]): Kit => ({ id, dep, label, get, use });
const py = (id: string, dep: RegExp, label: string, get: string, ...use: string[]): Kit => ({ id, dep, label, get: `from vernot.${get}`, use });
const SAME = "# the call you already make";
/** Agent frameworks first, then model SDKs, which those frameworks also depend on. */
export const KITS: Record<Lang, Kit[]> = {
  ts: [
    ts("openai", /^@openai\/agents(-core)?$/, "the OpenAI Agents SDK", "withVernotAgents", "const runner = new Runner(); // from @openai/agents, a new one per run", "withVernotAgents(runner, trail);", "const result = await runner.run(agent, input); // in place of run(agent, input)"),
    ts("mastra", /^@mastra\/core$/, "Mastra", "vernotMastraTools", "const agent = new Agent({ id, name, instructions, model, tools: vernotMastraTools(tools, trail) }); // the Agent you already make, with its tools wrapped", "const result = await agent.generate(input);", "await trail.output(result.text);"),
    ts("langchain", /^(@langchain\/.+|langchain)$/, "LangChain", "vernotCallbacks", "const result = await agent.invoke(input, { callbacks: [vernotCallbacks(trail)] });"),
    ts("kaiban", /^kaibanjs$/, "KaibanJS", "vernotKaibanTools", "const agent = new Agent({ name, role, goal, background, tools: vernotKaibanTools(tools, trail) }); // the Agent you already make, with its tools wrapped", "// then build and start the Team as you do today, before the finally below"),
    ts("vercel", /^ai$/, "the Vercel AI SDK", "vernotTools", "const result = await generateText({ model, prompt, tools: vernotTools(tools, trail) });", "await trail.output(result.text); // with streamText, after the stream has ended: await result.text"),
    ts("claude", /^@anthropic-ai\/sdk$/, "the Claude API", "vernotClaudeTools", "const result = await client.beta.messages.toolRunner({ model, max_tokens, messages, tools: vernotClaudeTools(tools, trail) }); // your tools, wrapped", "// your own loop over tool_use blocks instead? Use runClaudeToolUse(trail, block, (input) => yourTool(input))"),
    ts("gemini", /^@google\/genai$/, "Gemini", "vernotGeminiTool", "const tool = vernotGeminiTool([{ declaration, run }], trail); // one entry per function you give Gemini", "const result = await ai.models.generateContent({ model, contents, config: { tools: [tool] } });"),
  ],
  py: [
    py("openai", /^openai-agents$/, "the OpenAI Agents SDK", "openai_agents import VernotRunHooks", `result = await Runner.run(agent, input, hooks=VernotRunHooks(trail=trail))  ${SAME}, plus hooks`, "# already pass hooks there? A run takes one: make a class that extends VernotRunHooks and in each method calls super() and your own"),
    py("crewai", /^crewai$/, "CrewAI", "crewai import VernotCrewHooks", "with VernotCrewHooks(trail=trail) as hooks:  # run one crew at a time in a process: CrewAI hooks see every crew in it", `    out = crew.kickoff()  ${SAME}`, "    hooks.output(out.raw)"),
    py("adk", /^google-adk$/, "Google ADK", "adk import VernotAdkPlugin", 'runner = Runner(agent=agent, app_name="app", session_service=sessions, plugins=[VernotAdkPlugin(trail=trail)])  # the Runner you already make, plus plugins', "# then run it as you do today, before the finally below"),
    py("pydantic", /^pydantic-ai(-slim)?$/, "PydanticAI", "pydantic_ai import VernotCapability", "cap = VernotCapability(trail=trail)", `result = await agent.run(input, capabilities=[cap])  ${SAME}, plus capabilities`, "cap.output(result.output)"),
    py("llamaindex", /^llama-index(-core)?$/, "LlamaIndex", "llamaindex import vernot_tools", "agent = FunctionAgent(tools=vernot_tools(tools, trail), llm=llm)  # the agent you already make, with its tools wrapped", "out = await agent.run(input)", "trail.output(str(out))"),
    py("autogen", /^autogen-agentchat$/, "AutoGen", "autogen import vernot_stream", "async for message in vernot_stream(agent.run_stream(task=input), trail):  # the same messages as before", "    pass"),
    py("strands", /^strands-agents$/, "Strands Agents", "strands import VernotStrandsHooks", "agent = Agent(model=model, tools=tools, hooks=[VernotStrandsHooks(trail=trail)])  # the Agent you already make, plus hooks", "result = agent(input)"),
    py("agentframework", /^agent-framework(-core)?$/, "Microsoft Agent Framework", "agent_framework import VernotFunctionMiddleware", "mw = VernotFunctionMiddleware(trail=trail)", "agent = Agent(client=client, tools=tools, middleware=[mw])  # the Agent you already make, plus middleware", "result = await agent.run(input)", "mw.output(result.text)"),
    py("claudeagent", /^claude-agent-sdk$/, "the Claude Agent SDK", "claude_agent_sdk import VernotClaudeHooks", "hooks = VernotClaudeHooks(trail=trail)", "async for message in query(prompt=input, options=ClaudeAgentOptions(hooks=hooks.hooks())):  # the options you already use, plus hooks", "    pass"),
    py("smolagents", /^smolagents$/, "smolagents", "smolagents import vernot_agent", "result = vernot_agent(agent, trail).run(input)  # the agent you already have, wrapped. Runs at the same time need an agent each", "trail.output(result)"),
    py("haystack", /^haystack-ai$/, "Haystack", "haystack import vernot_tools", "agent = Agent(chat_generator=llm, tools=vernot_tools(tools, trail))  # the Agent you already make, with its tools wrapped", "out = agent.run(messages=messages)", 'trail.output(out["last_message"].text)'),
    py("dspy", /^dspy(-ai)?$/, "DSPy", "dspy import vernot_tools", 'react = dspy.ReAct("question -> answer", tools=vernot_tools(tools, trail))  # the module you already make, with its tools wrapped', "out = react(question=input)", "trail.output(out.toDict())"),
    py("upsonic", /^upsonic$/, "Upsonic", "upsonic import vernot_tools", "agent = Agent(model, tools=vernot_tools(tools, trail))  # the Agent you already make, with its tools wrapped", "trail.output(agent.do(task))"),
    py("langchain", /^(langchain(-.+)?|langgraph)$/, "LangChain", "langchain import VernotCallbackHandler", `result = agent.invoke(input, config={"callbacks": [VernotCallbackHandler(trail=trail)]})  ${SAME}, plus callbacks`),
    py("claude", /^anthropic$/, "the Claude API", "anthropic import vernot_claude_tools", "result = client.beta.messages.tool_runner(model=model, max_tokens=max_tokens, messages=messages, tools=vernot_claude_tools(tools, trail)).until_done()  # your tools, wrapped", "# your own loop over tool_use blocks instead? Use run_claude_tool_use(trail, block, lambda args: your_tool(**args))"),
    py("gemini", /^google-genai$/, "Gemini", "gemini import vernot_gemini_tools", "result = client.models.generate_content(model=model, contents=contents, config=types.GenerateContentConfig(tools=vernot_gemini_tools(tools, trail)))  # your functions, wrapped"),
    py("litellm", /^litellm$/, "LiteLLM", "litellm import VernotLogger", "with VernotLogger(trail=trail):  # in async code: async with. It sees every LiteLLM call in this process, so run one agent at a time", "    result = run_agent(input)  # the call you already make"),
  ],
};
const kitOf = (lang: Lang, id: string | null) => KITS[lang].find((k) => k.id === id);

/** A regular file of a sane size, as text. Older PowerShell writes requirements files as UTF-16. */
function read(f: string): string {
  try {
    const s = statSync(f);
    if (!s.isFile() || s.size > 1_000_000) return "";
    const b = readFileSync(f);
    return b[0] === 0xff && b[1] === 0xfe ? b.subarray(2).toString("utf16le") : b.toString("utf8").replace(/^\uFEFF/, "");
  } catch { return ""; }
}
const nameOf = (s: string) => /^[ \t]*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(s)?.[1].toLowerCase().replace(/[._]+/g, "-") ?? "";
/** Without a trailing comment; a # inside quotes stays. */
const bare = (l: string) => /^(?:[^"'#]|"[^"]*"|'[^']*')*/.exec(l)![0];

/** Names from the dependency tables of a pyproject.toml or Pipfile, and nothing else in it. */
function tomlDeps(text: string): string[] {
  const out: string[] = [];
  let table = "", inList = false;
  for (const l of text.split(/\r?\n/).slice(0, 20_000).map(bare)) {
    const head = /^[ \t]*\[+([^\]"']+)\]+[ \t]*$/.exec(l);
    if (head && !inList) {
      table = head[1].trim();
      const own = /^tool\.poetry\.(?:.+\.)?(?:dev-)?dependencies\.([\w-]+)$/.exec(table); // [tool.poetry.dependencies.crewai]
      if (own) out.push(nameOf(own[1]));
      continue;
    }
    if (/^(packages|dev-packages)$/.test(table) || /^tool\.poetry\.(.+\.)?(dev-)?dependencies$/.test(table)) { if (/^[ \t]*[\w."'-]+[ \t]*=/.test(l)) out.push(nameOf(l.replace(/["']/g, ""))); continue; }
    const lists = /^(project\.optional-dependencies|dependency-groups)$/.test(table) ? /^[ \t]*["']?[\w.-]+["']?[ \t]*=[ \t]*\[/ : /^(project|tool\.uv)$/.test(table) ? /^[ \t]*(dev-)?dependencies[ \t]*=[ \t]*\[/ : null;
    let rest = l;
    if (!inList) { const m = lists?.exec(l); if (!m) continue; inList = true; rest = l.slice(m[0].length); }
    for (const m of rest.matchAll(/"([^"]*)"|'([^']*)'/g)) out.push(nameOf(m[1] ?? m[2]));
    if (rest.replace(/"[^"]*"|'[^']*'/g, "").includes("]")) inList = false;
  }
  return out.filter(Boolean);
}

export function depsOf(dir: string): Record<Lang, string[] | null> {
  let ts: string[] | null = null;
  if (existsSync(join(dir, "package.json"))) {
    ts = [];
    try { const p = JSON.parse(read(join(dir, "package.json"))); ts = Object.keys({ ...p.dependencies, ...p.devDependencies }); } catch { /* not readable: no known framework */ }
  }
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => /^(pyproject\.toml|Pipfile|requirements.*\.(txt|in))$/.test(f)).slice(0, 20);
    if (existsSync(join(dir, "requirements"))) files.push(...readdirSync(join(dir, "requirements")).filter((f) => /\.(txt|in)$/.test(f)).slice(0, 20).map((f) => join("requirements", f)));
  } catch { /* unreadable folder */ }
  const py = files.length ? files.flatMap((f) => { const t = read(join(dir, f)); return /\.(txt|in)$/.test(f) ? t.split(/\r?\n/).map((l) => nameOf(l.split("#")[0])).filter(Boolean) : tomlDeps(t); }) : null;
  return { ts, py };
}

/** Folder names are printed, so only plain ones are looked in. */
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/;
export function below(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && PLAIN_NAME.test(d.name) && !/^(node_modules|dist|build|venv|env|requirements)$/.test(d.name)).map((d) => d.name).sort().slice(0, 40); } catch { return []; }
}

/** Every framework here and up to two folders down, nearest first. With none, the language of the nearest project. */
/** The folder itself and those up to two below it. */
export const foldersIn = (cwd: string): string[] => { const one = below(cwd); return ["", ...one, ...one.flatMap((d) => below(join(cwd, d)).map((e) => `${d}/${e}`))].slice(0, 400); };
export function detect(cwd: string): Found[] {
  const dirs = foldersIn(cwd);
  const found: Found[] = [];
  let plain: Found | null = null;
  for (const dir of dirs) {
    const deps = depsOf(join(cwd, dir));
    for (const lang of ["ts", "py"] as const) {
      const have = deps[lang];
      if (!have) continue;
      for (const k of KITS[lang]) if (have.some((x) => k.dep.test(x)) && found.length < 20) found.push({ lang, kit: k.id, dir });
      plain ??= { lang, kit: null, dir };
    }
  }
  return found.length ? found : plain ? [plain] : [];
}

const q = (s: string) => JSON.stringify(s);
declare const __VERNOT_MCP_VERSION__: string | undefined;
/** With its version, so a machine that keeps an older copy, which has no such command, runs this one. */
export const NPX = `npx -y @vernotprotocol/mcp${typeof __VERNOT_MCP_VERSION__ === "string" && /^\d+\.\d+\.\d+$/.test(__VERNOT_MCP_VERSION__) ? `@${__VERNOT_MCP_VERSION__}` : ""}`;
/** The side as the dashboard names it. The folders and the server still say sandbox. */
export const side = (mode: string): "live" | "test" => (mode === "live" ? "live" : "test");
export const KEYS_STAY = `The keys stay on this machine. Do not print, copy or commit them, and do not make or register another key. When the agent runs somewhere else, the person stores the contents of the key file there as the secret VERNOT_AGENT_KEY, and an API key as the secret VERNOT_AGENT_API_KEY. For GitHub Actions, Vercel, Fly or a Docker env file, the person can do that in their own terminal without seeing them: ${NPX} host <github, vercel, fly or file>`;
/** VERNOT_KEY, the line from the dashboard, counts on VERNOT Cloud only: like VERNOT_API_KEY it is never sent anywhere else. */
const missing = (i: WireInput) => `VERNOT signing key not found for ${i.agents[0].name}.${i.cloud ? ` New computer? In the VERNOT Cloud dashboard, open Agents, press New key beside ${i.agents[0].name}, and put the VERNOT_KEY line in .env here. No New key there?` : ""} Set VERNOT_AGENT_KEY to the contents of the key file the setup command registered.`;
const WRONG = "The VERNOT signing key is damaged, cannot be read, or is not the one registered for this agent. Check VERNOT_AGENT_KEY, or the key file when that is not set.";
const NO_API_KEY = "VERNOT API key not found, or not in the form of one. Set VERNOT_AGENT_API_KEY to an API key for this account.";
const OTHER_ACCOUNT = "This VERNOT API key belongs to another account than this agent. Set VERNOT_AGENT_API_KEY to one of the agent's own account.";

type Style = "ts" | "esm" | "cjs";
function styleOf(dir: string): Style {
  if (existsSync(join(dir, "tsconfig.json"))) return "ts";
  try { return JSON.parse(read(join(dir, "package.json"))).type === "module" ? "esm" : "cjs"; } catch { return "cjs"; }
}
/** Next.js and other bundlers want no extension on a TypeScript import; Node's own rules (node16, nodenext) want .js. */
const importPath = (dir: string, style: Style) => (style !== "ts" || /"module(Resolution)?"\s*:\s*"node(16|18|20|next)"/i.test(read(join(dir, "tsconfig.json"))) ? "./vernot-trail.js" : "./vernot-trail");

/** Where the API key comes from. VERNOT_API_KEY counts only on VERNOT Cloud, and only when setup saved no key of its own. */
const apiKeyEnv = (i: WireInput) => ["VERNOT_AGENT_API_KEY", ...(i.cloud && !i.keyFile ? ["VERNOT_API_KEY"] : [])];

/** The new file: it only ever uses the key setup registered, and says so when that key is not there. */
function tsFile(style: Style, i: WireInput): string[] {
  const get = (names: string, from: string) => (style === "cjs" ? `const { ${names} } = require(${q(from)});` : `import { ${names} } from ${q(from)};`);
  const x = style === "cjs" ? "" : "export ", t = (type: string) => (style === "ts" ? `: ${type}` : ""), env = (n: string) => `process.env.${n}`;
  return [
    ...(style === "cjs" ? ["// If the agent's own file uses import, change the require lines here to import and module.exports to export."] : []),
    get("existsSync, mkdirSync, readFileSync, writeFileSync", "node:fs"),
    get("Stamper, Trail, TrailFile, createIdentity, fileStampStore", "@vernotprotocol/sdk"),
    "",
    `const KEY_FILE = ${q(i.agents[0].file)};`,
    `const KEY_ID = ${q(i.agents[0].key_id)}; // the key registered for this agent: no other is used`,
    ...(i.agents[0].before ? [`const KEY_BEFORE = ${q(i.agents[0].before)}; // ${BEFORE(i.agents[0].until)}`] : []),
    ...(i.keyFile ? [`const API_KEY_FILE = ${q(i.keyFile)};`] : []),
    `const API = ${q(i.api)}, ACCOUNT = ${q(i.owner)}, AGENT = ${q(i.agents[0].name)};`,
    'const TRAILS = "trails"; // each run\'s readable record is saved here, with what the agent sent and got back',
    "const REDACTABLE = false; // true: what goes in and comes out of each tool can be taken out of a record later (redactTrail). For personal details",
    "",
    ...(i.cloud ? [
      "/** The VERNOT_KEY line from the dashboard (Agents, New key): this agent's name, an API key and a signing key. */",
      "function dashboardKey() {",
      `  const inFile = (f${t("string")}) => { try { return /^[ \\t]*(?:export[ \\t]+)?VERNOT_KEY[ \\t]*=[ \\t]*(\\S.*)$/m.exec(readFileSync(f, "utf8"))?.[1]; } catch { return undefined; } };`,
      `  const line = (${env("VERNOT_KEY")} || inFile(".env.local") || inFile(".env") || "").trim().replace(/^VERNOT_KEY\\s*=\\s*/, "").replace(/^(["'])(.*)\\1$/, "$2");`,
      "  const m = /^(\\S{1,128})\\.(vn_(?:live|test)_[\\w-]{8,200})\\.([\\w-]{43})$/.exec(line);",
      `  // The other side's key (Live or Test) is used only where this agent's own key file is not.`,
      `  return m && m[1] === AGENT && (m[2].split("_")[1] === ${q(side(i.agents[0].mode))} || !existsSync(KEY_FILE)) ? { apiKey: m[2], seed: Uint8Array.from(Buffer.from(m[3], "base64url")) } : null;`,
      "}",
      "",
    ] : []),
    "async function signingKey() {",
    `  const stored = ${env("VERNOT_AGENT_KEY")}?.trim(); // the contents of the key file, for hosts that keep secrets as variables`,
    ...(i.cloud ? ["  const made = stored ? null : dashboardKey();", "  if (made) return { me: await createIdentity({ seed: made.seed }), own: made.apiKey };"] : []),
    `  if (!stored && !existsSync(KEY_FILE)) throw new Error(${q(missing(i))});`,
    "  try {",
    '    const { seed } = JSON.parse(stored || readFileSync(KEY_FILE, "utf8"));',
    '    const me = await createIdentity({ seed: Uint8Array.from(Buffer.from(seed, "hex")) });',
    `    if (me.keyId === KEY_ID${i.agents[0].before ? " || me.keyId === KEY_BEFORE" : ""}) return { me, own: "" };`,
    "  } catch {} // not repeated: the error can quote the key",
    `  throw new Error(${q(WRONG)});`,
    "}",
    "",
    `let account${t("Promise<string | undefined> | undefined")};`,
    `const files = new WeakMap${style === "ts" ? "<Trail, TrailFile>" : ""}();`,
    "/** The file for one run's record, or null where nothing can be saved. Git leaves the folder out. */",
    "function recordFile() {",
    "  try {",
    "    mkdirSync(TRAILS, { recursive: true });",
    '    if (!existsSync(`${TRAILS}/.gitignore`)) writeFileSync(`${TRAILS}/.gitignore`, "*\\n");',
    '    const path = `${TRAILS}/${AGENT.replace(/[^\\w.-]+/g, "_")}-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}-${crypto.randomUUID().slice(0, 8)}.jsonl`;',
    '    writeFileSync(path, "", { mode: 0o600 });',
    "    return new TrailFile(path);",
    "  } catch { return null; }",
    "}",
    "",
    "/** One trail per run of the agent. */",
    `${x}async function newTrail() {`,
    "  const { me, own } = await signingKey();",
    `  const apiKey = (own || ${apiKeyEnv(i).map(env).join(" || ")}${i.keyFile ? ' || (existsSync(API_KEY_FILE) ? readFileSync(API_KEY_FILE, "utf8") : "")' : ' || ""'}).trim();`,
    `  if (!/^vn_(test|live)_[\\w-]+$/.test(apiKey)) throw new Error(${q(NO_API_KEY)});`,
    "  // Asked once per process. No answer in 2 seconds does not hold up the agent.",
    '  account ??= fetch(`${API}/v1/account/usage`, { headers: { "X-API-Key": apiKey }, redirect: "error", signal: AbortSignal.timeout(2000) })',
    "    .then((r) => (r.ok ? r.json() : null)).then((b) => b?.company_id, () => undefined);",
    "  const owner = await account;",
    `  if (!own && owner && owner !== ACCOUNT) throw new Error(${q(OTHER_ACCOUNT)});`,
    "  const file = recordFile();",
    "  // Receipts that could not be sent wait in this folder, and the next run sends them.",
    '  const unsent = `${TRAILS}/unsent/${apiKey.startsWith("vn_test_") ? "test" : "live"}-${AGENT.replace(/[^\\w.-]+/g, "_")}`;',
    '  const stamper = new Stamper({ apiUrl: API, apiKey, signerPublicKey: me.publicKey, mode: "background", ...(file ? { store: fileStampStore(unsent) } : {}),',
    `    onError: (_id${t("string")}, reason${t("string")}) => console.error("VERNOT receipt not sent:", reason) });`,
    '  if (!file) console.error("VERNOT: no readable record is saved here, because this folder can not be written.");',
    "  const trail = new Trail({ identity: me, peers: [] }, { stamper, redactable: REDACTABLE, ...(file ? { onSigned: file.signed, onRecord: file.add, onLateReceipt: file.late } : {}) });",
    "  if (file) files.set(trail, file);",
    "  return trail;",
    "}",
    "",
    "/** Call when the run ends, also when it failed. Waits for its receipts, 10 seconds at most. */",
    `${x}async function finish(trail${t("Trail")}) {`,
    `  const { stamper } = trail;`,
    "  if (!stamper) return; // a trail that sends nothing, as in tests",
    `  let timer${t("ReturnType<typeof setTimeout> | undefined")};`,
    "  const late = new Promise((r) => { timer = setTimeout(r, 10_000); }); // also keeps a short script running until then",
    "  const sent = trail.flush().then(() => stamper.close());",
    '  await Promise.race([sent, late]).catch((e) => console.error("VERNOT receipts:", e.message));',
    "  clearTimeout(timer);",
    '  try { files.get(trail)?.flush(); } catch (e) { console.error("VERNOT record not saved:", e instanceof Error ? e.message : e); }',
    "  const left = await stamper.pending();",
    '  if (left.length) console.error(`VERNOT receipts not sent: ${left.length}. ${(left[0].lastError || "queued").replace(/^queued$/, "No answer in time.")}${files.get(trail) ? " They are kept, and the next run sends them." : ""}`);',
    '  for (const r of trail.records) if (r.stamp?.status === "error") console.error("VERNOT receipt not made:", r.stamp.reason);',
    "}",
    ...(style === "cjs" ? ["", "module.exports = { newTrail, finish };"] : []),
  ];
}

const inside = (lines: string[]) => lines.map((l) => (l ? `  ${l}` : l));

function tsUse(kit: string | null, style: Style, from: string): string[] {
  const k = kitOf("ts", kit);
  const get = (names: string, path: string) => (style === "cjs" ? `const { ${names} } = require(${q(path)});` : `import { ${names} } from ${q(path)};`);
  return [
    `${get("newTrail, finish", from)}${style === "ts" ? " // run by plain node: ./vernot-trail.ts" : ""}`,
    ...(k ? [get(k.get, "@vernotprotocol/sdk")] : []),
    "",
    "const trail = await newTrail(); // inside the async function that runs the agent",
    "try {",
    ...inside(k?.use ?? ["await trail.call(callId, \"tool_name\", args); // before each action, with an id of your own", "await trail.result(callId, result); // after it"]),
    "} finally {",
    "  await finish(trail);",
    "}",
  ];
}

function pyFile(i: WireInput): string[] {
  const env = (n: string) => `os.environ.get("${n}")`;
  return [
    "import base64, json, os, re, secrets, threading, time, urllib.request",
    "from vernot import JsonFileStampStore, Stamper, Vernot, create_identity",
    "from vernot.trail import Trail",
    "",
    `KEY_FILE = ${q(i.agents[0].file)}`,
    `KEY_ID = ${q(i.agents[0].key_id)}  # the key registered for this agent: no other is used`,
    ...(i.agents[0].before ? [`KEY_BEFORE = ${q(i.agents[0].before)}  # ${BEFORE(i.agents[0].until)}`] : []),
    ...(i.keyFile ? [`API_KEY_FILE = ${q(i.keyFile)}`] : []),
    `API, ACCOUNT, AGENT = ${q(i.api)}, ${q(i.owner)}, ${q(i.agents[0].name)}`,
    'TRAILS = "trails"  # each run\'s readable record is saved here, with what the agent sent and got back',
    "REDACTABLE = False  # True: what goes in and comes out of each tool can be taken out of a record later (redact_trail). For personal details",
    "",
    ...(i.cloud ? [
      "def dashboard_key():",
      '    """The VERNOT_KEY line from the dashboard (Agents, New key): this agent\'s name, an API key and a signing key."""',
      `    line = (${env("VERNOT_KEY")} or "").strip()`,
      '    for name in (".env.local", ".env"):',
      "        if not line:",
      "            try:",
      '                with open(name, encoding="utf-8") as f:',
      '                    found = re.search(r"^[ \\t]*(?:export[ \\t]+)?VERNOT_KEY[ \\t]*=[ \\t]*(\\S.*)$", f.read(), re.M)',
      '                line = found.group(1).strip() if found else ""',
      "            except (OSError, UnicodeDecodeError):",
      "                pass",
      `    line = re.sub(r"^([\\"'])(.*)\\1$", r"\\2", re.sub(r"^VERNOT_KEY\\s*=\\s*", "", line))`,
      '    m = re.fullmatch(r"(\\S{1,128})\\.(vn_(?:live|test)_[A-Za-z0-9_-]{8,200})\\.([A-Za-z0-9_-]{43})", line)',
      "    # The other side's key (Live or Test) is used only where this agent's own key file is not.",
      `    if m and m.group(1) == AGENT and (m.group(2).split("_")[1] == ${q(side(i.agents[0].mode))} or not os.path.exists(KEY_FILE)):`,
      '        return m.group(2), base64.urlsafe_b64decode(m.group(3) + "=")',
      "    return None",
      "",
    ] : []),
    "class _NoRedirect(urllib.request.HTTPRedirectHandler):",
    "    def redirect_request(self, *args, **kwargs):",
    "        return None  # a redirect would carry the API key to another address",
    "",
    "_account = []",
    "def account_of(api_key):",
    '    """The account an API key belongs to. Asked once per process; no answer in 2 seconds does not hold up the agent."""',
    "    if not _account:",
    "        try:",
    '            req = urllib.request.Request(API + "/v1/account/usage", headers={"X-API-Key": api_key, "User-Agent": "vernot-agent"})',
    "            with urllib.request.build_opener(_NoRedirect).open(req, timeout=2) as r:",
    '                _account.append(json.load(r).get("company_id"))',
    "        except Exception:",
    "            _account.append(None)",
    "    return _account[0]",
    "",
    "def keys():",
    '    """This agent\'s signing key and API key. Error reporters save local variables, so a stop clears them first."""',
    "    me, api_key, problem = None, None, None",
    `    stored = (${env("VERNOT_AGENT_KEY")} or "").strip()  # the contents of the key file, for hosts that keep secrets as variables`,
    ...(i.cloud ? ["    made = None if stored else dashboard_key()", "    if made:", "        return create_identity(seed=made[1]), made[0]"] : []),
    "    if not stored and not os.path.exists(KEY_FILE):",
    `        problem = ${q(missing(i))}`,
    "    else:",
    "        try:",
    "            if not stored:",
    '                with open(KEY_FILE, encoding="utf-8") as f:',
    "                    stored = f.read()",
    '            me = create_identity(seed=bytes.fromhex(json.loads(stored)["seed"]))',
    "        except Exception:",
    "            pass  # not repeated: the error can quote the key",
    `        if me is None or me.key_id ${i.agents[0].before ? "not in (KEY_ID, KEY_BEFORE)" : "!= KEY_ID"}:`,
    `            problem = ${q(WRONG)}`,
    "    if not problem:",
    `        api_key = ${apiKeyEnv(i).map(env).join(" or ")} or ""`,
    ...(i.keyFile ? ["        if not api_key and os.path.exists(API_KEY_FILE):", '            with open(API_KEY_FILE, encoding="utf-8") as f:', "                api_key = f.read()"] : []),
    "        api_key = api_key.strip()",
    '        if not re.fullmatch(r"vn_(test|live)_[A-Za-z0-9_-]+", api_key):',
    `            problem = ${q(NO_API_KEY)}`,
    "        elif account_of(api_key) not in (None, ACCOUNT):",
    `            problem = ${q(OTHER_ACCOUNT)}`,
    "    if problem:",
    "        stored = me = api_key = None",
    "        raise RuntimeError(problem)",
    "    return me, api_key",
    "",
    "def record_file():",
    '    """The file for one run\'s record, or None where nothing can be saved. Git leaves the folder out."""',
    "    try:",
    "        os.makedirs(TRAILS, exist_ok=True)",
    '        if not os.path.exists(f"{TRAILS}/.gitignore"):',
    '            with open(f"{TRAILS}/.gitignore", "w") as f:',
    '                f.write("*\\n")',
    `        path = f"{TRAILS}/{re.sub(r'[^A-Za-z0-9_.-]+', '_', AGENT)}-{time.strftime('%Y-%m-%dT%H%M%S', time.gmtime())}-{secrets.token_hex(4)}.jsonl"`,
    "        os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))",
    "        return path",
    "    except OSError:",
    '        print("VERNOT: no readable record is saved here, because this folder can not be written.")',
    "        return None",
    "",
    "def new_trail():",
    '    """One trail per run of the agent."""',
    "    me, api_key = keys()",
    "    path, store = record_file(), None",
    "    if path:  # receipts that could not be sent wait in this folder, and the next run sends them",
    '        os.makedirs(f"{TRAILS}/unsent", mode=0o700, exist_ok=True)',
    `        store = JsonFileStampStore(f"{TRAILS}/unsent/{'test' if api_key[3:7] == 'test' else 'live'}-{re.sub(r'[^A-Za-z0-9_.-]+', '_', AGENT)}.json")`,
    '    stamper = Stamper(API, api_key, signer_public_key=me.public_key, mode="background", store=store,',
    '                      on_error=lambda _id, reason: print("VERNOT receipt not sent:", reason))',
    "    return Trail(Vernot(me, []), path=path, stamper=stamper, redactable=REDACTABLE)",
    "",
    "def finish(trail):",
    '    """Call when the run ends, also when it failed. Waits for its receipts, 10 seconds at most."""',
    "    if trail.stamper is None:  # a trail that sends nothing, as in tests",
    "        return",
    "    def send():",
    "        trail.flush()",
    "        trail.stamper.close()",
    "    t = threading.Thread(target=send, daemon=True)",
    "    t.start()",
    "    t.join(10)",
    "    left = trail.stamper.pending()",
    "    if left:",
    '        why = left[0].last_error if left[0].last_error not in ("", "queued") else "No answer in time."',
    '        print(f"VERNOT receipts not sent: {len(left)}. {why}" + (" They are kept, and the next run sends them." if trail.path else ""))',
    "    for r in trail.records:",
    '        if (r.get("stamp") or {}).get("status") == "error":',
    '            print("VERNOT receipt not made:", r["stamp"].get("reason"))',
  ];
}

function pyUse(kit: string | null): string[] {
  const k = kitOf("py", kit), later = k?.use.some((l) => /\bawait\b|^async /.test(l)); // the agent runs in async code
  return [
    ...(later ? ["import asyncio"] : []),
    "from vernot_trail import new_trail, finish",
    ...(k ? [k.get] : []),
    "",
    "trail = new_trail()",
    "try:",
    ...inside(inside(k?.use ?? ['trail.call(call_id, "tool_name", args)  # before each action, with an id of your own', "trail.result(call_id, result)  # after it"])),
    "finally:",
    later ? "    await asyncio.to_thread(finish, trail)" : "    finish(trail)  # in async code: await asyncio.to_thread(finish, trail)",
  ];
}

export const where = (f: Found) => (f.dir ? ` in the folder ${q(f.dir)}` : "");
/** How to get the package. `cmd` is one program and its arguments, or null when only the person knows which Python to use. */
export function installOf(f: Found, cwd: string): { cmd: string | null; say: string } {
  // A workspace keeps its lock file above. Not past the repository: what is there belongs to something else.
  const up: string[] = [join(cwd, f.dir), cwd];
  for (let d = cwd; !existsSync(join(d, ".git")) && dirname(d) !== d;) up.push((d = dirname(d)));
  if (!existsSync(join(up.at(-1)!, ".git"))) up.length = 2;
  // The nearest one counts. A Python folder without a pyproject.toml is no part of the project above it.
  const dirs = f.lang === "ts" || existsSync(join(cwd, f.dir, "pyproject.toml")) ? up : up.slice(0, 2);
  const locks = f.lang === "ts" ? ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"] : ["uv.lock", "poetry.lock", "Pipfile"];
  const lock = dirs.flatMap((d) => locks.filter((n) => existsSync(join(d, n))))[0], has = (n: string) => lock === n, of = (cmd: string) => ({ cmd, say: cmd });
  if (f.lang === "ts") return of(`${has("pnpm-lock.yaml") ? "pnpm add" : has("yarn.lock") ? "yarn add" : has("bun.lock") || has("bun.lockb") ? "bun add" : "npm install"} @vernotprotocol/sdk`);
  if (has("uv.lock")) return of("uv add vernot");
  if (has("poetry.lock")) return of("poetry add vernot");
  if (has("Pipfile")) return of("pipenv install vernot");
  return { cmd: null, say: "pip install vernot, and add vernot to the project's requirements" };
}

/** The code for one framework: the new file, then the lines where the agent runs. Exported for the tests that run it. */
export function codeFor(f: Found, i: WireInput): { file: string; body: string[]; use: string[] } {
  if (f.lang === "py") return { file: "vernot_trail.py", body: pyFile(i), use: pyUse(f.kit) };
  const dir = join(i.cwd, f.dir), style = styleOf(dir);
  return { file: style === "ts" ? "vernot-trail.ts" : "vernot-trail.js", body: tsFile(style, i), use: tsUse(f.kit, style, importPath(dir, style)) };
}

export const label = (f: Found) => (f.kit ? kitOf(f.lang, f.kit)!.label : f.lang === "ts" ? "TypeScript or JavaScript" : "Python");

/** The last lines of `setup` and `receipt`. */
export function wireLines(i: WireInput): string[] {
  const all = detect(i.cwd), a = i.agents[0];
  const more = i.agents.length > 1 ? ["Other agents set up here, each with its own KEY_FILE and KEY_ID:", ...i.agents.slice(1, 9).map((x) => `  ${x.name}: ${q(x.file)}, ${q(x.key_id)}`), ...(i.agents.length > 9 ? [`  and ${i.agents.length - 9} more beside it`] : [])] : [];
  if (!all.length) return ["", `Your agent's own code does not sign yet. Run this in the folder of your agent project, which installs the package and shows the change to make: ${NPX} add --agent ${side(a.mode)}/${a.name}`, ...more];
  const f = all[0], c = codeFor(f, i), tab = (l: string) => (l ? `   ${l}` : "");
  return [
    "",
    `Your agent's own code does not sign yet. This project uses ${label(f)}${where(f)}. The change to make, once the person agrees, so it signs as ${a.name} (${side(a.mode)}):`,
    ...(i.keyFile ? [] : [i.cloud ? "First set VERNOT_API_KEY where the agent runs. Make a key in the dashboard under API keys." : `First set VERNOT_AGENT_API_KEY where the agent runs, to an API key for ${q(i.api)}.`]),
    `1. Run${where(f)}: ${installOf(f, i.cwd).say}`,
    `2. Add a new file${where(f)}, ${c.file}:`,
    ...c.body.map(tab),
    "3. Where the agent runs:",
    ...c.use.map(tab),
    "4. Run the agent once. Its receipts show in the dashboard.",
    ...(all.length > 1 ? [`Also found here: ${all.slice(1, 6).map((x) => `${label(x)}${where(x)}`).join(", ")}. If the agent runs on one of those instead, tell the person, use the same key file, and see https://vernot.dev/integrations.md for the lines in step 3.`] : []),
    ...more,
    KEYS_STAY,
    ...(f.kit ? [] : ["Another framework? See https://vernot.dev/integrations.md for its wrapper, and keep the new file above."]),
  ];
}
