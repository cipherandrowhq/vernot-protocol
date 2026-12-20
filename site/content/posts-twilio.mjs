// "Prove what your voice agent did" post (draft, 13 Dec 2026). Built only with TWILIO_PAGE=1 (see twilio.mjs).
// Describes the wrapper in kit/vernot-twilio. Not run on a live Twilio call yet; no latency claims.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const TWILIO_POSTS = process.env.TWILIO_PAGE === "1" ? [
{
  slug: "signed-call-records-twilio-voice-agents",
  title: "Prove what your voice agent did: signed call records for Twilio",
  seoTitle: "Signed call records for Twilio voice agents (ConversationRelay)",
  description: "A caller says the agent never asked them to confirm. How to keep a signed, checkable record of every tool call and approval in a Twilio ConversationRelay or Agent Connect voice agent.",
  summary: "A voice agent can move money in a sentence. A signed trail per call shows what it did, what it was allowed to do, and what the caller approved.",
  date: d,
  tldr: `<p>A voice agent acts on what it hears. When a caller disputes it, a normal log is your own word against theirs. Sign each tool call, result and caller approval with a post-quantum signature (ML-DSA-44) into one chained trail per call, and the record can be checked by someone who does not trust you. <code>@vernotprotocol/twilio</code> (Node) and <code>vernot.twilio</code> (Python) wrap your tools in a few lines.</p>`,
  faq: [
    ["Does this work with Twilio ConversationRelay?", "Yes. Wrap your tools with call.tool inside your WebSocket handler. Twilio still does speech-to-text and text-to-speech."],
    ["Is there a Python version?", "Yes: vernot.twilio in the vernot package (pip install vernot). Same wire format, so a record made in Python checks in TypeScript and the other way round. The Agent Connect adapter is TypeScript only for now."],
    ["Does it work with Twilio Agent Connect?", "Yes, for LLM loops your own code runs, through vernotTool and withCall. Tools the model provider runs itself are not covered yet."],
    ["Does the phone number or what was said leave my server?", "No. The signed messages hold salted digests, not values. The phone number becomes a one-way label and is never signed or stored. A blind stamp shares only a key id, a hash and a signature."],
    ["Does it prove the caller said yes?", "It proves your agent recorded a confirmation and that the approval names that one call. The approval key is held by your server, so it does not prove who the caller was. Use a passkey or a one-time code for that."],
  ],
  body: `
<h2>What goes wrong with a normal log?</h2>
<p>A caller says the agent moved the money without asking. Your log says they agreed. Both are claims. A log you wrote and can edit settles nothing for anyone outside your company.</p>

<h2>What does a signed trail change?</h2>
<p>Each step is a message signed with the agent's key and chained to the one before: the tool call, its result, the caller's approval, and a closing record. Edit one step, drop one or reorder them and the check fails. A tool you marked as needing approval cannot show as run unless a signed approval naming that exact call sits before its result.</p>

<h2>How much code is it?</h2>
<p>Wrap each tool, pass the ConversationRelay <code>setup</code> message to <code>line.call</code>, call <code>call.confirm()</code> when the caller says yes, and <code>call.close()</code> at hang-up. The full snippet is on the <a href="/twilio.html">Twilio guide</a>.</p>

<h2>What leaves your server?</h2>
<p>Signed messages hold salted SHA-256 digests of arguments and results. The shareable copy drops the values and the salts and still verifies. A blind stamp sends VERNOT Cloud a key id, a hash and a signature, nothing about the call.</p>

<h2>What does it not do?</h2>
<p>It does not prove a tool's result was true, and with a server-held approver it does not prove who the caller was. It has not been measured for latency, so we make no speed claim.</p>
<p class="next"><a href="/twilio.html">Next: the Twilio guide →</a></p>`,
},
] : [];
