// "Prove what was said": stamp any record (calls, transcripts, texts, CRM notes, agent logs), SDK 0.4.0.
// Built only with RECORDS_PAGE=1: set it once SDK 0.4.0 (npm and PyPI) is published. Code mirrors
// src/vernot/record.ts, kit/vernot-py/vernot/record.py, kit/vernot-sdk/bin/record.ts and the Twilio and voice kits.
// Not run on a live call yet: say only what the code does. No latency numbers.
// Wording: "tamper-evident record", stamp time is "when VERNOT Cloud first saw it". Never certified, notarized,
// independent or zero-knowledge.
import { SITE } from "./site.mjs";

const on = process.env.RECORDS_PAGE === "1";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const TS = `import { loadOrCreateIdentity, Stamper, stampRecord, verifyRecord, publicRecord } from "@vernotprotocol/sdk";

const me = await loadOrCreateIdentity();
const stamper = new Stamper({ apiUrl: "https://api.vernot.dev", apiKey: process.env.VERNOT_API_KEY!, signerPublicKey: me.publicKey });

const { bundle, skipped } = await stampRecord({
  v: { identity: me, peers: [] },
  items: [
    { name: "CA1.txt", kind: "transcript", bytes: transcriptText },
    { name: "CA1.wav", kind: "recording", sha256, size },   // hashed as a stream, never loaded
  ],
  scope: "everything", subject: "call CA1", stamper,
});
// Save bundle (JSON) next to the files. It holds names and hashes, never content.

// Later, when a customer disputes the call:
const report = await verifyRecord(bundle, { "CA1.txt": transcriptText, "CA1.wav": { sha256, size } }, [publicRecord(me)]);
// report.ok, report.items[i].ok per file, report.stampedAt when you pass receipts settings`;

const PY = `from vernot import Vernot, Stamper, load_or_create_identity, public_record, stamp_record, verify_record, hash_file

me = load_or_create_identity()
res = stamp_record(Vernot(me, []), [
    {"name": "CA1.txt", "kind": "transcript", "bytes": transcript_text},
    {"name": "CA1.wav", "kind": "recording", **hash_file("CA1.wav")},
], scope="everything", subject="call CA1", stamper=Stamper(api_url, api_key, signer_public_key=me.public_key))
report = verify_record(res.bundle, {"CA1.txt": transcript_text, "CA1.wav": hash_file("CA1.wav")}, [public_record(me)])`;

const CLI = `# one bundle, one stamp (VERNOT_API_KEY set; --no-stamp only signs)
vernot stamp CA1.wav CA1.txt --subject "call CA1" --out CA1.record.json

# check it later, offline, against the files you kept
vernot verify record CA1.record.json --files ./calls --trust trust.json --require-stamped`;

const LINK = `# share it with a partner as a receipt link (prints https://vernot.dev/r/#...)
vernot link CA1.record.json --owner-domain acme.com --note "Call CA1, as agreed" --footer
vernot link status https://vernot.dev/r/#<id>.<key>
vernot link list`;

const TWILIO = `const line = new VernotLine({ agent, approver, stamper, stamp: { scope: "conversation" } });

ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (isRelaySetup(m)) call = line.call(m);
  call.relay(m);                 // each final caller prompt becomes a turn
});
// after your model answers: call.say("agent", replyText);
ws.on("close", async () => {
  const { record } = await call.close();   // trail sealed, turns and transcript stamped as one bundle
  await save(record.bundle, record.files);  // keep both: a check re-hashes the files
});

// scope "everything": stamp the audio when Twilio's recording status callback arrives
app.post("/recording-status", async (req, res) => {
  const r = await line.recording(req.body, { accountSid, authToken }); // null outside the scope
  if (r) await save(r.bundle, r.files);
  res.sendStatus(204);
});`;

