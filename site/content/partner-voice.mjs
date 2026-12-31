// Vapi, Retell, ElevenLabs and Deepgram pages. The servers are
// content/code/partners/*-agent.mjs, run as printed against the published packages. Live results: kit/live-tests/results, 21 and 22 Dec 2026.
import { SITE } from "./site.mjs";
import { code, partnerPage, pre } from "./partner-template.mjs";

const cloud = (name) => `import { registerAgentKey, Stamper } from "@vernotprotocol/sdk";

const agent = await loadOrCreateIdentity();
const apiKey = process.env.VERNOT_API_KEY;
const cloud = { apiUrl: "https://api.vernot.dev", apiKey };
// Agent names are shared by every account, so make yours unique.
const agentId = \`my-${name}-agent-\${agent.keyId.slice(0, 8)}\`;
const reg = await registerAgentKey({ ...cloud, identity: agent, agentId });
if (reg.status === "failed") throw new Error(reg.next ?? reg.error);

const stamper = new Stamper(cloud);
const hub = new VoiceHub({ agent, stamper, tools, onClosed });`;

const CHECK_INTRO = "The <code>record</code> file holds no arguments, results or phone numbers, only salted hashes of them, so you can send it to a customer. Whoever gets it can check it offline:";
const CHECK_AFTER = `Change a step, swap one in or cut one out, and the check fails. No terminal? Drop the file on the <a href="/receipts.html">receipt viewer</a>.</p>
<p>The <code>private</code> file holds the arguments and results in full. Keep it to yourself. You need it to prove a detail later, such as the amount of a refund: <a href="https://github.com/cipherandrowhq/vernot-protocol/tree/main/kit/vernot-voice#keep-the-full-record-so-you-can-prove-a-detail-later">how to show one step and hide the rest</a>.`;
const signed = (end) => [
  ["Before your tool runs", "The tool's name and a salted hash of its arguments, with the agent's own key (ML-DSA-44, a quantum safe signature)"],
  ["After it runs", "A salted hash of the result, or of the error"],
  [end, "A closing record that counts the steps, so a missing ending shows"],
  ["Spoken words, if you turn it on", "Set <code>stamp: { scope: \"conversation\" }</code> on the hub. Each side's turns are hashed when the call ends. The words stay with you"],
];
const control = (code) => `<p><code>beforeTool</code> runs after the call is signed and before your tool. Throw, and the tool does not run. The refusal is signed too, so the record shows what was tried and that it was stopped.</p>
${code}
<p>For rules you don't want to write or host in each agent, <a href="${SITE.cloud}/gateway.html">the VERNOT Cloud gateway</a> sets spending and tool limits, holds risky calls until a person approves, and has a kill switch. It covers the calls you route through it.</p>`;
const POST = ["signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs", "The post: one record for every voice call"];
const FALSE = "A signature shows who signed and that nothing changed since. It does not show that a tool's answer was true.";
const VALUES = "The file you share shows which tools ran, when, in what order and whether each one worked, not the amounts or names. Those are only in the private file. Lose it and they can't be proven.";
const NEW = "The voice kit is version 0.2.0 and TypeScript only.";
const EXISTING = "Will it change how my agent sounds or behaves?";
const EXISTING_A = "No. Your tool returns the same answer. Signing one tool call and its result took about 10 ms on a 4 core machine, with stamping off.";

