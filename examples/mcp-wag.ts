// An MCP tool call that carries a WAG access token AND a VERNOT signature. WAG
// (draft-carleton-workload-authz-grant) says which agent was granted access; it leaves
// proof of possession and replay open, so a leaked bearer token works for anyone who holds it.
// VERNOT signs the call with the agent's own key, names the token inside the signature and
// refuses a replay. No network: the authorization server below is an in-memory ES256 key.
// Run from the repo root:
//   npm ci && npm run example:wag
import { createIdentity, publicRecord, vernot, freshId } from "../src/vernot/sdk";
import { toolCallMessage, attachToolCall, bindToolCall, MCP_META_KEY, type ToolCallParams } from "../src/vernot/mcpEnvelope";
import { checkWagCaller, wagTokenHash, WAG_ATH_KEY, type WagBindings, type WagClaims } from "../src/vernot/wag";

const ISS = "https://auth.acme.example";
const AUD = "https://tools.globex.example"; // this tool server
const enc = new TextEncoder();
const b64u = (b: Uint8Array | string) => Buffer.from(typeof b === "string" ? enc.encode(b) : b).toString("base64url");

// ── A stand-in authorization server: issues ES256 access tokens after a WAG exchange. ──
const asKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
async function issueToken(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64u(JSON.stringify({ alg: "ES256", typ: "at+jwt" }))}.${b64u(JSON.stringify({ iss: ISS, sub, aud: AUD, iat: now, exp: now + 300, jti: freshId("jti") }))}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, asKey.privateKey, enc.encode(input));
  return `${input}.${b64u(new Uint8Array(sig))}`;
}
// In production use your JOSE library with the issuer's JWKS. Check typ, aud and exp either way.
async function verifyToken(jwt: string): Promise<WagClaims | null> {
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) return null;
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, asKey.publicKey, Buffer.from(s, "base64url"), enc.encode(`${h}.${p}`));
  if (!ok) return null;
  const header = JSON.parse(Buffer.from(h, "base64url").toString());
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  if (header.alg !== "ES256" || header.typ !== "at+jwt" || claims.aud !== AUD) return null;
  return claims; // checkWagCaller checks iss, sub and exp
}

// ── Agents and the tool server's config. ──
const refunds = await createIdentity(); // the real agent, WAG sub "agt_7f3a"
const attacker = await createIdentity(); // holds a leaked copy of the refunds agent's token
const server = await createIdentity();
const peers = [publicRecord(refunds, "refunds", "acme"), publicRecord(attacker, "attacker", "evil"), publicRecord(server, "payments-tool", "globex")];
// Which keys each WAG agent signs with. Keep it next to the issuer's JWKS.
const bindings: WagBindings = { [ISS]: { agt_7f3a: [refunds.keyId] } };
const serverSide = vernot({ identity: server, peers }); // make it once: it remembers what it has seen

// Client: sign the call with the agent key, and put the token's hash inside the signature.
async function signedRequest(from: typeof refunds, token: string, args: Record<string, unknown>) {
  const msg = await toolCallMessage("issue_refund", args, freshId());
  msg.metadata = { [WAG_ATH_KEY]: wagTokenHash(token) };
  const env = await vernot({ identity: from, peers }).sign(msg, server.keyId);
  const wire = Buffer.from((env as { wire: string }).wire, "base64url");
  const params = attachToolCall({ name: "issue_refund", arguments: args }, wire);
  return { authorization: `Bearer ${token}`, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params } };
}

// Server: token first, then the signature, then the binding between them.
async function handle(req: Awaited<ReturnType<typeof signedRequest>>): Promise<string> {
  const token = req.authorization.replace(/^Bearer /, "");
  const claims = await verifyToken(token);
  if (!claims) return "refused: bad token";
  const params = req.body.params as ToolCallParams;
  const r = await serverSide.verify(params._meta?.[MCP_META_KEY], { anySender: true }) /* the token binding below names the caller */;
  const wag = checkWagCaller(r, claims, token, bindings, { trustedIssuers: [ISS] });
  if (!wag.ok) return `refused: ${wag.reason}${wag.rejectReason ? ` (${wag.rejectReason})` : ""}`;
  const b = await bindToolCall(params, r.msg, (r.envelopeFormat ?? "NQ2") as "NQ2");
  if (!b.ok) return `refused: ${b.reason}`;
  return `ran issue_refund(${JSON.stringify(b.arguments)}) for ${wag.sub}`;
}

const token = await issueToken("agt_7f3a");
const req = await signedRequest(refunds, token, { order: "A-1182", amount: "42.00" });
const ok = await handle(req);
console.log(`signed call:       ${ok}`);

const replay = await handle(req); // the same request captured and sent again
console.log(`replayed call:     ${replay}`);

const stolen = await handle(await signedRequest(attacker, token, { order: "A-1182", amount: "4200.00" }));
console.log(`leaked token:      ${stolen}`);

const tampered = await signedRequest(refunds, token, { order: "A-1182", amount: "42.00" });
(tampered.body.params.arguments as Record<string, unknown>).amount = "4200.00";
const changed = await handle(tampered);
console.log(`changed argument:  ${changed}`);

const other = await signedRequest(refunds, token, { order: "A-1183", amount: "9.00" });
other.authorization = `Bearer ${await issueToken("agt_7f3a")}`; // a different token for the same agent
const moved = await handle(other);
console.log(`moved to a token:  ${moved}`);

if (!ok.startsWith("ran") || [replay, stolen, changed, moved].some((s) => !s.startsWith("refused"))) process.exit(1);
