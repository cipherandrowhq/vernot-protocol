// Agent framework pages. The agents are content/code/partners/*, run as printed with a real model (names of the runs:
// kit/live-tests/frameworks_live.py, 21 and 22 Dec 2026, and the local runs of 24 Dec 2026 described in each `tested`).
import { SITE } from "./site.mjs";
import { code, partnerPage, pre } from "./partner-template.mjs";

const GATEWAY = `<p>For rules you don't want to write in each agent, <a href="${SITE.cloud}/gateway.html">the VERNOT Cloud gateway</a> sets spending and tool limits, holds risky calls until a person approves, and has a kill switch. It covers the calls you route through it.</p>`;
const REQUIRED = (extra) => `<p>With a stamper, <code>stamp="required"</code> means no receipt, no action: ${extra}</p>
${pre(`v = Vernot(me, peers)
trail = Trail(v, path="trail.jsonl", stamper=stamper, stamp="required")`)}
${GATEWAY}`;
const PY_CHECK = {
  checkIntro: "Send someone the trail file and <code>agent-key.json</code>, which holds only the public half of the key. They can check it offline, with no account:",
  checkAfter: `Change an amount, or cut a step out, and it says what is wrong. The file holds the arguments and results in full, so treat it like any log with data in it. To share it without them, make the trail with <code>redactable=True</code> and send <code>redact_trail(records)</code>. The copy still checks out.`,
};
const SIGNED = (more = []) => [
  ["Before a tool runs", "The tool's name and arguments, with the agent's own key (ML-DSA-44, a quantum safe signature)"],
  ["After it runs", "The result, or the error"],
  ["At the end", "The agent's final answer, then a closing record that counts the steps"],
  ...more,
];
const TRUE = "A signature shows who signed and that nothing changed since. It does not show that a tool's answer was true.";
const HOSTED = (who) => `Tools that run on ${who}'s side never reach your code, so they are not signed.`;
const FILE = "Use a new file for each run, as the sample does. Once a record is closed, nothing can be added to it.";
const CHANGE = (q = "Will it change how my agent behaves?") => [q, "No. Your tools keep their names, descriptions and arguments, so the model sees the same thing. The call is signed, your tool runs, and the result is signed."];
const LOCAL = "On 24 December 2026 we ran the agent on this page as printed, with the published package. An open model on our own machine stood in for the hosted one.";
const CAUGHT = "The record checked out, and copies with a step cut out or the ending removed were refused.";
const LIVE10 = "In December 2026 an agent on a live OpenAI model, stamping with VERNOT Cloud, passed all 10 checks. They include that a call Cloud would not stamp never ran.";
const py = (name) => ({ main: code(`${name}-agent.py`), check: code("check.py"), cloud: code("cloud.py") });
const KEY = (k) => `Set <code>${k}</code>, then run it.`;

const openaiAgents = partnerPage({
  slug: "openai-agents", name: "OpenAI Agents SDK", owner: "OpenAI", quickstart: "https://openai.github.io/openai-agents-python/quickstart/",
  post: ["openai-agents-sdk-tracing-signed-tool-calls", "The post: receipts linked to the SDK's own traces"],
  title: "How to sign and verify tool calls in the OpenAI Agents SDK",
  seoTitle: "OpenAI Agents SDK: sign and verify tool calls | VERNOT",
  description: "Sign every tool call, handoff and answer of an OpenAI Agents SDK agent, then check the record offline. Install, a working agent, a check anyone can run, and receipts.",
  lede: `The <a href="https://openai.github.io/openai-agents-python/">OpenAI Agents SDK</a> is OpenAI's open source framework for building agents that use tools and hand work to each other. VERNOT adds one object to a run and signs every tool call, result, handoff and answer.`,
  build: "Use it to build a refund agent, a support team of agents or an internal assistant with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[openai-agents]"`, installNote: `TypeScript: <code>npm install @vernotprotocol/sdk @openai/agents</code>, then <code>withVernotAgents(runner, v)</code>. The post below has a TypeScript sample.`,
  sampleTitle: "A refund agent that signs what it does", samples: py("openai-agents"), sampleAfter: `<p>${KEY("OPENAI_API_KEY")} The record links to the SDK's own traces: each signed call carries the trace and span ids.</p>`,
  ...PY_CHECK, signed: SIGNED([["When one agent hands over to another", "Who handed over, and to whom"]]),
  control: REQUIRED("if VERNOT Cloud can't stamp a tool call, the run stops before the tool runs."),
  use: ["a refund someone disputes", `<p>A customer says they were promised a full refund. The trail shows the agent called <code>issue_refund</code> once, with 18 dollars, and what it told the customer after. Change the 18 to 180 and the check fails, for you as well as for them.</p>`],
  tested: `${LIVE10} ${LOCAL} ${CAUGHT}`,
  limits: [HOSTED("OpenAI"), "In TypeScript the SDK does not wait for hooks, so <code>stamp: \"required\"</code> is Python only.", FILE, TRUE],
  faq: [CHANGE(), ["Does it work with models from other companies?", `Yes. It hooks into the runner, not the model. Our own run used an open model, and there is <a href="/blog/grok-xai-agents-signed-tool-calls.html">a post on Grok</a>.`], ["Do I still need the SDK's tracing?", "Keep it. Tracing helps your team debug. The signed record is for people who can't see your traces or have no reason to trust them."]],
});

