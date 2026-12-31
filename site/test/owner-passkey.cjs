// For the *-real tests: a made up passkey in the test's own browser (Chromium's virtual authenticator), and a change that gives it.
const have = new WeakSet();
/** The page can make and use passkeys from now on, as with a fingerprint reader. */
async function device(p) {
  if (have.has(p)) return; have.add(p);
  const cdp = await p.context().newCDPSession(p); await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
}
/** The newest code this address was sent, once there are more than `had` mails with one. */
async function mailed(S, email, had = 0) {
  for (let i = 0; i < 60; i++) { const l = (await (await fetch(`${S.ctl}/outbox?to=${encodeURIComponent(email)}`)).json()).filter((m) => /^\d{6} is your VERNOT code/.test(m.subject)); if (l.length > had) return l.at(-1).subject.slice(0, 6); await new Promise((r) => setTimeout(r, 250)); }
  throw new Error(`no code for ${email}`);
}
/** Sends a change as the dashboard does. A looser one is confirmed with a passkey, made the first time. Gives the last answer. */
async function change(S, p, email, body, route = "agreement-rules") {
  await device(p);
  const call = (method, route, body) => p.evaluate(async ([api, method, route, body]) => { const r = await fetch(`${api}/api/vernot/portal/${route}`, { method, credentials: "include", headers: { "content-type": "application/json", "X-Vernot-Portal": "1" }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; }, [S.api, method, route, body]);
  const key = (o, make) => p.evaluate(async ([o, make]) => {
    const raw = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0)), text = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), ids = (l) => (l ?? []).map((x) => ({ ...x, id: raw(x.id) }));
    const r = make ? await navigator.credentials.create({ publicKey: { ...o, challenge: raw(o.challenge), user: { ...o.user, id: raw(o.user.id) }, excludeCredentials: ids(o.excludeCredentials) } }) : await navigator.credentials.get({ publicKey: { ...o, challenge: raw(o.challenge), allowCredentials: ids(o.allowCredentials) } }), a = r.response;
    return { id: text(r.rawId), client_data: text(a.clientDataJSON), ...(make ? { authenticator_data: text(a.getAuthenticatorData()), public_key: text(a.getPublicKey()), alg: a.getPublicKeyAlgorithm() } : { authenticator_data: text(a.authenticatorData), signature: text(a.signature) }) };
  }, [o, make]);
  let r = await call("PUT", route, body); if (r.error !== "passkey_needed") return r;
  if (!r.options) {
    const had = (await (await fetch(`${S.ctl}/outbox?to=${encodeURIComponent(email)}`)).json()).filter((m) => /is your VERNOT code/.test(m.subject)).length;
    await call("POST", "passkeys/code", {}); const made = await key(await call("POST", "passkeys/options", { code: await mailed(S, email, had) }), true); await call("POST", "passkeys", made); r = await call("PUT", route, { ...body, passkey_id: made.id });
  }
  return call("PUT", route, { ...body, passkey: await key(r.options, false) });
}
module.exports = { change, device, mailed };
