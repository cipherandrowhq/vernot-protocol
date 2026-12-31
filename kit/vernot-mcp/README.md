# VERNOT MCP server

Post-quantum signing and encryption for agent messages, as MCP tools. Your agent signs
what it sends, checks what it receives, and refuses anything tampered with, stale or replayed.
Keys stay on your machine, and these four tools never make a network call. Connect
[VERNOT Cloud](#see-and-stop-your-agents-vernot-cloud) and the same chat can show your agents and stop one.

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
claude mcp add --scope user vernot -- npx -y @vernotprotocol/mcp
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

Restart the client. It should list eight `vernot_*` tools: the four above, and four for
VERNOT Cloud that do nothing until you ask for them.

### 2. Get your keys (1 minute)

Ask your agent:

> Read the resource vernot://keys/public.

You get `signing_key_id`, `signing_public_key_b64` and `encryption_public_key_b64`. There is
nothing to set up: the server makes the keys the first time any tool or this resource needs
them, saves them in `~/.vernot` (mode 0600; set `VERNOT_HOME` to move them), and uses the
same keys from then on. The signing key is in `identity.json`, the same file and key that
`npx @vernotprotocol/mcp key` prints and the VERNOT SDKs read; the encryption key is in
`keys.json`. Share the public values. The secret keys never leave the
file, and no tool returns them. No account or API key is needed for the four tools above: they run locally.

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

## See and stop your agents (VERNOT Cloud)

Ask your agent:

> Connect VERNOT Cloud, then show my agents.

It gives you a link and a code. Sign in or sign up free, check that the page shows the same code, pick Live or Test and press Approve. The page lists what
approving does: it makes an API key, adds this chat as an agent, signs one test message and makes its first receipt. That
receipt counts as 1 in your plan, or is free on Test, and the message stays on your computer. To connect without the agent and the receipt, say so
before you open the link. There is no setting to edit and no key to copy. The key is saved for your user on this computer, lasts 90 days, and is never shown in the chat. Then you can say:

| You say | Tool | What it does |
|---|---|---|
| "Show my agents" | `vernot_list_agents` | Which agents are active or stopped, their last receipt and this month's calls. Ask for one by name in a long list. |
| "Stamp this file" | `vernot_receipt_create` | Reads the file here, signs its name and fingerprint, and gets one receipt. The record is saved beside the file. Several files can share one receipt. |
| "Make a receipt for this order" | `vernot_receipt_create` | Signs the message and gets one receipt, which counts in your plan. `vernot_sign` alone makes no receipt. |
| "What needs my approval?" | `vernot_held_calls` | Calls your gateway held for a person, and where to decide. |
| "Why was that blocked?" | `vernot_why_blocked` | The reason in plain words, and who can change it. |
| "What are my limits?" | `vernot_limits` | Receipts used against the limit, charges so far, and each gateway's guard and firewall. |
| "Stop billing-bot" | `vernot_stop_agent` | Its receipts are refused within about a minute, and a linked gateway refuses its calls. |
| "Lower my limit to 50,000" | `vernot_lower_limit` | Lowers the monthly receipt limit, on pay as you go and Enterprise. |

An agent can stop another agent and lower a limit. Starting one again, raising a limit, approving a held call and
paying are for a person, in the dashboard or on your gateway.

Every answer names the account and the side, such as `"on_account": "\"Northwind\" (Live)"`, so two connections on two accounts are
easy to tell apart. Connecting does not protect your agent: it says "connected, but not protected yet" until the agent's calls
go through a gateway, and offers to set one up.

`vernot_receipt_create` sends a fingerprint and the signature, never the message, and saves the message with its receipt in
`~/.vernot/receipts`. Keep that folder: VERNOT Cloud cannot give the message back.

A stamped file never leaves your computer. Its record, `<file name>.vernot-record.json`, is the one `vernot stamp` makes: keep it with
the file, and anyone can check both with `vernot verify record` from `@vernotprotocol/sdk`. Stamping an unchanged file again gives
back the receipt it has and counts nothing.

Before you connect, only `vernot_cloud_connect`, `vernot_gateway_setup`, `vernot_cloud_signup` and `vernot_cloud_prices` are listed. Nothing is
sent until one of them is called. For a server with no person at it, set `VERNOT_API_KEY` in its env. `VERNOT_CLOUD=1`
lists every Cloud tool from the start, and `VERNOT_CLOUD=0` hides them all.

### Set up a gateway

The VERNOT Cloud gateway sits between an agent and its tools. It applies your rules, holds calls for your approval and
refuses the calls of an agent you stopped. Only calls sent through it are covered. You need a VERNOT Cloud account and
Node 22.13 or newer.

Say "set up my gateway" in your coding agent, or run this in a terminal:

```bash
npx -y @vernotprotocol/mcp@latest gateway
```

1. You name the gateway, and say which tool it goes in front of. Without a tool it starts with a practice bank that moves
   no money.
2. You get a link and a code. The page lists what will be downloaded and changed. An owner or admin of the account
   approves it there. Nothing is downloaded before that.
3. The gateway program is downloaded from VERNOT Cloud and its SHA-256 is checked before it runs. It gets its own folder
   in `~/vernot-gateways`.
4. It is set up, linked and started. A test agent is stopped, and the gateway has to refuse its next call.

The last line says `Gateway linked, stop tested`, or what is missing.

You can run several on one computer. Each has its own name, folder, port and key, and its limits count only the calls
that go through it. Rename one in the dashboard, under Agent controls. The gateway is part of VERNOT Cloud: it is not in
this package and is not open source.

For a script: `gateway --name Office --tool bank=https://bank.example/mcp --wait`. All options: `npx -y @vernotprotocol/mcp@latest help`.

### Plans, keys and receipts

Four tools are about the plan:

- `vernot_cloud_prices`: plans and prices, or an exact Enterprise quote.
- `vernot_cloud_signup`: emails your user a sign up link. Only they can click it.
- `vernot_cloud_upgrade`: prepares Enterprise, pay as you go, the badge or a review. The account's owners get an
  email and confirm and pay in the dashboard. An agent never accepts terms or pays.
- `vernot_cloud_upgrade_status`: what the owners did with it.

Two register this machine's signing key, so its messages can be stamped. No person is needed: the API key must have
the keys permission.

- `vernot_key_register`: sends the public key and a signed proof. `custody` says where the key is held (a KMS, an HSM,
  a phone's secure chip or a TPM). Without the maker's proof it is recorded as your own statement; with one it is checked.
- `vernot_key_custody_challenge`: the 32 bytes to give the phone or TPM before you register.

One checks anyone's key, and needs no API key:

- `vernot_key_custody_check`: where a key is held, whether the maker's proof was checked, and whether the public log
  holds that check. The registry's signature and the log's proof are verified on your machine.

The API key comes from `VERNOT_API_KEY`, else from the sign in above. Never put one in the chat: no tool takes or returns
one. The same steps as commands: `npx @vernotprotocol/mcp cloud signup|register|challenge|custody|prices|upgrade|status|withdraw`.

### Set up your own agent

In the folder of your agent's project, ask your coding agent to run this, or run it yourself:

```sh
npx -y @vernotprotocol/mcp@latest setup --add
```

It makes a signing key for the agent on this machine and shows a link and codes. Sign in or sign up free, compare the check
code and approve in the browser. Run the same command again and it finishes: it installs the VERNOT package and adds a
helper file. Then it says which lines to put in your agent's own code. It does not change that code itself.

| Command | What it does |
|---|---|
| `setup` | The key and the approval only. `--name <agent>` picks the name, `--no-browser` prints the link without opening it. |
| `setup <code>` | Finishes a setup your coding agent or a teammate started in VERNOT Cloud. It says whose account it is first. |
| `add` | Adds an agent that is already set up here to this project. |
| `host <github\|vercel\|fly\|file>` | Stores the agent's two secrets where it runs. They are not shown. |
| `renew` | A new key for an agent, under the same name. One approval. The old key works for up to 7 more days, and old receipts stay valid. |
| `live` | Takes a test agent live, under the same name. One approval. The test agent stays. |
| `update` | Gets the newest VERNOT package for the project you are in, npm or Python, and says which version it had. Run it as `npx -y @vernotprotocol/mcp@latest update`. |
| `check` | Is your own agent sending receipts? Says when its key is about to end, or its VERNOT package is out of date. |
| `receipt` | Sends one test receipt. Only a hash of the message is sent, unless your account asks for full messages. |

Keys are kept in `~/.vernot/agents` and never printed. A live agent waits until a person approves it in the dashboard. The
API key it saves lasts 90 days and renews by itself while your agent uses it. The signing key ends after 180 days.
VERNOT Cloud emails you before that, and `renew` makes the next one.

## Optional: receipt links

Once you are connected, three more tools let an agent send a stamped record to a partner and see who got it:

- `vernot_receipt_link_create`: takes a record bundle (the JSON `vernot stamp` writes, as a path or the object), with
  `owner_domain`, `note` and `expires_days` if you want, and returns `url`, `id` and `expires_at`. With `footer: true`
  it also returns an email footer (`html` and `text`). The bundle is encrypted on your machine; VERNOT Cloud stores
  only ciphertext. The url carries the link key after the #, because it is meant to be shared.
- `vernot_receipt_link_status`: who acknowledged a link and when, with the names they typed, decrypted with the key
  in the url.
- `vernot_receipt_link_list`: every link the account made, with acknowledgement counts.

The partner opens the url on vernot.dev, checks their own copy in the browser and can click Acknowledge. That is free
and needs no account. No tool takes or returns the API key.

## Optional: proof packages

Once you are connected, there are two tools for a dispute, so an agent can put the evidence together without a person:

- `vernot_proof_package_make`: asks VERNOT Cloud for the receipts you name (or a date range), the keys and the outside
  timestamps, adds the signed messages and files from folders you point it at, and writes one zip with a plain-English
  cover page. Your messages and files stay on your machine. A receipt with no message beside it shows as a fingerprint
  only.
- `vernot_proof_package_check`: checks such a zip and says what it shows. It also takes an audit pack from the
  dashboard, or the folder where scheduled audit exports arrive.

The other side needs no account: they run
`npx -p @vernotprotocol/sdk vernot verify-pack package.zip`.

Two more date any file from this machine, with no VERNOT account:

- `vernot_file_anchor_make`: sends only the file's SHA-256 to public time-stamp authorities and to OpenTimestamps
  (Bitcoin), and writes `<file>.anchor.json` next to it. Call it again with `finish: true` some hours later for the
  finished Bitcoin proof.
- `vernot_file_anchor_check`: checks a file against its record, offline, and says when it existed.

The date shows the file existed by then. It does not show who made it. The same from a terminal:
`npx -p @vernotprotocol/sdk vernot anchor report.pdf`.

## Optional: scheduled audit exports (Enterprise)

Two more tools come with it:

- `vernot_audit_exports_status`: how often exports go, where, whether the last one worked and what is next.
- `vernot_audit_export_send`: sends past days once, to the destination an owner or admin set in the dashboard. An agent
  cannot choose or change where exports go.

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
