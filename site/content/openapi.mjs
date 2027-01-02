// OpenAPI 3.1 description of the open, no-key VERNOT endpoints, served at /openapi.json and listed in
// /.well-known/api-catalog (RFC 9727) and llms.txt, so agents can find and call them. Keep in step with
// src/index.ts (IP_LIMITED_PUBLIC_PATHS); test/agent-access.nodetest.mjs checks the paths.
const HEX64 = { type: "string", pattern: "^[0-9a-f]{64}$" };
const LIMIT = "Open, no API key. Limited to 60 requests a minute per IP; over that the answer is 429.";
// Hourly public anchoring is live on the production worker; ANCHORING=0 hides the claim (same flag as cipherandrow.com).
const ANCHORING = process.env.ANCHORING !== "0";
const ERR = { description: "Error", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } };

// live = false (VERNOT Cloud on a waitlist): same routes, labelled as not live yet, so agents don't call them.
const NOT_LIVE = () => `Not live yet: this is the VERNOT Cloud API, available when VERNOT Cloud opens. Do not call these endpoints until then. `;
// signup: VERNOT Cloud is open for self sign up (CLOUD_OPEN); stage: how open, e.g. "early beta" (cloud-terms.json).
export const openapi = ({ api, site, cloud, live = true, opens = "", signup = false, stage = "" }) => ({
  openapi: "3.1.0",
  ...(live ? {} : { "x-status": "not-live" }),
  info: {
    title: live ? "VERNOT open API" : "VERNOT Cloud API (available when VERNOT Cloud opens)",
    version: "0.1.0",
    summary: "Look up registered agent keys, check a signed VERNOT message as a third party, and read the receipt log.",
    description: `${live ? "" : NOT_LIVE()}${live && signup ? `VERNOT Cloud is open${stage ? ` in ${stage}` : ""}: call these endpoints. A person signs up with an email link (agents can ask for the link with requestSandbox) and gets the free plan at once; stamping needs their API key (X-API-Key). Steps for agents: ${site}/llms-cloud.txt. ` : ""}Verifying a VERNOT message needs no service: any FIPS 204 (ML-DSA-44) library can do it with the signer's public key. These endpoints help agents that do not hold the key yet. ${LIMIT} Full docs: ${site}/spec.html.`,
    contact: { email: "security@cipherandrow.com" },
    license: { name: "Spec terms", url: `${site}/spec.html#ipr` },
  },
  servers: [{ url: api, description: live ? "VERNOT engine" : "VERNOT Cloud API, available when VERNOT Cloud opens" }],
  externalDocs: { url: `${site}/llms.txt`, description: "Summary for language models" },
  paths: {
    "/api/vernot/public-keys/{key_id}": {
      get: {
        operationId: "getPublicKey",
        summary: "Look up an agent's public key by key id",
        description: `Returns public fields only. With signed=1 the record is signed by the registry key, so a checker can trust it without trusting the connection; signed records expire after 5 minutes. ${LIMIT}`,
        parameters: [
          { name: "key_id", in: "path", required: true, description: "SHA-256 of the public key, 64 lowercase hex", schema: HEX64 },
          { name: "signed", in: "query", required: false, schema: { type: "string", enum: ["1"] } },
        ],
        responses: {
          200: { description: "The key record", content: { "application/json": { schema: { type: "object", properties: {
            key_id: HEX64, public_key_b64: { type: "string" }, algorithm: { type: "string", enum: ["ML-DSA-44", "MLDSA44-Ed25519", "X-Wing"] },
            agent_id: { type: "string" }, registered_at: { type: "string", format: "date-time" }, expires_at: { type: ["string", "null"] },
            revoked_at: { type: ["string", "null"] }, formats: { type: "array", items: { type: "string" } },
            status: { type: "string", enum: ["active", "revoked", "expired"] } } } } } },
          400: ERR, 404: ERR, 429: ERR, 503: ERR,
        },
      },
    },
    "/api/vernot/verify": {
      post: {
        operationId: "verifyMessage",
        summary: "Check a signed VERNOT message as a third party",
        description: `Says whether the signature matches a registered, active key. It does not check freshness or replay, so a "verified": true answer never authorizes an action: the receiving agent verifies locally with its own replay store (spec section 11). Formats NQ, NQ2, NQ3 and BQE suites 3 and 4. Up to 256 KB. ${LIMIT}`,
        requestBody: { required: true, content: {
          "application/json": { schema: { oneOf: [
            { type: "object", required: ["wire"], properties: { wire: { type: "string", description: "The signed wire, base64url or base64" } } },
            { type: "object", required: ["envelope"], properties: { envelope: { type: "object", required: ["wire"], properties: { wire: { type: "string" } } } } },
          ] } },
          "application/octet-stream": { schema: { type: "string", contentMediaType: "application/octet-stream" } },
        } },
        responses: {
          200: { description: "The check result. verified is false with a reason when the message does not check out.", content: { "application/json": { schema: { type: "object", required: ["verified"], properties: {
            verified: { type: "boolean" },
            reason: { type: "string", description: "Why it failed, for example unreadable, key_unknown, format_not_allowed, bad_signature, truncated, invalid_message, key_revoked or key_expired" },
            signature_valid: { type: "boolean" },
            signer: { type: "object", properties: { key_id: HEX64, agent_id: { type: "string" }, status: { type: "string" } } },
            format: { type: "string" }, sha256: HEX64, signer_key_id: HEX64, recipient_key_id: { type: ["string", "null"] },
            freshness_checked: { const: false }, replay_checked: { const: false }, note: { type: "string" } } } } } },
          400: ERR, 405: ERR, 413: ERR, 429: ERR, 503: ERR,
        },
      },
    },
    "/api/vernot/anchors": {
      get: {
        operationId: "listAnchors",
        summary: ANCHORING ? "Hourly public timestamp anchors of the receipt log" : "Public timestamp anchors of the receipt log (planned, not live yet)",
        description: `${ANCHORING ? "Each anchor ties log checkpoints to outside timestamp authorities." : "Planned: each anchor will tie log checkpoints to outside timestamp authorities. Anchoring is not live yet."} ${LIMIT}`,
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 48, default: 24 } },
          { name: "before", in: "query", schema: { type: "integer" } },
          { name: "shard", in: "query", description: "Only anchors that hold this receipt log shard's checkpoint.", schema: { type: "integer", minimum: 0, maximum: 31 } },
        ],
        responses: { 200: { description: "Newest first", content: { "application/json": { schema: { type: "object", properties: { anchors: { type: "array", items: { type: "object" } }, next_before: { type: ["integer", "null"], description: "With shard: the id to pass as before for older records, or null at the end." } } } } } }, 400: ERR, 429: ERR, 503: ERR },
      },
    },
    "/api/vernot/revocations/consistency": {
      get: {
        operationId: "revocationConsistency",
        summary: "Consistency proof between two sizes of the revocation log",
        description: `RFC 9162 consistency proof, for example from an anchored size to now. ${LIMIT}`,
        parameters: [
          { name: "from", in: "query", required: true, schema: { type: "integer", minimum: 0 } },
          { name: "to", in: "query", schema: { type: "integer" } },
        ],
        responses: { 200: { description: "Proof hashes", content: { "application/json": { schema: { type: "object", properties: { from: { type: "integer" }, to: { type: "integer" }, hashes: { type: "array", items: { type: "string" } } } } } } }, 400: ERR, 429: ERR, 503: ERR },
      },
    },
    "/api/vernot/trust-keys": {
      get: {
        operationId: "getTrustKeys",
        summary: "The public keys to check a receipt against, in one file",
        description: `The attester, receipt log, registry, witness and revocation log public keys, and monitor_url (null when no monitor runs). Save it with your receipts: it is the trust file the offline vernot verify command reads. ${LIMIT}`,
        responses: { 200: { description: "The trust keys", content: { "application/json": { schema: { type: "object", properties: { attester: { type: "object" }, receipt_log: { type: "object" }, witnesses: { type: "object" }, monitor_url: { type: ["string", "null"] }, registry: { type: "object" }, revocation_log: { type: "object" } } } } } }, 405: ERR, 429: ERR },
      },
    },
    "/api/vernot/grant-revocations": {
      post: {
        operationId: "revokeGrant",
        summary: "Record the revocation of one delegation grant (spec 12.8.1)",
        description: `Body: a revocation signed by the grant's issuer key, or by another registered key of the same owner (SDK revokeGrant). The issuer key must be registered. The first accepted revocation of a grant is final; sending it again answers 200 with already: true. Never charged. At most 1,000 new revocations per issuer key in 24 hours, then 429 revocation_limit; to end every grant a key issued, revoke the key. ${LIMIT}`,
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["vernot_grant_revocation", "issuer", "grant_id", "signed_at", "sig"], properties: { vernot_grant_revocation: { const: 1 }, issuer: HEX64, grant_id: { type: "string" }, revoked_by: HEX64, signed_at: { type: "string", format: "date-time" }, reason_sha256: HEX64, sig: { type: "string" } } } } } },
        responses: {
          201: { description: "Revoked now", content: { "application/json": { schema: { type: "object", properties: { revoked: { const: true }, issuer: HEX64, grant_id: { type: "string" }, revoked_at: { type: "string", format: "date-time" }, already: { const: false } } } } } },
          200: { description: "Already revoked; the original time is returned" },
          400: ERR, 403: ERR, 413: ERR, 429: ERR, 503: ERR,
        },
      },
    },
    "/api/vernot/grant-revocations/{issuer}/{grant_id}": {
      get: {
        operationId: "getGrantStatus",
        summary: "Is a delegation grant active or revoked? Signed by the registry",
        description: `Answers { status: { issuer, grant_id, revoked, revoked_at? }, issued_at, signature } signed with the registry key (ML-DSA-44, context vernot-grant-status-v1). Never cached. Pin the registry key and check that the status names the pair you asked about. An active answer older than 5 minutes must not be used. ${LIMIT}`,
        parameters: [
          { name: "issuer", in: "path", required: true, schema: HEX64 },
          { name: "grant_id", in: "path", required: true, schema: { type: "string", minLength: 1, maxLength: 128 } },
        ],
        responses: { 200: { description: "The signed status", content: { "application/json": { schema: { type: "object", properties: { status: { type: "object" }, issued_at: { type: "string" }, signature: { type: "string" } } } } } }, 400: ERR, 429: ERR, 503: ERR },
      },
    },
    "/api/vernot/health": {
      get: {
        operationId: "getHealth",
        summary: "Is each part of VERNOT Cloud working? No key needed",
        description: `Answers ok or degraded, the worker version, and ok, degraded or off for agent_controls, witness, monitor, receipt_log, revocation_log and registry. off means the part is not switched on. It never returns keys, settings or account data. ${LIMIT}`,
        responses: { 200: { description: "Component health", content: { "application/json": { schema: { type: "object", properties: { status: { type: "string", enum: ["ok", "degraded"] }, version: { type: ["string", "null"] }, timestamp: { type: "string" }, components: { type: "object" } } } } } }, 405: ERR, 429: ERR },
      },
    },
    "/api/vernot/monitor/checkpoint": {
      post: {
        operationId: "reportCheckpoint",
        summary: "Hand the public checkpoint monitor a signed receipt log checkpoint you were shown",
        description: `Body: one signed checkpoint note, text/plain, at most 64 KiB. Only notes signed by the log are stored. Answers new or known, or equivocation when two views of one log size disagree (both notes are kept as evidence). It does not see messages. ${LIMIT}`,
        requestBody: { required: true, content: { "text/plain": { schema: { type: "string" } } } },
        responses: { 200: { description: "{ status: new | known | equivocation }", content: { "application/json": { schema: { type: "object", properties: { status: { type: "string" } } } } } }, 400: ERR, 405: ERR, 413: ERR, 429: ERR, 503: ERR },
      },
    },
    "/api/vernot/monitor/evidence": {
      get: {
        operationId: "listMonitorEvidence",
        summary: "Pairs of checkpoints that disagree, held by the public monitor",
        description: `An empty list means no two checkpoints it was given disagree. It does not prove the log is honest: a view never handed to the monitor stays invisible. ${LIMIT}`,
        responses: { 200: { description: "{ evidence: [...] }", content: { "application/json": { schema: { type: "object", properties: { evidence: { type: "array", items: { type: "object" } } } } } } }, 405: ERR, 429: ERR, 503: ERR },
      },
    },
    ...agentSignup(signup),
    ...stamping(site, cloud),
  },
  components: { securitySchemes: { apiKey: { type: "apiKey", in: "header", name: "X-API-Key", description: "A VERNOT Cloud API key of the account the plan is for." } } },
  ...(signup ? {} : { "x-vernot-waitlist": `${cloud}/openapi.json` }),
});

