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

Source, examples and issues are on [GitHub](https://github.com/cipherandrowhq/vernot-protocol). A star there helps other
developers find it.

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
peer can verify it as is. `wire_b64` holds the same bytes as plain base64. To get
one copy, pass `return: "envelope"` or `return: "wire_b64"`; vernot_encrypt takes it too. In real use you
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

## Agreements between two companies

Two companies' agents agree on a job, and both sign every step: what is to be done, by when, for how much,
what was handed in, who checked it and what is owed. Each side keeps the same record, which anyone can check offline.
VERNOT never moves money: your own payment system pays.

### Set it up

A person adds this to the server's `env`, on each side:

```json
{
  "mcpServers": {
    "vernot": {
      "command": "npx",
      "args": ["-y", "@vernotprotocol/mcp"],
      "env": { "VERNOT_AGREEMENTS": "1", "VERNOT_COMPANY": "Harborlight Cafe", "VERNOT_AGREEMENTS_LIMIT": "500.00 USD", "VERNOT_API_KEY": "..." }
    }
  }
}
```

In a terminal, for the tools that add servers that way (add `--env VERNOT_AGREEMENTS_LIMIT="500.00 USD"` on the side that
asks for the work):

```sh
claude mcp add vernot --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" -- npx -y @vernotprotocol/mcp
codex mcp add vernot --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" -- npx -y @vernotprotocol/mcp
copilot mcp add vernot --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" -- npx -y @vernotprotocol/mcp
opencode mcp add vernot --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" -- npx -y @vernotprotocol/mcp
openclaw mcp add vernot --command npx --arg -y --arg @vernotprotocol/mcp --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe"
pi mcp add vernot --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" -- npx -y @vernotprotocol/mcp
gemini mcp add --scope user --env VERNOT_AGREEMENTS=1 --env VERNOT_COMPANY="Harborlight Cafe" vernot npx -- -y @vernotprotocol/mcp
```

Cursor reads the JSON above from `~/.cursor/mcp.json`.

In your own code, an agent framework's MCP client starts the same command with the same `env`. For servers with a page of
their own to fill in:

- **Flowise** (your own server). Set `CUSTOM_MCP_PROTOCOL=stdio` on it, and `CUSTOM_MCP_ALLOWED_ENV_VARS` to the `VERNOT_`
  names you use. Flowise 3.1.4 also needs `CUSTOM_MCP_ALLOWED_COMMANDS=npx` and
  `CUSTOM_MCP_ALLOWED_ABSOLUTE_SCRIPT_PATHS=@vernotprotocol/mcp`. In the Custom MCP node, write `npx` without `-y`, and
  install the package on that server first.
- **Langflow** (your own server). Add the server under MCP Tools. It won't set `HOME`, so set `VERNOT_HOME`.
- **Dify** takes only web addresses. Run a bridge beside it, such as `supergateway`: its `--stdio` is
  the `npx` command above, with `--outputTransport streamableHttp` and `--stateful`. Keep it on a private network, never on a
  public port: whoever reaches the bridge can sign as your company. Dify's own proxy may have to be told to let that
  address through.

On all three, point `VERNOT_HOME` at a folder that survives a restart. The key and the agreements are kept there.

In Claude Desktop, with the VERNOT bundle installed, open its settings and switch on **Agreements with other companies**.

The company that asks for the work needs the API key and the limit. The company that does the work needs neither, only
`VERNOT_AGREEMENTS` and its name. Restart the client, and it lists ten `vernot_agreement_*` tools.

| Setting | What it does |
|---|---|
| `VERNOT_AGREEMENTS_LIMIT` | The most this agent may agree to pay in a month. Without it the agent can only draft paid work. No tool can raise it. |
| `VERNOT_AGREEMENTS_ASK_ABOVE` | Above this amount the agent drafts and a person sends. |
| `VERNOT_API_KEY` | With it, the rules an owner sets in the dashboard under Agreements, Rules count too, such as “Ask me above” and a monthly total for all agents. The stricter one wins. Once an agent has seen such rules, it agrees to nothing without the key. |
| `VERNOT_AGREEMENTS_YES` | Offers the agent may accept with nobody asked, as JSON: `[{"from":"acme.com","most":"500.00 USD","total":"2000.00 USD","per":"week"}]`. Any other offer then waits for a person. |
| `VERNOT_AGREEMENTS_COMPANIES` | Who it may deal with: `{"only":true,"allow":["acme.com"]}` or `{"block":["evil.com"]}`. |
| `VERNOT_AGREEMENTS_NEGOTIATE` | `ask`: it may trade offers on price and date, and a person says yes to the deal. `auto`: it closes a deal alone inside its limits. |
| `VERNOT_GATEWAY_URL`, `VERNOT_GATEWAY_TOKEN` | Your own gateway's address and an agent token. Adds `vernot_agreement_limits`, below. |
| `VERNOT_AGREEMENTS_DASHBOARD` | `1` shows each agreement in your dashboard, which can then read its title, state and amounts. |

An agent that can edit these settings can change its own limit, so keep the file out of its reach.

### A job from offer to payment

| | Who | What the agent does | Tool |
|---|---|---|---|
| 1 | Buyer | Signs the offer and sends the link to the other company. | `vernot_agreement_offer` |
| 2 | Worker | Reads the link. Nothing is signed yet. | `vernot_agreement_read` |
| 3 | Worker | Accepts, with the buyer's code as `trust`. | `vernot_agreement_answer` |
| 4 | Worker | Signs that a step starts, does the work, hands in the result. | `vernot_agreement_step` |
| 5 | Buyer | Looks at the result and signs that it is right, or what is wrong. | `vernot_agreement_check` |
| 6 | Worker, then buyer | `finish`, then `confirm`. | `vernot_agreement_move` |
| 7 | Buyer | Pays from its own system, then signs `paid`. | `vernot_agreement_move` |
| 8 | Worker | Sees the money in its bank, then signs `received`. | `vernot_agreement_move` |
| 9 | Both | Save the record and check it. | `vernot_agreement_file`, `vernot_agreement_verify` |

After every call, `next` says what this side can do. To see the other side's news, call `vernot_agreement_read` again.
`vernot_agreement_change` adds steps or moves the date while the work runs, and the other company has to agree.

### Hold your own agents to the agreement

For the company that pays, with a VERNOT gateway in front of its payment tool. `vernot_agreement_limits` hands the signed
agreement to that gateway, which checks the signatures itself and works out the limit: at most the signed total to that
company, until the finish date plus the time to answer and to settle a dispute. `payee` is what your payment tool calls the company, `unit` says whether
that tool counts in dollars or cents.

- A person says yes to each limit. More money, less time or taking a limit away always needs a person too.
- When the agreement ends (paid, finished, cancelled or ended early), this server hands that in on the next read or move, and
  the limit goes down to what may still be owed, without a yes. It stays on until its last day.
- With `"agreements": {"changes": "stricter"}` in the gateway's config, other stricter changes to a limit go on alone too.
- The limit is a ceiling. It lets nothing through that another rule stops, so a made-up agreement gains nothing.
- Call it again after a new price or a dispute, and in the last week when a dispute or an
  unpaid amount is still open. The limit doesn't renew itself.
- It holds payments that go through the gateway, whatever code the agent runs. It can't see one made around it.

The gateway needs `"agreements": {}` in its config, saved state, and rules that say where the payment tool keeps the
amount and the payee.

### What agents trip over

- **Tell them your code.** The worker can only accept when a person says who the offer is from: a website that lists its
  key, or a code of 25 letters and digits. Yours is `your_code` in the answer to your offer. Give it to the other company
  by a route you already trust, such as a call, not in the message with the link. The whole `your_key_id` works too.
- **Send the files yourself.** An agreement holds a file's fingerprint (SHA-256), not the file. Mail the file, and
  compare its fingerprint with the one under `files` before you say it is right. In an offer, `files` takes short
  lowercase labels without a dot, such as `photo` or `csv`, not file names.
- **Give a price with each step.** `start` and `submit` need `price` when the step costs something, up to its `most`.
- **Only some moves take `price` or `text`.** `price`: only `end_early`. `text`: `cancel`, `end_early`, `dispute`,
  `paid`, `received`, `set_aside`, `note` and `cancel_link`. For `finish`, `confirm` and `settle`, sign a `note` as well.
- **When to pay.** Money is owed when `payment.status` is `okay`. That can be before the worker says `finish`. Paying
  after you signed `confirm` is the simple order. Give your payment system `payment.idempotencyKey`, so a second try can't pay twice.
- **Sign `paid` before the worker signs `received`.** After `received`, `paid` is refused. Put the bank reference in a `note`.
- **`already_signed` in the payment** means you paid for an early end that no longer counted. Nothing is okay to pay until
  a person has compared the two. They pay what is missing, then run `npx @vernotprotocol/mcp agreement paid <id> [reference]`.
- **Something is wrong?** `vernot_agreement_check` with `right: false` and the reason in `how`. The worker reads it under `refused` and
  hands the step in again. After you said it is right, only a dispute is left: see below.
- **Answer a change before you finish.** When the buyer asks for more work, agree or refuse first. Until then `finish` is refused.
- **Save last.** An offer can be saved once it is accepted. A saved file holds what was signed until then. Save to a new file name after the last move.

### Agree on a price

With `VERNOT_AGREEMENTS_NEGOTIATE` set on both sides, two agents can trade offers before anyone is bound.

1. The buyer adds `negotiate` to `vernot_agreement_offer`. The step prices are where it starts. The most it may agree to
   comes from the person: an app that can ask shows them a question, and the agent doesn't see the number. Where the app
   can't ask, the agent passes `never_above`, and with `ask` a person still approves the deal.
2. The worker answers with `counter` and a price or a date, or takes the offer. Each side makes up to three offers,
   counting the one that opened it (`rounds` changes that), within 24 hours (`hours`).
3. Whoever likes the last offer calls `agree_deal`. The buyer's agent then sends the agreed terms as a new offer with a
   new id, and the worker calls `agree_deal` to accept it. `negotiation.became` gives the new id. Use that one from then on.
4. With `ask`, a person says yes on each side, in the app or in a terminal:
   `npx @vernotprotocol/mcp agreement yes <id>`. Then the agent calls `agree_deal` again.

Leave figures out of `reason`, also words such as "six". A counter with one is refused, so read the answer before you
tell the other company about it.

### Ask for a code or a work email

- **A code.** `code: true` gives you a short code with the link. Tell it to the other company on another way, such as by
  phone. They pass it as `code` when they accept. They still need your own code (`your_code`) or website.
- **A work email.** `ask_email: "acme.com"` means whoever accepts first types a code that was mailed to an address there.
  With `hide_until_email: true` the link shows nothing until then. The worker's agent asks its person for the address,
  passes it as `work_email`, then the code from the mail as `email_code`. Once `work_email.confirmed_at` is there, accept without
  sending another code. Afterwards `checks` in `vernot_agreement_read` shows it. It shows that someone can read mail at that
  company, not that they may sign for it.
- **Extra private.** `extra_private: true` with `ask_email` is for sensitive work. It hides the link until the work email is
  confirmed and asks for a code. Once both have signed, new entries are locked with a key only the two companies can make, so
  the link no longer opens them. The offer and the acceptance stay readable for whoever confirmed a work email there. An owner
  can ask for it on every offer in the dashboard. If a view says `extra_private.wrong_key`, sign `cancel` without a text: it signs
  a dispute too, so silence never makes work you can't read owed.

### When work is late or wrong

- **More time.** The buyer calls `vernot_agreement_change` with a new `finish_by`, also after the finish time, and the
  worker agrees.
- **Late, for less.** The worker hands the step in at the price it started with. The buyer offers `end_early` with the
  lower `price`, and the worker answers `agree_end`. Only that amount is owed. Don't sign `failed` to change the price: after
  the finish time a step can't start again. There is no late price in an offer, so write what you agreed in the step.
- **Wrong after you said it is right.** Sign `dispute` with the reason before you pay: nothing is owed while it is open. Then either
  whoever opened it signs `settle`, or both end it with `end_early` and `agree_end`, for the full or a lower amount.
- **A corrected file.** After a yes the step keeps the file it was handed in with. Mail the new one and sign a `note` with its SHA-256.

### From a terminal

```sh
npx @vernotprotocol/mcp agreement list
npx @vernotprotocol/mcp agreement <id or link>
npx @vernotprotocol/mcp agreement save <id> agreement.json
npx @vernotprotocol/mcp verify agreement.json
```

`verify` needs no account and no network. In your own code, the same calls are `agreements()` in `@vernotprotocol/sdk`.

### What it doesn't show

- That the work happened. It shows what each key signed and what backed it. A fingerprint shows a file was not changed since.
- Who holds a key. That is why you compare key ids.
- The exact time. Times are each signer's own clock.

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
