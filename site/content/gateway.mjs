// Docs page for the self-hosted gateway (kit/vernot-gateway). Built unless LAUNCH_FEATURES=0. English only (not in TRANSLATED_PAGES).
// Order is what a design partner asks: what it does, where traffic goes, try it, what you need, production, limits.
import { SITE, CTA } from "./site.mjs";
import { tryBlocks, TRY_FILE } from "./gateway-try.mjs";

const REPO = SITE.repo || "https://github.com/cipherandrowhq/vernot-protocol";
const src = p => `<a href="${REPO}/blob/main/${p}"><code>${p}</code></a>`;


export const gateway = {
  path: "gateway.html", side: true,
  title: "Self-hosted gateway: VERNOT signatures for tools you cannot change",
  description: "A free, self hosted gateway that signs and checks plain JSON, MCP and A2A traffic between two parties with ML-DSA-44. Try it in one command with Docker, on arm64 or amd64.",
  schema: ["org", "techarticle"], crumbs: [["Self-hosted gateway"]],
  body: `
<h1>Self-hosted gateway</h1>
<p class="lede">Put VERNOT signatures on traffic from tools you cannot change. Your services keep speaking plain JSON, MCP or A2A. Between two gateways, every request and answer is signed (ML-DSA-44) and checked against an allow list and a replay window. Free and open source.</p>
<p><b>Want your agent to ask a person before a payment, or want to limit or stop its calls?</b> That is another download: the VERNOT Cloud gateway, one file with guided setup, approvals and a Stop button. Start with its <a href="${SITE.cloud}/agent-controls/quick-start.html">quick start</a>. The open gateway on this page has no rules, no approvals and no Stop.</p>

<h2 id="traffic">Where your traffic goes</h2>
<figure class="gwf" aria-label="Your service talks to your gateway in plain JSON. Your gateway and your partner's exchange signed VERNOT. Their gateway talks to their service in plain JSON.">
<div class="gwf-net"><p>Your network</p><div class="gwf-row"><span class="gwf-box">Your service</span> <i>plain JSON, MCP or A2A</i> <span class="gwf-box on">Gateway A</span></div></div>
<div class="gwf-wire"><i>signed VERNOT, both ways</i></div>
<div class="gwf-net"><p>Partner's network</p><div class="gwf-row"><span class="gwf-box on">Gateway B</span> <i>plain JSON, MCP or A2A</i> <span class="gwf-box">Their service</span></div></div>
</figure>
<p>Both gateways run in your networks. Traffic goes from your gateway straight to your partner's. Nothing passes through Cipher &amp; Row. VERNOT Cloud is only called if you turn on stamping, and then by default only a key id, a digest and the signature leave (blind mode).</p>

<h2 id="try">Try it in one command</h2>
<p>Two gateways, A and B, and a small echo service on one machine. Keys are made on start. No VERNOT Cloud account.</p>
${tryBlocks()[0]}
<p>Send a call through A. A signs it, B checks it and passes plain JSON to the echo service, then signs the answer:</p>
${tryBlocks()[1]}
<p>Unsigned traffic to B is refused, and nothing reaches the service:</p>
${tryBlocks()[2]}
<p>Stop it and delete the demo keys:</p>
${tryBlocks()[3]}
<p>The file is ${src(TRY_FILE)}. The token is fixed and both ports listen on 127.0.0.1 only: a demo, not a deployment.</p>

<h2 id="needs">What you need</h2>
<ul class="ticks">
<li><b>Docker</b> (Docker Desktop, OrbStack or Docker Engine). The image builds natively on arm64 (Apple Silicon, Graviton) and amd64.</li>
<li><b>Or one binary:</b> <code>node kit/vernot-gateway/build-sea.mjs</code> builds a single executable for the machine it runs on (Node 22 to build, none to run). Not published yet; build it yourself.</li>
<li><b>Or Node 20.19 or newer</b> from source, with no Docker.</li>
<li>No VERNOT Cloud account, unless you want stamps.</li>
</ul>

<h2 id="layers">Three layers</h2>
<ul class="ticks">
<li><b>Open signing gateway (this page).</b> Free and open source. Signs and checks JSON, MCP and A2A traffic.</li>
<li><b>Agent controls.</b> Closed source, as a one file download from the dashboard, and included in every VERNOT Cloud plan with unlimited protected agents: limits and approvals, a kill switch on your own root key, a 10 to 60 second cancellable hold and an intent firewall. Rewind of supported GitHub and Slack writes is included too, for calls routed to an adapter (off unless configured). The controls act only on calls that go through your gateway, and they do not detect prompt injection. No one click undo. <a href="${SITE.cloud}/agent-controls/index.html">Agent controls docs</a></li>
<li><b>API request signing.</b> A sidecar for Envoy, Istio and Kong that signs internal HTTP requests (RFC 9421). The adapters are not public yet; we plan to open source them. <a href="${SITE.cloud}/gateway.html">The gateway on cipherandrow.com</a></li>
</ul>

<h2 id="run">Run it for real</h2>
<pre><code>docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
mkdir -p keys
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/gateway.key
mkdir -p state
docker run -p 8787:8787 --user "$(id -u):$(id -g)" \\
  -v "$PWD/keys:/keys:ro" -v "$PWD/gateway.json:/etc/vernot/gateway.json:ro" \\
  -v "$PWD/state:/state" -e VERNOT_GATEWAY_AHEAD_FILE=/state/ahead \\
  -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json \\
  -e VERNOT_GATEWAY_KEY_FILE=/keys/gateway.key \\
  -e VERNOT_GATEWAY_TOKEN="$(openssl rand -hex 32)" \\
  vernot-gateway</code></pre>
<p class="small">Keep <code>state</code> writable and on a volume that outlives the container: the gateway notes senders with a fast clock there. If it cannot write the file it warns and keeps running, and a message from such a sender could pass again after a restart. A power cut can lose the last note.</p>
<p><code>keygen</code> prints the key id and public key to give your partner. Put theirs under <code>peers</code> in your config (${src("kit/vernot-gateway/examples/gateway.json")}). The pilot steps, with stamping and an outage test, are in ${src("kit/vernot-gateway/PILOT.md")}.</p>

<h2 id="production">Production notes</h2>
<ul>
<li><b>Exposure.</b> Put TLS in front. Expose only <code>/in/*</code> and <code>/.well-known/vernot-gateway</code> to the internet.</li>
<li><b>Replicas.</b> The open gateway keeps its replay window in memory: run one replica. Its start up line says <code>"replay_state": "memory"</code> with a warning. For more, use the agent controls build with shared <code>state</code> (SQLite on one host, Postgres across hosts); replay, holds and undo records then live there.</li>
<li><b>Keys.</b> The key file holds the secret key (mode 0600); keep it on the machine. Or keep the key in AWS KMS: set <code>VERNOT_GATEWAY_KMS_KEY_ID</code> to an <code>ML_DSA_44</code> key and pin its public key with <code>VERNOT_GATEWAY_PUBLIC_KEY</code>. The gateway needs only <code>kms:Sign</code> and <code>kms:GetPublicKey</code> on that key.</li>
<li><b>Stamps.</b> Give each replica its own receipt folder. A blind receipt proves something only with the signed wire it was made for, so keep the wires as long as the receipts.</li>
<li><b>Version.</b> The open gateway builds from this repository; there is no published image yet, so pin your build by commit. The version with agent controls is a download in the VERNOT Cloud dashboard.</li>
</ul>

<h2 id="routes">Routes</h2>
<div class="scroll"><table>
<thead><tr><th>Kind</th><th>Your side (<code>out</code>)</th><th>Their side (<code>in</code>)</th></tr></thead>
<tbody>
<tr><td><code>json</code></td><td><code>POST /out/&lt;name&gt;</code> with any JSON body. The gateway signs it, sends it to the partner and returns the verified answer.</td><td>Verifies, forwards the plain JSON to your service, signs the answer.</td></tr>
<tr><td><code>mcp</code></td><td>Point your MCP client at <code>/out/&lt;name&gt;</code>. <code>tools/call</code> and its result are signed; other methods pass through.</td><td>Verifies signed <code>tools/call</code>, forwards to your MCP server, signs the result.</td></tr>
<tr><td><code>a2a</code></td><td>Point your A2A client at <code>/out/&lt;name&gt;</code>. <code>message/send</code> and <code>message/stream</code> are signed.</td><td>Verifies, forwards to your agent, signs its replies.</td></tr>
</tbody></table></div>
<p>An <code>out</code> route names the partner's key id; answers signed by any other key are refused. An <code>in</code> route can list the key ids allowed to call it. <code>/out/*</code> and the verify endpoint need a bearer token; the sign endpoint needs a separate operator token and is off without it.</p>

<h2 id="audit">Audit log</h2>
<p>One JSON line per decision: route, direction, partner key id, message id, the SHA-256 of the body, outcome and reason. Message content is never logged.</p>

<h2 id="stamps">Stamps</h2>
<p>Add <a href="${SITE.cloud}/">VERNOT Cloud</a> to stamp what the gateway signs and keep the receipts, in full or blind mode (only a digest leaves your network).${SITE.cloudOpen ? "" : ` Cloud opens soon.`}</p>

<h2 id="limits">Limits</h2>
<ul>
<li>One replica per replay window unless you use shared <code>state</code> (agent controls build).</li>
<li>MCP: request and response only. Server to client requests over SSE are not relayed.</li>
<li>Bodies must be I-JSON. Bodies over 64 KiB are signed by digest.</li>
<li>Encrypted routes, and batch or stream signing through a KMS key, are not supported yet.</li>
<li>No published image or binary of the open gateway yet. Internal reviews only, no outside audit.</li>
</ul>
<div class="actions"><a class="btn" href="/sdks.html">SDKs and wrappers</a><a class="btn ghost" href="${CTA.href}">${CTA.label}</a></div>`,
};
