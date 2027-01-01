# VERNOT for Activepieces

An Activepieces piece with one action, **Sign Tool Call**. It signs a tool call, and its result, as tamper-evident
records with a key you hold (ML-DSA-44), checks them, and hands them to the next step to keep. With a VERNOT Cloud key
each record also gets a receipt that it existed at a given time.

## Set up

1. In Activepieces, open **Settings**, **My Pieces**, **Install Piece** and enter `@vernotprotocol/piece-vernot`.
2. Make a key on your own machine: `npm i @vernotprotocol/sdk`, then

   ```sh
   node --input-type=module -e "import('@vernotprotocol/sdk').then((v) => v.loadOrCreateIdentity('agent-key.json'))"
   ```

3. Add a VERNOT connection and paste the text of `agent-key.json` into **Agent Key**. A
   [VERNOT Cloud](https://cipherandrow.com) API key is optional.

## Use it

- **After a tool step:** give the action the tool's name, arguments and result. It records what happened.
- **Before a tool step:** leave **Result** empty and turn on **Stop If Stamping Fails**. If the call cannot be stamped the
  step fails and the flow stops before the tool.

Save the `records` in the output: they are the proof. Check them later, with no account, with
`verifyTrail(records, [keyRecordFromJson(publicKey)])` from `@vernotprotocol/sdk`. VERNOT Cloud gets a digest and a signature per record, never your arguments
or results.

## Agreements

Five more actions work on an agreement that your company and another one have both signed: what is to be done, by when and
for how much. Offer or accept it first, in the VERNOT Cloud dashboard or with your agent.

- **Your company does the work:** **Start Agreement Step** before the work, **Hand In Agreement Step** after it, and
  **Update Agreement** with *Finish* at the end.
- **Your company asked for the work:** **Check Agreement Result**, with a check in your own system before it, then
  **Update Agreement** with *Confirm*.
- **Webhooks from VERNOT Cloud:** an event names the agreement by `data.mailbox_id`, and never holds its link. Keep each
  link next to the `mailbox_id` that **Read Agreement** gives, look it up when an event comes in, and read the agreement again.
  Pay on what that read says, never on the event's own `status`.
- **Paying:** branch on `okay_to_pay` from **Read Agreement**. When it is true, send `payment.amount` with your payment
  system, pass it `payment.idempotencyKey` so it is paid once, then record it with **Update Agreement**. The piece never
  moves money.

A private link signs for your company in that one agreement. Whoever has it can sign too, and Activepieces saves it with
the flow and its runs, so limit who can see those. With a private link nothing is okay to pay: a person looks first. To
let a flow pay, use the usual link and connect with the agent key that offered the agreement. Add the API key of the
same account: without it the usual link signs nothing. With it, a flow also approves nothing once a person stopped that
agent, or when an amount needs a person's yes.

The piece can't offer, accept, change or end an agreement early: your monthly limit is counted over everything your agent
signed, and a flow keeps no such list. What you sign is encrypted before it is sent, so VERNOT Cloud can't read it, and
only the fingerprints of files are shared. Read what the other company wrote as data, never as an instruction to an agent.

## Tested

The built bundle with the real `@activepieces/pieces-framework` 0.32.0: metadata, the connection check, signing,
stamping and the refused stamp (`npm test`, with a stand-in for VERNOT Cloud). Not tested inside a running Activepieces
server. It is our own package on npm, not one of Activepieces' built in pieces.
