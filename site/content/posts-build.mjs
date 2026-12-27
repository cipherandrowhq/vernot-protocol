// "Build it yourself?" post: a fair look at stitching JWS, a post-quantum library and a log together.
import { SITE } from "./site.mjs";
import { handoffCompareTable, handoffCompareNote } from "./handoff-compare.mjs";

const RFC9964 = "https://datatracker.ietf.org/doc/rfc9964/";
const RFC9421 = "https://www.rfc-editor.org/rfc/rfc9421";
const RFC8785 = "https://www.rfc-editor.org/rfc/rfc8785";
const FIPS204 = "https://csrc.nist.gov/pubs/fips/204/final";

export const BUILD_POSTS = [
{
  slug: "build-your-own-agent-signing",
  title: "Why not just stitch JWS, a post-quantum library and a log together?",
  seoTitle: "Build your own agent message signing? JWS + ML-DSA + a log, honestly compared",
  description: "A capable team can build signed agent messages from JWS, an ML-DSA library, a timestamp service and a log. Where homemade stacks break, why both sides need one open spec, and the part you cannot build in-house.",
  summary: "You can build much of it yourself. Here is where homemade versions quietly break, and the one part no team can make for itself.",
  date: SITE.postDate,
  tldr: `<p>Yes, you can build a lot of this yourself. JWS now has ML-DSA (RFC 9964), HTTP Message Signatures has ML-DSA in its registry, and good post-quantum libraries exist. The hard part is not the signature call. It is the details around it: context strings, replay rules, byte-stable encoding, key rotation and hybrid keys. Then two things no single team can make alone: a format the other company's agent also speaks, and a receipt the other side will trust because you did not keep it.</p>`,
  faq: [
    ["Can I sign agent messages with JWS instead of VERNOT?", "Yes. JWS is a good standard, and RFC 9964 (2026) adds ML-DSA to it. You would still need to design recipient binding, replay rules, reply links, key revocation and a handoff chain yourself, and the other side has to implement the same design."],
    ["What is hard about building agent message signing yourself?", "The signature call is easy. The details around it are where homemade versions break: context strings that stop a signature being reused for another purpose, replay protection, one exact byte form for each message, key rotation and revocation, and binding both halves of a hybrid signature."],
    ["Why can't a company run its own receipt log?", "It can, and for internal use that may be enough. But a log a company keeps about its own agents is that company's word. A bank, insurer or counterparty in a dispute will want evidence neither side controls, which means a log run by someone else."],
    ["Will MCP or A2A add message signing themselves?", "They might, and that would be good for everyone. Today A2A defines signed Agent Cards but not signed messages, and MCP does not sign messages. VERNOT is built to ride inside both as an extension rather than compete with them."],
  ],
  body: `
<h2>The fair answer: you can build a lot of it</h2>
<p>A capable team could put together signed agent messages this quarter. JWS is a mature standard, and <a href="${RFC9964}">RFC 9964</a> (May 2026) adds ML-DSA to it. <a href="${RFC9421}">HTTP Message Signatures</a> now has ML-DSA in its algorithm registry. There are solid ML-DSA libraries for most languages, timestamp authorities you can pay per stamp, and plenty of append only log designs.</p>
<p>If your agents only talk to your own systems, and nobody outside will ever check the record, building it yourself may be the right call. Many teams will try, and some will do it well.</p>
<p>What follows is where it gets harder than it looks, and the two parts that are not really about code.</p>

<h2>Where homemade versions quietly break</h2>
<p>None of these show up in a demo. They show up months later, in a dispute or a security review.</p>
<h3>Context strings</h3>
<p>ML-DSA (<a href="${FIPS204}">FIPS 204</a>) takes a context string, so a signature made for one purpose cannot be passed off as another. Leave it empty, or use the same one everywhere, and a signed tool result can be replayed as a signed approval if the bytes happen to parse. Current VERNOT formats each sign under their own context (for example <code>vernot-bqe-v3</code>), and the verifier checks it every time, so a signature cannot move between formats.</p>
<h3>Replay</h3>
<p>A valid signature stays valid. Send the same "release payment" message twice and both copies verify. Stopping that needs a unique id and a time inside the signature, a freshness window, a replay cache on the receiver, and the recipient signed in so a copy sent to a different agent is refused. Each piece is simple; forgetting one is common.</p>
<h3>Byte-stable encoding</h3>
<p>Sign JSON, store it, load it, sign-check it later, and it can fail because a library reordered keys, changed a number's form or touched whitespace. JWS avoids this by signing an encoded payload you must keep alongside; JCS (<a href="${RFC8785}">RFC 8785</a>) gives one canonical form. Either works, but both sides must pick the same one. VERNOT has one exact byte form per message, with test vectors.</p>
<h3>Key rotation and revocation</h3>
<p>Keys get rotated, lost and stolen. A verifier must know which key was valid when a message was signed, and a record checked five years later must still say whether its key was revoked since. That needs signed key records and a revocation feed, not a list of public keys in a config file.</p>
<h3>Hybrid keys</h3>
<p>Pairing ML-DSA with Ed25519 hedges against a flaw in either. Done loosely, an attacker strips one half and the verifier accepts the other alone. Both halves must sign the same bytes, under a label that says they belong together, and the verifier must require both.</p>
<p>VERNOT handles these in the spec and the SDK, and our tests and internal red team reviews target exactly these cases. It has not had an outside audit yet; that is planned. Read <a href="/security.html">Security</a> for what is and is not covered.</p>

<h2>Both sides have to speak the same thing</h2>
<p>A signature only helps if the receiver can check it. Agent handoffs that matter cross company lines: a shipper's agent and a carrier's, a bank's and a merchant's, an insurer's and a broker's. If each company stitches its own scheme, every pair needs custom glue, and every pair can get the details above wrong in a new way.</p>
<p>That is the real argument for VERNOT: an open spec with test vectors and two SDKs that verify each other, so both sides check the same bytes the same way. The value is the shared standard, not the library.</p>

<h2>The part you cannot build in-house</h2>
<p>Say you build all of it well. Your agents sign every step, chain each to the last, and keep a log. In a dispute, that log is still your word about your own agents. The other side has no reason to believe you did not drop a record or re-sign a trail after the fact.</p>
<p>What settles that is a receipt from a log neither side runs: the time VERNOT Cloud first saw the message, written into a tamper evident Merkle log that anyone can audit, checkable offline against published keys. You cannot make that for yourself, because someone else has to record it. <a href="${SITE.cloud}/">VERNOT Cloud</a> sells that, and also lets you set limits, approve and stop agents. The protocol stays open, and anyone can run a log; what matters is that it is run by someone other than the parties in the dispute.</p>

<h2>Side by side</h2>
${handoffCompareTable()}
${handoffCompareNote()}

<h2>The honest risk</h2>
<p>The biggest risk to VERNOT is not homemade stacks. It is a large platform adding message signing directly to MCP or A2A. If that happens, it is good for agents. Our plan is to be the extension those protocols use: VERNOT already rides inside MCP and A2A messages without changing them, and its bindings are open for those projects to adopt or reshape.</p>

<h2>When to build, when to use VERNOT</h2>
<ul>
<li><b>Build it yourself</b> if your agents only talk inside your company, records are short lived, and nobody outside will check them.</li>
<li><b>Use the open VERNOT kit</b> if your agents talk to other companies' agents, or you want the hard parts above done once and tested. It is free.</li>
<li><b>Add VERNOT Cloud</b> when a bank, insurer, regulator or counterparty will need a record that neither side controls. See <a href="/handoff-chains.html">signed handoff chains</a>.</li>
</ul>`,
},
];
