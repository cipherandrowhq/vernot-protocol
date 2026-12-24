// Framework integration posts of 17 Dec 2026, one file each.
import OPENAI from "./openai-agents-tracing.mjs";
import GROK from "./grok.mjs";
import GEMINI from "./gemini.mjs";
import LANGGRAPH from "./langgraph.mjs";
import AGENTCORE from "./bedrock-agentcore.mjs";
import MICROSOFT from "./microsoft-agent-framework.mjs";
import MASTRA from "./mastra.mjs";
import PYDANTIC from "./pydantic-ai.mjs";
import LANGCHAIN_CLOUD from "./langchain-cloud-receipts.mjs";
import CREWAI_CLOUD from "./crewai-cloud-receipts.mjs";
import LLAMAINDEX_CLOUD from "./llamaindex-cloud-receipts.mjs";
import VERCEL_EXAMPLE from "./vercel-ai-example.mjs";
import N8N from "./n8n.mjs";
import LIVEKIT from "./livekit.mjs";
import MORE_TOOLS from "./more-tools.mjs";
import { SITE } from "../site.mjs";
import LANGCHAIN_VERNOT from "./langchain-vernot.mjs";

export const FRAMEWORK_POSTS = [OPENAI, LANGGRAPH, GEMINI, AGENTCORE, MICROSOFT, GROK, MASTRA, PYDANTIC, LANGCHAIN_CLOUD, CREWAI_CLOUD, LLAMAINDEX_CLOUD, VERCEL_EXAMPLE, N8N, LIVEKIT, ...(SITE.moreTools ? [MORE_TOOLS] : []), ...(SITE.v070Langchain ? [LANGCHAIN_VERNOT] : [])];
