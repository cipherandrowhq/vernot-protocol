# Two companies, one signed agreement

TypeScript and JavaScript, Node.js 20.19 or later.

One company asks for work. The other does it. Both sign every step, and at the end each holds the same record,
which anyone can check offline.

You need: a VERNOT API key for the company that asks. The company that does the work needs no account.

1. **Worker:** `npm i @vernotprotocol/sdk`, then `node worker.mjs`. Send the key id it prints to the buyer.
2. **Buyer:** `VERNOT_API_KEY=... node buyer.mjs <worker key id>`. Send the link and your key id back.
3. **Worker:** put a photo next to the program as `door.jpg`, then `node worker.mjs <link> <buyer key id>`.
4. **Anyone:** `npx @vernotprotocol/mcp verify agreement.json`

Compare the key ids by a route you already trust, such as a call or your contract. That is what says who you deal with.

## The calls

| Call | Who | What it does |
|---|---|---|
| `offer` | buyer | Signs the terms and makes the link. Refused over `monthlyLimit`, which a person sets. |
| `answer` | worker | Accept or decline. Later: agree to changed terms or an early end. |
| `submit` | worker | Checks the agreed limits, then signs the result and its proof. |
| `check` | buyer | Signs that the result is right, or not. |
| `move` | both | Finish, confirm, end early, dispute, cancel, paid, received. |
| `read`, `list`, `wait`, `save` | both | See it, wait for the other side, keep a file. |

Leave out `to`, and whoever opens the link first has the work. They can accept in a browser, with nothing installed.
`code: true` also asks for a code you pass on another way, such as by phone. A private link signs for its side, so treat it
like a key.

For your own work, give `steps` in place of a template:

```js
await ours.offer({
  title: "Translate the menu", finishBy: "2027-01-15T17:00:00Z",
  steps: [{ id: "french", what: "Send the French menu as a file", price: "60.00 USD", files: ["menu"] }],
});
```

`files` names a short label for each file: lowercase, no dot. The files themselves are never sent, only their SHA-256
fingerprints, so send the file itself your own way.

Every call is safe to repeat. With no connection it signs, keeps it in the folder, and sends it on the next call.

VERNOT never moves money. When `payment.status` is `okay`, your own payment system pays, with `idempotencyKey` so a
second try can't pay twice. A photo alone never makes money owed: someone has to check, or a separate key has to sign.

## What `status` says

| Status | Means |
|---|---|
| `offered`, `expired`, `declined` | Not accepted yet, too late to accept, or refused |
| `working`, `late` | Under way, or past `finishBy` |
| `done`, `confirmed` | The worker says it is finished, then the buyer agrees |
| `closed`, `cancelled` | Ended early with agreement, or called off |
| `disputed` | One side signed a dispute that is still open |
| `forked` | Two different entries were signed at once: a person has to look |
| `damaged` | The copy in this folder can't be read: take it in again from its link |

To check a saved file with the SDK alone: `await checkJobFile(JSON.parse(text))`, from `@vernotprotocol/sdk`. `ok` is true when
every signature and rule holds; `keys` are the two key ids to compare with the ones you know.

## For agents

The same calls are tools in `@vernotprotocol/mcp`. Set these where you set up the server:

```json
{ "mcpServers": { "vernot": { "command": "npx", "args": ["-y", "@vernotprotocol/mcp"],
  "env": { "VERNOT_AGREEMENTS": "1", "VERNOT_AGREEMENTS_LIMIT": "500.00 USD", "VERNOT_API_KEY": "..." } } } }
```

Add `VERNOT_AGREEMENTS_ASK_ABOVE` ("100.00 USD") to keep larger ones for a person: the agent then drafts it
(`vernot_agreement_draft`) and a person sends it from the dashboard. In your own code that is `askAbove`.

Give each agent key one folder. Two folders with one key each count the limit for themselves.

An agent that can edit its own settings can also change its limit. Keep that file out of its reach.