const gemini = partnerPage({
  slug: "gemini", name: "Gemini API", owner: "Google", quickstart: "https://aistudio.google.com/docs/get-started",
  post: ["gemini-google-genai-sdk-signed-function-calls", "The post: signing Gemini function calls, step by step"],
  title: "How to sign and verify function calls with the Gemini API",
  seoTitle: "Gemini function calling: sign and verify every call | VERNOT",
  description: "Sign every function Gemini calls and the result it gets back, then check the record offline. Install, a working sample, a check anyone can run, and receipts.",
  lede: `The <a href="https://aistudio.google.com/docs">Gemini API</a> gives your code access to Google's Gemini models, which can ask to call functions you wrote. VERNOT wraps those functions and signs each call before it runs and its result after.`,
  build: "Use it to build an expense assistant, a data helper or a booking agent with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[gemini]"`, installNote: `TypeScript: <code>npm install @vernotprotocol/sdk @google/genai</code>, then <code>vernotGeminiTool</code>. The post below has a TypeScript sample.`,
  sampleTitle: "An expense assistant that signs what it does", samples: py("gemini"), sampleAfter: `<p>${KEY("GEMINI_API_KEY")} If you write your own function calling loop, use <code>run_gemini_function_calls</code> from the same module.</p>`,
  ...PY_CHECK, signed: SIGNED(),
  control: REQUIRED("if VERNOT Cloud can't stamp a function call, the function does not run and Gemini is told it failed."),
  use: ["an expense nobody remembers filing", `<p>Finance finds a 42 dollar taxi expense and asks who filed it. The trail shows the assistant called <code>add_expense</code> with that vendor and amount, when, and with which agent's key. The finance team can check that without access to your systems.</p>`],
  tested: "The tests run Google's real SDKs for Python and TypeScript against a stand in for the Gemini API. In December 2026 the Python version also passed two runs with a live Gemini model: both function calls signed and checked, and nothing ran when a stamp could not be made. Those two runs did not use live VERNOT Cloud stamps.",
  limits: [HOSTED("Google"), "Gemini's automatic function calling gives your code no call id, so those records carry a name and a counter in its place.", FILE, TRUE],
  faq: [CHANGE("Will it change what Gemini sees?"), ["Does it work with async code?", "Yes, with <code>client.aio</code>."], ["Does it work with Google's agent framework?", `For Google ADK there is a plugin. See <a href="/google-adk.html">the Google ADK page</a>.`]],
});

const adk = partnerPage({
  slug: "google-adk", name: "Google ADK", owner: "Google", quickstart: "https://adk.dev/get-started/quickstart/",
  post: ["python-agent-frameworks-signed-trails", "The post: signed records for Python agent frameworks"],
  title: "How to sign and verify tool calls in Google ADK",
  seoTitle: "Google ADK: sign and verify every agent tool call | VERNOT",
  description: "One plugin signs every tool call in a Google ADK runner, across all its agents. Install, a working agent, a check anyone can run, and receipts.",
  lede: `<a href="https://adk.dev">Google's Agent Development Kit</a>, or ADK, is an open source framework for building agents and teams of agents. VERNOT is one plugin on the runner. It signs every tool call and result from every agent that runner drives.`,
  build: "Use it to build an office assistant, a research team of agents or a back office workflow with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[adk]"`,
  sampleTitle: "An office assistant that signs what it does", samples: py("google-adk"), sampleAfter: `<p>${KEY("GEMINI_API_KEY")} The plugin goes on the runner, so agents you add later are covered too.</p>`,
  ...PY_CHECK, signed: SIGNED(),
  control: REQUIRED("if VERNOT Cloud can't stamp a tool call, the tool does not run."),
  use: ["a room booked twice", `<p>Two teams turn up for the same room, and each blames the assistant. The trail shows one <code>book_room</code> call for the Oak room at 15:00 and the calendar's answer. The second booking did not come from the assistant, and either team can check that.</p>`],
  tested: `${LIVE10} ${LOCAL} ${CAUGHT} ADK on a live Gemini model is not tested yet.`,
  limits: [HOSTED("Google"), FILE, TRUE, "Python only."],
  faq: [CHANGE(), ["Does it cover agents inside other agents?", "Yes. ADK runs plugins for every agent the runner drives."], ["Does it work with models other than Gemini?", "Yes, through ADK's LiteLLM support. That is how both of our real model runs were done."]],
});