export const recordsGuide = {
  path: "records.html", side: true,
  title: "Prove what was said: stamp a call, transcript, text or log",
  seoTitle: "Stamp call recordings, transcripts and texts | VERNOT",
  description: "Show that a saved call recording, transcript, text message, CRM note or agent log is the untouched original. One signed bundle per record, stamped blind: VERNOT Cloud never sees the files.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Stamp any record"]],
  faq: [
    { id: "cloud-sees", q: "Does VERNOT Cloud see my recordings or transcripts?", a: "<p>No. Files are hashed on your side. With a blind stamp (the default), VERNOT Cloud receives the signing key id, a digest and a signature. It never receives a file, a file name or a file hash.</p>" },
    { id: "stamps-per-call", q: "How many stamps does a phone call cost?", a: "<p>One bundle is one stamp, however many files it lists. A Twilio call with recordings in scope is two: the turns and transcript at hang-up, then the recording when Twilio reports it ready.</p>" },
    { id: "proves-transcript", q: "Does it prove the transcript is what was said?", a: "<p>No. It proves the transcript is unchanged since it was stamped. Whether speech-to-text was right, and whether anything unrecorded was said, is outside what a stamp can show.</p>" },
    { id: "tools-only", q: "Can I stamp only tool calls?", a: "<p>Yes, and that is the default scope, tools. Turns, transcripts and recordings are stamped only when you choose conversation or everything.</p>" },
  ],
  body: `
<h1>Prove what was said</h1>
<p class="lede">A customer says your agent promised a refund, or never asked before it moved the money. Stamp the call transcript, the recording, a text or a CRM note when it is captured, and you can later show that the copy you hold is the untouched original.</p>
<p class="small">SDK 0.4.0 for TypeScript and Python, the <code>vernot</code> command line tool, and the Twilio and voice kits. No protocol change: a record bundle is an ordinary signed message.</p>
<h2 id="how">How it works</h2>
<ol>
<li>Each file is hashed with SHA-256 on your side. Large audio is hashed as a stream.</li>
<li>One message lists every file's name, kind, size and hash, and is signed with your agent's ML-DSA-44 key.</li>
<li>That message is stamped blind. VERNOT Cloud logs a key id, a digest and a signature, and returns a receipt.</li>
<li>You keep the bundle (a small JSON file) next to the files. Later, anyone with your public key re-hashes the files and checks the signature and the receipt, offline.</li>
</ol>
<h2 id="scope">Choose what is stamped</h2>
<table><thead><tr><th>Scope</th><th>Stamps</th></tr></thead><tbody>
<tr><td><code>tools</code> (default)</td><td>Tool calls, results and approvals: the agent trail only.</td></tr>
<tr><td><code>conversation</code></td><td>Tools, plus spoken or typed turns and transcripts.</td></tr>
<tr><td><code>everything</code></td><td>Conversation, plus recordings and any other file.</td></tr>
</tbody></table>
<p>Each of the seven switches (<code>tool_calls</code>, <code>tool_results</code>, <code>approvals</code>, <code>messages</code>, <code>transcripts</code>, <code>recordings</code>, <code>files</code>) can also be set on its own. A file the scope leaves out is skipped and reported, not an error. The scope is applied in your code: a blind stamp hides what kind of file it covers, so VERNOT Cloud cannot enforce it.</p>
<h2 id="sdk">TypeScript</h2>
${pre(TS)}
<h2 id="python">Python</h2>
${pre(PY)}
<p>The bundle JSON is the same in both: each side verifies the other's.</p>
<h2 id="cli">Command line</h2>
${pre(CLI)}
<p>The command names each file by its file name and never opens a name with a folder in it. <code>--allow-missing</code> checks the files you have and reports the rest.</p>
<h2 id="link">Send it to a partner</h2>
${pre(LINK)}
<p>A receipt link lets someone with no VERNOT account check the record and tell you they got it. They open it on vernot.dev, see the files by name, size and fingerprint with your note, and can drop in their own copy to check it on their device. Then they can click Acknowledge, with their name if they want: free, with no account, now and later. <code>vernot link status</code> shows who acknowledged and when; <code>--notify-url</code> gets you a signed webhook each time.</p>
<p>The bundle is encrypted on your machine and VERNOT Cloud stores only the ciphertext. The key is after the # in the link, which browsers never send to a server. Anyone you forward the link to can read the file names, never the files. <code>--footer</code> writes an email footer (HTML and plain text) and a QR code of the link for a PDF. The same steps are in the SDK (<code>createReceiptLink</code>, <code>receiptLinkFooter</code>) and, for agents, in the MCP server (<code>vernot_receipt_link_create</code>).</p>
<h2 id="voice">Voice agents</h2>
${pre(TWILIO)}
<p>The voice kit (<code>@vernotprotocol/voice</code>) takes the same <code>stamp</code> option, with <code>hub.say(callId, speaker, text)</code>, <code>hub.transcript(callId, text)</code> and an <code>onClosed</code> hook. With Vapi and Retell, the transcript in the end-of-call report is used when present.</p>
<h2 id="texts">Texts, CRM notes and agent logs</h2>
<p>Call <code>stampRecord</code> from the webhook that receives the text or saves the note, with kind <code>message</code> or <code>file</code>. Stamping a text you received or logged needs no A2P 10DLC registration; sending texts through Twilio does. For agent-to-agent traffic, the signed messages themselves can be stamped, or their saved log as a file.</p>
<h2 id="limits">What it proves, and what it does not</h2>
<ul>
<li>It proves these exact bytes existed when VERNOT Cloud first saw the stamp, signed by your key, and are unchanged since.</li>
<li>It does not prove a transcript matches the audio, that speech-to-text was right, or that nothing unrecorded was said.</li>
<li>Stamp at capture time. A file stamped a week later is only shown to have existed a week later.</li>
<li>Keep the files. A bundle holds hashes, so a check needs the same bytes back. Keeping recordings, and recording consent (some places need every party to agree), are your responsibility.</li>
<li>Blind stamps need an ML-DSA-44 key signing binary wires. A composite key can stamp with <code>blind: false</code>, and VERNOT Cloud then sees the file names and hashes, never the files.</li>
</ul>
<h2 id="cost">What it costs</h2>
<p>One stamp per bundle, at the usual stamp price. Stamping every turn as it happens would cost one stamp per turn; one bundle at the end of a call is cheaper and is what the kits do. The tool trail is stamped as before.</p>
__FAQ__
<p class="next"><a href="/receipts.html">Next: check a receipt →</a></p>`,
};

