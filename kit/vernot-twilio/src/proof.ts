// SPDX-License-Identifier: Apache-2.0
/**
 * Proof that the person on the call approved a held action: a one-time code sent to a number you
 * already have on file, or a passkey (WebAuthn) tapped on their own phone. Plug one into
 * `new VernotLine({ ..., proof })`; `call.confirm(answer)` then checks it before the approval is signed.
 *
 * The signing key is still yours: the signed approval records which method you checked
 * (`one_time_code` or `passkey`), and for a passkey it carries the SHA-256 of the assertion, which you
 * keep (`Closed.evidence`) so an auditor can check the passkey signature too. Nothing here proves a
 * person's identity beyond "controls that phone / that passkey".
 */
import { createHash, createHmac, createPublicKey, randomBytes, randomInt, timingSafeEqual, verify as cryptoVerify, type KeyObject } from "node:crypto";

export interface ProofContext { principal: string; tool: string; /** wire_sha256 of the held call: what the approval will name */ wire: string; trail: string }
/** What to tell the caller (`say`) and, for a passkey, where they tap (`url`). */
export interface Challenge { id: string; kind: "code" | "passkey"; say: string; url?: string }
export type ProofResult =
  | { ok: true; /** SHA-256 hex of the evidence; goes into the signed approval */ evidenceSha256?: string; evidence?: unknown }
  | { ok: false; reason: string; /** no more tries: the held call is denied */ final?: boolean };

export interface ApprovalProof {
  /** Recorded as `method` in the signed approval. */
  readonly method: string;
  begin(ctx: ProofContext): Promise<Challenge>;
  check(challengeId: string, answer?: unknown): Promise<ProofResult>;
}

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

// ─── one-time code ────────────────────────────────────────────────────────────

const WORDS: Record<string, string> = { zero: "0", oh: "0", o: "0", one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4", five: "5", six: "6", seven: "7", eight: "8", ate: "8", nine: "9" };

/** "one two 3", "1-2-3" and "123" all become "123". Anything else is left as it is. */
export function spokenDigits(s: string): string {
  return s.toLowerCase().split(/[\s,.-]+/).map((w) => (/^\d+$/.test(w) ? w : WORDS[w] ?? "")).join("");
}

export interface OneTimeCodeOptions {
  /** Sends the code. Send it to a number or address you already have on file, never to one the caller gives you. */
  deliver: (code: string, ctx: ProofContext) => void | Promise<void>;
  digits?: number; ttlMs?: number; maxTries?: number; now?: () => number;
}

/** A short code the caller reads back. Single use, 3 tries, 5 minutes by default; the server keeps only an HMAC of it. */
export class OneTimeCode implements ApprovalProof {
  readonly method = "one_time_code";
  private readonly key = randomBytes(32);
  private readonly open = new Map<string, { mac: Buffer; tries: number; expires: number }>();
  private readonly o: Required<Omit<OneTimeCodeOptions, "deliver">> & Pick<OneTimeCodeOptions, "deliver">;
  constructor(o: OneTimeCodeOptions) { this.o = { digits: 6, ttlMs: 5 * 60_000, maxTries: 3, now: Date.now, ...o }; }

  private mac(id: string, code: string) { return createHmac("sha256", this.key).update(id + ":" + code).digest(); }

  async begin(ctx: ProofContext): Promise<Challenge> {
    const id = randomBytes(9).toString("hex");
    const code = String(randomInt(0, 10 ** this.o.digits)).padStart(this.o.digits, "0");
    this.open.set(id, { mac: this.mac(id, code), tries: 0, expires: this.o.now() + this.o.ttlMs });
    try { await this.o.deliver(code, ctx); } catch (e) { this.open.delete(id); throw new Error("code_not_sent: " + (e instanceof Error ? e.message : String(e))); }
    return { id, kind: "code", say: `I sent a ${this.o.digits}-digit code to your phone. Ask the caller to read it back, then check it. Do not say the code yourself.` };
  }

  async check(id: string, answer?: unknown): Promise<ProofResult> {
    const c = this.open.get(id);
    if (!c) return { ok: false, reason: "no_challenge", final: true };
    if (this.o.now() > c.expires) { this.open.delete(id); return { ok: false, reason: "expired", final: true }; }
    const given = spokenDigits(String(answer ?? ""));
    if (given.length === this.o.digits && same(this.mac(id, given), c.mac)) { this.open.delete(id); return { ok: true }; }
    if (++c.tries >= this.o.maxTries) { this.open.delete(id); return { ok: false, reason: "too_many_tries", final: true }; }
    return { ok: false, reason: "wrong_code" };
  }
}

/** Sends a code or link by SMS with Twilio's REST API (no SDK needed). `to` must be a number you already have on file. */
export function twilioSms(o: { accountSid: string; authToken: string; from: string }, fetchImpl: typeof fetch = fetch) {
  return async (to: string, body: string): Promise<void> => {
    const r = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${o.accountSid}/Messages.json`, {
      method: "POST",
      headers: { authorization: "Basic " + Buffer.from(`${o.accountSid}:${o.authToken}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: o.from, Body: body }).toString(),
    });
    if (!r.ok) throw new Error(`twilio_sms_${r.status}`);
  };
}

