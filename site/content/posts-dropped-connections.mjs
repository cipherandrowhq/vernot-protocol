// Post for dropped-connections.mjs. Off until SITE.droppedConnections.
import { SITE } from "./site.mjs";

export const DROPPED_POSTS = SITE.droppedConnections ? [
{
  slug: "silent-connection-node-26-deno-fetch-retry",
  title: "Your retry may be waiting on a dead connection",
  seoTitle: "Why fetch retries hang on Node 26 and Deno after a network drop, and how to fix it | VERNOT",
  description: "On Node 26 and Deno, a fetch that times out can leave a dead HTTP/2 connection in use, so every retry times out too. How to reproduce it, how we fixed it, and how to keep an agent's queue through a restart.",
  summary: "On Node 26 and Deno, a retry after a timeout can use the same dead connection. How to reproduce it and what to do.",
  date: SITE.postDate,
  tldr: `<p>A network connection can stop working without closing. Older Node versions open a new connection for the retry. Node 26 and Deno use HTTP/2, where all calls to a host share one connection, and a timeout does not close it. So the retries wait on the dead one too. In our test Node 26 was stuck for about 2 minutes, and Deno had not recovered after more than 4. The fix is to move to a new connection after a timeout.</p>`,
  faq: [
    ["Does a timeout close the connection?", "With HTTP/1.1, yes: a call that is cut off takes its connection with it. With HTTP/2 only that one call is cancelled. The connection stays, and the next call uses it."],
    ["Are Python programs affected?", "Not with urllib, which opens a new connection for each call. That is what the VERNOT package uses. A client that keeps an HTTP/2 connection open can have the same fault, so test yours."],
    ["Can a retry log or bill something twice?", "Not in VERNOT. Every try for a message carries the same id, and VERNOT Cloud returns the receipt it already made."],
    ["Are waiting receipts lost if the agent restarts?", "By default yes, because the queue is in memory. One option keeps it on disk: fileStampStore in TypeScript, JsonFileStampStore in Python."],
  ],
  body: `
<h2>The fault</h2>
<p>A laptop moves from Wi-Fi to a phone. A router restarts. The connection your agent had to an API is gone, but nobody tells the agent. It sends a request and gets nothing back. Your timeout fires, and your code tries again. That should be the end of it.</p>
<p>On Node 26 and Deno it is not. Both speak HTTP/2 when the server does, and HTTP/2 sends all calls to a host down one connection. A timeout cancels the call and leaves the connection open. The retry goes down the same dead line.</p>

<h2>How to see it</h2>
<ol>
<li>Put a small TCP relay in front of an HTTPS server that speaks HTTP/2.</li>
<li>Make one call, so there is a connection.</li>
<li>Tell the relay to drop all data on open connections without closing them. New connections still work.</li>
<li>Call again in a loop with a 10 second timeout.</li>
</ol>
<div class="scroll"><table>
<thead><tr><th scope="col">Runtime</th><th scope="col">Plain fetch with a 10 second timeout</th></tr></thead>
<tbody>
<tr><td>Node 22, Node 24, Bun</td><td>The first retry works</td></tr>
<tr><td>Node 26</td><td>Works again after about 2 minutes</td></tr>
<tr><td>Deno 2.9</td><td>Still stuck when we stopped at 280 seconds</td></tr>
</tbody></table></div>
<p>A test that closes the connection does not find this. The connection has to go silent.</p>

<h2>What to do in your own code</h2>
<p>After a timeout, stop using the old connection. In Deno, make a new client with <code>Deno.createHttpClient()</code> and pass it to <code>fetch</code> as <code>client</code>. In Node, install <code>undici</code> and pass a new <code>Agent</code> as <code>dispatcher</code>. Only do it after a timeout, because an answer with an error means the connection is fine. And only retry a call that is safe to repeat.</p>

<h2>What VERNOT does now</h2>
<p>The <code>Stamper</code>, the gateway and the MCP server move to a new connection by themselves. We also changed three things around it:</p>
<ul>
<li><strong>One wait, not many.</strong> After the first timeout the agent stops waiting. New stamps go into the queue until the service answers.</li>
<li><strong>It tells you.</strong> One line when the answers stop, one when they are back, or your own function instead.</li>
<li><strong>A restart loses nothing,</strong> if you give the queue a place on disk. It holds a digest and a signature, not the message, unless you send full messages.</li>
</ul>
<pre><code>const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: me.publicKey,
  store: fileStampStore("./stamps"),
});</code></pre>
<p>In the dashboard, Integration health shows receipts that arrived late and why. It cannot see an agent that is cut off. That agent only looks quiet until it gets through again.</p>
<p>The <a href="/dropped-connections.html">dropped connections page</a> has the details, with what is written to disk and what we have not tested.</p>
`,
},
] : [];