const vapi = partnerPage({
  slug: "vapi", name: "Vapi", quickstart: "https://docs.vapi.ai/quickstart/introduction", post: POST,
  title: "How to sign and verify tool calls in a Vapi voice agent",
  seoTitle: "Vapi tool calls: sign and verify every one | VERNOT",
  description: "Sign every tool call your Vapi assistant makes and the result it gets, one record per phone call. Install, a working server, a check anyone can run, and receipts.",
  lede: `<a href="https://vapi.ai">Vapi</a> is a platform for building voice agents that make and take phone calls. When the assistant needs something done, Vapi sends a tool call to your server. VERNOT signs that call before your code runs and signs the result after.`,
  build: "Use it to build a booking line, a support line or a payment reminder agent with a record of every tool call you connect that the person on the other end can check.",
  install: "npm install @vernotprotocol/voice @vernotprotocol/sdk express",
  sampleTitle: "A server Vapi can call",
  samples: {
    main: code("vapi-agent.mjs"), check: code("check.mjs"), cloud: cloud("vapi"),
  },
  sampleAfter: `<p>Then in the Vapi dashboard:</p>
<ol>
<li>Under Integrations, Server Configuration, add a Bearer Token credential with the same token as <code>VAPI_SERVER_TOKEN</code>.</li>
<li>Set your assistant's server URL to <code>https://your-server/vapi</code> with that credential, and add a function tool called <code>move_appointment</code>.</li>
<li>Keep <code>tool-calls</code> and <code>end-of-call-report</code> on in the assistant's server messages. The report closes the record.</li>
</ol>`,
  checkIntro: CHECK_INTRO, checkAfter: CHECK_AFTER, signed: signed("When Vapi sends the end of call report"),
  control: control(pre(`const hub = new VoiceHub({
  agent, tools, onClosed,
  beforeTool: ({ name, args }) => {
    if (name === "move_appointment" && args.day === "sunday")
      throw new Error("closed on sundays");
  },
});`)),
  use: ["a clinic's booking line", `<p>A patient calls to move an appointment and later says nobody moved it. The clinic opens that call's record: <code>move_appointment</code> ran once, at 10:42, and the booking system accepted it. Nothing was edited since. The clinic can send the file, which holds no health details, and the patient can check it without an account.</p>`],
  tested: "On 22 December 2026 a real Vapi assistant took a live online call, called a tool on our server through this handler, and spoke the answer. All 20 checks passed, including the signed record, the turns, the recording's hash and copies we changed on purpose. That was an online call. On 24 December 2026 a real phone call through Vapi passed all 21 checks, with voice kit 0.2.0. Neither was a customer's call.",
  limits: ["Tools that run inside Vapi, such as call transfer, never reach your server, so they are not signed.", "If Vapi retries a tool call, your tool runs once and the first answer is sent again.", FALSE, VALUES, NEW],
  faq: [
    [EXISTING, EXISTING_A],
    ["Does it store the caller's number or what they said?", "No. The number is turned into a one way label with a secret you hold. Words are only hashed, and only if you turn that on."],
    ["Can I use it without a server?", "Yes. Sign in to VERNOT Cloud, open Get started and pick Vapi. Your tools go through a ready-made n8n workflow that checks your limits and gets a receipt before each one runs."],
    ["Can I use it with an assistant I already have?", "Yes. Point the assistant's server URL at this handler and list your existing functions under <code>tools</code> with the same names."],
  ],
});

const retell = partnerPage({
  slug: "retell", name: "Retell AI", quickstart: "https://docs.retellai.com/get-started/quick-start", post: POST,
  title: "How to sign and verify function calls in a Retell AI voice agent",
  seoTitle: "Retell AI custom functions: sign and verify every call | VERNOT",
  description: "Sign every custom function your Retell AI agent calls and the result it gets, one record per phone call. Install, a working server, a check anyone can run, and receipts.",
  lede: `<a href="https://www.retellai.com">Retell AI</a> is a platform for building and running phone agents. When the agent needs something done, Retell sends a custom function request to your server. VERNOT signs that request before your code runs and signs the result after.`,
  build: "Use it to build a refund line, a scheduling agent or an outbound caller with a record of every tool call you connect that your customer can check.",
  install: "npm install @vernotprotocol/voice @vernotprotocol/sdk retell-sdk express",
  sampleTitle: "A server Retell can call",
  samples: {
    main: code("retell-agent.mjs"), check: code("check.mjs"), cloud: cloud("retell"),
  },
  sampleAfter: `<p>Then in the Retell dashboard:</p>
<ol>
<li>Add a custom function called <code>refund_order</code> with the URL <code>https://your-server/retell/function</code>. Leave "Payload: args only" off, because the call id is needed.</li>
<li>Set the agent's webhook URL to <code>https://your-server/retell/events</code>. Its <code>call_ended</code> event closes the record.</li>
</ol>`,
  checkIntro: CHECK_INTRO, checkAfter: CHECK_AFTER, signed: signed("When Retell sends call_ended"),
  control: control(`<p>The sample above does this: a refund over 50 dollars never runs, and the agent is told why.</p>`),
  use: ["a store's refund line", `<p>A caller says the agent sent them a refund that never arrived. The store opens that call's record: <code>refund_order</code> was tried once, and the store's own limit refused it. No other refund ran on that call, and nothing was edited since. The caller and the payment provider get the same file, and both can check it themselves.</p>`],
  tested: "On 22 December 2026 a real Retell agent took a live web call, called a function on our server through this handler, and spoke the answer. All 20 checks passed, including Retell's own request signatures, the signed record, the turns, the recording's hash and copies we changed on purpose. It was a web call, not a phone line, and not a customer's call.",
  limits: ["Functions that run inside Retell, such as call transfer, never reach your server, so they are not signed.", "Retell needs an answer of 15,000 characters or fewer. A longer one is replaced with an error the agent can read.", FALSE, VALUES, NEW],
  faq: [
    [EXISTING, EXISTING_A],
    ["Does it store the caller's number or what they said?", "No. The number is turned into a one way label with a secret you hold. Words are only hashed, and only if you turn that on."],
    ["What happens to a request that did not come from Retell?", "It gets a 401. No tool runs and nothing is signed. The handler will not start without a <code>verify</code> function."],
  ],
});