// ─── passkey (WebAuthn) ───────────────────────────────────────────────────────

export interface PasskeyCredential {
  /** base64url credential id */ id: string;
  /** base64 SPKI DER public key (`response.getPublicKey()`) */ publicKey: string;
  /** COSE algorithm: -7 ES256, -8 EdDSA, -257 RS256 */ alg: number;
  signCount: number;
}
export interface PasskeyStore {
  list(label: string): PasskeyCredential[] | Promise<PasskeyCredential[]>;
  save(label: string, c: PasskeyCredential): void | Promise<void>;
  setSignCount(label: string, id: string, n: number): void | Promise<void>;
}
export class MemoryPasskeyStore implements PasskeyStore {
  private m = new Map<string, PasskeyCredential[]>();
  list(label: string) { return (this.m.get(label) ?? []).map((c) => ({ ...c })); }
  save(label: string, c: PasskeyCredential) { this.m.set(label, [...(this.m.get(label) ?? []).filter((x) => x.id !== c.id), { ...c }]); }
  setSignCount(label: string, id: string, n: number) { const c = (this.m.get(label) ?? []).find((x) => x.id === id); if (c) c.signCount = n; }
}

/** What the phone sent back, in base64url, as the browser gives it (`PublicKeyCredential.response`). */
export interface Assertion { id: string; authenticatorData: string; clientDataJSON: string; signature: string }

/** The challenge a passkey signs: tied to the one held call and one nonce. Auditors recompute it. */
export function passkeyChallenge(wire: string, nonce: string): Buffer {
  return createHash("sha256").update(`vernot-passkey-v1\n${wire}\n${nonce}`).digest();
}

function cosePublicKey(c: { publicKey: string }): KeyObject { return createPublicKey({ key: Buffer.from(c.publicKey, "base64"), format: "der", type: "spki" }); }