const pydantic = partnerPage({
  slug: "pydantic-ai", name: "Pydantic AI", owner: "Pydantic", quickstart: "https://pydantic.dev/docs/ai/overview/",
  post: ["pydantic-ai-signed-tool-calls-opentelemetry", "The post: receipts linked to OpenTelemetry spans"],
  title: "How to sign and verify tool calls in Pydantic AI",
  seoTitle: "Pydantic AI: sign and verify every tool call | VERNOT",
  description: "One capability signs every tool call and result of a Pydantic AI agent. Install, a working agent with its own limit, a check anyone can run, and receipts.",
  lede: `<a href="https://pydantic.dev/docs/ai/overview/">Pydantic AI</a> is a Python framework for building agents with typed inputs and outputs, from the team behind Pydantic. VERNOT is one capability on the agent. It signs every tool call and result, and can refuse a call before it runs.`,
  build: "Use it to build a pricing agent, a data entry agent or an operations assistant with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[pydantic-ai]" openai`,
  sampleTitle: "A pricing agent with a limit", samples: py("pydantic-ai"), sampleAfter: `<p>${KEY("OPENAI_API_KEY")} Any model Pydantic AI supports will do. If the agent tries a price under 5 dollars, <code>set_price</code> does not run, and the refusal is signed.</p>`,
  ...PY_CHECK, signed: SIGNED(),
  control: `<p><code>before_call</code> in the sample is your own rule: raise an error and the tool does not run. With a stamper you can also ask for <code>stamp="required"</code>, and then a call with no receipt does not run either.</p>
${GATEWAY}`,
  use: ["a price that was wrong for an hour", `<p>A mug sold for 1 dollar this morning and everyone suspects the pricing agent. The trail shows it set the price once, to 14 dollars, and that a try at 1 dollar was refused. The change came from somewhere else, and the shop can show its supplier the same file.</p>`],
  tested: `${LIVE10} ${LOCAL} ${CAUGHT}`,
  limits: [HOSTED("the model provider"), "Tools that wait for approval, and durable runs, are not tested.", FILE, TRUE, "Python only."],
  faq: [CHANGE(), ["Does it work with Logfire or OpenTelemetry?", "With instrumentation on, each signed record carries the ids of the tool's span and the span carries the receipt ids. We tested that with OpenTelemetry, not with Logfire."]],
});

const mastra = partnerPage({
  slug: "mastra", name: "Mastra", quickstart: "https://mastra.ai/docs",
  post: ["mastra-agents-signed-tool-calls-tracing", "The post: receipts linked to Mastra's tool spans"],
  title: "How to sign and verify tool calls in a Mastra agent",
  seoTitle: "Mastra agents: sign and verify every tool call | VERNOT",
  description: "One wrapper signs every tool call and result of a Mastra agent. Install, a working TypeScript agent, a check anyone can run, and receipts.",
  lede: `<a href="https://mastra.ai">Mastra</a> is a TypeScript framework for building agents and workflows. VERNOT wraps the tools you give an agent, and signs each call before the tool runs and its result after.`,
  build: "Use it to build a booking agent, a support agent or an assistant inside your product with a record of every tool call you connect that anyone can check.",
  install: "npm install @vernotprotocol/sdk @mastra/core zod",
  sampleTitle: "A booking agent that signs what it does",
  samples: { main: code("mastra-agent.mjs"), check: code("check.mjs"), cloud: `import { registerAgentKey, Stamper } from "@vernotprotocol/sdk";

const apiKey = process.env.VERNOT_API_KEY;
const cloud = { apiUrl: "https://api.vernot.dev", apiKey };
// Agent names are shared by every account, so make yours unique.
const agentId = \`my-agent-\${identity.keyId.slice(0, 8)}\`;
const reg = await registerAgentKey({ ...cloud, identity, agentId });
if (reg.status === "failed") throw new Error(reg.next ?? reg.error);

const stamper = new Stamper(cloud);
const trail = new Trail({ identity, peers }, { stamper });
// ... run the agent as above, then before the program ends:
// flush waits for the last receipts
await trail.flush();` },
  sampleAfter: `<p>${KEY("OPENAI_API_KEY")} The tools keep Mastra's own type, so you can use them anywhere you use a Mastra tool.</p>`,
  checkIntro: "Send someone <code>record.json</code>. It holds the public half of the key and never the secret half. They can check it offline, with no account:",
  checkAfter: `Change a step or cut one out and the check fails. The file holds the arguments and results in full. To share it without them, make the trail with <code>redactable: true</code> and send <code>redactTrail(records)</code>. The copy still checks out.`,
  signed: SIGNED(),
  control: `<p>With a stamper, <code>stamp: "required"</code> means no receipt, no action: if VERNOT Cloud can't stamp a tool call, the tool does not run and the model gets an error.</p>
${pre(`const trail = new Trail({ identity, peers }, { stamper, stamp: "required" });`)}
${GATEWAY}`,
  use: ["a booking the guest says they never cancelled", `<p>A guest arrives and their booking is gone. The trail shows the agent called <code>cancelBooking</code> for B-310, when, and what the booking system answered. The hotel can show the guest the exact step, and the guest can check that the record was not written afterwards to fit.</p>`],
  tested: `${LOCAL} ${CAUGHT} A second run showed that a call VERNOT Cloud could not stamp never ran. We have not tested Mastra with a hosted model and real stamps yet.`,
  limits: [HOSTED("the model provider"), "Workflows, MCP tools, and tools that pause and resume are not tested.", "Use a new trail for each run. Once a record is closed, nothing can be added to it.", TRUE],
  faq: [CHANGE(), ["Do I need Mastra's tracing on?", "No. If it is on, each signed record carries the ids of the tool's span and the span carries the receipt ids."]],
});

