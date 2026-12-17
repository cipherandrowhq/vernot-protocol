// The one command gateway demo, shown on vernot.dev/gateway.html and cipherandrow.com/gateway.html.
// Must match the header of kit/vernot-gateway/examples/compose.yaml (site/cipherandrow/test/gateway-quickstart.nodetest.mjs).
export const TRY_CLONE = "git clone https://github.com/cipherandrowhq/vernot-protocol\ncd vernot-protocol";
export const TRY_UP = "docker compose -f kit/vernot-gateway/examples/compose.yaml \\\n  up --build -d";
export const TRY_CALL = `curl -s http://127.0.0.1:8787/out/quote \\
  -H "authorization: Bearer demo-token-change-me" \\
  -H "content-type: application/json" \\
  -d '{"lane":"CHI-DAL","qty":2}'`;
export const TRY_CALL_OUT = `{"echoed":{"lane":"CHI-DAL","qty":2}}`;
export const TRY_REFUSE = "curl -i -d '{}' http://127.0.0.1:8788/in/quote";
export const TRY_REFUSE_OUT = `HTTP/1.1 401 Unauthorized   {"error":"signature_required"}`;
export const TRY_DOWN = "docker compose -f kit/vernot-gateway/examples/compose.yaml \\\n  down -v";
export const TRY_FILE = "kit/vernot-gateway/examples/compose.yaml";
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The four code blocks, as HTML: start, call, refusal, clean up. */
export const tryBlocks = () => [
  `<pre><code>${esc(TRY_CLONE)}\n${esc(TRY_UP)}</code></pre>`,
  `<pre><code>${esc(TRY_CALL)}\n# ${esc(TRY_CALL_OUT)}</code></pre>`,
  `<pre><code>${esc(TRY_REFUSE)}\n# ${esc(TRY_REFUSE_OUT)}</code></pre>`,
  `<pre><code>${esc(TRY_DOWN)}</code></pre>`,
];
