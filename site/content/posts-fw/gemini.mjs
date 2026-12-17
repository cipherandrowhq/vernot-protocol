// Claims follow src/vernot/wrap/gemini.ts, kit/vernot-py/vernot/gemini.py and their tests
// src/vernot/__tests__/gemini.node-test.ts and kit/vernot-py/tests/test_gemini.py.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT, NEXT_RELEASE, rows } from "./_shared.mjs";

const PY = `from google import genai
from google.genai import types
from vernot import Trail
from vernot.gemini import vernot_gemini_tools

def get_weather(city: str) -> dict:
    """Current weather for a city."""
    return {"city": city, "temp": 9}

trail = Trail(v, stamper=stamper, stamp="required")
client = genai.Client()
resp = client.models.generate_content(
    model="gemini-3.8-flash",
    contents="Weather in Paris?",
    config=types.GenerateContentConfig(
        tools=vernot_gemini_tools([get_weather], trail)))`;

const PY_LOOP = `from vernot.gemini import run_gemini_function_calls

parts = run_gemini_function_calls(
    resp, {"get_weather": get_weather}, trail)
# send parts back as the next user turn`;

const TS = `import { GoogleGenAI } from "@google/genai";
import { Trail, vernotGeminiTool } from "@vernotprotocol/sdk";

const trail = new Trail(v, { stamper, stamp: "required" });
const weather = vernotGeminiTool([{
  declaration: {
    name: "get_weather",
    description: "Current weather for a city.",
    parametersJsonSchema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
  run: ({ city }) => ({ city, temp: 9 }),
}], trail);

const ai = new GoogleGenAI({});
await ai.models.generateContent({
  model: "gemini-3.8-flash",
  contents: "Weather in Paris?",
  config: { tools: [weather] },
});`;

const ROWS = [
  ["Python, automatic function calling", "<code>vernot_gemini_tools</code> wraps your plain functions. Same name, docstring and signature, so Gemini sees the same declarations"],
  ["TypeScript, automatic function calling", "<code>vernotGeminiTool</code> makes a CallableTool from your functions, or wraps one you have (for example <code>mcpToTool</code>)"],
  ["Your own loop", "<code>run_gemini_function_calls</code> and <code>runGeminiFunctionCalls</code> sign each call and return the function response parts"],
  ["Inside each signed record", "<code>vernot.trace_id</code> and <code>vernot.span_id</code> of the tool span, and <code>vernot.gemini_call_id</code> when the API sent a call id"],
  ["On the tool span", "<code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code> and the receipt ids once stamped"],
];

export default {
  slug: "gemini-google-genai-sdk-signed-function-calls",
  title: "Signed receipts for Gemini function calls, with the Google Gen AI SDK",
  seoTitle: "Gemini function calling with signed VERNOT receipts (google-genai, @google/genai)",
  description: "One wrapper signs every function call Gemini asks for and every result your code returns, for the Google Gen AI SDK in Python and TypeScript, linked to OpenTelemetry spans.",
  summary: "Wrap the tools you hand to the Google Gen AI SDK and each Gemini function call gets a signed, chained receipt.",
  date: d,
  tldr: `<p>The Google Gen AI SDK runs your functions for Gemini when automatic function calling is on. <code>vernot_gemini_tools</code> (Python) and <code>vernotGeminiTool</code> (TypeScript) wrap those functions. Each call is signed into a hash chained trail before it runs and its result after, with the tool span's trace ids inside the signature and the receipt ids back on the span. For ADK, use the ADK plugin instead.</p>
${rows(ROWS)}`,
  faq: [
    ["Does this replace the ADK plugin?", "No. ADK agents use VernotAdkPlugin. This is for code that calls the Google Gen AI SDK directly."],
    ["Does Gemini see different tools?", "No. In Python the wrapper keeps the function's name, docstring, signature and annotations, and our tests check that the SDK sends the same function declarations as for the bare function."],
    ["Where do the spans come from?", "The SDK makes none. The wrapper starts an execute_tool span under your current span when OpenTelemetry is set up. In Python, if Google's OpenTelemetry instrumentation for the SDK is on, the wrapper uses its execute_tool span instead of making a second one."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default. A trail whose stamper sends full messages is refused unless you set allowTraceIdsToCloud (Python allow_trace_ids_to_cloud=True)."],
    ["Can I use this today?", `The wrappers are in the SDK source and ship in the next release; ${SITE.sdkPublished} on npm and PyPI does not have them yet.`],
  ],
  body: `
<h2>Python</h2>
${NEXT_RELEASE}
${pre(PY)}
<p><code>v</code> is your <code>Vernot</code> and <code>stamper</code> your <code>Stamper</code>. Async functions work with <code>client.aio</code>; plain functions run there in a worker thread and keep your span. Entries that are not functions, such as a <code>types.Tool</code> for Google Search, pass through unchanged.</p>
<p>The SDK passes no call id to your function, so the wrapper pairs a call with its result under its own key: the function name and a counter. In the signed trail the result names its call, so the pairing is checkable.</p>
<p>For a loop you write yourself, with automatic function calling off:</p>
${pre(PY_LOOP)}
<p>It runs each function call in the response, signs it under its <code>function_call.id</code> when there is one, and returns the parts with the same ids. A handler that raises, or a name with no handler, becomes an error response.</p>

<h2>TypeScript</h2>
${pre(TS)}
<p>The SDK hands every CallableTool all the function calls of a turn. The wrapper takes only the ones its tool declares and runs them one at a time. Responses are <code>{ output }</code> or <code>{ error }</code>, the keys the Gemini API documents. It works with <code>generateContent</code> and <code>generateContentStream</code>. <code>runGeminiFunctionCalls</code> is the same helper for your own loop.</p>

<h2>Required stamps</h2>
<p>With <code>stamp: "required"</code> a function does not run unless its call was stamped. In TypeScript the failure rejects <code>generateContent</code>. In Python's automatic function calling the SDK catches what a tool raises and tells Gemini the call failed, so the function does not run but the turn goes on; the manual helpers raise.</p>

<h2>How we tested it</h2>
<p>The tests run the real SDKs, <code>google-genai</code> 3.11.1 and <code>@google/genai</code> 3.11.1, with the real OpenTelemetry SDK, against a mocked Gemini API and a mocked VERNOT Cloud. No model was called. They check that the function ran once, that its result went back to the API in the next request, that the records verify, that the signed trace and span ids match the tool span, that the receipt ids are on that span, and that the stamps sent to Cloud are blind. In Python they also run with <code>opentelemetry-instrumentation-google-genai</code> 1.4b0.</p>

<h2>Limits</h2>
<ul>
<li>A span is not proof. The signed record and its receipt are; the span points at them.</li>
<li>Only functions your code runs are signed. Gemini's text, and tools Google runs on its side such as Search or code execution, are not.</li>
<li>Python's automatic function calling gives no call id, so those records carry none.</li>
<li>Tested against a mocked API, not Google's live service.</li>
<li>No arguments or results go on spans from VERNOT.</li>
</ul>
<p>How the span link works for Claude: ${post("claude-api-managed-agents-opentelemetry-signed-tool-calls", "signed receipts for Claude tool calls, linked to Claude's traces")}.</p>
${PILOT}`,
};