const microsoft = partnerPage({
  slug: "microsoft-agent-framework", name: "Microsoft Agent Framework", owner: "Microsoft", quickstart: "https://learn.microsoft.com/en-us/agent-framework/get-started/",
  post: ["microsoft-agent-framework-semantic-kernel-signed-tool-calls", "The post: Agent Framework and Semantic Kernel in detail"],
  title: "How to sign and verify tool calls in Microsoft Agent Framework",
  seoTitle: "Microsoft Agent Framework and Semantic Kernel: sign tool calls | VERNOT",
  description: "One piece of middleware signs every tool call and result in Microsoft Agent Framework, and one filter does it in Semantic Kernel. Install, working agents, a check, and receipts.",
  lede: `<a href="https://learn.microsoft.com/en-us/agent-framework/overview/">Microsoft Agent Framework</a> is Microsoft's open source framework for building agents and workflows, and the successor to Semantic Kernel and AutoGen. VERNOT is one piece of middleware on the agent. It signs every function call and result.`,
  build: "Use it to build an invoice agent, an IT helper or a finance workflow with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[agent-framework]" agent-framework-openai`,
  sampleTitle: "An invoice agent that signs what it does", samples: py("microsoft-agent-framework"),
  sampleAfter: `<p>${KEY("OPENAI_API_KEY")} Put the VERNOT middleware last in the list, so it signs the arguments your function really gets.</p>
<h2 id="semantic-kernel">The same agent in Semantic Kernel</h2>
<p>Still on <a href="https://learn.microsoft.com/en-us/semantic-kernel/get-started/quick-start-guide">Semantic Kernel</a>? <code>pip install "vernot[semantic-kernel]"</code> and add one filter:</p>
${pre(code("semantic-kernel-agent.py"))}`,
  ...PY_CHECK, signed: SIGNED(),
  control: REQUIRED("if VERNOT Cloud can't stamp a function call, the function does not run and the loop stops."),
  use: ["an invoice paid too early", `<p>An auditor asks who approved invoice INV-77. The trail shows the agent called <code>approve_invoice</code> for 310 dollars, when, and with which agent's key. The auditor runs the check on their own laptop and does not have to take your log's word for it.</p>`],
  tested: `In December 2026 both an Agent Framework agent and a Semantic Kernel agent on a live OpenAI model, stamping with VERNOT Cloud, passed all 10 checks. They include that a call Cloud would not stamp never ran. On 24 December 2026 we ran both agents on this page as printed, with the published package. An open model on our own machine stood in for the hosted one. ${CAUGHT}`,
  limits: [HOSTED("the model provider"), "MCP tools, streaming runs and Agent Framework's own approval flow are not tested.", FILE, TRUE, "Python only. There is no .NET package."],
  faq: [CHANGE(), ["Does it work with Azure models?", "The middleware does not depend on the model client, so it should. We tested with the OpenAI client and not with Azure."]],
});

const agentcore = partnerPage({
  slug: "bedrock-agentcore", name: "Amazon Bedrock AgentCore", owner: "AWS", quickstart: "https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-get-started-cli.html",
  post: ["strands-agents-bedrock-agentcore-signed-tool-calls", "The post: Strands and AgentCore in detail"],
  title: "How to sign and verify tool calls in Bedrock AgentCore and Strands Agents",
  seoTitle: "Bedrock AgentCore and Strands Agents: sign tool calls | VERNOT",
  description: "Sign every tool call of a Strands agent, with one record per AgentCore session. Install, working agents, a check anyone can run, and receipts.",
  lede: `<a href="https://strandsagents.com">Strands Agents</a> is an open source agent framework from AWS, and <a href="https://aws.amazon.com/bedrock/agentcore/">Amazon Bedrock AgentCore</a> is where AWS hosts agents. VERNOT is one hook on the agent. It signs every tool call and result, and on AgentCore it keeps one record per session.`,
  build: "Use it to build an operations agent, a cloud helper or a customer agent on AWS with a record of every tool call you connect that anyone can check.",
  install: `pip install "vernot[agentcore]"    # AgentCore and Strands
pip install "vernot[strands]"      # Strands only`,
  sampleTitle: "A Strands agent that signs what it does", samples: py("strands"),
  sampleAfter: `<p>New to Strands? Here is <a href="https://strandsagents.com/docs/user-guide/quickstart/overview/">its quickstart</a>. It uses a Bedrock model by default, so your AWS credentials and region need to be set.</p>
<h2 id="agentcore">On AgentCore, one record per session</h2>
${pre(code("agentcore-agent.py"))}
<p>Every request in a session adds to the same record, in <code>trails/agentcore-&lt;session id&gt;.jsonl</code>. AgentCore keeps those files only while the session's machine is alive, so copy them to your own storage. When a session is over, <code>trails.trail(context).seal()</code> closes its record.</p>`,
  ...PY_CHECK, signed: SIGNED([["On AgentCore", "The session id, in every tool record"]]),
  control: REQUIRED("if VERNOT Cloud can't stamp a tool call, the tool does not run and the model is told why."),
  use: ["a restart in the middle of the night", `<p>Billing went down at 02:10. The trail shows the agent called <code>restart_service</code> for billing at 02:12, after the outage began, and what came back. The team can rule the agent out as the cause, and show its customer the same record.</p>`],
  tested: `${LIVE10} That covers Strands and AgentCore, one run each. ${LOCAL} ${CAUGHT}`,
  limits: ["Not yet deployed to AgentCore in AWS. We ran the same AgentCore app on our own machine.", HOSTED("the model provider"), "If another hook swaps the tool, add the VERNOT hook after it, so it signs the tool that really runs.", FILE, TRUE, "Python only."],
  faq: [CHANGE(), ["Can I use AgentCore without Strands?", "Yes. <code>trails.trail(context)</code> gives you the session's trail, and you can pass it to the VERNOT hook for the framework you use."]],
});

