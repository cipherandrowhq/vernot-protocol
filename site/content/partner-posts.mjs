// One line under a post's short answer: what the partner is, with links to it, its quickstart and our step by step page.
// English only and drawn by build.mjs outside the post, so no translation goes stale. UPDATE adds live runs passed since the
// post was written (kit/live-tests, Dec 2026). The LiveKit post carries its own. Keyed by post slug.
const L = (url, name) => `<a href="${url}">${name}</a>`;
const VOICE = `${L("https://vapi.ai", "Vapi")}, ${L("https://www.retellai.com", "Retell AI")}, ${L("https://deepgram.com", "Deepgram")} and ${L("https://elevenlabs.io/agents", "ElevenLabs")} are platforms for building voice agents.`;
const one = (about, name, quickstart, page) => `${about} New to ${name}? Start with ${L(quickstart, "its quickstart")}. Then follow ${L("/" + page + ".html", "our step by step page")}.`;
const OPENAI_AGENTS = one(`${L("https://openai.github.io/openai-agents-python/", "The OpenAI Agents SDK")} is OpenAI's open source kit for building agents that use tools and hand work to each other.`, "it", "https://openai.github.io/openai-agents-python/quickstart/", "openai-agents");
const LANGCHAIN = one(`${L("https://www.langchain.com", "LangChain")} is an open source framework for building agents, and LangGraph is its library for agents that run in steps you control.`, "LangChain", "https://docs.langchain.com/oss/python/langchain/quickstart", "langchain");
const VERCEL = one(`${L("https://ai-sdk.dev", "The AI SDK")} is Vercel's open source TypeScript toolkit for building AI features and agents into web apps.`, "it", "https://ai-sdk.dev/docs/getting-started", "vercel-ai-sdk");
const GROK = one(`${L("https://x.ai", "Grok")} is xAI's family of models, and the xAI API lets your own software use them.`, "Grok", "https://docs.grok.com/developers/quickstart", "grok");

