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

## Tested

The built bundle with the real `@activepieces/pieces-framework` 0.32.0: metadata, the connection check, signing,
stamping and the refused stamp (`npm test`, with a stand-in for VERNOT Cloud). Not tested inside a running Activepieces
server. It is our own package on npm, not one of Activepieces' built in pieces.
