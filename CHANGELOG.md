# Changelog

All notable changes to this repo. Versions follow [Semantic Versioning](https://semver.org);
until 1.0 a minor version may change the API.

## 0.8.0

No wire format changes. Messages signed by 0.7 and 0.8 check out with each other.

### Changed

- **A receiver now learns that a delegation was cancelled, without any setup** (spec 12.8.1; Node, Python and the
  gateway). `checkMessageDelegation`, the MCP and A2A wrappers, and a gateway with `requireDelegation` ask VERNOT Cloud
  about each grant, unless you gave them your own source. No account or key is needed. This makes a network call where
  there was none. Set `grantStatus: "off"` (`grant_status="off"` in Python) to stop it. See [UPGRADING](UPGRADING.md).
  - An answer is used for 30 seconds. If VERNOT Cloud stops answering, the last answer is used until it is 5 minutes
    old, and then delegated calls are refused with `unavailable`. A grant it was never asked about is refused at once.
  - A receiver that has not reached VERNOT Cloud since it started, such as one on a closed network, works as before and
    says so once in its log. With `"every"` set by you, it refuses from the first call.
  - `"risky"` asks only for A2A messages and for calls that look like they move money or can't be undone. `"warn"` doesn't ask, and logs it once.
  - `verifyDelegation` and `verify_delegation` still make no network call.
- `registryGrantStatus` in Node gives up on a lookup after 3 seconds (`timeoutMs`) and refuses. Before, a registry that
  never answered could hold a call for as long as your `fetch` waits.
- **The gateway stays on the address of a route.** A redirect is followed only on that same address, or from `http` to
  `https` on the same host. Any other one ends the call with `redirect_refused`, and the message names the route whose
  `url` to correct. Before you update, check routes whose service redirects, for example to `www.`.
- **The gateway limits what it reads back**: 16 MiB for an answer, and 6.5 minutes for a whole answer or for silence in an
  event stream. Change them with `VERNOT_GATEWAY_MAX_ANSWER_BYTES` and `VERNOT_GATEWAY_ANSWER_TIMEOUT_MS`.
- The gateway counts IPv6 addresses in the same /64 as one client.
- The self-hosted registry (TypeScript) refuses a revocation that moves `compromised_since` later, with `invalid_request`,
  and handles revocations one at a time. Spec 12.3 and 12.4 say this more clearly.
- The replay guards in both packages warn once when the window is over 5 minutes and the seen list is only in memory.

### Added

- `control.grantStatus` in the gateway's settings file: `"every"`, `"risky"`, `"warn"` or `"off"`. Before, the packaged
  gateway had no way to check for cancelled grants, so it refused every grant with `live_status`.
- `cloudGrantStatus` and `cloud_grant_status`.
- `check_policy_async` in Python. The MCP and A2A wrappers use it, so a lookup never holds the event loop.
- **Who asked.** `connect()` and a `Trail` take `askedBy` (`asked_by` in Python): the person whose request the agent works
  on. The readable report names them beside who approved the call.
- **`connect({ redactable: true })`** (`redactable=True` in Python): what goes into and comes out of each tool is kept
  beside the signed record, so personal details can be taken out later with `redactTrail` and the rest still checks out.
  Setup's file has the same switch, `REDACTABLE`. Only records made from then on; the default does not change.
- The readable report joins a call that waited for a person with the run after the yes, also when that run is in another
  file. It says who approved it and when.
- Anything that looks like a card number is taken out of a readable summary, and out of the words of a call that waits for
  a person, before it is sent: "(looks like a card number, ends 4242)". A safety net, not a reason to put card numbers in.

### Fixed

- **A gateway that keeps its replay list in memory could accept a message a second time after a restart**, if the sender's
  clock ran up to 30 seconds ahead. It now notes such senders in a small file. In a container, put that file on a volume:
  `VERNOT_GATEWAY_AHEAD_FILE`. If it can't read the file, it waits 31 seconds before it starts.
- Long names, links, amounts and commands are read in step with their length. Some took seconds.
- The A2A wrappers and x402 helpers, in Node and Python, refuse odd or very deeply nested fields instead of raising an error.
- When signatures are required, the A2A wrappers refuse JSON they can't read instead of passing it on.
- The MCP server hides the whole of a password that holds a comma or an escaped quote.
- The gateway answers 400 to an MCP body that is not an object and to ids JSON-RPC does not allow.
- **`connect()` without a connection left no record of what the agent tried.** The tool still does not run, but the try is
  signed and kept, and its receipts go out once Cloud answers. Without a key, the try is noted in `trails/not-signed.log`.
- **Receipts that could not be sent before a program ended were lost**, also after a 429. With `connect()` and setup's file
  they wait in `trails/unsent`, and the next run sends them. The dashboard says how many are missing (`Vernot-Waiting`).
- A receipt that comes after the service was down is kept beside the trail, in `late-receipts.ndjson`, and read back with
  it, also when the next run of the program gets it. Before, the trail went on saying "pending".

## 0.7.12

### Security

- **Update if you run the gateway, or read signed JSON or agent cards from others, with the Node package.** One very long
  number in a JSON message could keep the process busy for seconds or minutes, and it was read before the signature was
  checked. Reading it now takes linear time. It was in `createGateway`, `parseSignedJ`, `parseJ`, `isCanonicalJ` and the
  agent card check, and in `@vernotprotocol/mcp` where it wraps another server. The n8n, Flowise and Activepieces packages
  were not affected.
- Broken input that raised an exception in Node or Python is now refused like any other bad message. No forged or changed
  signature was accepted in any version we tested.

### Added

- The file that `npx @vernotprotocol/mcp setup` writes for an agent saves a readable record of each run in `trails/`, with
  what the agent sent and got back. It stays on your computer and git leaves the folder out.
- On a new computer that file takes the `VERNOT_KEY` line from the dashboard (Agents, New key), for its own agent only, in
  place of stopping. A project that has the file already gets both changes when you add setup's code again.

### Changed

- Node refuses an encrypted message whose metadata holds an integer beyond 2^53 - 1, when it seals one and when it opens
  one, also one sealed by an older version. The spec says so and Python already did. Send such a number as a string.
- Where the Node and Python packages gave different answers, both now follow the spec, and the stricter answer where the
  spec was silent: impossible dates, white space in scope and action names, lengths with characters above U+FFFF, and JSON
  that is not I-JSON in grants, approvals, revocations, acceptances, key records and encrypted messages.

## Conformance suite 0.1.0

- **The conformance suite in one command**: `npx @vernotprotocol/conformance test <program or URL>` tests an
  implementation in any language, with nothing to clone. New: testing a URL, one area or case (`--only`), `show` and `list`
  for the cases, and `--timeout`. A program that hangs is given up on after three cases. `node conformance/run.mjs -- <command>`
  still works.

## 0.7.11

### Added

- **VERNOT Agreements in Python, as a witness** (`vernot.agreement_witness`). A camera, a lock or an inspector signs that it
  saw a step. Offering and accepting stay in the TypeScript package and the MCP server, which any Python framework can use.
- `JobShelf`, for hosts with no lasting disk, such as a Code by Zapier step.
- The Claude Desktop bundle asks for the Agreements settings when a person installs it.
- Set up lines for Agreements in Claude Code, Codex, Copilot CLI, OpenCode, OpenClaw, Pi and Gemini CLI, and notes for
  Flowise, Langflow and Dify.
- `vernot stamp --agent <name>` signs as an agent you set up on this computer (npm and Python). Write `live/<name>` or
  `test/<name>` when both sides have that name.
- **`vernot_agreement_limits`** in `@vernotprotocol/mcp`: the company that pays can hand a signed agreement to its own
  VERNOT gateway, which then stops payments to the other company at the signed total. A person says yes to each limit.
  When the agreement ends, the limit goes down to what may still be owed. Payments made around the gateway are not
  covered. It is listed only with `VERNOT_AGREEMENTS=1`, `VERNOT_GATEWAY_URL` and `VERNOT_GATEWAY_TOKEN` set.

### Fixed

- `vernot stamp` works right after `npx @vernotprotocol/mcp setup`. With one agent set up it signs as that agent, with
  the API key saved for its account. With several it asks which one, and never guesses. If you already have
  `~/.vernot/identity.json` and an API key, it signs with that key as before.
- The MCP server asks the chat to name the account, and Live or Test, when it tells you about a receipt.
- The MCP server reads an input sent as `null` as left out. Some frameworks, such as CrewAI, send every input.

## 0.7.10

### Added

- **VERNOT Agreements** (`@vernotprotocol/sdk`, `@vernotprotocol/mcp`; not in the Python package yet). Two companies'
  agents agree on a job, and both sign every step: what is to be done, by when, for how much, what was handed in, who
  checked it and what is owed. Each side keeps the same record, which anyone can check offline.
  - In code: `agreements()`, with `offer`, `answer`, `submit`, `check`, `move`, `wait` and `save`. A monthly limit that a
    person sets, `askAbove`, a list of companies, and offers to accept without asking are checked before anything is signed.
  - For agents: ten `vernot_agreement_*` tools in `@vernotprotocol/mcp`, off until a person sets `VERNOT_AGREEMENTS=1`.
  - In a terminal: `npx @vernotprotocol/mcp agreement` lists, shows and saves them, and `verify` checks a saved one.
  - Agents can trade offers on price and date before anyone is bound. Off by default.
  - The rules an owner sets in the dashboard, such as "ask me above" and a monthly total for all agents, count when an API
    key is set. The stricter one wins.
  - An offer can ask for a code or a confirmed work email. With `extra_private` the link stays hidden until that email is
    confirmed, and once both have signed, new entries are locked with a key only the two companies can make.
  - The company that asks for the work needs a VERNOT Cloud key. The company that does it needs no account.
  - VERNOT never moves money. The record shows what each key signed, not that the work happened or who holds a key.
  - Start with `docs/vernot/agreements/quickstart/`.
- **Stamps that wait survive a restart** (TypeScript). `new Stamper({ store: fileStampStore("./stamps") })` keeps them in a
  folder, one owner-only file each. It holds the hash request, not the message, unless you send full messages
  (`blind: false`). Python has had `JsonFileStampStore`. In both languages a stamp is now saved before its first call, and a
  new `Stamper` sends what is left without `start()`.
- **The package says when the connection drops.** One line when stamp calls stop getting any answer and one when they are
  answered again, on the console or the `vernot` logger. `onConnection` (`on_connection`) gets both instead, and
  `stamper.connection` has the current state. A queued stamp that is refused later is logged once per reason when neither
  `onError` nor `onRejected` is set.
- Receipts that arrive 5 seconds late or more say so to VERNOT Cloud (`Vernot-Late`: the seconds and one word for the
  cause), so Integration health in the dashboard can show it. Not sent from a browser.
- `vernot_sign` and `vernot_encrypt` take `return`: `"envelope"` or `"wire_b64"` sends one copy of the message instead of both,
  so the agent has less to read. Leave it out and nothing changes (`@vernotprotocol/mcp`).

### Fixed

- A "never allow" rule also stops a call whose value it can't read for certain, such as a list where a text belongs or a web
  address that programs read differently. A rule that names a host covers it under every scheme, unless the rule names schemes.
- A 403, 404 or 407 page from a company proxy or firewall no longer ends a stamp once the service has worked. The stamp waits and
  is sent again, in TypeScript, Python and the gateway.
- **A connection that goes silent no longer holds up the retries** (TypeScript, on Node 26 and Deno). Every retry used the
  same dead HTTP/2 connection: about 2 minutes on Node 26, longer on Deno. A call that gets no answer in time now moves the
  next one to a new connection. The gateway and the MCP server had the same fault.
- **Queued stamps are sent from Cloudflare Workers too** (TypeScript, with the `nodejs_compat` flag). They used to wait for
  your own `flush()`, because a Worker ends its timers with the request.
- **An outage costs an agent one timeout, not one for each stamp.** After a call that waited in vain, `stamp()` queues at
  once for 30 seconds (`evenIfDown: true` or `even_if_down=True` asks anyway). Once the service accepts a stamp again, everything
  that waited is sent at once instead of after its own delay, which could be 5 minutes.
- A new `JsonFileStampStore` file is closed to users outside your group (Python).

## 0.7.9

### Added

- **A receipt from the chat** (`@vernotprotocol/mcp`). `vernot_receipt_create` signs a message, or takes one `vernot_sign` made,
  and gets one receipt for it. Only a fingerprint and the signature are sent. `vernot_sign` still makes no receipt.
- Answers about your account name it and say Live or Test (`on_account`).
- **Stamp a file from the chat.** Say "stamp this file": `vernot_receipt_create` takes `files`, signs their names and fingerprints, and
  saves the record beside the first one, in the format `vernot stamp` makes and
  `vernot verify record` checks. The files stay on the computer.
- **Live or Test when you connect.** The approval page lets you pick. Links to test receipts open the Test side.
- `create-vernot-app --no-sign-in` skips the browser sign in and still uses a key you already have. This is what `--offline`
  did before.
- `npx @vernotprotocol/mcp test --agent <name>` moves an agent from Live to Test, as `live` does the other way.
- Setting up a gateway ends by saying that it only watches, and offers to turn protection on. It also says that receipts for
  gateway calls are off and what they use. Nothing is turned on without a yes. The gateway program has `rules --on` and
  `receipts on|off` for the same.
- Setting up a gateway suggests being asked only before payments over 500 dollars, as a command to copy or a question after your
  yes. The gateway program has `rules --on --ask-over 500` for it.
- Setup from a command says what receipts use, whether they are on or off.
- `vernot stamp` prints the receipt number and a link to it in the dashboard, in TypeScript and Python.
- `vernot verify record --get-signer`, in TypeScript and Python, reads the signer's key record from VERNOT Cloud when the trust
  file does not name that key, and checks it against the registry key there. Without it the check stays offline, and a missing
  signer now says what to do.
- `claudeSessionRecorder` (TypeScript) and `claude_session_recorder` (Python): for Claude Managed Agents, signs what a
  session reports about the tools Anthropic runs, marked `vernot.reported_by`. VERNOT can't hold those calls back.

### Changed

- **An agent on both Live and Test is never guessed.** `receipt --agent <name>` uses the side this folder's project signs as.
  When it signs as neither, nothing is sent and it asks for `live/<name>` or `test/<name>`. Before, it used Test.
- Setup says "Receipt 12 from <name> is in the dashboard, on Live" or "on Test", and the terminal says test where it said sandbox.
- **An agent hears when a person refuses its call.** The same call sent again got a new question before. Now it gets
  `approval_denied` and a text that says to stop, for 10 minutes after the no. Then it may ask again.
- A change of rules that waits for a yes shows the lines that stop and start in plain words, and the command says how long the
  yes can still be given.
- `receipts on` and gateway setup say that reading the tool list uses 2 receipts too.
- **Connecting VERNOT Cloud from a chat leaves you with an agent and a receipt.** Approving `vernot_cloud_connect` now also adds
  the chat as an agent and makes its first receipt, which counts as 1 in your plan. The approval page says so first, and
  `add_agent: false` leaves both out.
- After connecting, the chat says that the agent is not protected yet and offers to set up a gateway.
- After connecting, the chat says what to try next: stamp a file, or `npx create-vernot-app my-agent --cloud`.
- `create-vernot-app --offline` now sends nothing to VERNOT Cloud, on the first run and on every later one, even with a saved
  or set API key. Delete `.vernot/offline` in the folder to change that. Projects made earlier keep working as they did.
- A gateway asks a person before a change to its rules that lets agents do more, such as a higher limit or turning protection
  off. Stricter rules work as before. The person says yes with a passkey in the dashboard or with the approver key.
- `connect()`, in TypeScript and Python, says whether your code marks a tool as a read, so VERNOT Cloud can tell a tool
  you have already listed from a new one.
- An outside witness that answers with a rate limit is not asked again for the same checkpoint. `cosign()` can start from
  the size the witness last signed, which saves a request, and `lastSignedSizes()` finds it.
- Signing is faster in the npm packages: about 0.5 ms for an ML-DSA-44 signature in Node.js, instead of about 4 ms. They
  now use `@noble/post-quantum` 0.8.1, `@noble/curves` 2.5.2 and `@noble/hashes` 2.5.1. Keys, signatures and formats stay
  the same, and records made before still check.

### Fixed

- `vernot stamp` and `vernot snapshot pull`, in TypeScript and Python, use the API key a browser sign in saved, as
  `vernot link` already did. `VERNOT_API_KEY` still comes first. `vernot stamp` says which file the key came from and whether
  it is a Test or a Live key.
- A gateway shows one name everywhere: in the terminal, the chat and the dashboard.
- Answering a held call in the terminal: the question names the call and the amount, and only the whole word `approve` approves it.
  `y` no longer does.
- `runClaudeToolUse` and `run_claude_tool_use` no longer run a call that Claude's permission policy denied, or that still
  waits for a person.
- `connect()` with the Anthropic SDK: a person's yes now counts when Claude asks for the same call again.

## 0.7.8

### Added

- **A call leads to its own receipts.** `connect()`, in TypeScript and Python, tells VERNOT Cloud which two receipts belong
  to a call, so the dashboard opens them from the call. Only their digests are sent.
- **Signed trails for Codex, GitHub Copilot CLI, OpenCode and OpenClaw** (`vernot`, Python). Run `vernot hooks serve`, then
  `vernot hooks install codex` (or `copilot`, `opencode`, `openclaw`). It records and never blocks a call. A `HookRecorder`
  with a `Stamper` also refuses calls after a Stop in the dashboard. Tested in the real programs with a scripted model, not
  on Windows. Codex runs no hooks for tools OpenAI hosts, such as web search, so those are not in the trail.

### Changed

- Signing in from a terminal or a chat no longer asks you to type the code. The page shows it: check that it is the same
  code, then press Approve (`@vernotprotocol/mcp`, `create-vernot-app`).
- `setup` (`@vernotprotocol/mcp`) sends hashes of the VERNOT API keys saved on this computer, so the page knows whether you
  need a new one. The keys themselves are not sent.
- A witness that answers with a rate limit is asked once more, after the time it names, up to 30 seconds.

## 0.7.7

### Added

- **Your agent asks you first.** `connect()`, in TypeScript and Python, puts an agent's tools under rules you set in the
  VERNOT Cloud dashboard: do it, ask me, or never, with an amount, a limit for a day or a limit for each customer. No
  gateway. One secret, `VERNOT_KEY`, made on Get started. Without it only tools marked as reads run.
- **Block if unsure.** `new Trail(v, { stamper, blockIfUnsure: ["pay_invoice"] })` (Python `block_if_unsure`), and the same
  option on a `connect()` tool. Risky tools never run while VERNOT Cloud can't say that the agent may work. They throw
  `StopUnknownError` on a trail. Off unless you set it.
- **Set up a VERNOT Cloud gateway from a chat or with one command** (`@vernotprotocol/mcp`). Ask your coding agent, which
  uses `vernot_gateway_setup`, or run `npx -y @vernotprotocol/mcp@latest gateway`. An owner or admin approves once, then the
  gateway is downloaded, checked, started and stop tested. Gateways have names, and one computer can have several.
- **`renew`, `live` and `update`** (`@vernotprotocol/mcp`). `renew` gives an agent a new key under the same name, `live`
  takes a test agent live, and `update` gets the newest VERNOT package for your project.

### Changed

- Before a tool runs, a `Trail` with a `Stamper` asks VERNOT Cloud whether the agent was stopped, and no longer waits for
  its receipt. A Stop holds the very next call, and a normal call waits well under half a second. If VERNOT Cloud can't be
  reached within 2 seconds the tool runs, as before.
- Both packages name their version in the `User-Agent` of a request to VERNOT Cloud and say whether they hold the next action
  of a stopped agent, so the dashboard can say how a Stop reaches it. The header says nothing else.
- The A2A extensions are now named `https://vernot.dev/ext/keys/v1` and `https://vernot.dev/ext/sign/v1`. The older
  `urn:vernot:ext:` names still work.

## 0.7.6

### Added

- **Set up your own agent with one command** (`@vernotprotocol/mcp`). Run `npx -y @vernotprotocol/mcp@latest setup --add` in
  your agent's project, or ask your coding agent to. It makes the key, shows a link and codes, and after you approve in the
  browser the same command installs the package and adds a helper file. New commands: `setup`, `add`, `host`, `check` and
  `receipt`. A TypeScript or Python project works.
- **Ask for your agents in the chat** (`@vernotprotocol/mcp`). New tools `vernot_list_agents`, `vernot_held_calls`,
  `vernot_why_blocked`, `vernot_limits`, `vernot_stop_agent` and `vernot_lower_limit`. An agent can stop another agent or
  lower a limit. Starting one again, raising a limit and approving a held call stay with a person.
- **Connect VERNOT Cloud from the chat.** `vernot_cloud_connect` shows a link and a code. Approve in your browser and the
  Cloud tools appear, with no setting to edit and no key to copy.

### Changed

- The MCP server now lists `vernot_cloud_connect`, `vernot_cloud_signup` and `vernot_cloud_prices` from the start, and every
  Cloud tool on a computer that is already signed in. Nothing is sent until one is called. `VERNOT_CLOUD=0` hides them all.
- A registry refuses an `agent_id` that looks like a key id (64 hex characters).
- An API key with the permission to register keys can now also stop agents and lower the monthly limit in VERNOT Cloud.
  Starting an agent again and raising a limit still need a person.

### Fixed

- **LiteLLM, Python:** `with VernotLogger(trail=trail):` records one run, waits for LiteLLM's last reports and takes the
  logger off again. Several such loggers can follow each other in one program.
- **smolagents, Python:** running the same agent again with a new `Trail` signs to the new one only.

## 0.7.5

### Added

- **Stop in the VERNOT Cloud dashboard halts the agent**, with no gateway. A `Trail` with a `Stamper` refuses the agent's
  next tool call before the tool runs, with the code `agent_stopped`, until you press Start. Both refusals are a
  `ToolRefusedError`. In the OpenAI Agents SDK for JavaScript, wrap the tool with `trail.unlessStopped`. In your own async
  Python, use `await trail.acall(...)`.
- **Readable summaries, off unless you set them.** Give a `Trail` a `summary` function, and each receipt can carry one short
  line, such as "Paid Northside Supply $120 for invoice 1042", that your team reads in the VERNOT Cloud dashboard. The line
  is signed with the agent's key and leaves your machine. VERNOT Cloud keeps it only when an owner turned on Readable
  summaries. Leave out passwords, card numbers and personal details.
- **Voice kit 0.2.0**: `onClosed` now gives you the full record of a call, so you can prove one detail later. A failed save
  is retried, a hang up waits up to 5 seconds for a running tool, and `maxOpenCalls` also holds for Vapi and OpenAI
  Realtime.

### Changed

- **A tool call on a `Trail` with a `Stamper` now waits for its receipt**, up to 2 seconds, so a stop is noticed before the
  tool runs. If Cloud can't be reached the tool runs, and the next 30 seconds of calls don't wait. `stopCheck: false`
  (Python `stop_check=False`) keeps the old way.

### Fixed

- **A signed record could be lost when the program was killed** while its stamp was on its way. Each record is now saved
  first, in a `.pending` file beside the trail file, and moves into the trail file once its stamp is settled. `load_trail`
  and `Trail.resume` read both. Python needs no change. In TypeScript, use the new `TrailFile`: pass `onSigned: file.signed`
  and `onRecord: file.add` to the `Trail`, and read the file with `loadTrail`.
- **Queued stamps survive more failures.** A queue shared by several processes no longer loses stamps or brings back
  finished ones, a clock put back no longer freezes the queue, HTTP 408 and 425 are sent again, and `close()` reaches the
  other stamps when one message always fails. In Python a damaged queue file is put aside, and `timeout_s` limits the
  whole answer.
- **A call with an argument that has no exact JSON form is recorded.** That argument is signed as its text. A tool under a
  spending limit is still refused.
- **Files cut short.** A half written line in the spending total no longer blocks the month, and a key file appears whole
  or not at all.
- **Python: running a script twice with one trail path keeps both trails** (`trail~2.jsonl`), and a forked process gets its
  own trail.

## 0.7.4

### Added

- **A spending limit you set in the package**, with no account and no gateway: `spendLimit` in TypeScript, `SpendLimit` in
  Python. Name the tools that spend and the most for one call, a day and a month. A call over the limit is refused before
  the tool runs, with the code `spend_limit`. Put it on a function with `limit.tool`, or give it to a `Trail` to keep a
  signed record of each refusal. The total survives a restart, and Node and Python agents on one machine can share it. It
  runs inside the agent's own process, so it does not stop an agent that can edit its own code or files.
- **Your own order number or job name on a receipt**, so you can search for it in the VERNOT Cloud dashboard. Pass
  `reference` to a `Trail` to send it with each of that trail's receipts, or to `stamp` and `submit` for one receipt. It is
  sent only if you set it, and kept beside the receipt, never in it. Use 1 to 64 letters, numbers, spaces and
  `. _ : / # -`, and no names or email addresses.

### Fixed

- **Registering a key threw when the network was down** (`registerAgentKey`, `register_agent_key`). It now returns
  `status: "failed"` with the reason.

## 0.7.3

### Fixed

- **Receipts lost when a short script ended.** With `mode: "background"`, a script that ended on its own could exit with
  code 0 before its last stamps were sent, even while `trail.flush()` was waiting for them. Node and Python now stay up
  until each queued stamp has been tried once. If one is turned away (no answer, a server error, a rate limit, a key
  that stopped working) the script still ends, with the rest unsent. Call `close()` to wait for retries; it returns how
  many are left. Signed records were never affected: stamp them again to get a receipt.
- **Python: a forked process could hang** when the parent was sending a stamp as it forked. It now starts clean.
- **An error could print a secret.** An API key with a line break inside it could show up in the error of a stamp, a
  receipt link or `vernot snapshot pull`, and a damaged identity, MCP, gateway or registry key file could put part of
  its secret in the error. `create-vernot-app --cloud` could do the same with a damaged saved key. These errors now name
  the file or the setting and leave the secret out. Logging a `Stamper` in TypeScript or an `Identity` in Python no longer
  shows it either. A line break around an API key is ignored. If you have seen such an error in a log, make a new key.
- **An API key that cannot work is refused when you make the `Stamper`.** One with a space or a line break inside it used
  to fail at every stamp instead.
- **The Grok starter in Python failed on a fresh install** with `No module named 'httpx'`, because version 3 of the
  `openai` package uses `httpx2` instead. It now runs with both.
- **`vernotModel(trail)` failed type checking** as middleware for `wrapLanguageModel` in the current Vercel AI SDK. It ran
  correctly; only its types were wrong.
- **`create-vernot-app --cloud` inside a starter you already made** signs you in there, instead of making a second project
  in it. When it cannot sign in, it now says why.
- **Python hooks for Claude Code and Cursor** no longer refuse a record that is too large to sign whole, or that holds
  half an emoji or a number JSON cannot carry exactly.
- **`vernot-gateway doctor`** now warns when this machine's clock is wrong, since partners refuse messages with a time
  that is far off.

## 0.7.2

### Added

- **Six more Python frameworks**: Haystack, smolagents, DSPy, Upsonic, Instructor and Letta (`vernot.haystack`,
  `vernot.smolagents`, `vernot.dspy`, `vernot.upsonic`, `vernot.instructor`, `vernot.letta`, each with an extra of the
  same name). The first five sign before the tool or model runs, so `stamp="required"` can stop it. Letta runs its tools
  on the Letta server, so those are signed from its reply; tools your own process runs are signed first.
- **Langflow** (`vernot.langflow`): a component that sits between your tools and the Agent and signs each call.
- **KaibanJS** (`vernotKaibanTools`): signs each tool call a KaibanJS team makes.
- **New kits**: `@vernotprotocol/pi` (the Pi coding agent), `@vernotprotocol/actions` (Chatbase custom actions and Attio
  webhooks), `n8n-nodes-vernot`, `@vernotprotocol/flowise` and `@vernotprotocol/piece-vernot` (Activepieces). A plugin
  for Dify and a Chrome extension that signs the text of a chat or page are in `kit/`.
- **Register a key for batches and streams**: `registerAgentKey` takes `formats` (Python: `register_agent_key(...,
  formats=[...])`), for example `["NQ2", "SJ1", "NB", "NS"]`. Leave it out for ordinary messages.

- **The gateway accepts the key file the SDK makes**, not only the one from its own `keygen`.
- **The gateway checks the far end first.** Before the first tool call on an outgoing MCP route it confirms the other
  side checks and signs calls, so an ordinary server never runs a tool whose answer is then refused.
- **Test vectors for the core formats** in `test-vectors/vernot-v1.json`, checked by the TypeScript and Python tests.
- **An adapter for the official x402 SDK** (server extension and client fetch wrapper) in `src/vernot/x402Adapter.ts`. It is
  source only for now, not in the npm package.

### Changed

- **The ACP extension has a new name**: `ACP_EXTENSION.name` is now `dev.vernot.commerce.evidence` (was
  `vernot_evidence`), because ACP asks third party extensions for a reverse domain name. If you list the old name in a
  checkout session, change it. Payment tokens are also read from where ACP 2026-04-17 puts them.
- **A saved API key is used only with VERNOT Cloud** (or a server on your own computer). If you set `VERNOT_API_URL` to
  another address, such as a test server, set `VERNOT_API_KEY` for it too.
- **A tool's own outcome comes first.** Python's `signed_tool` now passes on a tool's own error even when recording that
  error fails; the recording problem is logged. Pass `keep_output=True` to also keep the output of a tool that worked
  when its result cannot be stamped or saved.
- **Trails keep what they signed.** An output with no exact JSON form (an integer beyond 2^53 - 1, a loop) is signed as
  its text. A stamp attempt that raises keeps its record, so the trail still verifies. In Python a failed file write
  leaves no half line and is tried again, and a call is refused while a trail saved in the background cannot be written.
- **A refused answer says the request may have run.** When A2A or the gateway refuses the other side's answer, the error
  now has `may_have_run`, so an agent checks before it retries.

### Fixed

- **`npx create-vernot-app --grok`** (TypeScript) now includes `agent.ts`. It was missing from the package.
- **Receipt log**: a stamp whose checkpoint could not be signed is never logged twice.
- **Receipts still check offline after the log's signing key is retired.**

## 0.7.1

**Upgrade if you use `vernot hooks cursor` or `vernot hooks claude-code`** (Python, 0.4.0 to 0.7.0) on a computer with a
web proxy. No wire format or signed record changes.

### Security

- **Command hooks no longer go through a web proxy.** These two hooks pass what the agent did (commands, their output,
  file edits) to the recorder on your own computer. If a proxy was set, by `HTTP_PROXY` or in the macOS or Windows
  network settings, and `127.0.0.1` was not excluded, that data went to the proxy over plain HTTP, with
  `VERNOT_HOOKS_TOKEN` if you set one, and was usually missing from the trail. They now always connect directly. If this
  was you: upgrade, change that token, and treat anything secret in those commands or their output as seen by whoever
  runs the proxy. Claude Code's HTTP hooks are set up in Claude Code itself and do not use this code.

### Added

- **`vernot stamp --register <agent name>`** (TypeScript and Python commands): adds the signing key to your
  VERNOT Cloud account, then stamps. Before, a new key was refused with `key_unknown` and the command did not
  say what to do. It now names the next step for every refusal.

### Fixed

- **A stamp whose answer is cut off is sent again** (TypeScript and Python). Before, TypeScript reported it as refused and
  Python raised an error into the agent, so a stamp that was made could be billed without its receipt arriving. The
  retry returns the same receipt and is not billed again.

## vernot-evidence 0.2.0 (Python kit)

A kit release on its own: the SDK stays at 0.7.0 and the evidence log format is unchanged.

### Added

- **Adapters for five robot platforms:** Hugging Face LeRobot (`vernot-lerobot`), NVIDIA Isaac Lab (`EvidenceEnv`), Viam
  (`ViamRecorder` and a module), Formant (`attach`) and DJI's Cloud API (`vernot-dji`). How to add each and what it cannot
  see is in `kit/vernot-evidence/PLATFORMS.md`. LeRobot, Isaac Lab and Viam were tested on their own software with
  simulated robots, Formant's SDK with a stand-in agent, and DJI on the message samples in its documents. None has run on
  a physical robot or drone.
- `seal_files` and `check_files` sign any set of files into a log and compare them with it later.

### Changed

- `EvidenceMcapWriter.add_message` returns the reference of the sample it recorded, so a decision can name it.
- `check_mcap` accepts an MCAP file cut short by a power cut when the log is `unfinished`. Everything signed must still be there.

## 0.7.0

**Before you upgrade:** `stamp: "required"` on a trail without a Stamper is now refused when the trail is made (see
Changed). Before, the tool ran and nothing was stamped.

**What follows this release:** VERNOT Cloud and vernot.dev are updated after the packages. Until then VERNOT Cloud does not
record key custody, collect receipts for `vernot pack --from/--receipts`, or run scheduled exports; each says so when you try.

### Added

- **Self-run anchoring** (`vernot anchor`, `vernot verify-anchor`; MCP tools `vernot_file_anchor_make` and
  `vernot_file_anchor_check`): date any file with outside services from your own machine. Only its SHA-256 is sent, to
  public RFC 3161 time-stamp authorities (or your own, with `--tsa` and `--tsa-cert`) and to OpenTimestamps. The check
  is offline. The Bitcoin proof rests on hashes alone, so it does not depend on an authority's RSA key; tokens signed
  with ML-DSA or SLH-DSA are accepted too, tested with tokens we made, since no public authority offers them yet. A
  record dates a file; it does not show who made it. Records are made in TypeScript; Python checks them too
  (`vernot verify-anchor`, `check_file_anchor`), with the same verdict on `test-vectors/vernot-file-anchor.json`.
- **Proof package** (`vernot pack`, `vernot verify-pack`): one zip to hand to the other side of a dispute.
  It holds receipts, the signed messages you kept, the files a stamped record lists, the keys and the
  outside timestamps, with a plain-English cover page (HTML and PDF). A message you leave out shows as a
  fingerprint only. The zip is built on your machine, and anyone can check it offline with the command.
  https://vernot.dev/verify takes it too once the site update that follows this release is live. The MCP server gets `vernot_proof_package_make` and
  `vernot_proof_package_check` (same opt in as the other VERNOT Cloud tools). Packages are made in TypeScript;
  Python checks them too (`vernot verify-pack`, `verify_proof_package`), with the same verdict on the 53 shared cases in
  `test-vectors/vernot-proof-package.json`.
- Key custody (spec 12.2.1): a registered key can say where it is held, in a KMS, an HSM, a phone's secure chip or a
  TPM, and VERNOT Cloud checks the hardware maker's proof for Android StrongBox, Apple App Attest and TPM 2.0. The
  result is signed into the key record and into receipts. `registerAgentKey({ custody })` sends it and now takes KMS
  identities too; `custodyChallenge`, `verifyAndroidCustody`, `verifyAppleCustody` and `verifyTpmCustody` check a proof
  yourself. In the MCP package: `vernot_key_register`, `vernot_key_custody_challenge`, `cloud register` and
  `cloud challenge`.
- **Checked custody in the public log** (spec 12.2.1): when a registry checks a hardware maker's proof, it adds a hash
  of the result to the log that carries its revocations, so a later change to the record shows. The entry names no key,
  agent, account or device. `lookupCustody` looks a key up and checks the record and the entry; `checkCustodyLog` and
  `checkCustodyInFeed` do it from data you hold (`check_custody_log`, `check_custody_in_feed` in Python, with the same
  result on `test-vectors/vernot-custody-log.json`). In the MCP package: `vernot_key_custody_check` and
  `cloud custody [key_id]`, no API key needed. The offline verifiers warn when a signer's checked proof is not in the
  feed; no verdict changes. Older versions skip the new entries: 0.6.0 from npm and PyPI were run against them.
- **Several approvers** (`checkApprovalQuorum`; `check_approval_quorum` in Python; spec 12.10): checks that an action
  has approvals from enough different people out of a set you name. A person counts once, whatever keys they used, one
  key with grants from several people counts once, and one denial ends it. It works on the approvals of 0.6.0; no wire format changed.
- **Python reads and writes the `Vernot-Receipt` HTTP header** (`parse_receipt_header`, `format_receipt_header`,
  `pointer_for`), as TypeScript does. The Python kit now runs every case of the conformance suite.
- 22 conformance cases for approvals by several people (`approval_quorum.check`), and `test-vectors/vernot-custody.json`
  for the key custody challenge and record.
- **Audit exports**: `vernot verify-pack` also checks an audit pack from the VERNOT Cloud dashboard, or a folder of
  scheduled exports: every receipt, and that no listed file is missing or changed. After the same site
  update, https://vernot.dev/verify takes a single audit pack too. Python does the same check (`verify_audit_pack`, `verify_audit_exports`), with the same verdict
  on the 44 shared cases in `test-vectors/vernot-audit-pack.json`. `vernot exports` and the MCP tools
  `vernot_audit_exports_status` and `vernot_audit_export_send` show how scheduled exports (Enterprise) are going and
  send past days once.
- **The checks and builders above are also functions in the npm package**, and the package now installs the `vernot`
  command (`npx -p @vernotprotocol/sdk vernot --help`): `buildProofPackage`, `verifyProofPackage`, `verifyAuditPack`,
  `verifyAuditExports`, `anchorFile`, `checkFileAnchor`, `finishFileAnchor`, and `zipStore` and `unzip` for the zip itself.
- `vernot --help` prints to standard output and exits 0, in both languages. It used to exit 2.
- The codes of the checking tools are listed in `docs/vernot/TOOL-ERROR-CODES.md`, the same in TypeScript and Python.
- **Grok on the xAI API** (`withVernotGrok`, `runGrokToolCalls`, `VernotGrokVoice` in TypeScript;
  `vernot.xai` in Python, extra `vernot[xai]`): signs each model call and each tool call of an agent
  that calls Grok directly through xAI's OpenAI compatible API (chat completions, Responses, streaming),
  and the function calls in Grok Voice events. `npx create-vernot-app my-agent --grok` makes a starter
  that runs with no key. Tested with the real `openai` clients over a mocked transport, and
  from TypeScript once on xAI's live API and Grok Voice. No wire format, signing context or error
  code changed.
- **OpenAI Realtime** in the voice kit (`openaiRealtimeSession`): signs each function call and result of a Realtime voice
  agent, runs a repeated call once, and can stamp the spoken turns and audio. Tested with scripted events in the documented
  shapes and one session on the live API over WebSocket.
- **Vercel AI SDK model middleware** (`vernotModel`, TypeScript): `wrapLanguageModel({ model, middleware:
  vernotModel(trail) })` signs each model step's answer, the tool calls it asked for and a SHA-256 digest
  of the prompt into the same trail as `vernotTools`, for `generateText` and `streamText`. It is an
  ordinary `agent_output` record: no new record kind, wire format, signing context or error code. Tested
  with 11 unit tests and the real `ai` 7.1.15 mock models, and once with a live model.
- **LangChain package** (`langchain-vernot`, Python, its own version 0.1.0): `VernotMiddleware` for LangChain
  1.x agents signs each tool call before the tool runs and each result after it. With `stamp="required"` a
  call that cannot be stamped does not run. `sign_tools` covers tools handed to someone else's agent. Tested
  with a scripted model and a stand-in stamp service, and once with a live model and the VERNOT Cloud sandbox.
- **`Stamper.submit()`** in both SDKs: queues a stamp like `stamp()` in background mode, and gives you its
  outcome (the receipt, a refusal, or `pending` when the service is down) once it has been tried.

### Changed

- **A robot or drone recording that lost messages is no longer `complete`** (`vernot-evidence`, `vernot-mavlink`; kits in
  the source tree). `report.status` is `incomplete`, and `report.clean` is false, when messages were lost or a loss
  could not be ruled out. `report.intact` answers the old question: signed to the end and nothing changed.
- **The drone proxy opens a dropped link again** instead of ending the flight, and writes the outage into the log.
  `--no-reconnect` keeps the old behaviour.
- `registerAgentKey` and `register_agent_key` pass on the service's reason and what to do next when a key is refused.
- **A 401 no longer loses stamps for an API key that was working.** They stay queued and are retried, `stamp()` returns
  `pending` with reason `invalid_api_key`, and the new `onKeyRefused` (`on_key_refused`) is called once; `onError` is
  not. Stamps for a revoked API key now wait until a new key uses the same store. A key that never worked is still refused.
- Scheduled audit exports carry a run id in their file names, so sending a day again never overwrites what is there.
- **`stamp: "required"` without a Stamper is now refused** when the trail is made (`TypeError` in TypeScript,
  `ValueError` in Python). Before, the tool ran and nothing was stamped.

### Fixed

- **The ROS 2 recorder counts messages it never received.** It reads each publisher's sequence numbers and what is left in
  the queue at close. Where the middleware or rclpy does not say (Cyclone DDS, several publishers on a topic, a
  publisher that restarted), the log says it cannot tell. Quality-of-service settings now match each topic's
  publishers. Tested on ROS 2 Jazzy with Fast DDS and Cyclone DDS.
- A clock corrected while recording (GPS or network time) is written into the log and no longer reads as tampering.
- Drone flight log: a power cut leaves an `unfinished` flight whose orders can still be listed; an order names the
  telemetry of its own vehicle when several share a link; `udp:` links take host names; `record` leaves the public
  key in `keys.json`. Also run on the PX4 simulator.
- Trails, session stamps, stamped records and the evidence log now keep the receipt when their Stamper runs in
  background mode. Before, their records said `pending` for good, although the stamps were made. With
  `stamp: "required"`, a background Stamper now waits for the receipt instead of refusing every call.
- A robot recording that joins a sensor already running reads `started_late`, with the time each topic begins. A loss
  after that still reads `incomplete`.
- Python names itself in its web requests. Python's default name is refused by some bot filters before the request
  reaches the service.
- The voice and Twilio kits wait for their stamps at hang-up, so the closing record is in the report.

## 0.6.1

### Fixed

- **Queued stamps are retried on their own in the default mode.** `Stamper.stamp()` returned `pending`
  when VERNOT Cloud was busy or out of reach, but only `mode: "background"` or `start()` sent it again, so
  a short outage could cost the receipt. Both SDKs now retry with backoff while the process runs; call
  `close()` before it exits.
- An `onReceipt` / `on_receipt` callback that throws no longer stops the queue or resends other stamps:
  that one receipt is delivered again, and it is not billed twice.
- Python `JsonFileStampStore` swaps the file in whole, so a crash part way through a write keeps the queue.

## 0.6.0

New signing kits for places agents act that had no record, and more checks on what the SDK reads. No
wire format, signing context or error code changed: everything signed with 0.5.x verifies unchanged.

### Added

- **Stamp any record**: `vernot stamp` (and the TypeScript and Python equivalents) infers a file's kind
  from its extension, so a `.wav` is a recording and a `.txt` a transcript. `--kind` overrides it. The
  TypeScript SDK exports `hashFile` and `inferRecordKind`, as Python already had.
- **Voice calls** (`vernot.twilio`, `vernot.livekit`, and the TypeScript voice and Twilio kits): sign the
  spoken turns of both sides of a call, the transcript and a hash of the recording, for Twilio, Vapi,
  Retell, Deepgram, ElevenLabs and LiveKit. Each turn and the transcript carry a random salt, so a short
  answer cannot be guessed from its hash. Recordings are hashed and never kept. LiveKit takes a
  `stamp_scope` option.
- **Pipecat** (`vernot.pipecat`): signs function calls and their results in Pipecat voice pipelines.
- **Kits in the source tree** (not yet on npm or PyPI): email, Slack and Teams agents (draft, approval,
  send), browser and computer-use agents, chat and support agents (what the model was given and what it
  answered), robot and vehicle evidence (`vernot-evidence`, ROS 2 and MCAP), and a signed MAVLink flight
  log (`vernot-mavlink`, tested in simulation only).

### Changed

- Voice and Twilio webhook handlers refuse a request they cannot verify (fail closed). A retried
  end-of-call webhook no longer reopens an ended call.
- The voice kits refuse redirects when auth headers are sent.

### Fixed

- Red-team fixes across the new kits: replay, SSRF, size caps, late calls, a file-stamp CLI that now
  refuses FIFOs, devices and files changed while hashed, and terminal output escaping.

## 0.5.0

Cross-company delegation and a key-safe sign in for agents. No existing wire format, signing context
or error code changed: every NQ, SJ and receipt byte is as in 0.4.x, and receipts and grants made
with 0.4.x verify unchanged. `error-codes.json` gains four codes and `formats-frozen.json` two
signing contexts (see Added). Nothing was removed from the API.

### Added

- **Grant revocation across companies** (spec 12.8.1, TypeScript and Python): the issuer of a
  delegation grant signs a revocation (`revokeGrant` / `revoke_grant`, context
  `vernot-grant-revocation-v1`). VERNOT Cloud records it and answers registry-signed status lookups
  (context `vernot-grant-status-v1`); `registryGrantStatus` / `registry_grant_status` read them, and
  `staticGrantStatus` serves a fixed list offline. A receiver checks every grant in a chain and refuses
  a revoked one with `delegation_revoked`. No key is rotated. A new `live_status` caveat makes a fresh
  (5 second) check mandatory. A cached "active" answer is never used past its `issued_at` plus 5 minutes.
- **Use limits** (spec 12.8.2): `once` and `budget` caveats, judged against a receiver ledger
  (`MemoryGrantLedger`, or the gateway's shared SQL ledger). The ledger is reserved last and
  atomically, so a refused call spends nothing, and a sub-agent spends from its parent grant's budget.
  An exhausted grant is refused with `delegation_exhausted`.
- **Signed acceptance** (spec 12.12): `acceptanceMessage` / `acceptance_message` sign an ordinary
  message that binds the SHA-256 of the exact wire accepted or rejected (and optionally a receipt id);
  `checkAcceptance` / `check_acceptance` check it and can require that the expected party signed it.
  New codes `acceptance_invalid` and `acceptance_mismatch`.
- **Gateway**: enforces grant revocation, `once` and `budget` on inbound calls (`control.grantStatus`,
  `control.ledger`). Its kill switch now also covers the MCP and A2A wrappers.
- 27 new conformance cases (`delegation.verify`, `acceptance.check`), passing in TypeScript and Python.
- **Run your own key registry and revocation feed** (`docs/vernot/SELF-HOSTED-REGISTRY.md`):
  `SelfRegistry` and the `vernot registry init|add|rotate|revoke|list|snapshot|serve` command add,
  rotate and revoke keys with the hosted rules (180 day keys, at most 7 days of overlap, one feed
  entry per revocation), sign records, serve the feed and the snapshot (spec 12.4.1), and answer the
  same read routes as VERNOT Cloud. `SignedRegistryResolver` and `RevocationFeedClient` read it.
- **Per agent tokens in the gateway**: an `agents` config member gives each agent its own token, and
  `vernot-gateway agent-token <name>` makes one.
- **Twilio approvals by passkey or one time code** (TypeScript and Python): a line can take a `proof`,
  `OneTimeCode` (a code texted to a number on file, 3 tries) or `PasskeyProof` (WebAuthn, the held call's
  hash is the challenge). The signed approval records the method; a failed or expired proof is a signed
  denial and the tool never runs.
- **Another key of the same owner may revoke a grant** (`revoked_by`, spec 12.8.1), so anyone on a team
  can stop an agent when the person who allowed it is away. `grantShapeProblem` and `grantSignatureOk`
  are exported for services that store grants.
- **`create-vernot-app --cloud`**: runs the browser sign in even with no terminal, so an agent can run
  it and show the person the code, and saves the API key for the user outside the project
  (`~/.config/vernot/api-key`, `%APPDATA%\vernot\api-key` on Windows, or `$VERNOT_CONFIG_DIR`), mode 600,
  never printed. Later projects reuse it.
- **Python**: `vernot.twilio`, signed tool calls and approvals for Twilio voice agents
  (ConversationRelay, Agent Connect).

### Changed

- Older verifiers refuse the new caveat types with `delegation_caveat_unknown` rather than ignore
  them, so a 0.4.x receiver never fails open on a 0.5.0 grant.
- API key lookup in the starters, `@vernotprotocol/mcp` and `vernot link`: `VERNOT_API_KEY`, then the
  user's saved key from `--cloud`, then `.vernot/api-key` in the working folder. The Python starter now
  reads saved keys too (before, only the environment variable).
- create-vernot-app and its starters refuse a plain http `VERNOT_API_URL` (localhost excepted).
- The "no API key" messages for agents point at `npx create-vernot-app --cloud`.
- VERNOT Cloud API errors all use the RFC 9457 problem shape (`type`, `title`, `status`, `detail`, plus
  `error`, `message`, `next` and `retryable`), and a failed key check names which check failed
  (`missing_api_key`, `invalid_api_key`, ...).

### Fixed

- create-vernot-app 0.4.0 registered every project as `quickstart-agent`, so only the first account
  to run it could stamp. Each project now gets its own agent name, and a failed registration says why.
- The starters report every receipt, not only the first.
- Approvals say what to do when the approver's key is not in `peers`.

## 0.4.0

Mostly additions, plus two safer defaults (see Changed). No wire format, signing context or error code changed: every NQ, SJ and receipt byte
is as in 0.3.x, and receipts made with 0.3.x verify unchanged. `formats-frozen.json` gains the new
NQ7 key type and reserves three version bytes (see Added). Nothing was removed from the API.

### Added

- **Stamp any record** (TypeScript and Python): `stampRecord` / `stamp_record` sign one
  bundle that lists each file's name, kind, size and SHA-256 (never its content) and stamp it as one
  blind stamp; `verifyRecord` / `verify_record` check the signature, the receipt and the files.
  Scope presets (`everything`, `conversation`, `tools`) pick which kinds are stamped. A bundle that
  cannot be stamped blind (composite key or SJ1) is refused before anything is sent, with what to
  do; `blind: false` stamps the whole bundle. The Python `vernot` command gets `vernot stamp <file>...`
  and `vernot verify record <bundle> --files <dir> --trust <trust.json>`.
- **OpenTelemetry link** (optional, TypeScript and Python): `readTraceContext` / `read_trace_context`
  read the active span (when `@opentelemetry/api` or `opentelemetry-api` is installed), an incoming
  `traceparent`, or `TRACEPARENT`. `traceMetadata` signs the ids as `vernot.trace_id` and
  `vernot.span_id`. `stampTraced` / `stamp_traced` keep trace ids off VERNOT Cloud unless the stamp
  is blind (the default) or you opt in, then set `vernot.receipt_id`, `vernot.stamp_hash`,
  `vernot.policy_decision` and `vernot.verify_url` on the span. No new dependency.
- **Claude API tool runs** (TypeScript `vernotClaudeTools` / `runClaudeToolUse`, Python
  `vernot.anthropic`): each tool call and result is signed into a `Trail` with the tool span's trace
  and span ids and the `tool_use_id`, and the receipt ids go on the span. Tested with the Anthropic
  SDK tool runners over a mocked API.
- **Signed trails for coding agents** (Python): `vernot hooks serve` runs a local daemon that keeps
  one signed trail per Claude Code or Cursor session from their hooks, and signs Claude Code's
  `tool_use_id` and `prompt_id` (and a `traceparent`, when present). It never blocks or approves a
  tool call (no reply carries a permission), resumes a session's file after a restart, and takes only
  local JSON requests (no `Origin`, a loopback `Host`). Python hooks for the Claude Agent SDK (`VernotClaudeHooks`), PydanticAI
  (`VernotCapability`) and LiteLLM (`VernotLogger`).
- **More agent frameworks.** Each signs every tool call and result into a trail, and links the
  framework's own trace where it has one:
  - OpenAI Agents SDK: TypeScript `withVernotAgents(..., { tracing })` and
    `flushAgentsReceiptSpans`; Python `VernotRunHooks` links by default (`link_trace=False` to
    turn off). Works for Grok through xAI's OpenAI compatible API.
  - Gemini (Google Gen AI SDK): `vernotGeminiTool` / `runGeminiFunctionCalls` and Python
    `vernot.gemini` (`pip install "vernot[gemini]"`).
  - Mastra: `vernotMastraTools` and `flushMastraReceiptSpans`.
  - Python only: `vernot.strands` (Strands Agents hooks), `vernot.agentcore` (one trail per Bedrock
    AgentCore session), `vernot.agent_framework` (Microsoft Agent Framework) and
    `vernot.semantic_kernel`, with extras `strands`, `agentcore`, `agent-framework`,
    `semantic-kernel`.
  - LangChain / LangGraph handlers pair calls and results by tool call id, sign LangSmith run ids,
    LangGraph thread, node and step and the OpenTelemetry ids, and gain `flush()`. PydanticAI
    `VernotCapability` links records to PydanticAI's `execute_tool` spans. OpenAI Agents and
    LangChain tool records also sign `vernot.tool_call_id`.
- `Trail.resume` (TypeScript and Python): continue a saved trail after a restart; the records are
  verified first (`resume_invalid` if not). `Trail.whenSettled` / `on_settled` report when a
  background stamp lands.
- `ephemeralStamper` / `ephemeral_stamper`: blind stamping in the background for short-lived
  containers and jobs, flushed on shutdown.
- **SLH-DSA-SHAKE-128f keys** (NQ version 7, `0x18`, spec 8.9): an optional hash-based signature
  for keys that must not rest on lattices. Python needs `pip install "vernot[slh]"`. Version bytes
  `0x19` to `0x1B` are reserved for the other SLH-DSA sets and refused by every verifier.
- **Offline verify with a registry snapshot** (Python, spec 12.4.1, draft): `load_trust` takes
  a snapshot of the registry's signed key records and revocation feed with a max age, and
  fail closed when it is too old, dated ahead or does not verify. `vernot verify ... --snapshot
  <file> --max-age 24h`, and `vernot snapshot pull --trust trust.json --signer <key_id>` saves one
  (Python CLI). Feed revocations now also apply to attester keys.
- **Receipts after a key revocation:** `verifyReceipt` and offline `vernot verify --anchors` accept
  a receipt whose attester or log key was revoked later when a public timestamp anchor (two pinned
  TSAs) dated its checkpoint before the revocation (spec 10.4). Nothing else is loosened: the log's
  own time never rescues a receipt, and the refusal codes are unchanged.
- **Receipt links** (TypeScript): `createReceiptLink` makes a link a sender can mail with a
  record, so the reader can check the signed receipt in a browser and acknowledge it
  (`acknowledgeReceiptLink`); the sender reads acks with `listReceiptLinks` or a signed webhook
  (`verifyAckWebhook` / `readAckWebhook`) and can delete a link (`deleteReceiptLink`).
  `receiptLinkFooter` returns an email footer (HTML for Gmail and Outlook, plain text, QR code
  SVG). Links are made on VERNOT Cloud and open on vernot.dev/r/; names in them stay encrypted.
- **Agents can sign people up for VERNOT Cloud** (`@vernotprotocol/mcp`, off unless `VERNOT_CLOUD=1`
  or `VERNOT_API_KEY` is set): `vernot_cloud_prices` (plans, or an exact Enterprise quote),
  `vernot_cloud_signup` (emails the person their sign up link), `vernot_cloud_upgrade` (prepares
  an upgrade the account owners confirm and pay for in the dashboard) and
  `vernot_cloud_upgrade_status`. The same steps as a command:
  `npx @vernotprotocol/mcp cloud signup|prices|upgrade|status|withdraw`. No tool or command takes or
  prints an API key, and agents never accept terms or pay.
- `create-vernot-app --email <address> --login` emails the person a sign up link, then signs in
  from the browser and saves the API key to `.vernot/api-key`.
- `@vernotprotocol/mcp`: `vernot_receipt_link_create`, `vernot_receipt_link_status` and
  `vernot_receipt_link_list`, off unless `VERNOT_CLOUD=1` or `VERNOT_API_KEY` is set. No tool takes
  or returns an API key.
- `@vernotprotocol/mcp`: `peer remove <key_id>` drops a pinned sender; the next `vernot_verify`
  refuses that key with `key_unknown`, no restart. `BROWSER-AGENTS.md` covers browser agents.
- Gateway: `npm run pilot:gateway` runs the design partner checks (three gateways, a local stand-in
  for the stamp service, outage, replay, tamper and latency) with no Docker and no account;
  `PILOT.md` walks through it. A Docker Compose demo (`examples/compose.yaml`), arm64 images, a
  single file build (`npm run build:gateway-sea`) and `npm run smoke:gateway`. New
  `VERNOT_GATEWAY_STAMP_RETRY_BASE_MS` (`stamp.retryBaseMs`). With in-memory replay state the
  gateway warns at start-up to run one replica. An out route can set `local: true` so a plugin
  answers it and nothing goes to a peer; a call no plugin answers gets 501 `route_not_served`.
- Gateway `doctor` (`node gateway.mjs doctor [--json]`, and `GET /v1/doctor` on a running gateway):
  checks config, key file, token, Cloud reach (DNS, TCP, TLS), a real blind test stamp, the retry
  queue, refusals, peers and replay state, and names the exact fix for each failure (secrets
  masked). `login` signs in from the browser and saves the API key to a 0600 file;
  `register --remote` registers the gateway key by API. `AGENT-PROMPT.md` is one prompt for a
  coding agent setting up a gateway.
- Gateway: when the partner gateway refuses a call, the caller gets 502 `peer_refused` with the
  partner's reason (`key_unknown`, `replay`, `bad_signature`, ...) instead of `reply_not_signed`.
- Gateway: a json route's `headers` list carries those request headers (for example x402
  `X-PAYMENT`) inside the signed message, and brings answer headers of the same names back
  signed. Never authorization, cookies, framing or `vernot-` headers. Default: none.
- Gateway: each stamp carries an optional `Vernot-Route` header naming the route (never content),
  so Cloud receipts show signer and route. A requeued stamp no longer logs twice.
- Gateway pilot: `pilot/refuse.mjs` sends a partner unsigned, forged, tampered and replayed copies
  of a signed call and checks each is refused; the pilot runs from the public repo.

### Changed

- `stampTraced` / `stamp_traced` refuse a full (not blind) stamp whose metadata carries
  `vernot.trace_id` or `vernot.span_id`, with `trace_ids_need_blind`, unless you opt in to sending
  trace ids to VERNOT Cloud. Blind stamps, the default, are unchanged.
- The new framework wrappers and the LangChain / LangGraph handlers refuse a full (not blind)
  stamper when trace ids would go to VERNOT Cloud, unless `allowTraceIdsToCloud` /
  `allow_trace_ids_to_cloud=True`. PydanticAI drops the ids instead, as before.
- Cursor hooks: the hooks daemon answers Cursor with `{}` and the docs register it on
  `afterShellExecution`, `afterFileEdit` and `stop`, so it only records. `vernot hooks cursor` on
  `beforeShellExecution` exits 1 and Cursor goes on (fail open).

### Fixed

- The browser receipt checker shows a key revoked after a receipt's verified time as a caution,
  not "Not valid".
- Python `vernot verify` refuses an option the command does not take, with the same message as
  TypeScript (exit 2, as before).

## 0.3.0

No message or receipt format changed: every NQ, SJ and receipt byte is as in 0.2.x, and
`formats-frozen.json` is unchanged. One new input exists for the stamp service (the stream stamp
wire, see Added); nothing that already verifies is affected. Four calls now refuse input they used to accept. Read the "Upgrading from 0.2.x
to 0.3.0" section of [UPGRADING.md](UPGRADING.md) first; most code needs no change.

### Breaking

- Blind stamping refuses a message with a compact (7-byte, 48-bit) id: `blindStampRequest` /
  `blind_stamp_request` throw `blind_low_entropy_id`, so `Stamper.stamp` (TypeScript and Python)
  throws it too, and the gateway records the stamp as `failed` with that reason. A blind digest of
  a guessable message is guessable (spec 10.4.1). The SDKs' own ids carry 128 random bits and are
  not affected. Receipts already issued still verify.
- TypeScript `jcs` throws `not_ijson` for an integer beyond 2^53 - 1 instead of silently rounding
  it, as the Python SDK already did. Python now also refuses an integral float beyond that bound.
  Send 64-bit counts, offsets and ids as decimal strings.
- `verifyTrail` / `verify_trail` problem strings for kept values now start with a code:
  `bad_salt`, `digest_mismatch` or `not_ijson` (they were free text such as "has no salt").
  Match on the code, not the old wording.
- The SDKs' `verify` refuses a live check that names no sender (`verified: false`, `rejectReason:
  "sender_mismatch"`, replay slot not used). Pass `from` (`from_`), or `anySender: true`
  (`any_sender=True`) for a relay: verified but never actionable. See UPGRADING.md item 4.

### Added

- Batch and stream stamping (spec 10.4.4): stamp one message of a batch (NB) or a stream (NS) as its own
  receipt. A stream frame has no signature of its own, so the sender builds a stream stamp wire
  (`0x15 0x04`: checkpoint, chain value, the frame, hashes of later frames) that the attester checks
  against the checkpoint. `stampMany` (TypeScript) and `stamp_many` (Python) call `POST /api/vernot/stamp-many`,
  which is a Vernot Cloud route; each message logged is one billed stamp. Vectors:
  `test-vectors/vernot-stream-stamp.json`.
- Split-view checks for the receipt log (spec 10.5.1, 15.14), all opt in. A witness server
  (`WitnessService`, C2SP add-checkpoint) cosigns a checkpoint only as an extension of the last one
  it cosigned, refuses a second checkpoint of the same size with a different root, keeps both
  signed notes as evidence, and keeps that across a restart. A checkpoint monitor
  (`CheckpointMonitor`) takes signed checkpoints that clients were shown, including ones never
  anchored, and reports `equivocation` when two views of one size disagree. The gateway has
  `stamp.checkpoints`: `requireWitness` fails a stamp closed (`witness_missing`), `monitorUrl`
  hands each new checkpoint to a monitor, and `onConflict: "halt"` stops stamping on a split view.
  `vernot verify` (Python) takes `--require-witness <vkey>` and `--witness-quorum N`, and
  `@vernotprotocol/mcp` gets an optional `vernot_report_checkpoint` tool when `VERNOT_MONITOR_URL`
  is set (`VERNOT_MONITOR_API_KEY` and the gateway's `monitorApiKey` send a VERNOT Cloud key to the account watch route). `GET /api/vernot/trust-keys` now carries `monitor_url` (null when no monitor runs). Nothing changes unless you turn it on. The COSE/SCITT form is not part of 0.3.0.
- `vernot verify` (Python): checks receipts offline from files you saved, with no network.
  `vernot verify receipt <file> --trust trust.json [--wire f] [--anchors a.json] [--require-anchor]`
  and `vernot verify dir <receipts> --wires <wires> --trust trust.json`. Exit 0 all ok, 1 a receipt
  failed or a wire is missing, 2 bad usage. It also runs as `python -m vernot verify`. From code:
  `vernot.offline_verify` (`load_trust`, `load_anchors`, `verify_one`, `verify_folder`) and
  `vernot.anchor` (TSA time-stamps, Sigstore Rekor entries, OpenTimestamps file summaries; it never uses the network). Guide:
  [docs/vernot/VERIFY-WITHOUT-CLOUD.md](docs/vernot/VERIFY-WITHOUT-CLOUD.md).
- `checkBlindRequest` / `check_blind_request`: the verdict the stamp service gives a blind
  request under a signer key (`ok`, `unknown_version`, `truncated`, `blind_unsupported_format`,
  `key_mismatch`, `bad_signature`). `checkValueDigest` / `check_value_digest`: the verdict for one
  kept value and salt against the digest a redactable record signs.
- Stamps send an `Idempotency-Key` (TypeScript and Python): `hex(mu)` for a blind request,
  `<message id>.<signer key id>` for a full wire. A stamp retried after a lost answer, or signed
  again after a crash, is billed once.
- Test vectors `test-vectors/vernot-blind-negative.json`: bad blind requests, bad salted digests
  and receipt key rotation, run by both SDKs.
- Gateway: `VERNOT_GATEWAY_WIRE_LOG=<file>` appends each stamped wire to a JSON Lines file (owner
  only; it holds message content). Off by default. A blind receipt proves nothing without its wire.
  Embedders can pass `stamp.wireSink` instead.
- Gateway, best-effort stamping: a stamp that fails because VERNOT Cloud is down or busy is queued
  and retried in the background (15 s, doubling, up to 15 min) until it is stamped or refused. With
  `VERNOT_GATEWAY_RECEIPT_DIR` set the queue is a folder of files and survives a restart; without
  it the queue is in memory and the startup line says so. A queued stamp has status `queued`.
- `revokedKeyMessage` is exported, and a revoked key's message says whether it was superseded
  (rotated) or compromised.

### Changed

- Spec 10.4, 10.4.1 and 16: a log may answer a byte-identical repeat with the original receipt;
  hash algorithms change only with a new version byte; blind is not a blind signature, the log
  can link `mu` to the receipt; a blind-stamped id needs at least 96 CSPRNG bits; keep the wire;
  the stamp service learns each key's stamp times and volume.
- Billing counts stamp requests, and a stamp's time is when VERNOT Cloud first saw the message,
  not when the work ran or an independent clock (docs and site copy in every language).

## 0.2.1

Additions only. No frozen format or error code changed, and nothing was removed.

### Added

- `Stamper` background mode (TypeScript and Python): `stamp()` signs locally and returns, and the
  stamp is sent in the background. New `flush()`, `close()`, `stats()` and `onError` (`on_error`).
- `SessionStamper` (TypeScript and Python): stamp only the start and the end of a run with
  `start()`, `add()`, `end()` and `flush()`. Every step in between is chained by hash, so no step
  waits on the network. Check a run with `verifySession` (`verify_session`) and read its head with
  `sessionHead` (`session_head`).
- `Trail` option `stamp: "ends"` stamps the first and last entry only; `requireStampedEnds` checks
  that a trail was stamped that way.
- `create-vernot-app` can sign you in through the browser and save your key (`--no-browser` skips
  it), and ends with a link to your first receipt.

### Changed

- The spec and `rekor.ts` pin the production anchor key, so anchored receipts from VERNOT Cloud
  check against it.

## 0.2.0

Wire formats and error codes freeze with this release. Read
[UPGRADING.md](UPGRADING.md) first; nothing was removed from the API, but some calls behave
differently.

### Breaking

- `verify(env, { from })` (Python `from_=`): name the sender you expect. Any other sender is
  refused with `sender_mismatch`, and a result is `actionable` only when the sender was named and
  matched.
- Stamps are blind by default: the `Stamper` (TypeScript and Python) and the gateway send a blind
  request (key ID, digest, signature) and need the signer's public key. `blind: false` sends the
  full wire. New VERNOT Cloud accounts refuse full wires with `blind_required`.
- The public API is under `/v1`; the old `/api/vernot` paths still answer, marked deprecated.
- No classic-only signing: every format needs an ML-DSA key (or the ML-DSA-44 + Ed25519
  composite). Spec 15.8.
- MCP `tools/call` may carry signed `vernot.*` members of `_meta`. A 0.1.0 receiver refuses such a
  call; calls without them are unchanged on the wire.
- Self-hosted gateway: `/v1/sign` is operator only (`VERNOT_GATEWAY_SIGN_TOKEN`), sets the ID and
  time itself, and refuses route types and `vernot.*` metadata from the caller.
- A human approval signed under a grant chain must carry `expires_at`, no later than the earliest
  grant expiry. `signApproval` fills it in; a chained approval without it is refused with
  `approval_untrusted`. Spec 12.10.
- Python: timestamps and other number fields accept ASCII digits only and no trailing newline.

### Frozen

- Wire formats and error codes are frozen from 0.2.0 (spec 18). `docs/spec/formats-frozen.json`
  lists the version bytes, BQE suites, signing contexts and the SHA-256 of every vector file;
  `docs/spec/error-codes.json` lists spec 14 (verify codes, now with `bad_trusted_time`), 14.1
  (WAG and SPIFFE caller checks) and 14.2 (receipt verdicts). Tests fail if either drifts.

### Added

- Human approvals (spec 12.10): `signApproval`, `verifyApproval` and friends, in TypeScript and
  Python, with `approval_*` error codes.
- Model provenance (spec 12.9): `modelProvenance`, `checkProvenance`, `MODEL_META_KEY`; the
  `provenance_*` codes.
- Receipts in the SDK: `verifyReceipt`, `verifyCheckpoint`, `verifyInclusion`,
  `verifyConsistency`, `inspectWire`, the `Vernot-Receipt` header helpers, and batched receipts
  (one signature over up to 4,096 attestations) in TypeScript and Python.
- Redactable trails in Python (`Trail(redactable=True)`, `redact_trail`, `value_digest`) and
  TypeScript (`redactTrail`, `valueDigest`).
- The MCP binding helpers are exported: `toolCallMessage`, `bindToolCall`, `attachToolCall`,
  `toolResultMessage`, `attachToolResult`, `bindToolResultChecked`, `MCP_META_KEY`, envelope
  helpers and types.
- WAG caller binding (`checkWagCaller`, `wagTokenHash`; Python `check_wag_caller`).
- `registerAgentKey` (Python `register_agent_key`) registers an agent key with VERNOT Cloud.
- Python framework drop-ins: Google ADK, CrewAI, LlamaIndex, AutoGen, plus `vernot.x402`,
  `vernot.wag`, `vernot.tools.signed_tool`. Extras `vernot[adk|crewai|llamaindex|autogen]`.
  TypeScript: `vernotTools` for the Vercel AI SDK.
- The SDK bundles for browsers: no Node built-ins load at import.
- `npx create-vernot-app`: a working agent in one command (TypeScript or Python).
- Gateway plugins: `openPaths` (signature checked POST paths with no token, rate limited by
  `VERNOT_GATEWAY_OPEN_PATH_PER_MIN`, 64 KiB body cap), a `localAuth` hook per path, and
  `handler.tokens`. Plugin inbound hooks also run on inbound A2A routes and MCP notifications.
  `VERNOT_GATEWAY_TRUSTED_PROXIES` names the proxies whose `X-Forwarded-For` counts.
- `wrap/mcp` gains `signerOf(id)`. A2A: `metadata` in the options, or `{ metadata }` as the third
  argument of a `vernotFetch` call, signs extra metadata into the message.
- Conformance suite (`conformance/`): one case format, any language, required and recommended
  areas. The TypeScript and Python kits both pass every required area.
- Examples run against the packed npm package in CI, so they cannot drift from what ships.

### Fixed

- `verifyTrail` (TypeScript and Python) reports a trail line that is not an object instead of
  throwing.
- Receipts may name NQ versions 4, 5 and 6, and the signer's algorithm must fit the format.
- `verify` returns `recipient_mismatch` for a BQE wire with no recipient key, instead of throwing.
- The MCP wrapper answers a request that fails inside its queue with `invalid_message`, instead
  of dropping it. `bindToolCall` returns `invalid_message` for arguments it cannot canonicalize.
- The `vernot_verify` MCP tool refuses legacy NQ wires (`legacy_version`, `legacy_suite`) like the
  SDK does.
- Python delegation: a chain that is present but null is `delegation_invalid`, as in TypeScript,
  and NaN or Infinity in a chain is refused.
- Blind stamps cover NQ2 and NQ3 (ML-DSA-44); the docs now say hybrid and ML-DSA-65/87 wires need
  `blind: false`.
- Packages build on `npm pack` (`prepack`), and the Python build needs setuptools 77 or newer.

### Also in this release (from the pre-launch review)

- Trail: `seal()` / `Trail.seal()` signs a closing record with the record count. `verifyTrail`
  takes `requireSealed` and `head` (Python: `require_sealed`, `head`), so records cut off the end
  are caught. With receipt keys and logs (`receipts` / `receipt_resolver`, `receipt_logs`), each
  record's receipt is checked and the signing key is judged at the receipt's trusted time, so a
  stamped trail still verifies after the key expires.
- MCP server (`@vernotprotocol/mcp`):
  - One signing key: the tools and the CLI both use `identity.json` (the same file as the SDK and
    Python). An older `keys.json` signing key is kept and used if it is the only one.
  - `vernot_sign` and `vernot_encrypt` return a spec 6.3 `envelope` beside `wire_b64`;
    `vernot_verify` accepts either.
  - Unknown or mismatched pinned senders now report the spec codes `key_unknown` and
    `key_mismatch` (were non-spec codes). If you matched on the old codes, update them.
  - The replay log is shared safely by several processes on one `~/.vernot` (file lock).
  - `WRAP-ANY-SERVER.md` ships in the package, so the README link works on npm.
- Checker page: with no live registry configured, pasted messages are no longer checked against
  the page's sample keys, so a message signed with a published sample seed shows
  "Unknown signer" instead of "Valid".

## 0.1.0

First public release.

- Spec: draft-cipherandrow-vernot-00, with ProVerif and Tamarin models.
- TypeScript reference SDK (`src/vernot/`): VERNOT-J, N and NQ signed encodings,
  BQE encryption to one recipient (X-Wing), replay guard, MCP and A2A bindings,
  receipt log proof checks.
- Optional hybrid signing (ML-DSA-44 with Ed25519): NQ version 4, SJ1 readable signed
  JSON with either key, and BQE suite `0x05`.
- Opt-in batch signing for logs and stream signing for telemetry (spec 8.6, 8.7), and
  pre-hashed signatures for large messages (spec 8.4).
- `newMessage` / `new_message` builds a ready-to-sign message; `MESSAGE_TYPES` lists the
  allowed types.
- Python implementation (`kit/vernot-py/`), checked against the same vectors.
- MCP server `@vernotprotocol/mcp` (`kit/vernot-mcp/`): check, sign, encrypt and verify
  tools, and `run` to wrap any MCP server with a signed trail.
- Self-hosted gateway (`kit/vernot-gateway/`) that signs traffic between two gateways.
- Test kit: positive and negative vectors, NIST ACVP and Wycheproof runners,
  X-Wing known-answer tests, fuzzing.
