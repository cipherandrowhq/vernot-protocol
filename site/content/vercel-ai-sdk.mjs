// Vercel AI SDK guide: vernotTools from @vernotprotocol/sdk (src/vernot/wrap/vercelAi.ts).
// The example was run against ai 7.1.15 and @vernotprotocol/sdk 0.5.0 with a mock model (generateText and
// streamText): 3 records, verifyTrail ok; the page code itself was rerun with a mock model. Say only what the wrapper does.
import { SITE } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";

const MODEL = SITE.v070Vercel;

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const EXAMPLE = `import { generateText, stepCountIs, tool } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import {
  Trail, loadOrCreateIdentity, publicRecord,
  vernotTools, verifyTrail,
} from "@vernotprotocol/sdk";

// The agent's ML-DSA-44 key. Made on the first run and
// saved in ~/.vernot/identity.json (or $VERNOT_HOME).
const me = await loadOrCreateIdentity();
const trail = new Trail({ identity: me, peers: [] });

const getRate = tool({
  description: "Freight rate quote between two cities",
  inputSchema: z.object({
    origin: z.string(),
    destination: z.string(),
  }),
  execute: async ({ origin, destination }) =>
    ({ origin, destination, rateUsd: 1850 }),
});

const result = await generateText({
  model: openai("gpt-5-mini"), // any AI SDK model
  prompt: "Quote Chicago to Dallas",
  tools: vernotTools({ getRate }, trail),
  stopWhen: stepCountIs(3),
});

await trail.output(result.text); // sign the final answer
await trail.seal(); // nothing can be cut off now
await trail.flush(); // wait for background work

const report = await verifyTrail(
  trail.records,
  [publicRecord(me)],
  { requireSealed: true },
);
console.log(report.ok); // true`;

const SAVE = `import { appendFile, readFile } from "node:fs/promises";

const trail = new Trail({ identity: me, peers: [] }, {
  onRecord: (rec) =>
    appendFile("trail.jsonl", JSON.stringify(rec) + "\\n"),
});

// Later, anywhere you have the agent's public record:
const text = await readFile("trail.jsonl", "utf8");
const records = text.trim().split("\\n")
  .map((line) => JSON.parse(line));
const report = await verifyTrail(
  records,
  [publicRecord(me)],
);`;

const MODEL_CODE = `import { wrapLanguageModel } from "ai";
import { vernotModel } from "@vernotprotocol/sdk";

const result = await generateText({
  model: wrapLanguageModel({
    model: openai("gpt-5-mini"),
    middleware: vernotModel(trail),   // signs each model step's answer
  }),
  tools: vernotTools({ getRate }, trail),
  prompt: "Quote Chicago to Dallas",
  stopWhen: stepCountIs(3),
});`;

const STAMP = `import { Stamper } from "@vernotprotocol/sdk";

const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
});

const trail = new Trail({ identity: me, peers: [] }, {
  stamper,
  stamp: "required",
});`;

export const vercelAiSdk = {
  path: "vercel-ai-sdk.html", side: true,
  title: "VERNOT for the Vercel AI SDK: signed tool calls with vernotTools",
  seoTitle: "Sign Vercel AI SDK tool calls with ML-DSA-44 | VERNOT",
  description: "Wrap the tools you pass to generateText or streamText with vernotTools. Every call and result is signed with ML-DSA-44 and chained, checkable offline.",
  schema: ["org", "techarticle"], crumbs: [["Vercel AI SDK"]],
  body: `
<h1>VERNOT for the Vercel AI SDK</h1>
<p class="lede">Keep a record of what your agent did that nobody can quietly change. <code>vernotTools</code> wraps the tools you pass to <code>generateText</code> or <code>streamText</code>: each call is signed with the agent's ML-DSA-44 key (NIST FIPS 204) before the tool runs, and each result after it. Every record carries the hash of the one before, so anyone with the agent's public key can check the run offline.</p>
<p class="small">AI SDK 5 and later. Tested with <code>ai</code> 7.1.15 and <code>@vernotprotocol/sdk</code>, on a scripted model and on a live one. Signing needs no account and no API key; your model provider needs its usual key.</p>
<h2 id="install">Install</h2>
${pre("npm install @vernotprotocol/sdk ai @ai-sdk/openai zod")}
<h2 id="use">Use</h2>
${pre(EXAMPLE)}
<p>For one tool call, the trail holds four signed records: the call, the result, the final answer and the closing record from <code>seal()</code>. Tool names, schemas and results do not change, and the model sees the same tools. <code>peers</code> lists other agents' public records, for runs that hand off between agents; leave it empty for one agent.</p>
${MODEL ? `<h2 id="model">Sign what the model answered too</h2>
${pre(MODEL_CODE)}
<p><code>vernotModel</code> is a language model middleware. After each model step it signs one <code>agent_output</code> record into the same trail: the answer text, any tool calls the model asked for, the finish reason, the model id, and <code>promptSha256</code>, a digest of the exact prompt the model was given. The prompt itself is not stored unless you pass <code>includePrompt: true</code>, because prompts hold customer data. Streamed answers are signed once, when the stream ends; a reader that leaves early, or a stream that breaks, is signed as incomplete. A model error is signed and then thrown again as before.</p>
<p>The model's request and its response are not changed. If a record cannot be made, the call goes ahead and <code>onError</code> hears about it. With <code>stamp: "required"</code> on the trail (or <code>failClosed: true</code>), the answer is withheld instead. It adds no new record kind and does not change the format. It needs SDK 0.7.0 or later. In December 2026 it ran on a live OpenAI model with real VERNOT Cloud stamps and passed. <a href="/blog/vercel-ai-sdk-signed-model-answers-vernot.html">How it works and how we tested it</a>.</p>` : ""}
<h2 id="save">Save records and check them later</h2>
${pre(SAVE)}
<p>Share the agent's public record, <code>publicRecord(me)</code>, with whoever checks the trail. It holds only the public key.</p>
<h2 id="stamp">Stop a tool unless its call was stamped</h2>
${pre(STAMP)}
<p>With <code>stamp: "required"</code>, a call that could not be stamped throws <code>stamp_failed</code> before the tool runs, and the SDK reports it as a tool error. A stamp is a timestamped receipt from <a href="${SITE.cloud}/">VERNOT Cloud</a> or your own stamping service. The default, <code>"best_effort"</code>, stamps in the background. ${STOP_WAIT} <code>stopCheck: false</code> turns the wait off.</p>
<h2 id="notes">Good to know</h2>
<ul>
<li>Tools without <code>execute</code> (client side tools) pass through unchanged.</li>
<li>A streaming tool (an <code>async function*</code> execute) is recorded with its last value, the one the SDK uses.</li>
<li>With <code>redactable: true</code>, records sign salted digests of inputs and outputs. <code>redactTrail</code> then makes a copy without the values that still verifies.</li>
<li>Without <code>seal()</code>, records cut from the end of a trail are not caught. Seal when the run ends.</li>
${MODEL ? `<li>Without <code>vernotModel</code>, only tools are signed, and the answer only if you call <code>trail.output</code>.</li>\n` : ""}<li>A trail proves who signed each record and in what order. It does not prove a tool's result is true.</li>
</ul>
<h2 id="more">More</h2>
<p>Source: <code>src/vernot/wrap/vercelAi.ts</code> in the <a href="${SITE.repo || "/sdks.html"}">open repo</a>. Wrappers for LangChain.js, the OpenAI Agents SDK, MCP and A2A: <a href="/sdks.html">SDKs and MCP</a>.</p>
<p class="next"><a href="/quickstart.html">Next: Quickstart →</a></p>`,
};
