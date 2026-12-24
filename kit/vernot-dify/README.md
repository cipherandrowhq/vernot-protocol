# VERNOT for Dify

A Dify plugin with one tool, **Sign tool call**. It signs a tool call, and its result, as tamper-evident records with a
key you hold (ML-DSA-44), checks them, and hands them to your workflow to keep. With a VERNOT Cloud key each record also
gets a receipt that it existed at a given time.

## Set up

1. Make a key on your own machine and keep the file:

   ```sh
   pip install vernot
   python -c "from vernot import load_or_create_identity; load_or_create_identity('agent-key.json')"
   ```

2. In Dify, open the VERNOT plugin, choose **Authorize** and paste the text of `agent-key.json` into **Agent key**. Add a
   [VERNOT Cloud](https://cipherandrow.com) API key if you want receipts.

## Use it

- **In a workflow, after a tool:** pass the tool's name, arguments and result. The step records what happened.
- **In a workflow, before a tool:** leave the result empty and turn on **Stop if stamping fails**. If the call cannot be
  stamped the step fails, and the tool step after it does not run.
- **In an agent:** the agent decides when to call it, so treat it as a record the agent offers, not a control. Use a
  workflow step when every call has to be signed.

The JSON output has `verified`, `stamps`, `records` and `public_key`. Save `records`: they are the proof. Check them later,
with no account, with `verifyTrail(records, [keyRecordFromJson(public_key)])` from `@vernotprotocol/sdk`.

## What leaves Dify

Nothing without an API key. With one, a digest and a signature per record, never your arguments or results. See
[PRIVACY.md](PRIVACY.md).

## What it needs

- Dify with plugins (Cloud or self hosted), and a VERNOT identity file for the agent key. No account for signing.
- For receipts: a VERNOT Cloud API key, and outbound HTTPS to `api.vernot.dev`. Calls time out after 10 seconds.

Source: https://github.com/cipherandrowhq/vernot-protocol/tree/main/kit/vernot-dify. Questions: support@vernot.dev.

## Tested

Packaged with Dify's own CLI (0.6.20) and run by its local plugin runner with `dify_plugin` 0.11.2: the credential check,
a signed call and result, and the refusal when a stamp is required (`tests/test_plugin.py`). Not tested inside a full
Dify server.
