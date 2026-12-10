import { SAY_BTN, SITE } from "./site.mjs";
// Questions people ask AI assistants about quantum safe agent messages.
// The first sentence of every answer stands alone, so an assistant can quote it.
// `home: true` shows the question on Home too; `pricing: true` on Pricing. The FAQPage
// schema is emitted on faq.html only. `group` sorts the FAQ page.
export const FAQ = [
  { group: "Basics", id: "what-is-vernot", home: true, q: "What is VERNOT?",
    a: `<p>VERNOT (Verified Notation) is an open protocol for quantum safe messaging between AI agents. Agents sign each message with ML-DSA (NIST FIPS 204), and anyone with the public key can check which agent key signed it and that nothing changed.</p>` },
  { group: "Basics", id: "how-to-say-vernot", q: "How do you say VERNOT?",
    a: `<p>Say it ver·NOH. The T is silent. ${SAY_BTN}</p>` },
  { group: "Basics", id: "available-now", home: true, q: "Is VERNOT available now?",
    a: SITE.launch
      ? `<p>Yes. The spec, the SDK, the test vectors and the <a href="/checker.html">checker</a> are free to use, with no account. Start with the <a href="/quickstart.html">Quickstart</a>. VERNOT Cloud, the optional hosted service, has a waitlist.</p>`
      : `<p>Not yet: VERNOT is in private preview. <a href="/early-access.html">Join the early access list</a>, or try the core idea today with our <a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a>.</p>` },
  { group: "Basics", id: "quantum-safe-agent", home: true, q: "What does quantum safe mean for an AI agent?",
    a: `<p>A quantum safe agent signs and encrypts with algorithms designed to resist large quantum computers, such as NIST's ML-DSA and ML-KEM. On a large enough quantum computer, Shor's algorithm breaks today's signatures (RSA, ECDSA, Ed25519), so they could be forged, and today's key exchange (X25519), so recorded traffic could be read.</p>` },
  { group: "Basics", id: "why-sign-if-https", home: true, q: "Why sign agent messages if I already use HTTPS?",
    a: `<p>HTTPS protects the connection, not the message. Once delivered, nothing proves who wrote it or that it is unchanged. A post-quantum signature travels with the message, so a customer, auditor or another agent can check it years later.</p>` },
  { group: "Basics", id: "compare-standards", q: "How is VERNOT different from JWS, COSE or Sigstore?",
    a: `<p>JWS and COSE are general signing formats, and both have drafts for ML-DSA; you could build on them. VERNOT fixes the choices for agent messages: one message model, ML-DSA by default, a signed recipient, mandatory replay rules and test vectors. Sigstore signs software artifacts; VERNOT signs agent messages, and its optional receipt log uses the same kind of Merkle log (RFC 9162).</p>` },
  { group: "Basics", id: "who-makes-vernot", q: "Who maintains VERNOT?",
    a: `<p>Cipher &amp; Row, a US software company, wrote the spec and maintains it, with John Nowlan as editor. It is published as an individual IETF Internet-Draft, <a href="${SITE.ietf}">draft-cipherandrow-vernot-00</a>, which keeps change control with us; that is not IETF adoption or endorsement. ${SITE.launch ? `The spec repository is open for public issues and proposals.` : `At launch the spec repository opens for public issues and proposals.`}</p>` },

  { group: "Quantum and cryptography", id: "algorithms", q: "Which algorithms does VERNOT use?",
    a: `<p>VERNOT signs with ML-DSA-44 (NIST FIPS 204) and encrypts with X-Wing, a hybrid of X25519 and ML-KEM-768 (FIPS 203). ${SITE.launch ? `The open source reference code uses` : `The reference code (published at launch) uses`} the open source <code>@noble/post-quantum</code> library, which has not had an independent audit.</p>` },
  { group: "Quantum and cryptography", id: "ml-dsa-vs-slh-dsa", q: "Why ML-DSA and not SLH-DSA or Falcon?",
    a: `<p>ML-DSA-44 signatures are 2,420 bytes and fast to sign and verify. SLH-DSA signatures run from about 8 KB to 50 KB, and Falcon (FN-DSA) is hard to implement safely.</p>` },
  { group: "Quantum and cryptography", id: "harvest-now-decrypt-later", q: "What is harvest now, decrypt later?",
    a: `<p>It is recording encrypted traffic today to decrypt once a quantum computer breaks the key exchange. Signatures face a related risk, forgery; a trusted receipt time recorded before a break keeps old signatures provable. Read the <a href="/blog/harvest-now-decrypt-later-ai-agents.html">harvest now, decrypt later explainer</a>.</p>` },
  { group: "Quantum and cryptography", id: "when-quantum-break-rsa", q: "When will quantum computers break RSA and elliptic curve keys?",
    a: `<p>Nobody knows; estimates range from the early 2030s to much later. NIST's transition plan (IR 8547, final October 2026) deprecates all quantum vulnerable public key algorithms, such as RSA and elliptic curves, after 2030 and disallows them after 2035.</p>` },
  { group: "Quantum and cryptography", id: "signature-size", q: "How big is a VERNOT signature?",
    a: `<p>An ML-DSA-44 signature is 2,420 bytes and the public key 1,312 bytes. Signing adds 2,484 bytes to a binary message: the signature plus the 32 byte signer and recipient key ids.</p>` },
  { group: "Quantum and cryptography", id: "cnsa-2", q: "Is VERNOT compliant with CNSA 2.0?",
    a: `<p>No. CNSA 2.0 calls for ML-DSA-87 and ML-KEM-1024; VERNOT uses the smaller ML-DSA-44 and ML-KEM-768 to keep agent messages small. Building for national security systems? <a href="mailto:sales@cipherandrow.com">Talk to us</a> first.</p>` },

  { group: "Pricing", id: "registry-content", pricing: true, q: "Does the hosted stamp store my message content?",
    a: `<p>By policy, no. The hosted engine reads the text to run the checks, then keeps only the SHA-256 fingerprint, key id, results and time. A short, guessable message can be confirmed from its hash, so add a random id or nonce if that matters.</p>` },
  { group: "How it works", id: "verify-years-later", q: "Can a VERNOT message be verified years later?",
    a: `<p>Yes, while ML-DSA-44 holds. For a key that was later retired or revoked, you also need a trusted receipt time from before the cutoff: your own record, or an attestation in a receipt log, which verifies offline.</p>` },
  { group: "How it works", id: "mcp-a2a", q: "Does VERNOT replace TLS, OAuth, MCP or A2A?",
    a: `<p>No. It rides inside them and adds a post-quantum signature to the message itself: in MCP <code>_meta</code>, or A2A 1.0 message metadata.</p>` },
  { group: "How it works", id: "open source", q: "Is VERNOT open source?",
    a: SITE.launch
      ? `<p>Yes. The SDK and test vectors are open source under Apache-2.0, and the spec is free to implement. Only the optional hosted services are paid.</p>`
      : `<p>Not yet. The spec, SDK and test vectors publish at launch under Apache-2.0, free to use and implement. Only the optional hosted services are paid.</p>` },
  { group: "How it works", id: "find-keys", q: "How does a receiver find another organization's public key?",
    a: `<p>It looks the key up in a source it already trusts: a list of pinned keys, the sender's domain file at <code>/.well-known/vernot-keys.json</code>, or a key registry. A key that arrives with the message is never trusted on its own. See <a href="/keys.html">how keys are found</a>.</p><p>Pinned keys and the domain file work today. The hosted registry opens with VERNOT Cloud in ${SITE.cloudOpens}, and automatic discovery by DNS is planned, not built.</p>` },
  { group: "How it works", id: "audited", q: "Has VERNOT been audited?",
    a: `<p>Not yet by an outside firm. Internal blind reviews have run, one is in progress, and the fixes are in version 0.1; an outside audit is planned and its report will be published here. See <a href="/security.html#testing">how we test it</a>.</p>` },
  { group: "How it works", id: "patent", q: "Do implementers owe any patent royalties?",
    a: `<p>No. Any Cipher &amp; Row patent rights that cover the spec are royalty free for implementers; the pledge ends only for a party that sues claiming that Cipher &amp; Row, by implementing the spec, or any implementation infringes a patent (a counterclaim does not count). The pledge is irrevocable.${SITE.patentPending ? " VERNOT is patent pending; the pledge covers that application too, so a pending patent does not stop you building on it." : ""} <a href="/spec.html#ipr">Terms</a>.</p>` },
  { group: "How it works", id: "large-messages", q: "Is ML-DSA slow for large messages?",
    a: `<p>Somewhat, so VERNOT has an optional pre-hash mode: SHA-256 first, then HashML-DSA-44, which signed and verified 20 to 35% faster at 60 KB and up in our benchmark. Each key must opt in.</p>` },

  { group: "Pricing", id: "cost", home: true, pricing: true, q: "How much does VERNOT cost?",
    a: `<p>The protocol is free, and so are signing and verifying. The optional hosted stamp (with registry and receipt log) is free up to 2,500 a month, then $1 per 1,000, $0.50 per 1,000 above 1 million, and $0.20 per 1,000 above 10 million.</p>` },
  { group: "Pricing", id: "message-scoring", pricing: true, q: "What is message scoring?",
    a: `<p>A 0 to 100 risk score per message, with reasons, instead of a plain pass or fail. It is heuristic, and costs $0.50 per 1,000, billed only after your free 2,500 stamps.</p>` },
];
