// Docs page for the self-hosted gateway (kit/vernot-gateway). Built only with LAUNCH_FEATURES=1.
import { SITE, CTA } from "./site.mjs";

export const gateway = {
  path: "gateway.html", side: true,
  title: "Self-hosted gateway: VERNOT signatures for tools you cannot change",
  description: "A free, self-hosted gateway that signs and verifies plain JSON, MCP and A2A traffic between two parties with ML-DSA-44, with an allow list, a replay window, an audit log and optional AWS KMS keys.",
  schema: ["org", "techarticle"], crumbs: [["Self-hosted gateway"]],
  body: `
<h1>Self-hosted gateway</h1>
<p class="lede">Put VERNOT signatures on traffic from tools you cannot change. Your services keep speaking plain JSON, MCP or A2A to the gateway. Between two gateways, every request and answer is a signed VERNOT message (ML-DSA-44), checked against an allow list and a replay window.</p>
<pre><code>your service ──plain──▶ gateway A ──signed VERNOT──▶ gateway B ──plain──▶ their service
             ◀─plain───           ◀──signed VERNOT──           ◀─plain───</code></pre>

<h2 id="run">Run it</h2>
<pre><code>docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
docker run --rm -v "$PWD/keys:/keys" vernot-gateway keygen /keys/gateway.key
docker run -p 8787:8787 \\
  -v "$PWD/keys:/keys:ro" -v "$PWD/gateway.json:/etc/vernot/gateway.json:ro" \\
  -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json \\
  -e VERNOT_GATEWAY_KEY_FILE=/keys/gateway.key \\
  -e VERNOT_GATEWAY_TOKEN="$(openssl rand -hex 32)" \\
  vernot-gateway</code></pre>
<p><code>keygen</code> prints the key id and public key to give your partner. Put theirs under <code>peers</code> in your config.</p>

<h2 id="kms">Keys in AWS KMS</h2>
<p>Set <code>VERNOT_GATEWAY_KMS_KEY_ID</code> to an <code>ML_DSA_44</code> key in AWS KMS and pin its public key with <code>VERNOT_GATEWAY_PUBLIC_KEY</code>. The secret key never leaves the HSM. The gateway's identity needs only <code>kms:Sign</code> and <code>kms:GetPublicKey</code> on that one key.</p>

<h2 id="routes">Routes</h2>
<div class="scroll"><table>
<thead><tr><th>Kind</th><th>Your side (<code>out</code>)</th><th>Their side (<code>in</code>)</th></tr></thead>
<tbody>
<tr><td><code>json</code></td><td><code>POST /out/&lt;name&gt;</code> with any JSON body. The gateway signs it, sends it to the partner and returns the verified answer.</td><td>Verifies, forwards the plain JSON to your service, signs the answer.</td></tr>
<tr><td><code>mcp</code></td><td>Point your MCP client at <code>/out/&lt;name&gt;</code>. <code>tools/call</code> and its result are signed; other methods pass through.</td><td>Verifies signed <code>tools/call</code>, forwards to your MCP server, signs the result.</td></tr>
<tr><td><code>a2a</code></td><td>Point your A2A client at <code>/out/&lt;name&gt;</code>. <code>message/send</code> and <code>message/stream</code> are signed.</td><td>Verifies, forwards to your agent, signs its replies.</td></tr>
</tbody></table></div>
<p>An <code>out</code> route names the partner's key id; answers signed by any other key are refused. An <code>in</code> route can list the key ids allowed to call it. Only expose <code>/in/*</code> to the internet; <code>/out/*</code> and the verify endpoint need a bearer token; the sign endpoint needs a separate operator token and is off without it.</p>

<h2 id="audit">Audit log</h2>
<p>One JSON line per decision: route, direction, partner key id, message id, the SHA-256 of the body, outcome and reason. Message content is never logged.</p>

<h2 id="stamps">Stamps</h2>
<p>Add <a href="${SITE.cloud}/">VERNOT Cloud</a> to stamp what the gateway signs and keep the receipts, in full or blind mode (only a digest leaves your network). Cloud opens in Q1 2027.</p>

<h2 id="limits">Limits</h2>
<ul>
<li>One replica keeps the replay window in memory. Several replicas need one shared replay store (spec 11.2).</li>
<li>MCP: request and response only. Server-to-client requests over SSE are not relayed.</li>
<li>Bodies must be I-JSON. Bodies over 64 KiB are signed by digest.</li>
<li>Encrypted routes, and batch or stream signing through a KMS key, are not supported yet.</li>
</ul>
<div class="actions"><a class="btn" href="/sdks.html">SDKs and wrappers</a><a class="btn ghost" href="${CTA.href}">${CTA.label}</a></div>`,
};
