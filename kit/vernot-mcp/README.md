# VERNOT MCP server

Post-quantum signing and encryption for agent messages, as four MCP tools. Your agent signs
what it sends, checks what it receives, and refuses anything tampered with, stale or replayed.
Keys stay on your machine and no tool makes a network call.

| Tool | What it does |
|---|---|
| `vernot_check` | Checks a message against the VERNOT rules before signing. |
| `vernot_sign` | Signs for one recipient with ML-DSA-44 (NIST FIPS 204), as VERNOT-NQ version 2. Returns base64 wire bytes and your public key. |
| `vernot_encrypt` | Signs, then encrypts to one recipient with X-Wing (X25519 + ML-KEM-768) and AES-256-GCM. |
| `vernot_verify` | Verifies (and decrypts) a message. Refuses tampered, stale or replayed messages and returns nothing from them. |

Resource `vernot://keys/public` holds the public keys you share with others.

The same package also wraps any existing MCP server with no code changes and keeps a signed
trail of every tool call: see [WRAP-ANY-SERVER.md](WRAP-ANY-SERVER.md) (`run`, `trail`, `demo`).

Also listed on the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=dev.vernot) as
`dev.vernot/mcp`, and on Glama, where you can browse the tools and check the server's quality score:

[![VERNOT MCP server on Glama](https://glama.ai/mcp/servers/cipherandrowhq/vernot-protocol/badges/score.svg)](https://glama.ai/mcp/servers/cipherandrowhq/vernot-protocol)

## Quickstart (5 minutes)

### 1. Add the server (1 minute)

Needs Node.js 20.19 or newer.

**Claude Code**

```sh
claude mcp add vernot -- npx -y @vernotprotocol/mcp
```

**Claude Desktop, Cursor, Windsurf and other clients** that take a JSON config
(`claude_desktop_config.json`, `.cursor/mcp.json`, ...):

```json
{
  "mcpServers": {
    "vernot": { "command": "npx", "args": ["-y", "@vernotprotocol/mcp"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "vernot": { "type": "stdio", "command": "npx", "args": ["-y", "@vernotprotocol/mcp"] }
  }
}
```

Restart the client. It should list four `vernot_*` tools.

### 2. Get your keys (1 minute)

Ask your agent:

> Read the resource vernot://keys/public.

You get `signing_key_id`, `signing_public_key_b64` and `encryption_public_key_b64`. There is
nothing to set up: the server makes the keys the first time any tool or this resource needs
them, saves them in `~/.vernot` (mode 0600; set `VERNOT_HOME` to move them), and uses the
same keys from then on. The signing key is in `identity.json`, the same file and key that
`npx @vernotprotocol/mcp key` prints and the VERNOT SDKs read; the encryption key is in
`keys.json`. Share the public values. The secret keys never leave the
file, and no tool returns them. No account or API key is needed: every tool runs locally.

### 3. Sign a message (1 minute)

> Use vernot_sign to sign an agent_message saying "Order 40 units of SKU 1182 at $12.50",
> addressed to my own signing_key_id.

The answer holds `envelope`: the signed message in the spec 6.3 envelope
(`{vernot: 1, format, key_id, wire}`), the same shape the VERNOT SDKs send and accept, so an SDK
peer can verify it as is. `wire_b64` holds the same bytes as plain base64. In real use you
address it to the other agent's `signing_key_id`, and only that agent accepts it.

### 4. Verify it, then try to replay it (1 minute)

> Use vernot_verify on that envelope.

You get `verified: true` and the message. Ask again with the same wire and you get
`verified: false` with `reject_reason: replay`. Change one character of the wire and it is
refused too, with no message fields returned. `vernot_verify` also takes an envelope from a
VERNOT SDK peer, or raw `wire_b64`. Reject reasons are the spec's codes (`key_unknown`,
`bad_signature`, `stale`, `replay`, ...).

### 5. Encrypt to another agent (1 minute)

> Use vernot_encrypt to send "Gate code 4471" as an agent_message to
> encryption_public_key_b64 `<their key>`.

Only the holder of that key can read it, and `vernot_verify` on their side checks your
signature as it decrypts.

## Optional: VERNOT Cloud for your user

Off by default; the four tools above never touch the network. Set `VERNOT_CLOUD=1` (or `VERNOT_API_KEY`) in the
server's env and the Cloud tools appear. Four get an agent's user onto VERNOT Cloud:

- `vernot_cloud_prices`: plans and prices, or an exact Enterprise quote.
- `vernot_cloud_signup`: emails your user a sign up link. Only they can click it.
- `vernot_cloud_upgrade`: prepares Enterprise, pay as you go, the badge or a review. The account's owners get an
  email and confirm and pay in the dashboard. An agent never accepts terms or pays.
- `vernot_cloud_upgrade_status`: what the owners did with it.

The API key comes from `VERNOT_API_KEY` (set it in the client's config, never in the chat); no tool takes or returns
one. The same steps as commands: `npx @vernotprotocol/mcp cloud signup|prices|upgrade|status|withdraw`.

## Optional: receipt links

The same opt in (`VERNOT_CLOUD=1` or `VERNOT_API_KEY`) also lists three tools so an agent can send a stamped record to a partner and see who got it:

- `vernot_receipt_link_create`: takes a record bundle (the JSON `vernot stamp` writes, as a path or the object), with
  `owner_domain`, `note` and `expires_days` if you want, and returns `url`, `id` and `expires_at`. With `footer: true`
  it also returns an email footer (`html` and `text`). The bundle is encrypted on your machine; VERNOT Cloud stores
  only ciphertext. The url carries the link key after the #, because it is meant to be shared.
- `vernot_receipt_link_status`: who acknowledged a link and when, with the names they typed, decrypted with the key
  in the url.
- `vernot_receipt_link_list`: every link the account made, with acknowledgement counts.

The partner opens the url on vernot.dev, checks their own copy in the browser and can click Acknowledge. That is free
and needs no account. The API key comes from `VERNOT_API_KEY` (set it in the client's config, never in the chat); no
tool takes or returns one.

## Limits today

- `vernot_verify` trusts only senders you pinned yourself (and this machine's own key):
  `npx @vernotprotocol/mcp peer add <key_id> <public_key>`, with both values from the sender
  over a channel you trust. A key the model passes in only picks among the pinned ones, so a
  prompt-injected key gets `key_unknown`. Pinning is a command, not a tool, on purpose.
  If a sender's key is lost or stolen, `npx @vernotprotocol/mcp peer remove <key_id>` drops
  the pin; the next `vernot_verify` call refuses that key.
- Seen message ids are kept in `~/.vernot/replay-tools.log` (mode 0600), so a restarted server
  still refuses a replay. Every server process on the same `VERNOT_HOME` (one per client
session is normal) shares that file under a lock, so a message one session accepted is a
replay in every other.
- Message types: `agent_message`, `agent_output`, `tool_call`, `tool_result`, `task_request`,
  `task_result`, `handoff`, `approval_request`, ... (spec §5.1).

To sign inside your own MCP client or server code instead, use the SDK's one-line
`withVernot` transport wrapper (package `@vernotprotocol/sdk`).

## Develop

```sh
npm ci
npm test         # starts the server from source over stdio and round-trips every tool
npm run build    # dist/server.js: the reference code bundled, npm dependencies external
npm run smoke    # packs it, installs the tarball in an empty project, drives the binary
```

Spec: `docs/spec/VERNOT-SPEC.md`. Apache-2.0.

## More

- [VERNOT Protocol](https://vernot.dev): spec, SDKs, quickstart and FAQ (post-quantum message authentication for AI agents).
- [VERNOT Cloud](https://cipherandrow.com): the optional hosted key registry, stamps and receipt log, by Cipher & Row.
