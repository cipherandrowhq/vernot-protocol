// Brings the integration pages that came before partner-template.mjs up to the same standard: what the partner does and a
// link to it, its quickstart, a use case, how it was tested, questions, and the matching post. Each page keeps its own code.
// Live results: kit/live-tests/results, 21 and 22 Dec 2026.
import { SITE } from "./site.mjs";

const EXTRA = {
  "twilio.html": {
    name: "Twilio", title: "How to sign and verify tool calls in a Twilio voice agent",
    about: `<a href="https://www.twilio.com">Twilio</a> connects software to the phone network. With ConversationRelay it turns a phone call into text your agent can answer, and speaks the answer back.`,
    build: "Use it to build a bank line, a booking line or a support line with a record of every tool call you connect that the caller can check.",
    quickstart: "https://www.twilio.com/docs/voice/conversationrelay", post: "signed-call-records-twilio-voice-agents",
    use: ["a transfer the caller says they never approved", "<p>A caller moves money by phone and later disputes it. The record shows the agent asked for the transfer, held it, and ran it only after the caller read back the code sent to their phone. The bank can send the file, which holds no amounts or phone numbers, and anyone can check that no step was added or removed.</p>"],
    tested: "In December 2026 a real phone call through Twilio passed: the tool ran once, the record was signed and stamped by VERNOT Cloud, and copies with a turn changed or cut out were refused. It was our own test call, not a customer's, and it used the TypeScript package.",
    faq: [["Does the caller hear a difference?", "No. Your tools return the same answers. A tool you mark for approval waits for the caller's yes, which is a step you choose to add."]],
  },
  "openai-realtime.html": {
    name: "OpenAI Realtime", owner: "OpenAI", title: "How to sign and verify function calls in an OpenAI Realtime voice agent",
    about: `<a href="https://developers.openai.com/api/docs/guides/realtime">The OpenAI Realtime API</a> lets an app talk with a model by voice, with speech going in and coming out over one live connection.`,
    build: "Use it to build a voice assistant for support, orders or bookings with a record of every tool call you connect that anyone can check.",
    quickstart: "https://developers.openai.com/api/docs/guides/realtime", post: "openai-realtime-signed-function-calls-voice-agents",
    use: ["the order that was read back wrong", "<p>A caller says they ordered two and got twelve. The record shows <code>place_order</code> ran once, when, and that it worked. So the order was not placed twice, and the shop can show that no step was added or taken out afterwards. The count itself stays in the shop's own order system.</p>"],
    tested: "On 21 December 2026 one live session on the Realtime API, over WebSocket, passed all 21 checks, including that changed copies are refused. It has not been run over WebRTC or a phone line.",
  },
  "pipecat.html": {
    name: "Pipecat", title: "How to sign and verify function calls in a Pipecat voice agent",
    about: `<a href="https://docs.pipecat.ai/pipecat/get-started/quickstart">Pipecat</a> is an open source Python framework for voice agents. It joins speech recognition, a model and a voice into one pipeline.`,
    build: "Use it to build a phone line, a kiosk or a voice assistant with a record of every tool call you connect that anyone can check.",
    quickstart: "https://docs.pipecat.ai/pipecat/get-started/quickstart", post: "pipecat-signed-function-calls-voice-agents",
    use: ["the booking that moved twice", "<p>A guest's table moved from seven to nine and nobody knows why. The record shows <code>move_booking</code> ran twice in one call, when, and that both worked. The restaurant can show the guest that file, and the guest can check that no step was added later.</p>"],
    tested: "In December 2026 a pipeline with live Deepgram speech and a live OpenAI model, stamping with VERNOT Cloud, passed all 11 checks. It has not been run on a phone call.",
  },
  "crewai.html": {
    name: "CrewAI", title: "How to sign and verify tool calls in CrewAI",
    about: `<a href="https://crewai.com">CrewAI</a> is a Python framework for teams of agents that split up a job, each with its own role and tools.`,
    build: "Use it to build a research crew, a refund crew or a back office crew with a record of every tool call you connect that anyone can check.",
    quickstart: "https://docs.crewai.com/en/quickstart", post: "crewai-agent-signed-receipts-vernot-cloud",
    use: ["which agent sent the refund", "<p>A customer was refunded twice and three agents share the job. The trail shows each call to the refund tool, in order, with its amount and the answer. The team sees that the refund tool ran twice, a minute apart, and the finance team can check the file themselves.</p>"],
    tested: "In December 2026 a crew on a live OpenAI model, stamping with VERNOT Cloud, passed all 10 checks. They include that a call Cloud would not stamp never ran.",
  },
  "langchain.html": {
    name: "LangChain", title: "How to sign and verify tool calls in LangChain and LangGraph",
    about: `<a href="https://www.langchain.com">LangChain</a> is an open source framework for building agents, and LangGraph is its library for agents that run in steps you control.`,
    build: "Use it to build a support agent, a research agent or an internal assistant with a record of every tool call you connect that anyone can check.",
    quickstart: "https://docs.langchain.com/oss/python/langchain/quickstart", post: "langchain-langgraph-signed-tool-calls-langsmith-run-ids",
    use: ["a refund someone questions a month later", "<p>A customer asks why they got 18 dollars back and not 80. The trail shows the refund tool was called for 18 dollars, when, and what the payment system answered. You can send that record, and the customer can check that it was not edited after they complained.</p>"],
    tested: "In December 2026 a LangChain agent and a LangGraph agent, both on a live OpenAI model and stamping with VERNOT Cloud, passed every check: 6 of 6 and 10 of 10. They include that a record with a step removed is refused.",
  },
  "llamaindex.html": {
    name: "LlamaIndex", title: "How to sign and verify tool calls in LlamaIndex",
    about: `<a href="https://www.llamaindex.ai">LlamaIndex</a> is a framework for agents that work with your own documents and data.`,
    build: "Use it to build a contract helper, a document search agent or a claims assistant with a record of every tool call you connect that anyone can check.",
    quickstart: "https://developers.llamaindex.ai/python/framework/getting_started/starter_example/", post: "llamaindex-agent-signed-receipts-vernot-cloud",
    use: ["what the agent looked up before it answered", "<p>A claims assistant says a policy covers water damage. The trail shows which lookup it ran and what came back before it answered. A reviewer can see if the document was wrong or the agent was, and the customer can check the same record.</p>"],
    tested: "In December 2026 an agent on a live OpenAI model, stamping with VERNOT Cloud, passed all 10 checks. They include that a call Cloud would not stamp never ran.",
  },
  "vercel-ai-sdk.html": {
    name: "the Vercel AI SDK", owner: "Vercel", title: "How to sign and verify tool calls in the Vercel AI SDK",
    about: `<a href="https://ai-sdk.dev">The AI SDK</a> is Vercel's open source TypeScript toolkit for building AI features and agents into web apps.`,
    build: "Use it to build a shopping assistant, a support chat or an agent inside your product with a record of every tool call you connect that anyone can check.",
    quickstart: "https://ai-sdk.dev/docs/getting-started", post: "vercel-ai-sdk-agent-example-signed-tool-calls-vernot-cloud",
    use: ["a discount the shop says it never gave", "<p>A shopper has a chat where the assistant gave 20 percent off. The trail shows the assistant called the discount tool with 20 and the shop's system accepted it. Both sides can check the record, so the talk moves from whether it happened to what to do about it.</p>"],
    tested: "In December 2026 an agent on a live OpenAI model, stamping with VERNOT Cloud, passed all 6 checks, including that a record with a step removed is refused.",
  },
  "grok.html": {
    name: "Grok", owner: "xAI", title: "How to sign and verify model and tool calls with Grok",
    about: `<a href="https://x.ai">Grok</a> is xAI's family of models, and the xAI API lets your own software use them.`,
    build: "Use it to build a research agent, a market watcher or a support agent with a record of what was asked, what came back and what your tools did.",
    quickstart: "https://docs.grok.com/developers/quickstart", post: "grok-xai-api-signed-model-and-tool-calls",
    use: ["what the model was told before it acted", "<p>An agent placed an order nobody expected. The trail shows the question your code sent to Grok, the tool call it asked for, and what your tool did. You can see which step went wrong, and show it to someone who does not have to trust your logs.</p>"],
  },
};