const autogen = partnerPage({
  slug: "autogen", name: "AutoGen", owner: "Microsoft", quickstart: "https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/quickstart.html",
  post: ["python-agent-frameworks-signed-trails", "The post: signed records for Python agent frameworks"],
  title: "How to sign and verify tool calls in AutoGen",
  seoTitle: "AutoGen: sign and verify every agent tool call | VERNOT",
  description: "Wrap an AutoGen run and every tool call, result, handoff and answer is signed. Install, a working agent, a check anyone can run, and receipts.",
  lede: `<a href="https://microsoft.github.io/autogen/stable/">AutoGen</a> is an open source framework from Microsoft for agents that work together by talking. VERNOT wraps the stream of a run and signs every tool call, result, handoff and answer in it.`,
  build: "Use it to build a team of agents for operations, research or support with a record of who did what that anyone can check.",
  install: `pip install "vernot[autogen]" "autogen-ext[openai]"`,
  sampleTitle: "A workshop agent that signs what it does", samples: py("autogen"), sampleAfter: `<p>${KEY("OPENAI_API_KEY")} It works the same on a team: pass <code>team.run_stream(...)</code>.</p>
<p>Starting something new? Microsoft now points new projects to Agent Framework. We have <a href="/microsoft-agent-framework.html">a page for that too</a>.</p>`,
  ...PY_CHECK, signed: [["As the run reports each tool call", "The tool's name and arguments, with the agent's own key (ML-DSA-44, a quantum safe signature)"], ["As it reports each result", "The result, or the error"], ["When one agent hands over to another", "Who handed over, and to whom"], ["At the end", "The final answer, then a closing record that counts the steps"]],
  control: `<p>The stream reports what happened, so it can't stop a tool. To stop one, wrap the tool itself. With <code>stamp="required"</code> on the trail, it then does not run unless its call got a receipt first:</p>
${pre(`from vernot import signed_tool

order = signed_tool(order_part, trail=trail)
agent = AssistantAgent("workshop", model_client=model, tools=[order])`)}
<p>Use one or the other for a tool, or it is recorded twice.</p>
${GATEWAY}`,
  use: ["forty parts in place of four", `<p>Forty brake parts arrive and the workshop wanted four. The trail shows the agent called <code>order_part</code> with a count of 4 and what the supplier's system answered. The mistake happened after the order left, and the supplier can check that record itself.</p>`],
  tested: `${LIVE10} ${LOCAL} ${CAUGHT}`,
  limits: [HOSTED("the model provider"), "For AgentChat, version 0.4 and later.", FILE, TRUE, "Python only."],
  faq: [CHANGE(), ["Does it cover a team of agents?", "Yes. Handoffs are signed too, so the record shows which agent passed the work on. One key signs for the whole run."]],
});