/** The WebAuthn assertion checks (W3C level 3, 7.2) that matter here. Returns the new signCount. */
export function verifyAssertion(o: {
  rpId: string; origin: string; challenge: Buffer; credential: { publicKey: string; alg: number; signCount?: number };
  assertion: Pick<Assertion, "authenticatorData" | "clientDataJSON" | "signature">; requireUserVerification?: boolean;
}): { ok: true; signCount: number } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason });
  const authData = fromB64u(o.assertion.authenticatorData), cdj = fromB64u(o.assertion.clientDataJSON), sig = fromB64u(o.assertion.signature);
  let cd: any;
  try { cd = JSON.parse(cdj.toString("utf8")); } catch { return bad("client_data_not_json"); }
  if (cd?.type !== "webauthn.get") return bad("wrong_type");
  if (typeof cd.challenge !== "string" || !same(fromB64u(cd.challenge), o.challenge)) return bad("wrong_challenge");
  if (cd.origin !== o.origin) return bad("wrong_origin");
  if (authData.length < 37) return bad("authenticator_data_short");
  if (!same(authData.subarray(0, 32), createHash("sha256").update(o.rpId).digest())) return bad("wrong_rp_id");
  const flags = authData[32];
  if (!(flags & 0x01)) return bad("user_not_present");
  if (o.requireUserVerification !== false && !(flags & 0x04)) return bad("user_not_verified");
  const count = authData.readUInt32BE(33);
  const prev = o.credential.signCount ?? 0;
  if ((count !== 0 || prev !== 0) && count <= prev) return bad("sign_count_not_increasing");
  const data = Buffer.concat([authData, createHash("sha256").update(cdj).digest()]);
  let key: KeyObject;
  try { key = cosePublicKey(o.credential); } catch { return bad("bad_public_key"); }
  let ok = false;
  try {
    if (o.credential.alg === -7) ok = key.asymmetricKeyType === "ec" && cryptoVerify("sha256", data, { key, dsaEncoding: "der" }, sig);
    else if (o.credential.alg === -8) ok = key.asymmetricKeyType === "ed25519" && cryptoVerify(null, data, key, sig);
    else if (o.credential.alg === -257) ok = key.asymmetricKeyType === "rsa" && cryptoVerify("sha256", data, key, sig);
    else return bad("unsupported_alg");
  } catch { ok = false; }
  return ok ? { ok: true, signCount: count } : bad("bad_signature");
}

/** What a passkey approval leaves behind. Keep it with the call's record; it holds no phone number. */
export interface PasskeyEvidence {
  rpId: string; origin: string; nonce: string; wire: string;
  credential: { id: string; publicKey: string; alg: number };
  authenticatorData: string; clientDataJSON: string; signature: string;
}

/** SHA-256 of the evidence: this is the `reason_sha256` of the signed approval. */
export function passkeyEvidenceSha256(e: PasskeyEvidence): string {
  return sha256(["vernot-passkey-evidence-v1", e.wire, e.nonce, e.credential.id, e.authenticatorData, e.clientDataJSON, e.signature].join("\n"));
}

/** Offline check for an auditor: the evidence matches the held call, the passkey signed it, and its hash is the one in the approval. */
export function verifyPasskeyEvidence(e: PasskeyEvidence, expect: { wire: string; reasonSha256: string }): { ok: true } | { ok: false; reason: string } {
  if (e.wire !== expect.wire) return { ok: false, reason: "evidence_for_another_call" };
  if (passkeyEvidenceSha256(e) !== expect.reasonSha256) return { ok: false, reason: "evidence_hash_mismatch" };
  const r = verifyAssertion({ rpId: e.rpId, origin: e.origin, challenge: passkeyChallenge(e.wire, e.nonce), credential: e.credential, assertion: e });
  // signCount is not replayable offline; ignore only that one reason.
  if (!r.ok && r.reason !== "sign_count_not_increasing") return r;
  return { ok: true };
}

export interface PasskeyOptions {
  /** Your site's host name, for example voice.example.com. The passkey is bound to it. */
  rpId: string;
  /** Full origin the approve page is served from, for example https://voice.example.com */
  origin: string;
  store: PasskeyStore;
  /** Sends the approve link. Send it to a number you already have on file. */
  deliver?: (url: string, ctx: ProofContext) => void | Promise<void>;
  basePath?: string; ttlMs?: number; requireUserVerification?: boolean; now?: () => number;
}

interface Open { nonce: string; ctx: ProofContext; creds: PasskeyCredential[]; expires: number; done?: { evidence: PasskeyEvidence } }

export interface HttpIn { method: string; path: string; body?: unknown }
export interface HttpOut { status: number; type: string; body: string }

/**
 * A passkey tapped on the caller's own phone. The held call's hash is the WebAuthn challenge, so the tap
 * approves that one action. Serve `route()` from your web server (it is framework free).
 */
export class PasskeyProof implements ApprovalProof {
  readonly method = "passkey";
  private readonly open = new Map<string, Open>();
  private readonly enrol = new Map<string, { label: string; expires: number }>();
  private readonly o: PasskeyOptions & { basePath: string; ttlMs: number; now: () => number };
  constructor(o: PasskeyOptions) { this.o = { basePath: "/approve", ttlMs: 5 * 60_000, now: Date.now, ...o }; }

