# VERNOT for Flowise

Two Flowise nodes that sign what an AI agent's tools were asked to do and what they returned, as tamper-evident records
made with a key you hold (ML-DSA-44). With a VERNOT Cloud key each record also gets a receipt that it existed at a
given time.

- **VERNOT Signed Tools** (chatflows, under Utilities). Connect your tools to it and connect it to the agent. Every call
  is signed before the tool runs, and its result after. With **Stop If Stamping Fails** on, a tool whose call could not be
  stamped does not run.
- **VERNOT Sign Tool Call** (agentflows, under Tools). Pick it in a **Tool** node to sign a call as a step of its own.
  Leave the result empty and put the step before the tool to stop the flow when the call cannot be stamped.

## Install

Flowise has no plugin folder, so the built files are copied into your self-hosted Flowise and it is restarted:

```sh
npm pack @vernotprotocol/flowise
tar -xzf vernotprotocol-flowise-*.tgz
cp -r package/dist/. /path/to/node_modules/flowise-components/dist/
```

For the Docker image, do the same `COPY` in a Dockerfile that starts from `flowiseai/flowise`. A Flowise upgrade replaces
that folder, so copy again after one. Flowise Cloud does not take custom nodes.

## Where things are kept

The agent key is made on first use at `~/.flowise/vernot-agent.json`, and Signed Tools writes one file of signed records
per run to `~/.flowise/vernot-trails`. Set `FLOWISE_VERNOT_DIR`, or the credential's **Agent Key File**, to move them,
and keep both on a volume that lasts. Check a file with `verifyTrail(parseTrail(text), [publicKey])` from
`@vernotprotocol/sdk`. VERNOT Cloud gets a digest and a signature per record, never your arguments or results.

## Good to know

In an agentflow, an **Agent** node runs its own tools and has no place to connect Signed Tools. There, use the Tool node
for the calls that must be signed.

## Tested

With Flowise 3.1.4: the server starts with the nodes installed and lists both. The chatflow Tool Agent ran a signed tool
with a scripted model, and the agentflow Tool node signed a call (`node test/live/run.mjs`). Not tested with a live model
or in the Docker image.