export const RECORDS_POSTS = on ? [
{
  slug: "prove-what-was-said-stamp-any-record",
  title: "Prove what was said: stamp call recordings, transcripts and texts",
  seoTitle: "Stamp call recordings and transcripts to settle disputes",
  description: "When a customer says \"you told me X\", a log you can edit settles nothing. Stamp the transcript, recording or text when it is captured, and show later that your copy is the untouched original.",
  summary: "One signed bundle per call or record, stamped blind. Choose how much is stamped: tool calls only, the conversation, or everything.",
  date: SITE.postDate,
  tldr: `<p>Hash each file on your side, list the hashes in one message signed with your agent's ML-DSA-44 key, and stamp it blind: one stamp per bundle, and VERNOT Cloud never sees a file or its name. Later, re-hash the files you kept and check the signature and receipt offline. It shows the copy is unchanged since it was stamped. It does not show the transcript is right.</p>`,
  faq: [
    ["Which records can be stamped?", "Any file or text: call recordings, transcripts, text messages, CRM notes, agent logs. The kits for Twilio and other voice platforms stamp turns and transcripts for you."],
    ["Do I have to stamp everything?", "No. The default scope stamps tool calls only, as before. Conversation adds turns and transcripts; everything adds recordings and files."],
  ],
  body: `
<h2>Why is a normal log not enough?</h2>
<p>When a customer disputes a call, your transcript is your own word. You could have edited it, and the customer knows it. A record that someone outside your company can check needs two things: a signature that shows who kept it, and a time from someone other than you.</p>

<h2>What does a stamp add?</h2>
<p>Your agent signs a list of the files' SHA-256 hashes with its ML-DSA-44 key, and VERNOT Cloud logs that signed list when it first sees it. Change one byte of the transcript and its hash no longer matches. Back-date it and the receipt's time gives it away.</p>

<h2>What does VERNOT Cloud see?</h2>
<p>A key id, a digest and a signature. The stamp is blind: no recording, no transcript, no file name, no file hash. The bundle that lists names and hashes stays with you.</p>

<h2>How much is stamped?</h2>
<p>You choose. The default is tool calls, results and approvals, as before. <code>conversation</code> adds spoken or typed turns and transcripts. <code>everything</code> adds recordings and any file. One bundle is one stamp, however many files it lists.</p>

<h2>What does it not prove?</h2>
<p>That the transcript matches the audio, that speech-to-text was right, or that nothing else was said. And a file stamped late only shows it existed then, so stamp when the record is captured.</p>
<p class="next"><a href="/records.html">Next: the guide →</a></p>`,
},
] : [];

export const RECORDS_ON = on;