  private url(path: string) { return this.o.origin.replace(/\/+$/, "") + this.o.basePath + path; }

  /** One-time link to add a passkey for this caller label (`line.label(number)`). Give it only to a person you have signed in yourself. */
  enrollLink(label: string): string {
    const t = randomBytes(18).toString("hex");
    this.enrol.set(t, { label, expires: this.o.now() + 15 * 60_000 });
    return this.url("/enroll/" + t);
  }

  async begin(ctx: ProofContext): Promise<Challenge> {
    const creds = await this.o.store.list(ctx.principal);
    if (!creds.length) throw new Error("no_passkey_enrolled");
    const id = randomBytes(12).toString("hex");
    this.open.set(id, { nonce: randomBytes(16).toString("hex"), ctx, creds, expires: this.o.now() + this.o.ttlMs });
    const url = this.url("/" + id);
    if (this.o.deliver) { try { await this.o.deliver(url, ctx); } catch (e) { this.open.delete(id); throw new Error("link_not_sent: " + (e instanceof Error ? e.message : String(e))); } }
    return { id, kind: "passkey", url, say: "I sent a link to your phone. Ask the caller to open it and approve with Face ID, fingerprint or their screen lock, then check again." };
  }

  async check(id: string): Promise<ProofResult> {
    const c = this.open.get(id);
    if (!c) return { ok: false, reason: "no_challenge", final: true };
    if (this.o.now() > c.expires) { this.open.delete(id); return { ok: false, reason: "expired", final: true }; }
    if (!c.done) return { ok: false, reason: "waiting" };
    this.open.delete(id);
    return { ok: true, evidence: c.done.evidence, evidenceSha256: passkeyEvidenceSha256(c.done.evidence) };
  }

  /** The phone's answer. Called by `route()`; exposed for tests and custom servers. */
  async complete(id: string, a: Assertion): Promise<{ ok: true } | { ok: false; reason: string }> {
    const c = this.open.get(id);
    if (!c || this.o.now() > c.expires) return { ok: false, reason: "no_challenge" };
    if (c.done) return { ok: false, reason: "already_used" };
    const cred = (await this.o.store.list(c.ctx.principal)).find((x) => x.id === a.id);
    if (!cred) return { ok: false, reason: "unknown_credential" };
    const r = verifyAssertion({ rpId: this.o.rpId, origin: this.o.origin, challenge: passkeyChallenge(c.ctx.wire, c.nonce), credential: cred, assertion: a, requireUserVerification: this.o.requireUserVerification });
    if (!r.ok) return r;
    await this.o.store.setSignCount(c.ctx.principal, cred.id, r.signCount);
    c.done = { evidence: { rpId: this.o.rpId, origin: this.o.origin, nonce: c.nonce, wire: c.ctx.wire, credential: { id: cred.id, publicKey: cred.publicKey, alg: cred.alg }, authenticatorData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature } };
    return { ok: true };
  }

