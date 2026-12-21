// Post for fleets and receipt log shards. Built only with FLEETS=1, with the Cloud page.
// Facts follow src/vernot/receipts/shards.ts. The key-per-shard point was found by testing offline verification, in tests receiptShards.spec.ts.
// No throughput number is claimed here: a preview load test (21 Dec 2026) showed the stamp path, not only the log, limits the rate.
import { SITE } from "./site.mjs";

export const FLEET_POSTS = process.env.FLEETS === "1" ? [
{
  slug: "receipt-log-shards-fleets-high-volume-stamping",
  title: "Receipt log shards and fleets: more stamps, receipts you can still find",
  seoTitle: "Receipt log shards and fleets for high-volume stamping | VERNOT",
  description: "How VERNOT Cloud spreads a high-volume account over several tamper-evident receipt logs, why each log needs its own key, and how receipts stay checkable offline.",
  summary: "Why each receipt log shard has its own key, how fleets keep receipts findable, and what sharding does not fix.",
  date: SITE.postDate,
  tldr: `<p>One receipt log is one serial queue, so a very busy account can outgrow it. VERNOT Cloud can spread an account over up to seven logs, called shards. Each shard has its own signing key, because a verifier finds a log by key. Keys are grouped into fleets, each pinned to one shard, so a receipt is always easy to find and still verifies offline.</p>`,
  faq: [
    ["Why does every shard need its own key?", "A verifier picks the log whose key matches the receipt's log id, then checks the origin. Two shards with one key share a log id, and every shard after the first fails with bad_checkpoint. We found this by testing offline verification, and one key per shard fixes it without changing the format."],
    ["Does sharding change existing receipts?", "No. Shard 0 is the log every account already uses, with the same address and log id. Receipts on other shards have an s<n>/ prefix in their address."],
    ["Will it make stamping faster?", "Only if the single log is the bottleneck. A preview load test showed the whole stamp path, including signing, also limits the rate, so measure before relying on a number."],
    ["Can an agent turn this on?", "No. An agent can ask for a fleet or higher limits through the hosted MCP server. An account owner confirms a fleet and staff decide limits."],
  ],
  body: `
<h2>The problem</h2>
<p>A receipt log signs one stamp after another so the order is never in doubt. That is the point of it, and also its limit: one log is one queue. An account with a very high stamp rate can fill it.</p>
<h2>Shards, one key each</h2>
<p>VERNOT Cloud can run up to seven logs for an account, called shards. Shard 0 is today's log and does not change. Every other shard has its own ML-DSA-44 signing key and its own origin. The keys have to differ: a verifier selects the log by the log id taken from its key and then requires the origin to match, so two shards sharing a key would collide on the log id and all but the first would fail to verify. Each shard also gets its own checkpoint and consistency proofs, and all of them check offline with <code>vernot verify</code>.</p>
<h2>Fleets keep receipts findable</h2>
<p>A fleet is a named group of API keys, pinned to one shard for life. You always know where a fleet's receipts are, and the account's shard index lists every shard with its origin, log id and this month's count. A receipt on shard 2 is at <code>/api/vernot/receipts/s2/17</code>; shard 0 addresses stay as they are.</p>
<h2>Your agent can ask, a person decides</h2>
<p>The hosted MCP server can list fleets, read the shard index and fetch a receipt. Two optional tools let an agent ask for a fleet or higher limits. An owner confirms a fleet in the dashboard and staff decide limits, so an agent never raises its own ceiling.</p>
<h2>What it does not fix</h2>
<p>Shards help when the single log is the limit. A load test on a preview showed that the signing step is shared and slow too, so we do not publish a throughput number for shards until it is measured on the real path. Read <a href="${SITE.cloud}/fleets.html">Fleets and receipt log shards</a> for the account side.</p>`,
},
] : [];
