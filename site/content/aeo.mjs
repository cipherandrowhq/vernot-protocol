// Short question-and-answer blocks for pages that had none, for answer engines and AI assistants.
// Each answer's first sentence stands alone so it can be quoted. Rendered as a "Questions" section
// at the end of the page and emitted as FAQPage JSON-LD. Claims mirror the page they sit on.
import { PRICE, SITE } from "./site.mjs";

const n = x => x.toLocaleString("en-US");

export const PAGE_QA = {
  "gateway.html": [
    ["What is the VERNOT gateway?", "A free, open source server you run in your own network that signs and checks plain JSON, MCP and A2A traffic with ML-DSA-44, so tools you cannot change get VERNOT signatures without code changes."],
    ["Can the gateway stop an AI agent from taking an action?", "Yes, with the paid agent controls, for calls that go through your gateway: guardrails, a kill switch on your own key and an intent firewall refuse a call before it is signed or sent. They do not detect prompt injection, and a call that bypasses the gateway is not covered."],
    ["Can the gateway undo what an agent did?", "Partly. Soft undo holds chosen calls for 10 to 60 seconds so an operator can cancel them, and rewinds a short list of supported writes. It cannot recall a sent email, a payment or anything a third party already acted on."],
  ],
  "bring-your-own-stack.html": [
    ["Do I need A2A or MCP to use VERNOT?", "No. VERNOT signs and checks messages in your own code, and the signed envelope is plain JSON you can send over any HTTP call, queue or webhook. A2A and MCP bindings are optional."],
    ["Can I use VERNOT from Java, Go or .NET?", "Yes, through the self-hosted gateway. It runs beside your service, holds the agent's key, and signs, checks and stamps for you over local HTTP. The TypeScript and Python SDKs run in process."],
    ["Is the sandbox needed to test VERNOT?", (SITE.cloudOpen ? `No. Signing and checking need no account. A Cloud key is only for VERNOT Cloud stamps: sign up and the free plan gives ${n(PRICE.free)} a month.` : `No. Signing and checking need no account. A sandbox key is only for VERNOT Cloud stamps: 1,000 a month for 60 days, free while VERNOT Cloud is on a waitlist. It is separate from the free plan, ${n(PRICE.free)} stamps a month, which starts when VERNOT Cloud opens.`)],
  ],
  "help.html": [
    ["Where do I start with VERNOT?", "With the Quickstart, which signs and checks a first message in a few minutes. For a custom system with no A2A or MCP, follow Bring your own stack."],
    ["How do I get help with VERNOT?", "Search this page first, then write to support@vernot.dev with what you ran and the error code. Never send a private key or an API key."],
  ],
  "how-vernot-compares.html": [
    ["Is VERNOT the only quantum safe receipt system for AI agents?", "No. asqav also signs agent receipts with ML-DSA, on its own service. VERNOT signs locally with ML-DSA-44, offers an optional hybrid with Ed25519, and keeps receipts in a public log with inclusion proofs."],
    ["How is VERNOT different from Web Bot Auth?", "Web Bot Auth signs each HTTP request from an agent with Ed25519 so a site can recognise it; Visa and Mastercard agent payments build on it. VERNOT signs the agent's messages and tool calls with ML-DSA-44 for one recipient and keeps a verifiable record of them. The two can be used together."],
    ["Does VERNOT replace an identity provider like Okta?", "No. An identity provider controls which agents may reach which systems. VERNOT proves what an agent sent and did, in a record a third party can check later without your systems."],
  ],
  "quickstart.html": [
    ["How do I sign an AI agent message with VERNOT?", "Give the agent an ML-DSA-44 key pair, then sign the message with the recipient's key id inside the signature. The result is a small JSON envelope you send over MCP, A2A or HTTP; the receiver verifies it against your public key, looked up by key id."],
    ["Can I use VERNOT today?", SITE.launch ? "Yes. Install the TypeScript SDK with npm install @vernotprotocol/sdk or the Python SDK with pip install vernot. You can also sign and verify with ML-DSA directly, using our tutorial and the open source @noble/post-quantum library." : "Not as a package yet: the SDK opens at launch. You can sign and verify with ML-DSA today using our tutorial and the open source @noble/post-quantum library."],
    ["Does signing need a network call?", "No. Signing and verifying run locally and offline. Only the optional hosted stamp and key registry are network services."],
  ],
  "how-to-use.html": [
    ["Should I use VERNOT-J or VERNOT-N?", "Both: they are two views of one message. Use J for models, logs and people, N for the wire and storage, and sign anything that goes to another party. The library converts between them with nothing lost."],
    ["What does the model see in a VERNOT setup?", "Only the verified message, as VERNOT-J. Verify the signed envelope first, then give the model the message fields; never put the signature or envelope in the prompt."],
  ],
  "how-it-works.html": [
    ["How does VERNOT make agent messages quantum safe?", "Each agent signs every message with ML-DSA-44 (NIST FIPS 204), and private messages are encrypted with X-Wing, a hybrid of X25519 and ML-KEM-768. Neither can be broken by a known quantum attack."],
    ["How does a receiver know which key to trust?", "It looks the key up by key id in a source it already trusts, such as a registry or a pinned list. A key that arrives with the message, or from an Agent Card or MCP resource, is only a hint."],
    ["How long is a VERNOT message accepted?", "By default, five minutes, with 30 seconds of clock skew allowed. Older messages, and any message id already seen, are refused."],
  ],
  "spec.html": [
    ["Is VERNOT an IETF standard?", "No. The spec (version 0.1) is published as an individual IETF Internet-Draft (draft-cipherandrow-vernot), which keeps change control with Cipher & Row; it was published as an Internet-Draft on 10 December 2026 (" + SITE.ietf + ") and is not adopted or endorsed by the IETF. An Internet-Draft is not a standard or an RFC."],
    ["Do I need a patent licence to implement VERNOT?", "No. Implementers get a royalty free pledge from Cipher & Row, with defensive termination."],
    ["What formats does the spec define?", "VERNOT-J (JSON), VERNOT-N (compact binary), VERNOT-NQ (signed with ML-DSA-44) and VERNOT-BQE (signed and encrypted with X-Wing, HKDF-SHA256 and AES-256-GCM)."],
  ],
  "test-vectors.html": [
    ["How do I check my VERNOT implementation is correct?", "Run the open conformance suite (npm run conformance, or node conformance/run.mjs with an adapter for your language) and the test vectors: reproduce every J checksum and N byte string, accept every valid NQ and BQE vector, return the listed error code for every must reject vector, and pass the X-Wing vectors."],
    ["Why can't I match ML-DSA signature bytes exactly?", "Signing is hedged (randomised), so the same message signs to different bytes each time. Vectors check signatures by verifying them, not by comparing bytes."],
  ],
  "format-comparison.html": [
    ["Does VERNOT save LLM tokens?", "No. In our test of 1,000 mixed MCP and A2A messages, VERNOT-J used 34% to 37% more tokens than plain JSON-RPC. VERNOT-N saves bytes on the wire and on disk, not tokens."],
    ["Is VERNOT-N smaller than Protobuf?", "Not always. Unsigned, Protobuf was smaller on 3 of 5 agent messages we measured, because plain VERNOT-N carries a 32 byte checksum. Signed with ML-DSA-44, VERNOT-N was smallest on 4 of 5, and all lossless formats were within 6% of each other."],
    ["How much does a quantum safe signature add to an agent message?", "2,484 bytes in VERNOT: a 2,420 byte ML-DSA-44 signature plus a 32 byte recipient and a 32 byte key id. That was 23% to 97% of each signed message in our test."],
  ],
  "high-volume.html": [
    ["Does VERNOT stamping add a network call to every agent step?", "No. Signing and verifying are local, and a stamp is optional. In background mode stamp() only queues the stamp and returns, and a worker sends it beside the agent loop, with retries when the service is slow or down."],
    ["Can one stamp cover a whole agent session?", "Two stamps can: a session stamper stamps the session's start and its signed end, which names the message count and a hash chain over every message in between, so a changed, missing, added or reordered message fails the check."],
    ["How long does signing a VERNOT message take?", "About 3 ms to sign and 1 ms to verify with ML-DSA-44 in the TypeScript SDK, and about 0.5 ms and 0.13 ms in Python, measured on a cloud VM."],
  ],
  "sdks.html": [
    ["Which languages can use VERNOT?", (SITE.launch ? "TypeScript and Python SDKs," : "TypeScript and Python SDKs open at launch,") + " with the same features and the same wire, so the two verify each other. Any other language with a FIPS 204 (ML-DSA) library can verify signed messages by following the spec."],
    ["Is there a VERNOT MCP server?", (SITE.launch ? "Yes: " : "Yes, at launch: ") + "claude mcp add vernot -- npx -y @vernotprotocol/mcp. It offers four tools, vernot_sign, vernot_verify, vernot_encrypt and vernot_check. Keys stay on your machine and no tool makes a network call."],
  ],
  "security.html": [
    ["Has VERNOT been audited?", "Not by an outside firm yet. It has had internal blind reviews, known answer and Wycheproof vector tests, Tamarin models and fuzzing; an outside audit is planned and its report will be published."],
    ["Is VERNOT CNSA 2.0 compliant?", "No. VERNOT uses ML-DSA-44 and ML-KEM-768 to keep messages small, and CNSA 2.0 requires ML-DSA-87 and ML-KEM-1024."],
    ["Is VERNOT FIPS validated?", "No. The reference code uses @noble/post-quantum, which is not a FIPS 140-3 validated module and has not had an independent audit."],
  ],
  "cipher-and-row.html": [
    ["Who makes VERNOT?", "Cipher & Row, a US software company that builds trust infrastructure, wrote VERNOT and runs its optional hosted service."],
    ["Is VERNOT free?", `Yes: the spec, SDK, test kit, signing and verifying are free. Cipher & Row charges only for the hosted stamps, key registry and receipt log above ${n(PRICE.free)} stamps a month, the integration review and the registry badge.`],
  ],
  "integration-review.html": [
    ["What is a VERNOT integration review?", `A $${n(PRICE.review)} check by Cipher & Row that your agents use VERNOT correctly: keys, replay protection, reply binding, revocation, the published test vectors and the checker. You get a written report, a fix list and one retest. The first ${PRICE.pilots} reviews are free pilots.`],
    ["Is the integration review a security audit?", "No. It covers how you use VERNOT only. It is not a security audit of your systems, a penetration test, a certification or a VERNOT mark. The badge means you are listed with Cipher & Row and pass our weekly check."],
  ],
  "early-access.html": [
    ["When does VERNOT launch?", SITE.cloudOpen ? `The open protocol and SDKs are out now, and VERNOT Cloud, the hosted service, is open: sign up at ${SITE.cloud}/ and get API keys at once.` : SITE.launch ? `The open protocol and SDKs are out now. VERNOT Cloud, the hosted service, opens in ${SITE.cloudOpens}. Join the early access list for a free sandbox key.` : `No date is set yet for the SDK. VERNOT Cloud, the hosted service, opens in ${SITE.cloudOpens}. Join the early access list and we will write when they open.`],
    ["Is there a discount for early customers?", `Yes. The first ${PRICE.founding} paying customers get ${PRICE.foundingPct}% off for 12 months, in return for a logo or a short quote. Then list price, with ${PRICE.noticeDays} days' notice.`],
  ],
};

// More specific schema.org types than WebPage, by path.
export const PAGE_TYPE = {
  "cipher-and-row.html": "AboutPage",
  "early-access.html": "ContactPage",
  "press.html": "AboutPage",
  "sdks.html": "CollectionPage",
  "help.html": "CollectionPage",
};