const elevenlabs = partnerPage({
  slug: "elevenlabs", name: "ElevenLabs Agents", owner: "ElevenLabs", quickstart: "https://elevenlabs.io/docs/eleven-agents/quickstart", post: POST,
  title: "How to sign and verify tool calls in an ElevenLabs voice agent",
  seoTitle: "ElevenLabs Agents tool calls: sign and verify every one | VERNOT",
  description: "Sign every tool call your ElevenLabs agent makes and the result it gets, one record per conversation. Install, a working server, a check anyone can run, and receipts.",
  lede: `<a href="https://elevenlabs.io/agents">ElevenLabs Agents</a> is a platform for building agents that talk in natural voices, on the phone, the web or in an app. A webhook tool lets the agent call your server. VERNOT signs that call before your code runs and signs the result after.`,
  build: "Use it to build an order desk, a support agent or an in app assistant with a record of every tool call you connect that your customer can check.",
  install: `npm install @vernotprotocol/voice @vernotprotocol/sdk \\
  @elevenlabs/elevenlabs-js express`,
  sampleTitle: "A server ElevenLabs can call",
  samples: {
    main: code("elevenlabs-agent.mjs"), check: code("check.mjs"), cloud: cloud("elevenlabs"),
  },
  sampleAfter: `<p>Then in the ElevenLabs dashboard:</p>
<ol>
<li>Add a webhook tool that sends a POST to <code>https://your-server/tools/order_status</code> with an <code>order</code> field in the body.</li>
<li>Give the tool two headers: <code>Authorization</code> with the secret <code>Bearer &lt;your TOOL_TOKEN&gt;</code>, and <code>X-Conversation-Id</code> with the dynamic variable <code>system__conversation_id</code>. The second one keeps each conversation in its own record.</li>
<li>Add a post call webhook to <code>https://your-server/post-call</code> for transcripts, and put its secret in <code>ELEVENLABS_WEBHOOK_SECRET</code>. Leave "Send audio data" off.</li>
</ol>`,
  checkIntro: CHECK_INTRO, checkAfter: CHECK_AFTER, signed: signed("When the post call webhook arrives"),
  control: control(pre(`const hub = new VoiceHub({
  agent, tools, onClosed,
  beforeTool: ({ name, args }) => {
    if (!/^[A-Z0-9-]{4,20}$/.test(args.order ?? ""))
      throw new Error("not an order number");
  },
});`)) + `
<p>Client tools run in the user's browser or app, where the user can change them. <code>elevenLabsClientTools(hub, conversationId)</code> signs them too, but treat that as a record and not as a control. Keep anything that moves money in a webhook tool.</p>`,
  use: ["an online shop's order desk", `<p>A customer says the agent made up a delivery date. The shop opens that conversation's record: <code>order_status</code> ran before the agent answered, and the order system replied without an error. Nothing was edited since. So the agent did look it up, and the shop knows to check the order system next.</p>`],
  tested: "On 21 December 2026 a real ElevenLabs agent held a live conversation, called a client tool in our process, and spoke the answer. All 22 checks passed, including the signed record, the turns, the audio's hash and copies we changed on purpose. The webhook tool and the post call webhook on this page were tested with requests made and signed the way ElevenLabs documents, not yet by the live service calling our server.",
  limits: ["Tools that run inside ElevenLabs, such as end call, never reach your server, so they are not signed.", "Without the <code>X-Conversation-Id</code> header the tool answers 400 and does not run.", FALSE, VALUES, NEW],
  faq: [
    [EXISTING, EXISTING_A],
    ["Does it store the audio or what was said?", "No. By default only tool calls are signed. You can turn on hashes of the turns and the recording. The recording is hashed as it downloads and never kept."],
    ["Can I use it with the ElevenLabs web or mobile SDK?", "In JavaScript, yes: pass <code>elevenLabsClientTools(hub, conversationId)</code> as <code>clientTools</code>. That is the path our live conversation used."],
  ],
});

