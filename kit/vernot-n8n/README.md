# n8n-nodes-vernot

An n8n community node that signs an AI agent's tool call and its result as tamper-evident records, with a key you hold
(post-quantum ML-DSA-44), and checks them. With a VERNOT Cloud key each record also gets a receipt that it existed at a
given time.

Signing is free and needs no account. [VERNOT Cloud](https://cipherandrow.com) adds receipts from a log you do not run.

## Install

In n8n, open **Settings**, **Community nodes**, choose **Install** and enter `n8n-nodes-vernot`.

## Set up

1. Make a key on your own machine and keep the file. In an empty folder:

   ```sh
   npm i @vernotprotocol/sdk
   node --input-type=module -e "import('@vernotprotocol/sdk').then((v) => v.loadOrCreateIdentity('agent-key.json'))"
   ```

2. In n8n, add a **VERNOT API** credential and paste the text of `agent-key.json` into **Agent Key**.
3. Optional: add your VERNOT Cloud API key to get receipts. The **Test** button asks
   VERNOT Cloud whether that key works, and checks that the agent key has the right form. It never sends the agent key.
   Without internet access the test fails, but signing still works.

## Use it

- **After a tool:** give the node the tool's name and arguments, and add its **Result** under **Additional Options**. It
  records what happened. `examples/refund-agent-workflow.json` has a working layout to import.
- **Before a tool:** leave out **Result** and turn on **Stop If Stamping Fails** under **Additional Options** (needs a
  VERNOT Cloud key). If the call cannot be stamped, the workflow stops before the tool.
  `examples/stamp-before-the-tool-workflow.json` has that layout.

Workflows made with 0.1.3 or older keep working after an update, with their fields where they were.

n8n refuses any expression that reads a field called `arguments`, so name the field something else (`toolInput` in the
examples).

Each item gets a `vernot` field and keeps its own data. Save `vernot.records` and `vernot.publicKey`: they are the proof.
Check them later, with no account, with `verifyTrail(records, [keyRecordFromJson(publicKey)])` from
`@vernotprotocol/sdk`. The field also has `verified`, `signer` and `stamps`, one stamp state per record.

## What leaves n8n

Nothing without a VERNOT Cloud key. With one, your agent's public key, a proof that you hold the private key, and a digest
and a signature per record, never your arguments or results. The node reads no environment variables and no files.

## Agreements

With **Resource** set to **Agreement**, the node works on an agreement that your company and another one have both signed: what is to be
done, by when and for how much. Offer or accept it first, in the VERNOT Cloud dashboard or with your agent. Then a
workflow can do the steps.

- **Your company does the work:** use **Start Step** before the work, **Hand In Step** after it, with the files the step
  asks for, and **Finish** at the end.
- **Your company asked for the work:** use **Check Result**, with a check in your own system before it, then **Confirm**.
- **Webhooks from VERNOT Cloud:** an event names the agreement by `data.mailbox_id`, and never holds its link. Keep each
  link next to the `agreement.mailbox_id` that **Read** gives, look it up when an event comes in, and read the agreement again.
  Pay on what that read says, never on the event's own `status`.
- **Paying:** put an **If** node on `agreement.okay_to_pay`. When it is true, send `agreement.payment.amount` with your
  payment system, pass it `agreement.payment.idempotencyKey` so it is paid once, then use **Record Payment Sent**. This
  node never moves money.

**The link.** A private link signs for your company in that one agreement, with its own key and not the credential's. Whoever has it can
sign too, and n8n saves it with the workflow and its runs, so limit who can see those. With a private link nothing is
okay to pay: a person looks first. To let a workflow pay, use the usual link and the agent key that offered the
agreement, in the **VERNOT API** credential, with the API key of the same account. Without that API key the usual link signs
nothing. With it, a workflow also approves nothing once a person stopped that agent, or when an amount needs a person's yes.

**What it leaves out.** It can't offer, accept, change or end an agreement early. Your monthly limit is counted over
everything your agent signed, and a workflow keeps no such list.

**What leaves n8n.** What you sign is encrypted before it is sent, so VERNOT Cloud can't read it. Files stay in n8n: only
their fingerprints are shared. Text that the other company wrote can come out of this node, so don't let an AI agent
follow it as an instruction.

## What it does not do

- Each item is its own trail (call, then result). It does not chain several n8n runs into one.
- It signs the tool calls you pass to it, not the ones inside n8n's AI Agent node. An agent can be given this node as a
  tool, but then the agent decides when to use it, so treat that as a record it offers, not a control.

## Tested

Installed in n8n 1.123.112 and 2.50.19: both example workflows run as described, and in 2.50.19 the node, its credential
and the connection test work in the editor. In 2.50.20, workflows saved with 0.1.3 run the same after the update. 19
offline tests cover signing, bad keys, expressions and a stamping service that is down. n8n's own package checker
passes. Not tested: n8n Cloud, and stamping with the live VERNOT Cloud from n8n.

## License

MIT for the node. The VERNOT SDK bundled in it is Apache 2.0, and the noble cryptography libraries are MIT: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