// RFC 9727 api-catalog: a linkset pointing at the description and the docs.
export const apiCatalog = ({ api, site }) => ({
  linkset: [{
    anchor: api,
    "service-desc": [{ href: `${site}/openapi.json`, type: "application/openapi+json" }],
    "service-doc": [{ href: `${site}/spec.html`, type: "text/html" }],
    "service-meta": [{ href: `${site}/llms.txt`, type: "text/plain" }],
  }],
});

// VERNOT Cloud sign-up for agents (src/vernot/portal/agentDrafts.ts). Agents prepare, people confirm:
// an agent never accepts terms or pays.
export const AGENT_RULE = "Agents prepare, people confirm: an agent never accepts terms or pays. A person confirms in the dashboard.";
export const AGENT_KEY_PATHS = ["/api/vernot/drafts", "/api/vernot/drafts/current"];
const OBJ = { type: "object" };
const JSON_OBJ = d => ({ description: d, content: { "application/json": { schema: OBJ } } });
const agentSignup = (signup = false) => ({
  "/api/vernot/enterprise/prices": {
    get: {
      operationId: "enterprisePrices", tags: ["agent sign-up"],
      summary: "Plans, Enterprise prices and add-ons, and how agents use this API",
      description: `${LIMIT} ${AGENT_RULE}`,
      responses: { 200: JSON_OBJ("Plans and prices"), 429: ERR },
    },
  },
  "/api/vernot/enterprise/quote": {
    post: {
      operationId: "enterpriseQuote", tags: ["agent sign-up"],
      summary: "The exact Enterprise quote the dashboard shows for these inputs",
      description: `${LIMIT} A quote is not an order. ${AGENT_RULE}`,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["input"], properties: {
        input: { type: "object", description: "For example support, expected_stamps, protected_agents" },
        billing: { type: "string", enum: ["card", "invoice"], default: "card" },
      } } } } },
      responses: { 200: JSON_OBJ("Quote, with review_reasons when staff must review it"), 400: ERR, 429: ERR },
    },
  },
  "/api/vernot/sandbox/request": {
    post: {
      operationId: "requestSandbox", tags: ["agent sign-up"],
      summary: signup ? "Email a person a link to open their free VERNOT Cloud account" : "Ask for a free sandbox for a person",
      description: signup
        ? "Self sign up is open: the person gets an email with a sign up (or sign in) link at once, no staff step. One click opens their account on the free plan, no card. Then they make an API key in the dashboard, or approve the browser sign in that npx create-vernot-app --login starts, which saves the key for the agent. Agents cannot click the link for them. 10 requests an hour per IP and 2 a day per email."
        : "The person gets an email with a link to confirm. The request counts only after they confirm it; then our team reviews it. Agents cannot confirm for them. 10 requests an hour per IP and 2 a day per email.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"], properties: {
        email: { type: "string", format: "email" }, name: { type: "string", maxLength: 80 }, company: { type: "string", maxLength: 120 },
        building: { type: "string", maxLength: 300 }, agent_name: { type: "string", maxLength: 80 },
      } } } } },
      responses: { 202: JSON_OBJ(signup ? "Sign up link sent to the person: { requested: true, signup: \"open\", message }" : "Confirmation email sent to the person"), 400: ERR, 429: ERR, 502: ERR },
    },
  },
  "/api/vernot/drafts": {
    post: {
      operationId: "prepareDraft", tags: ["agent sign-up"], security: [{ apiKey: [] }],
      summary: "Prepare a plan change for a person to confirm",
      description: `${AGENT_RULE} The account's owners get an email and see the draft in the dashboard. One draft per account; a new one replaces it; drafts expire after 7 days. At most 10 a day per account. Paid plans open when VERNOT Cloud launches; until then the answer is 403 not_open. Send {"signed_b64": "<wire>"} instead to sign the draft with an agent key registered to the account (optionally with a delegation chain).`,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: {
        product: { type: "string", enum: ["enterprise", "payg", "review"] },
        input: { type: "object", description: "Enterprise inputs, as for the quote" },
        billing: { type: "string", enum: ["card", "invoice"] },
        monthly_cap: { type: "number", description: "Pay as you go only" },
        note: { type: "string" }, agent_name: { type: "string" },
        signed_b64: { type: "string", description: "A signed VERNOT task_request carrying the draft as content" },
      } } } } },
      responses: { 202: JSON_OBJ("Draft prepared; a person confirms it"), 400: ERR, 401: ERR, 403: ERR, 409: ERR, 429: ERR },
    },
  },
  "/api/vernot/drafts/current": {
    get: {
      operationId: "getDraft", tags: ["agent sign-up"], security: [{ apiKey: [] }],
      summary: "The draft and how it ended: awaiting, confirmed, discarded or expired",
      responses: { 200: JSON_OBJ("Draft, plan and any Enterprise order"), 401: ERR, 404: ERR },
    },
    delete: {
      operationId: "withdrawDraft", tags: ["agent sign-up"], security: [{ apiKey: [] }],
      summary: "Withdraw the draft",
      responses: { 200: JSON_OBJ("Withdrawn"), 401: ERR, 409: ERR },
    },
  },
});

