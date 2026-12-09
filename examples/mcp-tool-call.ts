// Sign an MCP tool call and its result, then try to tamper with it. No network and no MCP
// server to install: the two transports below are in memory. Run from the repo root:
//   npm ci && npm run example:mcp
// With the real MCP SDK, wrap its transport the same way: client.connect(withVernot(transport, ...)).
import { createIdentity, publicRecord } from "../src/vernot/sdk";
import { withVernot, type McpTransport, type JsonRpcMessage } from "../src/vernot/wrap/mcp";

const clone = <T>(m: T): T => JSON.parse(JSON.stringify(m));

// Two connected in-memory transports. `tamper` lets us change a message on the wire.
function link(tamper?: (m: JsonRpcMessage) => JsonRpcMessage) {
  type End = McpTransport & { peer?: End };
  const end = (): End => {
    const e: End = {
      async start() {}, async close() {},
      async send(m) { const x = tamper && e === a ? tamper(clone(m)) : clone(m); queueMicrotask(() => e.peer!.onmessage?.(x)); },
    };
    return e;
  };
  const a = end(), b = end();
  a.peer = b; b.peer = a;
  return { clientEnd: a, serverEnd: b };
}

async function callTool(tamper?: (m: JsonRpcMessage) => JsonRpcMessage) {
  const client = await createIdentity();
  const server = await createIdentity();
  const peers = [publicRecord(client, "buyer-agent", "acme"), publicRecord(server, "pricing-tool", "globex")];
  const { clientEnd, serverEnd } = link(tamper);

  // The wrapper sits on the transport, so the tool code below does not change.
  const c = withVernot(clientEnd, { identity: client, peers, to: server.keyId });
  const s = withVernot(serverEnd, { identity: server, peers });

  const ran: unknown[] = [];
  s.onmessage = (m) => {
    if (m.method !== "tools/call") return;
    const args = (m.params as { arguments: { sku: string; qty: number } }).arguments;
    ran.push(args); // only reached when the signed call verified
    void s.send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `quote: ${args.qty} x ${args.sku} at $12.50` }] } });
  };
  const reply = new Promise<JsonRpcMessage>((resolve) => { c.onmessage = resolve; });
  await c.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_quote", arguments: { sku: "1182", qty: 40 } } });
  return { reply: await reply, ran };
}

const ok = await callTool();
console.log(`signed call:  tool ran ${ok.ran.length}x, result "${(ok.reply.result as { content: { text: string }[] }).content[0].text}"`);

// An attacker changes the quantity in transit. The signature no longer matches.
const bad = await callTool((m) => {
  if (m.method === "tools/call") (m.params as { arguments: { qty: number } }).arguments.qty = 4000;
  return m;
});
console.log(`tampered call: tool ran ${bad.ran.length}x, refused: "${bad.reply.error?.message}"`);

if (ok.ran.length !== 1 || bad.ran.length !== 0 || !bad.reply.error) process.exit(1);
