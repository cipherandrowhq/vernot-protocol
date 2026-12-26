// "Prove what your voice agent did" post (draft, 13 Dec 2026). Left out with TWILIO_PAGE=0 (see twilio.mjs).
// Describes the wrapper in kit/vernot-twilio. Not run on a live Twilio call yet; no latency claims.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const TWILIO_POSTS = process.env.TWILIO_PAGE !== "0" ? [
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
    ["Does it prove the caller said yes?", "It proves your agent recorded a confirmation and that the approval names that one call. By default the approval key is held by your server, so it does not prove who the caller was. Give the line a passkey or one-time-code proof and the approval depends on the person on the call."],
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
{
  slug: "passkey-or-code-approve-voice-agent-actions",
  title: "A passkey or a code before a voice agent moves money",
  seoTitle: "Passkey or one-time code approval for Twilio voice agents",
  description: "A voice agent should not move money because a caller said yes. Make the approval depend on a one-time code texted to a number on file, or a passkey tapped on their phone, and keep a signed record of which one.",
  summary: "Hold the action, send a code or a passkey link to a phone you already have on file, and sign the approval only when it checks out.",
  date: d,
  tldr: `<p>Caller ID can be faked and a voice can be cloned, so "the caller said yes" is weak. With <code>@vernotprotocol/twilio</code> (Node) or <code>vernot.twilio</code> (Python) the agent holds the action, texts a one-time code to the number you have on file or sends a passkey link, and signs the approval only after the caller proves it. The signed record says which method was used.</p>`,
  faq: [
    ["Does a passkey prove who the caller is?", "No. It shows that someone with that phone and its screen lock approved this one action. Your server still holds the approval key, so you keep the passkey evidence for an auditor to check."],
    ["Why a passkey over a code?", "A code can be read out to a scammer on the same call. A passkey only works on your domain and signs the exact held call, so it cannot be reused or phished the same way."],
    ["What happens after three wrong codes?", "The approval is recorded as a signed denial, the tool never runs, and the trail still verifies."],
    ["Has this been run on a real phone?", "Not yet. It is tested against a software authenticator. Texting needs a Twilio number approved to send."],
  ],
  body: `
<h2>What is wrong with "the caller said yes"?</h2>
<p>Caller ID can be faked, and a short voice sample can be cloned. If the only proof is a spoken yes, the record shows your agent heard a yes, nothing more.</p>

<h2>What does the proof add?</h2>
<p>The agent holds the action and sends a challenge to a phone you already have on file. Either a 6-digit code to read back, or a passkey link: Face ID, a fingerprint or the screen lock. The passkey challenge is the hash of the held call, so one tap approves one action. Three wrong codes or five minutes and the action is denied, with a signed denial in the trail.</p>

<h2>What is in the record?</h2>
<p>The signed approval names the method (<code>one_time_code</code> or <code>passkey</code>). For a passkey it also carries a hash of the assertion; you keep the assertion, and an auditor can check the passkey signature offline. The shareable record still holds no phone number and no values.</p>

<h2>What does it not do?</h2>
<p>It is not an identity check. It shows that whoever controls that phone, or that passkey, approved. To cap spend or stop the agent too, use VERNOT Cloud agent controls. It has been tested against a software authenticator, not a real phone yet.</p>
<p class="next"><a href="/twilio.html#proof">Next: the code and the setup →</a></p>`,
},
{
  slug: "sign-voice-agent-transcripts-and-recordings",
  title: "Prove what was said on the call: signed transcripts and recording hashes",
  seoTitle: "Tamper evident transcripts and call recordings for voice agents",
  description: "A caller says the agent promised something it never said. Sign each spoken turn and the transcript, hash the recording, and stamp one bundle per call so an edit shows.",
  summary: "Tool calls are only half of a disputed call. The words and the audio are the other half. Hash them, sign one list, and an edited transcript fails the check.",
  date: d,
  tldr: `<p>Signing a voice agent's tool calls shows what it did, not what it said. Choose a stamp scope on <code>@vernotprotocol/twilio</code> or <code>vernot.twilio</code> and each finished spoken turn, the transcript and the recording are hashed, listed in one signed message and stamped. Change a word later and the check fails. It proves the text and audio are unchanged since the stamp. It does not prove the transcript is accurate.</p>`,
  faq: [
    ["Does it prove the transcript is correct?", "No. It proves the transcript you stamped is the one you hold now. If the speech-to-text misheard the caller, the record shows the misheard text, signed."],
    ["Does it prove the recording is genuine?", "It proves the audio file is byte for byte what was hashed at stamp time. A fake recording stamped later would only prove it existed then. Stamp at hang-up."],
    ["Does the wording or audio leave my server?", "No. A blind stamp sends VERNOT Cloud a key id, a hash and a signature. The bundle holds names and SHA-256 hashes, never the words or the audio."],
    ["Why are there two receipts for a recorded call?", "Twilio sends the recording status callback after hang-up, so the recording cannot be in the bundle stamped at hang-up."],
    ["Which platforms?", "Twilio (Node and Python) and the Vapi, Retell, Deepgram and ElevenLabs hub in kit/vernot-voice, which keeps the end-of-call transcript when the platform sends one. The Node and Python Twilio paths are described here. In December 2026 one real phone call passed with the Node package, and online calls passed on Vapi, Retell, Deepgram and ElevenLabs."],
  ],
  body: `
<h2>What does a tool-call trail miss?</h2>
<p>A caller says the agent promised a refund. The trail shows no refund tool ran. It does not show what the agent said. The words and the audio are the other half of the dispute.</p>

<h2>What gets signed?</h2>
<p>Pick a scope. <code>"conversation"</code> adds each finished spoken turn (speaker, text, time) and the transcript. <code>"everything"</code> adds the recording. Each file is hashed with SHA-256. One signed message lists every name and hash, and that message is stamped, so a whole call is one receipt (two with a recording).</p>

<h2>What does a later check do?</h2>
<p>You keep the exact text next to the bundle. The check hashes it again and compares. One changed word, one swapped turn or one trimmed recording fails.</p>

<h2>What leaves your server?</h2>
<p>Only a key id, a hash and a signature, with a blind stamp. The bundle lists names and hashes and never the words or the audio.</p>

<h2>What does it not do?</h2>
<p>It does not prove the transcript matches the audio or that speech-to-text was right. Stamping a file long after the call proves only that it existed at stamp time. One live test call passed in December 2026. We make no speed claim.</p>
<p class="next"><a href="/twilio.html#words">Next: the code →</a></p>`,
},
] : [];
