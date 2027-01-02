// Page: what the packages do when the connection to VERNOT Cloud drops. On since package 0.7.10 (SITE.droppedConnections).
// Facts follow docs/vernot/OUTAGES.md, src/vernot/stampQueue.ts, stampFiles.ts and freshConnection.ts, and harness/dropped/run.mts.
export const droppedConnections = {
  path: "dropped-connections.html", side: true,
  title: "When the connection drops",
  seoTitle: "Dropped connections: how AI agents keep their receipts through a network outage | VERNOT",
  description: "What VERNOT does when an agent loses its connection to VERNOT Cloud: signing goes on, receipts wait and are sent again on a new connection, and nothing is logged or billed twice.",
  schema: ["org", "techarticle"], crumbs: [["Dropped connections"]],
  body: `
<h1>When the connection drops, the record goes on</h1>
<p class="lede">Agents lose their network. VERNOT signs on your own machine, so signing never waits for it. Only the receipts wait. They are sent again when the connection is back, and each one is logged and billed once.</p>

<h2>A connection can go silent without closing</h2>
<p>When a laptop changes network or a router forgets a connection, neither side is told. The connection looks open and nothing comes back. So VERNOT does not trust an open connection. If a stamp gets no answer in 10 seconds, that try has failed, and the next one uses a new connection.</p>

<h2>What your agent does meanwhile</h2>
<ul>
<li><strong>It keeps working.</strong> The first stamp waits for its 10 seconds. After that, stamps go straight into the queue. About every 30 seconds one of them waits for an answer again.</li>
<li><strong>It says so.</strong> You get one line when the answers stop and one when they come back.</li>
<li><strong>It catches up by itself.</strong> When the service answers again, everything that waited is sent.</li>
</ul>
<p>To handle it in your own code, pass a function:</p>
<pre><code>const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: me.publicKey,
  onConnection: (c) =&gt; c.state === "down" ? showOffline(c.since) : hideOffline(),
});</code></pre>
<p>In Python it is <code>on_connection</code>. <code>stamper.connection</code> has the current state in both.</p>

<h2>Keep waiting receipts through a restart</h2>
<p>With <code>connect()</code> and the file that setup writes, receipts that could not be sent wait in <code>trails/unsent</code>, and the next run of the same agent sends them. The dashboard says how many are missing. Everywhere else the queue is in memory by default, so an agent that restarts during an outage loses the receipts that were still waiting. One line keeps them on disk:</p>
<pre><code>// TypeScript
new Stamper({ ...options, store: fileStampStore("./stamps") });

# Python
Stamper(url, api_key, signer_public_key=key, store=JsonFileStampStore("stamps.json"))</code></pre>
<p>Each stamp is saved before it is sent, so an agent that is killed in the middle of a call loses none. The next one to start sends what is left.</p>
<p>It is not on by default because it writes to your disk. This is what it writes:</p>
<div class="scroll"><table>
<thead><tr><th scope="col">On disk while a stamp waits</th><th scope="col">Never on disk</th></tr></thead>
<tbody>
<tr><td>The key id, a digest of the message and its signature</td><td>The message itself, unless you send full messages (<code>blind: false</code>)</td></tr>
<tr><td>The reference and the summary you gave it, if any</td><td>Your API key</td></tr>
<tr><td>Times, the number of tries and the last error</td><td>Your signing key</td></tr>
</tbody></table></div>
<p>In TypeScript only the user that runs your agent can read it. In Python that user's group can too, unless your umask says otherwise. Use one folder or file for each account.</p>
<p>The <a href="/gateway.html">gateway</a> keeps its queue on disk when you set <code>VERNOT_GATEWAY_RECEIPT_DIR</code>.</p>

<h2>What you see in the dashboard</h2>
<p>Integration health shows how many receipts arrived late, the longest delay and the cause. It is not an alert, because they did arrive.</p>
<p>The dashboard can only show what reached it. While an agent is cut off, it looks quiet, and you can get an alert for that. The late receipts show once the agent gets through again.</p>

<h2>Nothing twice</h2>
<p>Sometimes the stamp arrives and only the answer is lost. The agent cannot tell, so it sends the stamp again. Every try carries the same id, so VERNOT Cloud returns the receipt it already made. It is not logged or billed a second time.</p>

<h2>What we tested</h2>
<p>We cut the connection under a running agent, and also left it open and silent, on Node.js 20, 22, 24 and 26, Deno, Bun and Python 3.10, 3.13 and 3.14. We killed agents during an outage and started them again. Then we compared the receipt log and the bill with what the agents had signed. This ran against a copy of VERNOT Cloud on one computer. We have not tested a silent connection in a web browser.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not repeat your agent's own tool calls. If a payment gets no answer, only you can know if it is safe to send again. See <a href="/blog/stop-ai-agent-paying-same-invoice-twice.html">how to stop an agent paying twice</a>.</li>
<li>A receipt that arrives late carries the time it was made, not the time the message was signed.</li>
<li>If you chose to require a receipt before a message leaves, an outage stops that message.</li>
</ul>`,
};
