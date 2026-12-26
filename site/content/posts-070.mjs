// Posts for SDK 0.7.0. Built only with SITE.v070. Facts as in sdk-070.mjs.
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const LIMITS = "VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.";

export const POSTS_070 = SITE.v070 ? [
{
  slug: "whats-new-in-vernot-sdk-0-7-0",
  title: "What's new in VERNOT 0.7.0",
  seoTitle: "VERNOT SDK 0.7.0: proof packages, key custody, file timestamps, several approvers",
  description: "VERNOT 0.7.0 adds proof packages for disputes, key custody checked against hardware makers' proofs, file timestamps with no account, and approvals by several people. Nothing signed before changes.",
  summary: "Hand evidence to a lawyer, show where a key is kept, date a file yourself and ask for two approvals.",
  date: d,
  tldr: `<p>0.7.0 is about what happens after a message is signed. You can hand evidence to someone who has never heard of VERNOT, show where a signing key is kept, date any file with outside services, and ask for more than one approval. No wire format changed, so everything signed with an earlier version still verifies.</p>`,
  faq: [
    ["Do I have to change anything to upgrade?", "One case. If you set stamp to \"required\" on a trail and gave it no Stamper, the trail now refuses to start. Before, the tool ran and nothing was stamped."],
    ["Which plans have the new features?", "Every plan has proof packages, the custody badge, file timestamps and approvals by several people. File timestamps need no account at all. Scheduled audit exports are part of Enterprise."],
    ["Can an agent use all of this without a person?", "Yes, through the API, the command line or the MCP server. A person is needed to accept terms, to pay, and to be an approver."],
    ["Did the message format change?", "No. Messages, receipts and approvals made with earlier versions verify as before."],
  ],
  body: `
<h2>Proof packages</h2>
<p><code>vernot pack</code> puts receipts, the signed messages you kept, files, keys and outside timestamps into one zip with a plain-English cover page. The other side drops it on the Verify page or checks it offline. You can also make one in the VERNOT Cloud dashboard. See <a href="/proof-package.html">proof packages</a>.</p>

<h2>Scheduled audit exports</h2>
<p>On Enterprise, each finished day, week or month of receipts can go straight to a bucket or address your auditor controls. One command checks that every file arrived and every receipt is real. See <a href="/audit-exports.html">audit exports</a>.</p>

<h2>Key custody</h2>
<p>A registered key can say that it is held in a KMS, an HSM, a phone's secure chip or a TPM. For Android StrongBox, Apple App Attest and TPM 2.0 we check the maker's proof. For the rest the record says it is your own statement. Each checked proof also leaves an entry in the public log, which names nobody and shows if the record changes later. See <a href="/key-custody.html">key custody</a>.</p>

<h2>File timestamps</h2>
<p><code>vernot anchor</code> dates any file with public time-stamp authorities and Bitcoin. Only the hash leaves your machine and no VERNOT server is involved. See <a href="/file-timestamps.html">file timestamps</a>.</p>

<h2>Several approvers</h2>
<p>An action can need a yes from two or more different people out of a set you name. Check it in code, or let the gateway hold the call. See <a href="/several-approvers.html">several approvers</a>.</p>

<h2>More places to sign</h2>
<ul>
<li><b>Vercel AI SDK:</b> <code>vernotModel</code> signs each answer the model gives, beside the tool calls. See <a href="/vercel-ai-sdk.html">Vercel AI SDK</a>.</li>
<li><b>Grok:</b> model calls and tool calls made straight through the xAI API. See <a href="/grok.html">Grok</a>.</li>
<li><b>OpenAI Realtime:</b> every function call a voice agent makes, and what it returned. See <a href="/openai-realtime.html">OpenAI Realtime</a>.</li>
<li><b>Robots and drones:</b> a recording now says which messages were lost, or that it cannot tell. See <a href="/field-systems.html">field systems</a>.</li>
</ul>

<h2>Fixes worth knowing about</h2>
<ul>
<li>Trails, sessions and records now keep their receipt when stamping runs in the background. Before, the record said <code>pending</code> for good although the stamp was made.</li>
<li><code>Stamper.submit()</code> queues a stamp and gives you its outcome.</li>
<li><code>stamp: "required"</code> without a Stamper is refused when the trail is made.</li>
<li>Python reads and writes the <code>Vernot-Receipt</code> HTTP header, as TypeScript does.</li>
</ul>

<h2>Limits</h2>
<ul>
<li>Making a proof package and a file timestamp is TypeScript only. Python can check both.</li>
<li>${LIMITS}</li>
</ul>`,
},
{
  slug: "evidence-package-ai-agent-dispute",
  title: "Your agent's deal is disputed. What do you hand over?",
  seoTitle: "Evidence for an AI agent dispute: one tamper evident package a lawyer can read",
  description: "When a partner says your agent never sent that, a log export is weak evidence, because you could have edited it. How to hand over one file that a lawyer can read and an engineer can check.",
  summary: "Why a log export is weak evidence, and what goes into a file both sides can check.",
  date: d,
  tldr: `<p>A log you control proves little to the other side. A proof package holds the signed messages, receipts that show when each was stamped, and outside timestamps, with a cover page in plain English. The other side checks it with no account, and any change to it shows.</p>`,
  faq: [
    ["Does the other side need VERNOT?", "No. They open the Verify page in a browser and drop the zip on it, or run one command. Neither needs an account, and the browser check uploads nothing."],
    ["Do you see my messages when I make a package?", "No. In the dashboard the zip is built in your browser. On the command line it is built on your machine. We only return the receipts, keys and timestamps."],
    ["What if I did not keep the message?", "The receipt still shows that something with that fingerprint was stamped, by which key and when. It cannot show what the message said, and the cover page says so."],
    ["Will a court accept it?", "That is for the court. A package gives your lawyer signed records and outside dates to work with. It is not legal advice."],
  ],
  body: `
<h2>The problem with a log export</h2>
<p>Say your purchasing agent ordered 40 units and the supplier says it was asked for 14. You export your logs. The supplier exports theirs. Both files are plain text that their owner could have edited, so neither settles it.</p>
<p>What helps is a record that neither side can change without it showing: the message signed with the sender's key, and a date from somebody other than the two of you.</p>

<h2>What goes in the package</h2>
<ol>
<li><strong>The signed messages.</strong> The order and the reply, exactly as sent. Each signature shows which key signed, and one changed character breaks it.</li>
<li><strong>The receipts.</strong> When each message was stamped, and its place in a log that can only grow.</li>
<li><strong>Outside timestamps.</strong> The log itself is dated by public time-stamp authorities and Bitcoin, so the dates do not rest on our word.</li>
<li><strong>A cover page.</strong> What each receipt shows, in words, as a web page and a PDF. This is the part a lawyer reads.</li>
</ol>

<h2>Make it</h2>
<pre><code>npx -p @vernotprotocol/sdk vernot pack --receipts 17,18 --messages wires/ \\
  --title "Order 4471, quantity" --out order-4471.zip</code></pre>
<p>Or open Audit log in the VERNOT Cloud dashboard and choose Make a proof package.</p>

<h2>How the other side checks it</h2>
<p>They drop the zip on <a href="/verify.html">the Verify page</a>. It checks every signature, log proof and timestamp in their browser. Then it rebuilds the cover page from the evidence and compares the two. If someone rewrote the cover to claim more than the receipts show, the package is refused.</p>
<p>One thing they should do themselves: get the keys. A package carries the sender's copy of the keys, which is fine for a first look. For a real dispute, save the trust file from VERNOT Cloud and check against that.</p>

<h2>What to do before there is a dispute</h2>
<p>Keep your signed messages. We never hold them, so a package can only include what you kept. If you have a retention rule for contracts, use the same one for the messages that made them.</p>

<h2>Limits</h2>
<p>A package shows what was signed, by which key and by when. It does not show that the message was true, or that a person meant it. ${LIMITS}</p>
<p>Next: <a href="/proof-package.html">the proof package guide</a>.</p>`,
},
{
  slug: "send-ai-agent-audit-logs-to-your-auditor-s3",
  title: "Let your auditor hold the copy of your AI agent logs",
  seoTitle: "Send AI agent audit logs to your auditor's S3 bucket, and let them check the files",
  description: "An audit log you hand over on request can be edited on the way. How to send AI agent records to a bucket your auditor controls on a schedule, and how they check that nothing is missing.",
  summary: "Why the auditor's bucket is a better home for agent records than yours, and how they check them.",
  date: d,
  tldr: `<p>Logs you export when someone asks have passed through your hands first. VERNOT Cloud Enterprise can send each finished day, week or month of agent receipts straight to a bucket your auditor controls. An index lists every file, and one offline command shows whether anything is missing or changed.</p>`,
  faq: [
    ["Does the auditor need a VERNOT account?", "No. They need the folder, our public keys and one command. The check runs offline on their machine."],
    ["Does the export hold our agents' messages?", "No. A receipt holds a fingerprint of the message, the signing key and the time. You keep the messages, and a fingerprint lets anyone match the two later."],
    ["What access do you need to the bucket?", "Permission to write objects in one folder. The key does not need to read, list or delete, and you can turn on Object Lock so that nobody can overwrite a file."],
    ["What if the bucket is down on the day?", "The export is tried again every hour from the file that failed, and your owners and admins get an email. No period is skipped."],
  ],
  body: `
<h2>The usual way</h2>
<p>An auditor asks for three months of agent activity. Someone on your team runs a query, saves a spreadsheet and emails it. The auditor now has to trust the query, the person and the spreadsheet. Everyone in that chain may be honest, and the file still proves very little.</p>
<p>Two changes fix most of this. The record goes to the auditor as it happens, and the auditor can check it without asking you.</p>

<h2>Send it as it happens</h2>
<p>You choose a day, a week or a month, and a bucket your auditor owns. Two hours after each period ends, the receipts go there as zip files of up to 2,000 each. The last file is an index with the name, size and SHA-256 of all the others. If the index has arrived, so has everything else.</p>
<p>We tested this on a real Amazon S3 bucket and on a MinIO server, each time with a key that could only write and Object Lock turned on. We have not run it against Cloudflare R2 yet. A wrong secret or a folder outside the key's reach was refused, as it should be.</p>

<h2>Check it without us</h2>
<pre><code>curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys
npx -p @vernotprotocol/sdk vernot verify-pack ./exports --trust trust.json</code></pre>
<p>The first line needs the internet once. The second does not. It looks for four things:</p>
<ul>
<li>a file that the index lists and the folder does not have, or has in another version</li>
<li>a receipt whose signature or place in the log does not check out</li>
<li>a log that was rewritten: every checkpoint in a pack has to be an earlier state of the newest one</li>
<li>days between two exports that nothing covers</li>
</ul>
<p>We also tried to cheat it. We edited receipts, dropped one, listed one twice, moved the dates and fixed up the hashes afterward. Each of those is refused, and those cases are now tests.</p>

<h2>What it cannot tell you</h2>
<p>It cannot show that a receipt was left off the list, because which receipts are yours is something our service says. It also knows nothing about an agent that never stamped its messages. An auditor should ask how you make sure every agent stamps, and that question is about your setup.</p>
<p>The export supports evidence for record keeping rules such as Article 12 of the EU AI Act. Whether it is enough is your auditor's call. ${LIMITS}</p>
<p>Next: <a href="/audit-exports.html">the audit exports guide</a>.</p>`,
},
{
  slug: "where-is-your-ai-agents-signing-key-kept",
  title: "Where is your AI agent's signing key kept?",
  seoTitle: "AI agent key custody: StrongBox, App Attest, TPM and KMS, and what each one shows",
  description: "A signature is only as good as the key's hiding place. What Android StrongBox, Apple App Attest, TPM 2.0 and a KMS can show about an agent's signing key, and what they cannot.",
  summary: "What hardware proofs show about an agent's key, and the gap between a checked proof and a promise.",
  date: d,
  tldr: `<p>Anyone who copies an agent's key can sign as that agent. Keeping the key in hardware makes copying hard, and some hardware can show that it holds the key. VERNOT 0.7.0 checks those proofs for Android StrongBox, Apple App Attest and TPM 2.0, and signs the result into the key record and receipts. For a KMS it records your own statement and says that is what it is.</p>`,
  faq: [
    ["Is a KMS key less safe than a phone key?", "No. A KMS is a good place for a key. The difference is what an outsider can check. A phone gives a proof signed by its maker. A cloud KMS gives account metadata, which an outsider cannot check without trusting you."],
    ["Can the hardware itself sign with ML-DSA?", "Some can. AWS KMS signs with ML-DSA, and recent Android versions support ML-DSA keys. Apple's App Attest keys are P-256, so there the hardware vouches for a separate VERNOT key."],
    ["Does custody change how a message is verified?", "No. It is information for the reader. A message with a valid signature verifies the same way with or without it."],
    ["Can I keep it private?", "Yes. Set hide_in_receipts and new receipts leave it out. The key record still shows it."],
  ],
  body: `
<h2>Two ways to answer the question</h2>
<p>When a partner asks where your agent's key lives, you can tell them, or you can show them. Most of the industry tells them. A line in a security questionnaire is a statement, and it may well be true, but the partner cannot check it.</p>
<p>Some chips can do better. They hold a key and sign a short statement about it, and that statement leads back to the chip maker. VERNOT Cloud now checks three of those when you register a key.</p>

<h2>What each one shows</h2>
<ul>
<li><strong>Android StrongBox.</strong> The key was made in the phone's separate security chip, on a locked phone that started normally. We check the chain to Google's roots and Google's list of revoked keys.</li>
<li><strong>Apple App Attest.</strong> A real app on a real iPhone or iPad holds a key made for this VERNOT key.</li>
<li><strong>TPM 2.0.</strong> A computer's security chip holds a key that cannot leave it, made for this VERNOT key. Virtual TPMs are refused.</li>
</ul>

<h2>Resident and bound are different</h2>
<p>If the VERNOT key itself was made in the chip and signs there, the record says <code>resident</code>. Often that is not possible, because the chip has no ML-DSA. Then the chip holds a second key made for the VERNOT key, and the record says <code>bound</code>. A bound key can still be read from the agent's memory while it runs. We keep the two words apart, because calling both "hardware-backed" would hide that.</p>

<h2>What stops someone reusing a proof</h2>
<p>The hardware signs over a challenge that names the account, the agent and the key. A proof made for one agent fails for any other. A proof that fails is refused. It is not quietly saved as a statement.</p>

<h2>How others can hold us to it</h2>
<p>Each check we make goes into the same public log that carries key revocations, as a hash and a time. If we changed a record afterwards, it would stop matching its entry. The hash names nobody: the log does not show whose key it is or what device holds it. Someone who already has the key's record can match the two, with <code>lookupCustody</code>, <code>cloud custody</code> on the command line, or the Verify page.</p>

<h2>Limits</h2>
<p>Custody is about where the key is. It does not show that the agent did the right thing, or that nobody used the device while it was unlocked. The makers' proofs are mostly signed with RSA or ECDSA today, so they are not post-quantum, though no VERNOT signature depends on them. We tested with the makers' sample proofs, not with devices of our own. ${LIMITS}</p>
<p>Next: <a href="/key-custody.html">the key custody guide</a>.</p>`,
},
{
  slug: "timestamp-a-file-rfc-3161-opentimestamps-command-line",
  title: "Date a file so nobody has to take your word for it",
  seoTitle: "Timestamp a file from the command line with RFC 3161 and OpenTimestamps, no account",
  description: "How to show a file existed by a date, using public RFC 3161 time-stamp authorities and Bitcoin through OpenTimestamps. One command, no account, and only the file's hash leaves your machine.",
  summary: "Two independent ways to date a file, why it is worth having both, and one command that does it.",
  date: d,
  tldr: `<p>A file's own date is easy to change. Sending its SHA-256 hash to outside services gives you a date you do not control. <code>vernot anchor</code> does that with public RFC 3161 time-stamp authorities and with Bitcoin, in one command with no account, and the result can be checked offline.</p>`,
  faq: [
    ["Does my file leave my machine?", "No. Only its SHA-256 hash is sent. The hash does not reveal the content, though someone who already has the same file can recognise it."],
    ["Is it free?", "Yes. The command is part of the open source SDK, and it uses public services."],
    ["How long does the Bitcoin proof take?", "Usually some hours. The time-stamp tokens are there at once. Run vernot anchor --finish later for the rest."],
    ["Can I check it without VERNOT?", "Yes. The record holds an ordinary RFC 3161 token and an ordinary .ots proof. The openssl and ots tools read them."],
  ],
  body: `
<h2>One command</h2>
<pre><code>npx -p @vernotprotocol/sdk vernot anchor report.pdf</code></pre>
<p>This writes <code>report.pdf.anchor.json</code> next to the file. Keep the two together. To check them:</p>
<pre><code>npx -p @vernotprotocol/sdk vernot verify-anchor report.pdf</code></pre>
<p>If one byte of the file has changed, the check fails.</p>

<h2>Two proofs that rest on different things</h2>
<p><strong>A time-stamp authority</strong> signs "I saw this hash at this time". The format is RFC 3161, from 2001, and document signing tools have used it for years. It is quick. It is as good as the authority's key, which today is usually RSA.</p>
<p><strong>OpenTimestamps</strong> puts the hash into a Bitcoin block through a chain of further hashes. It is slow and its time is only roughly right, but it needs no signature. To move the date you would have to rewrite the Bitcoin chain.</p>
<p>Having both means you get a date at once, and one that still stands if RSA signatures are ever broken. That matters for a file you may need to show in ten years.</p>

<h2>Good uses</h2>
<ul>
<li>The exact prompt, policy or model card an agent was running with.</li>
<li>A dataset or an evaluation result before you publish it.</li>
<li>A log export at the end of each month.</li>
<li>A design you want to show you had by a certain date.</li>
</ul>
<p>An agent can do this too, with the MCP tools <code>vernot_file_anchor_make</code> and <code>vernot_file_anchor_check</code>.</p>

<h2>Limits</h2>
<p>A timestamp shows the file existed by then. It does not show who made it, that it is true, or that there was no other version. To show who, sign it as a <a href="/records.html">stamped record</a>. ${LIMITS}</p>
<p>Next: <a href="/file-timestamps.html">the file timestamps guide</a>.</p>`,
},
{
  slug: "two-person-approval-ai-agent-payments",
  title: "Two people, one payment: when an AI agent should need more than one yes",
  seoTitle: "Two-person approval for AI agent payments: signed, counted once, checkable later",
  description: "Banks have asked for two approvals on large transfers for a long time. How to ask the same of an AI agent, with signed approvals that name the exact payment and can be checked afterwards.",
  summary: "The two-person rule for agent actions, and four ways a simple version of it goes wrong.",
  date: d,
  tldr: `<p>For a large payment, one approval is one person's mistake away from a loss. With VERNOT 0.7.0 an agent's action can need signed approvals from two or more different people. Each approval names the exact action and amount, a person counts once, and one denial ends it.</p>`,
  faq: [
    ["Can one person approve twice?", "No. A person counts once. That also holds if two keys both carry a grant from the same person, or if one key carries grants from two people."],
    ["What happens if someone says no?", "The action is refused, whoever else approved. One valid denial from a listed approver ends it."],
    ["Can the agent change the amount after approval?", "Not without a new approval. Each approval signs a hash of the exact arguments, so a changed amount no longer matches."],
    ["Can approvers use Slack?", "Yes, but Slack approvals are signed with one key, so all of Slack counts as one approver. Give a second approver their own key or the approval page."],
  ],
  body: `
<h2>An old rule for a new kind of clerk</h2>
<p>Companies have long asked for two signatures on large payments. An agent that can call a payment tool is a very fast clerk, and the same rule fits. The hard part is doing it so that the second yes means something.</p>

<h2>Four ways a simple version goes wrong</h2>
<ol>
<li><strong>The same person twice.</strong> Counting approvals instead of people lets one person approve from two devices. VERNOT counts the person's own key, however many keys act for them.</li>
<li><strong>A yes to something else.</strong> If an approval says only "approved", it can be moved to another payment. Here each one signs the agent, the action and a hash of the exact arguments.</li>
<li><strong>A no that gets outvoted.</strong> If two of three say yes and one says no, somebody saw a problem. A denial ends it.</li>
<li><strong>A no that goes missing.</strong> If an approval's key cannot be looked up, it might be a denial. The check fails and does not guess.</li>
</ol>

<h2>In the gateway with agent controls</h2>
<pre><code>"approvals": {
  "approvers": ["&lt;jane&gt;", "&lt;omar&gt;", "&lt;lee&gt;"],
  "requiredFor": { "pay:transfer": 2 },
  "ttlSeconds": 3600
}</code></pre>
<p>The agent calls <code>pay:transfer</code>. The gateway holds the call. Jane approves and the page shows 1 of 2. Omar approves and the call is released. The signed approvals stay in the record, so an auditor can later check who said yes to what.</p>
<p>In your own code, <code>checkApprovalQuorum</code> in TypeScript and <code>check_approval_quorum</code> in Python do the same check.</p>

<h2>Where to use it</h2>
<p>Use it for the few actions that are large or cannot be undone. If every call needs two people, they will stop reading what they approve.</p>

<h2>Limits</h2>
<p>The check shows that different listed people signed. It cannot show that they thought about it, or that one did not lean on the other. The gateway acts only on calls that go through it. ${LIMITS}</p>
<p>Next: <a href="/several-approvers.html">the several approvers guide</a>.</p>`,
},
{
  slug: "cnsa-2-0-ai-agent-signatures-what-lines-up",
  title: "CNSA 2.0 and agent signatures: an honest table",
  seoTitle: "CNSA 2.0 for AI agent signatures: ML-DSA-87, ML-KEM-1024 and where VERNOT stops",
  description: "Many vendors say they align with CNSA 2.0. Here is VERNOT against the list, line by line, including the four rows where it does not match.",
  summary: "What CNSA 2.0 asks for, who it applies to, and which parts of VERNOT match it today.",
  date: d,
  tldr: `<p>CNSA 2.0 names ML-DSA-87, ML-KEM-1024, AES-256 and SHA-384 or SHA-512 for US national security systems. VERNOT can sign with ML-DSA-87 and encrypts with AES-256. Its key exchange, hashing, Cloud stamps and module validation do not match. So VERNOT is not CNSA 2.0 compliant.</p>`,
  faq: [
    ["Is VERNOT CNSA 2.0 compliant?", "No. ML-DSA-87 message signatures and AES-256 line up with its algorithm choices. Key exchange, hashing, stamps and module validation do not."],
    ["Does CNSA 2.0 apply to my company?", "Only if you run or sell into US national security systems. For everyone else NIST's standards allow the smaller parameter sets too."],
    ["Why not use ML-DSA-87 for everything?", "Size. An ML-DSA-87 signature is 4,627 bytes and an ML-DSA-44 one is 2,420. Agents send many small messages, so the default stays at 44 and you choose 87 per key."],
    ["Will VERNOT get there?", "We have not set a date. The format allows new algorithms next to old ones, but module validation takes an outside lab."],
  ],
  body: `
<h2>What the list says</h2>
<p>CNSA 2.0 is the NSA's set of algorithms for US national security systems. For general use it names ML-DSA-87 for signatures, ML-KEM-1024 for key exchange, AES-256 for encryption, and SHA-384 or SHA-512 for hashing. The products that use them must also be validated.</p>

<h2>Where VERNOT lines up</h2>
<ul>
<li><strong>Message signatures</strong>, if you make an ML-DSA-87 key. It is one option when you create the key, and it is off by default.</li>
<li><strong>Content encryption</strong>, which is AES-256-GCM.</li>
</ul>

<h2>Where it does not</h2>
<ul>
<li><strong>Key exchange</strong> is X-Wing, which pairs X25519 with ML-KEM-768. CNSA 2.0 asks for ML-KEM-1024.</li>
<li><strong>Hashing</strong> in receipts, trails and the receipt log is SHA-256.</li>
<li><strong>Stamps</strong> from VERNOT Cloud are signed with ML-DSA-44.</li>
<li><strong>Validation.</strong> The code is not a FIPS 140-3 validated module. It passes NIST's public ACVP test vectors, which is a useful check and not a certificate.</li>
</ul>

<h2>How to read "aligned"</h2>
<p>When a vendor says a product aligns with CNSA 2.0, ask for the table: which job, which algorithm, which parameter set, and whether the module is validated. A product can use one algorithm from the list and miss the other rows, as ours does.</p>

<h2>Who should care</h2>
<p>If you sell into national security systems, treat this as a hard rule and do not use VERNOT there today. For everyone else, moving off RSA and elliptic curves matters more than which ML-DSA size you pick.</p>
<p>${LIMITS} The full table is on <a href="/cnsa-2-0.html">the CNSA 2.0 page</a>, with a link to the NSA's own FAQ.</p>`,
},
] : [];