// Stamping with a VERNOT Cloud API key: read the account id, register agent keys, stamp.
// Guide: cipherandrow.com/stamping.html. Keep in step with src/index.ts and src/auth/vernotKeys.ts (scopes).
export const STAMP_PATHS = ["/v1/account/usage", "/v1/keys", "/v1/stamp"];
// Not under /v1 yet: served only at /api/vernot/stamp-many.
export const STAMP_MANY_PATH = "/api/vernot/stamp-many";
// SDK 0.7.0: shown only with VERNOT_V070=1. Keep in step with src/vernot/custodyRequest.ts and src/vernot/portal/proofInputs.ts.
const V070 = process.env.VERNOT_V070 !== "0";
export const PROOF_INPUTS_PATH = "/api/vernot/account/proof-inputs";
export const CUSTODY_EVIDENCE_PATH = "/api/vernot/keys/{key_id}/custody-evidence";
export const EXPORTS_PATH = "/api/vernot/account/exports";
// See and stop agents (0.7.6). Keep in step with src/index.ts and src/vernot/portal/manageAgents.ts.
const ACCOUNT = "/api/vernot/account";
export const MANAGE_PATHS = ["agents", "held-calls", "stopped-calls", "limits", "agents/stop", "limits/lower"].map(p => `${ACCOUNT}/${p}`);
export const CUSTODY_LOG_PATH = "/api/vernot/public-keys/{key_id}/custody-log";
export const PATHS_070 = [CUSTODY_LOG_PATH, PROOF_INPUTS_PATH, EXPORTS_PATH, `${EXPORTS_PATH}/run`, CUSTODY_EVIDENCE_PATH, ...MANAGE_PATHS];
const B64 = { type: "string", description: "Standard base64" };
const X5C = { type: "array", maxItems: 8, items: B64 };
const proof = (format, members) => ({ type: "object", additionalProperties: false, required: ["format", ...Object.keys(members)], properties: { format: { const: format }, ...members } });
const CUSTODY = {
  type: "object", additionalProperties: false, required: ["class"],
  description: "Optional: where the key is held. Without evidence it is recorded as your own statement (verified: false). With evidence, the hardware maker's proof is checked, and a proof that fails refuses the registration. It covers where the key is kept, not what the agent does with it.",
  properties: {
    class: { type: "string", enum: ["resident", "bound", "software"], description: "resident: the key was made in the hardware and signs there. bound: the hardware holds another key, made for this key ID. software: no hardware claim." },
    kind: { type: "string", enum: ["kms", "hsm", "secure_enclave", "strongbox", "tpm2"], description: "Left out for software" },
    hide_in_receipts: { type: "boolean", description: "true keeps custody out of your receipts" },
    evidence: { oneOf: [proof("android-key", { x5c: X5C }), proof("apple", { attestation_object: B64 }), proof("tpm2-certify", { x5c: X5C, cert_info: B64, pub_area: B64, signature: B64 })], description: "android-key goes with strongbox, apple with secure_enclave, tpm2-certify with tpm2" },
  },
};
const paths070 = site => ({
  [CUSTODY_LOG_PATH]: {
    get: {
      operationId: "keyCustodyLog", security: [],
      summary: "Where the public log holds a key's checked custody proof",
      description: `Open, no API key. Check it against the signed key record with checkCustodyLog, or use lookupCustody, which does every step. The entry holds a hash and a time, never the key or device. Guide: ${site}/key-custody.html.`,
      parameters: [
        { name: "key_id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-f]{64}$" } },
        { name: "size", in: "query", schema: { type: "integer", minimum: 1 }, description: "Prove it at an older tree size, for a checkpoint you hold from an anchor or a witness" },
      ],
      responses: { 200: JSON_OBJ("{ index, entry, proof: [hex], checkpoint }"), 400: ERR, 404: JSON_OBJ("custody_log_missing: no proof was checked for this key") },
    },
  },
  [CUSTODY_EVIDENCE_PATH]: {
    get: {
      operationId: "keyCustodyEvidence", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "The hardware maker's proof stored with one of your keys, to check it again yourself",
      description: `Its SHA-256 is evidence_sha256 in the key record. Guide: ${site}/key-custody.html.`,
      parameters: [{ name: "key_id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-f]{64}$" } }],
      responses: { 200: JSON_OBJ("The evidence object sent at registration"), 401: ERR, 404: ERR },
    },
  },
  [EXPORTS_PATH]: {
    get: {
      operationId: "auditExports", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "How the account's scheduled audit exports are going (Enterprise)",
      description: `exports is null when none are set up. An owner or admin sets the schedule and the destination in the dashboard; an API key cannot change them, and the destination's secret is never returned. Guide: ${site}/audit-exports.html.`,
      responses: { 200: JSON_OBJ("{ exports: { every, destination, status: ok | sending | failing | paused, error, next, once, history } | null }"), 401: ERR },
    },
  },
  [`${EXPORTS_PATH}/run`]: {
    post: {
      operationId: "sendAuditExport", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "Send past days once, to the destination already set in the dashboard (Enterprise)",
      description: `At most 366 days, ending yesterday or earlier (UTC). One at a time; it leaves within the hour. The receiver checks the folder with vernot verify-pack. Guide: ${site}/audit-exports.html.`,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["from", "to"], properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } } },
      responses: { 202: JSON_OBJ("The same answer as GET /api/vernot/account/exports"), 400: JSON_OBJ("The dates are wrong, with why"), 401: ERR, 402: JSON_OBJ("enterprise_feature"), 409: JSON_OBJ("no_destination, or export_running") },
    },
  },
  [`${ACCOUNT}/agents`]: {
    get: {
      operationId: "listAgents", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "Your agents: active, stopped, expired or revoked, last receipt, and this month's checked, held and blocked calls",
      description: "Answers for the side (Test or Live) the API key belongs to. A long list comes in pages.",
      parameters: [
        { name: "find", in: "query", schema: { type: "string", maxLength: 128 }, description: "Part of a name, or a key id" },
        { name: "status", in: "query", schema: { type: "string", enum: ["active", "stopped", "expired", "revoked"] } },
        { name: "page", in: "query", schema: { type: "integer", minimum: 1 } },
      ],
      responses: { 200: JSON_OBJ("The agents, one row each"), 400: ERR, 401: ERR, 503: ERR },
    },
  },
  [`${ACCOUNT}/held-calls`]: {
    get: {
      operationId: "heldCalls", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "Calls your gateway held for a person in the last day, with no approval reported since",
      description: "Read only. An API key cannot approve or decline a call.",
      responses: { 200: JSON_OBJ("The held calls, why each was held and where a person decides"), 401: ERR },
    },
  },
  [`${ACCOUNT}/stopped-calls`]: {
    get: {
      operationId: "stoppedCalls", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "Why your gateway held or blocked the newest calls",
      parameters: [
        { name: "agent", in: "query", schema: { type: "string" }, description: "Only this agent, by exact name or key id" },
        { name: "at", in: "query", schema: { type: "string" }, description: "Only the call at this exact time" },
        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 20, default: 5 } },
      ],
      responses: { 200: JSON_OBJ("The calls, the reason for each and who can change the rule"), 400: ERR, 401: ERR },
    },
  },
  [`${ACCOUNT}/limits`]: {
    get: {
      operationId: "accountLimits", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "The limits in force and what is used this month",
      responses: { 200: JSON_OBJ("Receipts used and the monthly limit, the charge so far, protected agents, and each gateway's guard and firewall"), 401: ERR },
    },
  },
  [`${ACCOUNT}/agents/stop`]: {
    post: {
      operationId: "stopAgent", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "Stop an agent",
      description: "Needs an API key with the keys scope. No API key can start an agent again: a person does that in the dashboard.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["agent"], properties: { agent: { type: "string", maxLength: 128, description: "The exact name or key id from GET /api/vernot/account/agents" } } } } } },
      responses: { 200: JSON_OBJ("Stopped, what happens now, and where a person starts it again"), 400: ERR, 401: ERR, 403: ERR, 404: JSON_OBJ("agent_unknown. Nothing was stopped"), 409: ERR, 503: ERR },
    },
  },
  [`${ACCOUNT}/limits/lower`]: {
    post: {
      operationId: "lowerLimit", tags: ["agents"], security: [{ apiKey: [] }],
      summary: "Lower the monthly receipt limit (pay as you go and Enterprise)",
      description: "Needs an API key with the keys scope. It only lowers: a person raises it in the dashboard.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["monthly_receipts"], properties: { monthly_receipts: { type: "integer", description: "Below today's limit and above what is used this month. Never below the free receipts a month" } } } } } },
      responses: { 200: JSON_OBJ("The limit now"), 400: ERR, 401: ERR, 403: JSON_OBJ("needs_a_person: that would raise it, or the key lacks the scope"), 409: ERR, 503: ERR },
    },
  },
  [PROOF_INPUTS_PATH]: {
    post: {
      operationId: "proofInputs", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "What a proof package needs from VERNOT Cloud: your receipts, the keys to check them and their outside timestamps",
      description: `Send a list of receipts, or a date range. At most 500 receipts an answer; continue a range by sending next_before as before. Cloud never has your signed messages or files, so the package is built on your side: vernot pack, or the MCP tool vernot_proof_package_make. undated lists receipts with no checkpoint on file from within 24 hours of the stamp. Guide: ${site}/proof-package.html.`,
      requestBody: { required: true, content: { "application/json": { schema: { oneOf: [
        { type: "object", required: ["receipts"], properties: { receipts: { type: "array", minItems: 1, maxItems: 500, items: { type: "string" }, examples: [["17", "s2/8"]] } } },
        { type: "object", required: ["from", "to"], properties: { from: { type: "string" }, to: { type: "string" }, before: { type: "integer", minimum: 0, description: "next_before from the last answer" } } },
      ] } } } },
      responses: { 200: JSON_OBJ("{ receipts, trust, anchors, not_found, undated, next_before }"), 400: JSON_OBJ("bad_selection, with what to send instead"), 401: ERR, 503: ERR },
    },
  },
});
const stamping = (site, cloud) => ({
  "/v1/account/usage": {
    get: {
      operationId: "accountUsage", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "Your plan, receipts used this month, and company_id (the owner a key registration proof names)",
      description: "stamps counts billed stamps; duplicates counts repeats of a message already stamped this window, answered with the original receipt and never billed.",
      responses: { 200: JSON_OBJ("{ month, company_id, plan, stamps, duplicates, cap, remaining, ... }"), 401: ERR },
    },
  },
  "/v1/keys": {
    post: {
      operationId: "registerAgentKey", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "Register an agent's public key, so its messages can be stamped",
      description: `Needs an API key with the keys scope (dashboard: Connect an agent); without it the answer is 403 scope_required. pop.signature_b64 is the agent's signature, with context vernot-register-v1, over the JCS of {owner: company_id, agent_id, key_id: SHA-256 hex of the public key, algorithm, issued_at}. The SDKs do this: registerAgentKey (TypeScript), register_agent_key (Python). Guide: ${cloud}/stamping.html.`,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["public_key_b64", "algorithm", "agent_id", "pop"], properties: {
        public_key_b64: { type: "string", description: "Standard base64 of the public key" },
        algorithm: { type: "string", enum: ["ML-DSA-44", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87", "X-Wing"] },
        agent_id: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$" },
        pop: { type: "object", required: ["issued_at", "signature_b64"], properties: { issued_at: { type: "string", format: "date-time" }, signature_b64: { type: "string" } } },
        expires_at: { type: "string", format: "date-time" },
        ...(V070 ? { custody: CUSTODY } : {}),
        formats: { type: "array", minItems: 1, items: { type: "string" }, description: "Signing keys only: the message formats this key may sign, such as NQ2 and SJ1 (NQ4 and SJ1 for MLDSA44-Ed25519). Without a list the key accepts the default formats, which for ML-DSA-44 include the old NQ and BQE2. The record in the answer repeats the list." },
      } } } } },
      responses: { 201: JSON_OBJ("The registered key record"), 400: ERR, 401: ERR, 403: ERR, 409: JSON_OBJ("Already registered") },
    },
  },
  [STAMP_MANY_PATH]: {
    post: {
      operationId: "stampMany", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "Stamp up to 100 messages of a batch or stream, one receipt each",
      description: "Body: { wires: [base64, ...] }, at most 100: batch messages (NB) or stream stamp wires (0x15 0x04, spec 10.4.4). The whole request is checked first: one bad wire, or too little monthly cap left for all of them, refuses it and nothing is stamped. Each new message is one billed stamp; a repeat returns its original receipt, not billed. These wires hold the whole message, so an owner must first turn on full stamps on the Security page, and the signing key must be registered with NB or NS in its formats. SDK: stampMany / stamp_many. Guide: " + site + "/blog/stamp-one-message-of-a-batch-or-a-stream.html",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["wires"], properties: { wires: { type: "array", maxItems: 100, items: { type: "string", description: "Standard base64 of one wire" } }, references: { type: "array", maxItems: 100, items: { type: ["string", "null"] }, description: "Optional: your own reference for each wire, in the same order, null for none. Same rules as Vernot-Reference." } } } } } },
      responses: { 200: JSON_OBJ("{ stamped: true, receipts: [...], stamps_this_month }"), 400: ERR, 401: ERR, 402: JSON_OBJ("Monthly cap reached"), 403: JSON_OBJ("{ error }, nothing is stamped. blind_required: the account takes blind stamps only, the default"), 422: JSON_OBJ("{ stamped: false, reject_reason, nothing_stamped: true, failures: [{ index, code }] }. code format_not_allowed: the key is not registered for NB or NS"), 429: ERR, 503: ERR },
    },
  },
  "/v1/stamp": {
    post: {
      operationId: "stamp", tags: ["stamping"], security: [{ apiKey: [] }],
      summary: "Stamp a signed message: countersignature, time and a place in the receipt log",
      description: `Body: the blind stamp request (key_id, mu, signature; spec 10.4.1, what the SDK Stamper sends by default) or, if the account allows full stamps, the signed wire bytes. The signer's key must be registered (POST /v1/keys) or the answer is 422 key_unknown. Sending a message again gets the original receipt with duplicate: true and is not billed. Every answer carries X-Vernot-Duplicate (true or false) and X-Vernot-Billed (0 or 1). Guide: ${cloud}/stamping.html.`,
      parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", pattern: "^[\\x21-\\x7e]{1,255}$" },
        description: "Optional, 1 to 255 printable ASCII characters, scoped to your account. The same key with the same message returns the original receipt, not billed. The same key with another message is refused with 409 idempotency_key_reused. The SDK Stampers send one by default: the hex mu for blind stamps, the message id and signer key id for full stamps." },
      { name: "Vernot-Reference", in: "header", required: false, schema: { type: "string", maxLength: 64, pattern: "^[A-Za-z0-9#][A-Za-z0-9 ._:/#-]{0,63}$" },
        description: "Optional. Your own reference for this receipt, such as an order number, so your team can search for it in the dashboard. Kept beside the receipt, never in it. Do not send names or other personal data. SDK: reference." },
      { name: "Vernot-Late", in: "header", required: false, schema: { type: "string", pattern: "^[1-9][0-9]{0,6};(timeout|network|server|rate|queue|key)$" },
        description: "Optional. For a message that had to wait: the seconds since the first try, and why. Integration health in the dashboard counts these. The SDK Stampers send it on their own." },
      { name: "Vernot-Waiting", in: "header", required: false, schema: { type: "string", pattern: "^[0-9]{1,6};(disk|memory)$" },
        description: "Optional. How many more messages wait in the sender's queue behind this one, and whether the queue outlives the program. The dashboard says so when they stay unsent. The SDK Stampers send it on their own." }],
      requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
      responses: {
        200: JSON_OBJ("{ stamped: true, receipt: { attestation, signature }, stamps_this_month }"),
        400: JSON_OBJ("invalid_idempotency_key, invalid_reference, or a malformed body"),
        402: JSON_OBJ("Monthly cap reached"), 403: JSON_OBJ("blind_required: the account takes blind stamps only"),
        409: JSON_OBJ("idempotency_key_reused: this Idempotency-Key was already used for another message. Not billed, nothing logged."),
        422: JSON_OBJ("{ stamped: false, reject_reason, next }, e.g. key_unknown"), 429: ERR, 503: ERR,
      },
    },
  },
  ...(V070 ? paths070(site) : {}),
});