  /** Framework-free routes: GET {base}/:id (approve page), POST {base}/:id (assertion), GET {base}/enroll/:token, POST {base}/enroll/:token. Null for other paths. */
  async route(req: HttpIn): Promise<HttpOut | null> {
    const base = this.o.basePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const json = (status: number, v: unknown): HttpOut => ({ status, type: "application/json", body: JSON.stringify(v) });
    const en = new RegExp(`^${base}/enroll/([0-9a-f]{36})$`).exec(req.path);
    if (en) {
      const e = this.enrol.get(en[1]);
      if (!e || this.o.now() > e.expires) return { status: 404, type: "text/plain", body: "link expired" };
      if (req.method === "GET") return { status: 200, type: "text/html", body: page("enroll", { rpId: this.o.rpId, token: en[1], label: "" }) };
      const b = req.body as { id?: string; publicKey?: string; alg?: number } | undefined;
      if (req.method !== "POST" || !b?.id || !b.publicKey || ![-7, -8, -257].includes(Number(b.alg))) return json(400, { ok: false, reason: "bad_credential" });
      this.enrol.delete(en[1]);
      await this.o.store.save(e.label, { id: b.id, publicKey: b.publicKey, alg: Number(b.alg), signCount: 0 });
      return json(200, { ok: true });
    }
    const ap = new RegExp(`^${base}/([0-9a-f]{24})$`).exec(req.path);
    if (!ap) return null;
    const c = this.open.get(ap[1]);
    if (!c) return { status: 404, type: "text/plain", body: "link expired" };
    if (req.method === "GET") return { status: 200, type: "text/html", body: page("approve", { rpId: this.o.rpId, id: ap[1], tool: c.ctx.tool, challenge: b64u(passkeyChallenge(c.ctx.wire, c.nonce)), allow: c.creds.map((x) => x.id) }) };
    if (req.method !== "POST") return json(405, { ok: false });
    const a = req.body as Assertion | undefined;
    if (!a || typeof a.id !== "string" || typeof a.authenticatorData !== "string" || typeof a.clientDataJSON !== "string" || typeof a.signature !== "string") return json(400, { ok: false, reason: "bad_assertion" });
    const r = await this.complete(ap[1], a);
    return json(r.ok ? 200 : 403, r);
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The two small pages. The data goes in as JSON in a data attribute; the script is a constant. */
function page(kind: "approve" | "enroll", data: Record<string, unknown>): string {
  const approve = kind === "approve";
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${approve ? "Approve" : "Add a passkey"}</title>
<style>:root{color-scheme:dark}body{margin:0;background:#0b1020;color:#e5e9f5;font:18px/1.5 system-ui,sans-serif}main{max-width:480px;margin:0 auto;padding:32px 20px}button{font:inherit;font-weight:700;padding:14px 22px;border-radius:12px;border:0;background:#7dd3fc;color:#04121f;width:100%}#m{margin-top:16px;color:#b6bfd9}</style>
<main id=app data-x="${esc(JSON.stringify(data))}"><h1>${approve ? "Approve this action" : "Add a passkey"}</h1>
<p>${approve ? `Your agent is waiting for you to approve <b>${esc(String(data.tool ?? ""))}</b>. Only approve it if you asked for it on the call.` : "Use your phone's Face ID, fingerprint or screen lock to add a passkey for approving actions on calls."}</p>
<button id=go>${approve ? "Approve" : "Add passkey"}</button><p id=m></p></main>
<script>
const d=JSON.parse(document.getElementById("app").dataset.x),m=document.getElementById("m"),u=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0)),b=a=>btoa(String.fromCharCode(...new Uint8Array(a))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const post=x=>fetch(location.pathname,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(x)}).then(r=>r.json());
document.getElementById("go").onclick=async()=>{try{
${approve
    ? `const c=await navigator.credentials.get({publicKey:{challenge:u(d.challenge),rpId:d.rpId,allowCredentials:d.allow.map(i=>({type:"public-key",id:u(i)})),userVerification:"required",timeout:120000}});
const r=c.response,o=await post({id:b(c.rawId),authenticatorData:b(r.authenticatorData),clientDataJSON:b(r.clientDataJSON),signature:b(r.signature)});
m.textContent=o.ok?"Approved. You can go back to the call.":"Not approved ("+o.reason+").";`
    : `const c=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rp:{id:d.rpId,name:d.rpId},user:{id:crypto.getRandomValues(new Uint8Array(16)),name:"caller",displayName:"Caller"},pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-8},{type:"public-key",alg:-257}],authenticatorSelection:{userVerification:"required",residentKey:"preferred"},timeout:120000}});
const r=c.response,o=await post({id:b(c.rawId),publicKey:btoa(String.fromCharCode(...new Uint8Array(r.getPublicKey()))),alg:r.getPublicKeyAlgorithm()});
m.textContent=o.ok?"Passkey added.":"Could not add it ("+o.reason+").";`}
}catch(e){m.textContent="Cancelled.";}};
</script></html>`;
}