const LINE = {
  "signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs": `${VOICE} Step by step pages: ${L("/vapi.html", "Vapi")}, ${L("/retell.html", "Retell AI")}, ${L("/deepgram.html", "Deepgram")} and ${L("/elevenlabs.html", "ElevenLabs")}.`,
  "signed-call-records-twilio-voice-agents": one(`${L("https://www.twilio.com", "Twilio")} connects software to the phone network. Its ConversationRelay turns a call into text your agent can answer, and speaks the answer back.`, "ConversationRelay", "https://www.twilio.com/docs/voice/conversationrelay", "twilio"),
  "openai-realtime-signed-function-calls-voice-agents": `${L("https://developers.openai.com/api/docs/guides/realtime", "The OpenAI Realtime API")} lets an app talk with a model by voice, over one live connection. That page is also the place to start. Then follow ${L("/openai-realtime.html", "our step by step page")}.`,
  "openai-agents-sdk-tracing-signed-tool-calls": OPENAI_AGENTS,
  "langchain-langgraph-signed-tool-calls-langsmith-run-ids": LANGCHAIN,
  "langchain-agent-signed-receipts-vernot-cloud": LANGCHAIN,
  "langchain-vernot-signed-tool-calls-middleware": LANGCHAIN,
  "crewai-agent-signed-receipts-vernot-cloud": one(`${L("https://crewai.com", "CrewAI")} is a Python framework for teams of agents that split up a job, each with its own role and tools.`, "CrewAI", "https://docs.crewai.com/en/quickstart", "crewai"),
  "llamaindex-agent-signed-receipts-vernot-cloud": one(`${L("https://www.llamaindex.ai", "LlamaIndex")} is a framework for agents that work with your own documents and data.`, "LlamaIndex", "https://developers.llamaindex.ai/python/framework/getting_started/starter_example/", "llamaindex"),
  "vercel-ai-sdk-agent-example-signed-tool-calls-vernot-cloud": VERCEL,
  "vercel-ai-sdk-signed-model-answers-vernot": VERCEL,
  "grok-xai-api-signed-model-and-tool-calls": GROK,
  "grok-xai-agents-signed-tool-calls": GROK,
  "gemini-google-genai-sdk-signed-function-calls": one(`${L("https://aistudio.google.com/docs", "The Gemini API")} lets your own software use Google's Gemini models, and the Google GenAI SDK is how most code calls it.`, "it", "https://aistudio.google.com/docs/get-started", "gemini"),
  "mastra-agents-signed-tool-calls-tracing": one(`${L("https://mastra.ai", "Mastra")} is a TypeScript framework for building agents and workflows.`, "Mastra", "https://mastra.ai/docs", "mastra"),
  "pydantic-ai-signed-tool-calls-opentelemetry": one(`${L("https://pydantic.dev/docs/ai/overview/", "Pydantic AI")} is a Python agent framework from the team behind Pydantic.`, "Pydantic AI", "https://pydantic.dev/docs/ai/overview/", "pydantic-ai"),
  "microsoft-agent-framework-semantic-kernel-signed-tool-calls": one(`${L("https://learn.microsoft.com/en-us/agent-framework/overview/", "Microsoft Agent Framework")} is Microsoft's open source framework for building agents and workflows, and the successor to Semantic Kernel and AutoGen.`, "it", "https://learn.microsoft.com/en-us/agent-framework/get-started/", "microsoft-agent-framework"),
  "strands-agents-bedrock-agentcore-signed-tool-calls": one(`${L("https://strandsagents.com", "Strands Agents")} is an open source agent framework from AWS, and ${L("https://aws.amazon.com/bedrock/agentcore/", "Amazon Bedrock AgentCore")} is where AWS hosts agents.`, "Strands", "https://strandsagents.com/docs/user-guide/quickstart/overview/", "bedrock-agentcore"),
  "python-agent-frameworks-signed-trails": `Step by step pages for the frameworks here: ${L("/google-adk.html", "Google ADK")}, ${L("/autogen.html", "AutoGen")}, ${L("/crewai.html", "CrewAI")} and ${L("/llamaindex.html", "LlamaIndex")}. Each says what the framework does and links to its own quickstart.`,
  "signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor": `Step by step pages: ${L("/pydantic-ai.html", "Pydantic AI")}, ${L("/litellm.html", "LiteLLM")} and ${L("/claude-opentelemetry.html", "Claude")}. Each says what the tool does and links to its own docs.`,
};
const ran = (what, n = "all 10") => `Update, December 2026: ${what} passed ${n} checks on a live OpenAI model with real VERNOT Cloud stamps.`;
const UPDATE = {
  "openai-agents-sdk-tracing-signed-tool-calls": ran("since this post was written, an agent with the Python hooks"),
  "langchain-langgraph-signed-tool-calls-langsmith-run-ids": ran("since this post was written, a LangGraph agent with the Python handler"),
  "pydantic-ai-signed-tool-calls-opentelemetry": ran("since this post was written, a Pydantic AI agent"),
  "microsoft-agent-framework-semantic-kernel-signed-tool-calls": ran("since this post was written, Agent Framework and Semantic Kernel each"),
  "strands-agents-bedrock-agentcore-signed-tool-calls": ran("since this post was written, Strands and AgentCore each") + " The AgentCore server ran on our own machine, not in AWS.",
  "python-agent-frameworks-signed-trails": ran("since this post was written, OpenAI Agents, CrewAI, Google ADK, LlamaIndex, AutoGen and LangGraph each") + " ADK ran on an OpenAI model, not Gemini.",
  "signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor": "Update, December 2026: since this post was written, Pydantic AI passed all 10 checks and LiteLLM all 6 on a live OpenAI model with real VERNOT Cloud stamps. The Claude Agent SDK is not tested on a live model yet.",
};
export const PARTNER_POSTS = Object.keys(LINE);
export const PARTNER_UPDATES = Object.keys(UPDATE);
/** What goes under the short answer of an English post, or nothing. */
export const partnerNote = (slug) => (LINE[slug] ? `<p>${LINE[slug]}</p>\n` : "") + (UPDATE[slug] ? `<p>${UPDATE[slug]}</p>\n` : "");