/** The page with the partner's facts added. Throws if the page changed so that they no longer fit. */
export function withPartner(page) {
  const x = EXTRA[page.path];
  if (!x) throw new Error(`no partner facts for ${page.path}`);
  let body = page.body;
  const at = (re, put) => {
    if (!re.test(body)) throw new Error(`${page.path}: nothing matches ${re}`);
    body = body.replace(re, put);
  };
  at(/<h1>[\s\S]*?<\/h1>\n/, () => `<h1>${x.title}</h1>\n<p class="lede">${x.about}</p>\n`);
  at(/(<p class="lede">[\s\S]*?<\/p>\n)<p class="lede">([\s\S]*?)<\/p>\n/, (_, a, b) => `${a}<p>${b}</p>
<p>${x.build} Add <a href="${SITE.cloud}/gateway.html">the VERNOT Cloud gateway</a> and you can also limit what the agent does, hold a risky call until a person says yes, and stop the agent.</p>
<p class="small">New to ${x.name}? Start with <a href="${x.quickstart}">its quickstart</a>, then come back here.</p>\n`);
  const own = page.faq ?? [], q = (a) => `<p>${a}</p>`;
  const faq = own.length ? own : [...(x.faq ?? [["Will it change how my agent behaves?", "No. The model sees the same tools and gets the same answers. The call is signed, your tool runs, and the result is signed."]]),
    ["Do I need a VERNOT Cloud account?", "No. Signing and checking are free, open source and work offline with your own key. VERNOT Cloud adds receipts with an outside time, and a gateway that sets limits, holds calls for approval and can stop an agent."],
    [x.owner === "xAI" ? "Did xAI make this?" : `Is this an official ${x.owner ?? x.name} integration?`, `No. It is made by Cipher &amp; Row and works with ${x.name}. ${x.owner ?? x.name} has not reviewed or endorsed it.`],
  ].map(([a, b], i) => ({ id: "q" + (i + 1), q: a, a: q(b) }));
  const more = `
<h2 id="use-case">Example: ${x.use[0]}</h2>
${x.use[1]}
${x.tested ? `<h2 id="tested">How we tested it</h2>\n<p>${x.tested}</p>\n` : ""}<h2 id="questions">Questions</h2>
__FAQ__
<p class="next"><a href="/blog/${x.post}.html">Read the post</a> · <a href="/integrations.html">All integrations</a> · <a href="${SITE.cloud}/">VERNOT Cloud</a></p>`;
  body = body.replace("__FAQ__\n", "").replace(/\n<p class="next">[\s\S]*?<\/p>\s*$/, "").replace(/\n<p>Other frameworks:[\s\S]*?<\/p>\s*$/, "") + more;
  return { ...page, title: x.title, faq, schema: [...new Set([...(page.schema ?? ["org", "techarticle"]), "faq"])], crumbs: [["Integrations", "integrations.html"], ...page.crumbs], body };
}
