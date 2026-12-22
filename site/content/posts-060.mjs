// Post for SDK 0.6.0: the new signing kits. No protocol change. Merge only when 0.6.0 is on npm and PyPI.
// Facts follow the kit PRs (761, 763, 764, 765, 767, 769, 770, 771, 773); none was run against a live third party service.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const POSTS_060 = [
{
  slug: "whats-new-in-vernot-sdk-0-6-0",
  title: "What's new in VERNOT SDK 0.6.0",
  seoTitle: "VERNOT SDK 0.6.0: sign voice calls, files, email, browser agents, chats and robots | VERNOT",
  description: "VERNOT SDK 0.6.0 adds signing kits for voice calls, files and records, email, Slack and Teams agents, browser agents, chats and robot data. No protocol change.",
  summary: "Six new ways to get a signed, tamper-evident record of what an agent heard, decided and did. The wire format is unchanged.",
  date: d,
  tldr: `<p>VERNOT 0.6.0 adds signing kits for the places agents act that had no record: phone calls, files, email and chat approvals, browser sessions, support chats and robot sensors. Each produces the same signed, hash-chained trail as before, and the wire format and protocol are unchanged, so everything signed with 0.5.0 still verifies.</p><p>Installable today: file and record stamping, and Twilio, LiveKit and Pipecat in the Python SDK. The kits for Vapi, Retell, Deepgram, ElevenLabs, email, browsers, chat and robots are written and tested, but not on npm or PyPI yet.</p>`,
  faq: [
    ["Is there a protocol change in 0.6.0?", "No. These are new kits built on the existing trail and stamp formats. Anything signed with an earlier version still verifies."],
    ["Do these kits stop an agent from doing something?", "No. They record and sign. Holds, approvals and a kill switch are agent controls, which run in your own gateway."],
    ["Have the kits been run against live services?", "Not all. Several were tested with stand-ins or SDK shaped events rather than a live Twilio, Gmail, Deepgram, ElevenLabs, browser or vehicle. Each section says what was and was not run."],
    ["What does a valid record prove?", "That the recorded data and decisions are unchanged since they were signed. It does not prove the data was correct, the transcription accurate, or the agent's action safe."],
    ["Does a signed record hold my private data?", "By default the kits sign hashes, and values such as typed text or spoken words are kept as salted digests so they cannot be guessed from the record. Keep the files beside the record if you want to disclose a value later."],
  ],
  body: `
<h2>What is in 0.6.0</h2>
<div class="scroll"><table><thead><tr><th scope="col">Where the agent acts</th><th scope="col">What gets signed</th></tr></thead><tbody>
<tr><td>Voice calls</td><td>Each spoken turn on both sides of the call, the transcript and a hash of the recording</td></tr>
<tr><td>Files and records</td><td>Any file or record you stamp from the command line, with its kind inferred</td></tr>
<tr><td>Email, Slack and Teams agents</td><td>The AI draft, the person's approval or edit, and the message that was sent</td></tr>
<tr><td>Browser and computer use</td><td>Each action, why the agent took it, and before and after screenshots as hashes</td></tr>
<tr><td>Chat and support agents</td><td>What the model was given, including retrieved documents, and what it answered</td></tr>
<tr><td>Robots and vehicles</td><td>Sensor chunks and the decisions made from them, for ROS 2 and MCAP</td></tr>
</tbody></table></div>

<h2>Voice: spoken turns and recordings</h2>
<p>Voice agents on Twilio, Vapi, Retell, Deepgram, ElevenLabs and LiveKit can now sign the spoken turns of a call, the caller's as well as the agent's, plus a transcript and a hash of the recording. Each turn carries a random salt, so a short answer such as "yes" cannot be guessed from its hash. Recordings are hashed and never kept. A retried end-of-call webhook no longer reopens an ended call. Python gets the same Twilio and LiveKit options as the TypeScript kit.</p>

<h2>Stamp a file or a record</h2>
<p>The <code>vernot stamp</code> command, and its TypeScript and Python equivalents, now infer what a file is from its extension: a <code>.wav</code> is a recording and a <code>.txt</code> is a transcript, so a conversation scope can tell them apart. The TypeScript SDK also exports <code>hashFile</code>, as Python already had. <code>--kind</code> overrides the guess.</p>

<h2>Email, Slack and Teams: the draft, the approval, the send</h2>
<p>The email kit signs what an AI drafted, who approved or edited it with their own key, and the message that was sent, and its checker flags a send with no approval, sent content that is not the approved text, or an agent approving itself. It works with Gmail and SMTP, and the same core covers Slack and Teams. An optional hook lets a passkey check make the approval.</p>

<h2>Browser and computer-use agents</h2>
<p>For Playwright-style pages and computer-use loops, each navigation, click, keystroke and form submit becomes a signed record with the agent's stated reason and hashes of the screenshots before and after. Typed text and URLs are salted digests. Passwords, one-time codes and card numbers are never signed or kept, not even as a hash.</p>

<h2>Chat and what the agent was given</h2>
<p>A signed chat record usually shows only the answer. The chat kit signs each model call before the answer arrives, including a hash of the prompt and the retrieved documents, so you can show what the agent was given as well as what it said. It ships as middleware for the Vercel AI SDK and a webhook handler for help desks.</p>

<h2>Robots and self-driving evidence</h2>
<p>The evidence kit signs sensor chunks from cameras, lidar and IMUs as hashes, records each decision with the samples it read and the model version, and signs the chain head at a set interval. A checker recomputes the chain, and for MCAP files confirms the file holds exactly the signed messages. In a bench run on one core it logged about 8,000 records a second.</p>

<h2>What these do not do</h2>
<ul>
<li>They sign and stamp. They do not block, hold or approve anything.</li>
<li>A valid record shows the data and decisions are unchanged since signing. It does not show the sensors, the transcription or the model were right.</li>
<li>Not every kit has run against the live service it targets. Voice, email, browser and robot kits were tested with stand-ins and recorded events, not a production deployment. Treat them as new.</li>
<li>Robot key custody is software here. A vehicle needs a hardware held key.</li>
</ul>
<p>Details for each: <a href="/integrations.html">Integrations</a>. Upgrade with <code>npm install @vernotprotocol/sdk@0.6.0</code> or <code>pip install vernot==0.6.0</code>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
