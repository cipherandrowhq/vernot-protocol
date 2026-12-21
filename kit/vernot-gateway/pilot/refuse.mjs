#!/usr/bin/env node
// Refusal check for a real gateway pair. Sits between gateway A and gateway B. The first signed
// JSON request on each path is held back (A's caller gets 502 tap_held_for_check) and used to send B
// four bad copies: the body alone (unsigned), one bit flipped (forged), a changed body (tamper) and
// then the untouched wire after B has seen its id (replay). B must refuse all four. Later calls pass
// straight through. No dependencies.
//
//   node kit/vernot-gateway/pilot/refuse.mjs --listen 8790 --to http://localhost:8788
//   then point A's out route at http://host.docker.internal:8790/in/<route> and send one call.
// --host 127.0.0.1 keeps the tap off the local network when A runs on the same machine (not in Docker).
// The default, all interfaces, is what a gateway in a container needs to reach it.
import { createServer } from "node:http";

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const listen = Number(arg("listen", "8790"));
const host = arg("host", undefined);
const to = String(arg("to", "http://localhost:8788")).replace(/\/$/, "");
const once = process.argv.includes("--once");
const probed = new Set();
let failures = 0;

const post = async (path, body) => {
  const res = await fetch(`${to}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
  let error = "";
  try { error = (await res.json()).error ?? ""; } catch { /* not json */ }
  return { status: res.status, error };
};

function tamper(wire) {
  const body = wire.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const k = Object.keys(body)[0];
    return { ...wire, body: k === undefined ? { tampered: true } : { ...body, [k]: typeof body[k] === "number" ? body[k] + 1 : `${body[k]}x` } };
  }
  return { ...wire, body: { tampered: true } };
}

async function probe(path, text) {
  let wire;
  try { wire = JSON.parse(text); } catch { return; }
  if (!wire || wire.vernot === undefined) return;   // only signed JSON route traffic
  const flipped = (() => {
    if (typeof wire.vernot?.wire !== "string") return null;
    const b = Buffer.from(wire.vernot.wire, "base64url"); b[Math.floor(b.length / 2)] ^= 0x01;
    return JSON.stringify({ ...wire, vernot: { ...wire.vernot, wire: b.toString("base64url") } });
  })();
  // Order matters: B spends a message id once its signature checks out, so tamper goes before replay.
  const checks = [
    ["unsigned (body with no signature)", JSON.stringify({ body: wire.body ?? null }), [401], ["signature_required"]],
    ...(flipped ? [["forged  (one bit of the signed wire flipped)", flipped, [403], null]] : []),
    ["tamper  (body changed after signing)", JSON.stringify(tamper(wire)), [403], ["binding_mismatch"]],
    ["replay  (the same signed wire, id already seen)", text, [403], ["replay"]],
  ];
  const oneLine = (v) => String(v ?? "").replace(/\r?\n|\r/g, " ").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120); // a reply must not forge log lines
  console.log(`\nrefusal check on signed route #${probed.size}`); // the request path is attacker-chosen, so it is not printed
  for (const [label, body, codes, errors] of checks) {
    const r = await post(path, body);
    const ok = codes.includes(r.status) && (errors === null || errors.includes(r.error));
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${r.status} ${oneLine(r.error) || "(no error code)"}${ok ? "" : `  wanted ${codes.join("/")}${errors ? ` ${errors.join(" or ")}` : ""}`}`);
  }
  if (once) { console.log(failures ? `\n${failures} check(s) failed` : "\nall refused"); process.exit(failures ? 1 : 0); }
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString("utf8");
  const path = (req.url ?? "/").split("?")[0];
  let signed = false;
  try { signed = req.method === "POST" && JSON.parse(text)?.vernot !== undefined; } catch { /* not json */ }
  if (signed && !probed.has(path)) {
    probed.add(path);
    res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "tap_held_for_check" }));
    await probe(path, text).catch((e) => { failures++; console.log(`  probe error: ${e.message}`); });
    return;
  }
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "content-length", "connection"].includes(k)));
  let up;
  try { up = await fetch(`${to}${req.url}`, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : text }); } catch {
    res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "tap_upstream_unreachable" })); return;
  }
  const out = Buffer.from(await up.arrayBuffer());
  const pass = {};
  up.headers.forEach((v, k) => { if (!["content-length", "content-encoding", "transfer-encoding", "connection"].includes(k)) pass[k] = v; });
  res.writeHead(up.status, pass); res.end(out);
}).listen(listen, host, () => console.log(`refusal tap on :${listen}, forwarding to ${to}. Send one call through gateway A (it gets 502 tap_held_for_check; that call is the test).`));