const deepgram = partnerPage({
  slug: "deepgram", name: "Deepgram Voice Agent", owner: "Deepgram", quickstart: "https://developers.deepgram.com/docs/voice-agent", post: POST,
  title: "How to sign and verify function calls in a Deepgram voice agent",
  seoTitle: "Deepgram Voice Agent function calls: sign and verify every one | VERNOT",
  description: "Sign every function your Deepgram Voice Agent calls and the result it gets, one record per session. Install, a working session, a check anyone can run, and receipts.",
  lede: `<a href="https://deepgram.com">Deepgram</a> makes speech to text, text to speech and a Voice Agent API that joins them with a language model over one socket. When the agent needs something done, it sends a function call request down that socket. VERNOT signs the request before your code runs and signs the result after.`,
  build: "Use it to build an ordering line, a dispatch desk or a voice assistant in your product with a record of every tool call you connect that anyone can check.",
  install: "npm install @vernotprotocol/voice @vernotprotocol/sdk ws",
  sampleTitle: "One session on your agent socket",
  samples: {
    main: code("deepgram-agent.mjs"), check: code("check.mjs"), cloud: cloud("deepgram"),
  },
  sampleAfter: `<p>Give each function a name, description and parameters, and no <code>endpoint</code>. That way Deepgram asks your code to run it, and the call is signed. If the caller talks over the agent and Deepgram cancels a function call, no answer is sent back.</p>`,
  checkIntro: CHECK_INTRO, checkAfter: CHECK_AFTER, signed: signed("When the socket closes"),
  control: control(pre(`const hub = new VoiceHub({
  agent, tools, onClosed,
  beforeTool: ({ name, args }) => {
    if (name === "add_item" && !(args.count <= 20))
      throw new Error("ask a person for large orders");
  },
});`)),
  use: ["a restaurant's ordering line", `<p>A customer is charged for five items and says they ordered three. The restaurant opens that session's record: <code>add_item</code> ran three times, each accepted by the till, and nothing was edited since. The agent was right and the till was wrong. The restaurant refunds the difference and knows what to fix.</p>`],
  tested: "On 21 December 2026 a real Deepgram Voice Agent session on the live service heard a spoken question, called a function in our process, and spoke the answer. All 20 checks passed, including the signed record, the turns, a hash of the audio on each side and copies we changed on purpose. It was a test session, not a customer's call.",
  limits: ["A function with an <code>endpoint</code> is run by Deepgram against your URL, so this kit does not see it or sign it.", "Deepgram keeps no recording for you. To add a hash of the audio, pass each chunk to <code>session.audio(\"caller\", chunk)</code> and <code>session.audio(\"agent\", chunk)</code> with stamp scope <code>everything</code>.", FALSE, VALUES, NEW],
  faq: [
    [EXISTING, EXISTING_A],
    ["Does it store the audio or what was said?", "No. By default only function calls are signed. If you turn on audio, each chunk is hashed as it goes by and never kept."],
    ["Does it work with the Deepgram SDK?", "Yes, if you can read the agent's JSON messages and send JSON back. Pass each message to <code>session.handle</code> and send what it returns. Our live test used the socket directly, as this page does."],
  ],
});

export const VOICE_PARTNERS = [vapi, retell, elevenlabs, deepgram];