const litellm = partnerPage({
  slug: "litellm", name: "LiteLLM", quickstart: "https://docs.litellm.ai/docs/",
  post: ["signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor", "The post: signed records for LiteLLM and coding agents"],
  title: "How to sign and verify model calls that go through LiteLLM",
  seoTitle: "LiteLLM: sign and verify every model call | VERNOT",
  description: "One callback signs every model call and answer that goes through LiteLLM, whichever provider it uses. Install, a working sample, a check anyone can run, and receipts.",
  lede: `<a href="https://www.litellm.ai">LiteLLM</a> gives you one way to call more than 100 language models, as a Python library or as a proxy your whole company uses. VERNOT is one callback. It signs every call and every answer that goes through it.`,
  build: "Use it to build a company-wide record of what was sent to which model and what came back, one that anyone can check.",
  install: `pip install "vernot[litellm]"`,
  sampleTitle: "One signed model call", samples: py("litellm"),
  sampleAfter: `<p>${KEY("OPENAI_API_KEY")} For the LiteLLM proxy, put the logger in a Python file and name it under <code>litellm_settings: callbacks:</code> in your config.</p>`,
  ...PY_CHECK, checkAfter: `Change a word of a question or an answer and the check fails. The file holds them in full. To keep the text out of the signed records, make the trail with <code>redactable=True</code>, and share <code>redact_trail(records)</code>.`,
  signed: [["For each model call", "The model's name and the messages sent, with your own key (ML-DSA-44, a quantum safe signature)"], ["For each answer", "The reply, including any tools the model asked for, or the error"], ["When you close the trail", "A closing record that counts the steps"]],
  control: `<p>LiteLLM reports a call after it has happened, so this callback records and can't refuse. To refuse tool calls, sign them where they run, with the page for your framework.</p>
${GATEWAY}`,
  use: ["what the model was really asked", `<p>A client asks what was sent to an outside model on their behalf. The trail lists each call with its model and messages. The company can show those calls, signed at the time, and the client can check that none were edited or taken out of the record later.</p>`],
  tested: "In December 2026 a run on a live OpenAI model, stamping with VERNOT Cloud, passed all 6 checks. " + `${LOCAL} ${CAUGHT}`,
  limits: ["Only calls that go through LiteLLM are recorded.", "Your own tools are not signed here, only the model's request to use them.", FILE, TRUE],
  faq: [["Will it slow my model calls down?", "LiteLLM runs the callback after the answer is back. We have not measured the effect under load."], ["Does it work with the proxy?", "The callback is made for both. Our live runs used the Python library, not the proxy."]],
});

export const FRAMEWORK_PARTNERS = [openaiAgents, gemini, adk, pydantic, mastra, microsoft, agentcore, autogen, litellm];
