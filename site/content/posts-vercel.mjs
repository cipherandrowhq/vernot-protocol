// Post on vernotModel, the Vercel AI SDK language model middleware (src/vernot/wrap/vercelAiModel.ts). Facts follow its tests in
// src/vernot/__tests__/vercelAiModel.spec.ts, and a run against the real `ai` 7.1.15 with its mock models (generateText and streamText).
// Ships with SDK 0.7.0 (SITE.v070Vercel).
import { SITE } from "./site.mjs";
import { pre } from "./posts-fw/_shared.mjs";

const d = SITE.postDate;

const CODE = `import { generateText, wrapLanguageModel, stepCountIs } from "ai";
import { Trail, createIdentity, publicRecord,
  verifyTrail, vernotModel, vernotTools }
  from "@vernotprotocol/sdk";

const identity = await createIdentity();
const peers = [publicRecord(identity)];
const trail = new Trail({ identity, peers });

const result = await generateText({
  model: wrapLanguageModel({
    model,                          // any AI SDK model
    middleware: vernotModel(trail), // signs each answer
  }),
  tools: vernotTools({ issueRefund }, trail),
  stopWhen: stepCountIs(3),
  prompt: "Refund $18 on order A-1042",
});
await trail.flush();
console.log((await verifyTrail(trail.records, peers)).ok);`;

export const VERCEL_POSTS = SITE.v070Vercel ? [
{
  slug: "vercel-ai-sdk-signed-model-answers-vernot",
  title: "Sign what the model answered, not only the tools it called: Vercel AI SDK middleware",
  seoTitle: "Vercel AI SDK middleware: tamper evident signed model answers and tool requests | VERNOT",
  description: "vernotModel is a Vercel AI SDK language model middleware. Each model step's answer, tool requests and a digest of the prompt are signed into the same hash-chained trail as your tool calls.",
  summary: "Tool calls were already signed. This adds the model's own step: what it answered, what it asked the tools to do, and a digest of what it was given.",
  date: d,
  tldr: `<p>The Vercel AI SDK integration already signed each tool call and result with <code>vernotTools</code>. <code>vernotModel</code> adds the other half: a language model middleware that signs each model step into the same hash-chained trail with the agent's ML-DSA-44 key. A record holds the answer text, the tool calls the model asked for, the finish reason, the model id and <code>promptSha256</code>, a digest of the exact prompt, so the answer is tied to its input without storing the prompt. It works for <code>generateText</code> and <code>streamText</code>. Nothing about the request or the response changes, and the trail format is the one already in use. We ran it against the real <code>ai</code> 7.1.15 package with its mock models and in 11 tests, and in December 2026 once on a live OpenAI model with real VERNOT Cloud stamps. It ships in SDK 0.7.0.</p>`,
  faq: [
    ["Do I have to use it with vernotTools?", "No. It works alone, and it signs the tool calls the model asks for even if you do not wrap the tools. With vernotTools too, the trail shows both what the model asked for and what the tool did."],
    ["Is the prompt stored?", "No, by default only its SHA-256 digest is. That ties the answer to its exact input and keeps customer text out of the record. Pass includePrompt: true to sign the prompt as well; in a redactable trail it is then signed as a salted digest and kept beside the record, so a copy without it still verifies."],
    ["What happens if signing or stamping fails?", "By default the call goes ahead and onError is told. If the trail's stamping is required, or you pass failClosed: true, the answer is withheld and the error is thrown. A stream has already passed on its text by then, so the stream ends with the error instead."],
    ["What about streaming?", "The stream passes through untouched and one record is signed when it ends. A reader that leaves early is signed as aborted, and a stream that breaks is signed as incomplete with the error."],
    ["Does it prove the model's answer was right?", "No. It proves what the model returned, to whom, and in what order, and that the record was not changed after. A wrong answer is still recorded as it was given."],
  ],
  body: `
<h2>The gap</h2>
<p>When an AI SDK agent does something wrong, there are usually two questions. What did the tool do? And what did the model say to cause it? Signing tool calls answers only the tool question. Without the model's side, the record shows an action with no signed reason behind it.</p>

<h2>One more line</h2>
${pre(CODE)}
<p>For a run with one tool call, the trail holds the model step that asked for the call, the call, its result and the model step that gave the answer. Every record carries the hash of the one before, so a dropped, edited or reordered record shows when anyone with the agent's public key checks the trail offline.</p>

<h2>What a model record holds</h2>
<ul>
<li><b>text</b>: what the model said, in full.</li>
<li><b>toolCalls</b>: the tool name, id and input the model asked for.</li>
<li><b>finishReason</b> and <b>model</b>: why the step ended, and the provider and model id.</li>
<li><b>promptSha256</b>: a SHA-256 digest of the exact prompt for this step. Anyone holding the prompt can recompute it; it does not show what the prompt said, though a short or guessable one can be found by trying.</li>
</ul>
<p>It is a standard <code>agent_output</code> record. The middleware adds no new record kind and changes no format, so existing checkers read it as they read any other.</p>

<h2>How we tested it</h2>
<p>Eleven tests cover: a generated step, with the response returned unchanged; the prompt digest changing with the prompt and <code>includePrompt</code>; a model error being signed and thrown again; a stream passing through untouched and signed once at its end; a reader leaving early; a stream that breaks; required stamping withholding an answer that could not be stamped, and a recording failure not blocking the call when it is not required; and a redactable trail carrying no answer text in the signed record. Separately we ran <code>generateText</code> with a tool and <code>streamText</code> through <code>wrapLanguageModel</code> on the real <code>ai</code> 7.1.15 package with its mock models, and each trail verified.</p>

<h2>Limits</h2>
<ul>
<li>One live run, on an OpenAI model with real VERNOT Cloud stamps, passed in December 2026. Other model providers are not tested live.</li>
<li>It needs SDK 0.7.0 or later. An answer too large for one record is signed as its digest and size.</li>
<li>It records what the model returned to your code. It does not see reasoning the provider keeps hidden, and a provider-run tool is not signed.</li>
<li>A trail proves what was recorded and in what order. It does not prove an answer was true.</li>
</ul>
<p>Related: <a href="/blog/vercel-ai-sdk-agent-example-signed-tool-calls-vernot-cloud.html">a runnable Vercel AI SDK example with VERNOT Cloud stamps</a>.</p>`,
},
] : [];
