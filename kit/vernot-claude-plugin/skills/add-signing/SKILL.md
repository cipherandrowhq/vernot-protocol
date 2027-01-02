---
name: add-signing
description: Add VERNOT signing and verifying to the user's own agent code in TypeScript or Python. Use when the user wants their agents to sign messages, verify messages from other agents, or keep a signed record of what an agent did.
---

# Add VERNOT signing to agent code

VERNOT signs agent messages with ML-DSA-44 (NIST FIPS 204) so the receiver can check which agent sent a message and that nothing in it changed. Signing and verifying run locally and need no account.

1. Read https://vernot.dev/llms.txt and https://vernot.dev/quickstart.md first. The API is newer than your training, so follow those pages, not memory.
2. Pick the SDK from the project and show the install command for the user to approve before running it:
   - TypeScript or JavaScript (Node 20.19 or later): `npm install @vernotprotocol/sdk@0.7.12`
   - Python 3.10 or later: `pip install vernot==0.7.12`
3. Put new code in new files. Load the agent's key with `loadOrCreateIdentity()` (Python: `load_or_create_identity()`); the secret key stays in `~/.vernot`, outside the repo.
4. Verify naming the sender you expect: `rx.verify(envelope, { from: keyId })` (Python: `rx.verify(envelope, from_=key_id)`). Act only when the result is actionable. A refused message stays refused: never fall back to an unsigned path.
5. For MCP or A2A traffic use `withVernot`, `vernotFetch` and `withVernotA2A` rather than hand built envelopes. See https://vernot.dev/sdks.md.
6. Show the user a tampered copy and a replayed copy being refused, so they see it work.

Rules:
- Never print, log, commit or paste a secret signing key.
- Never ask for a VERNOT API key. Stamping with VERNOT Cloud is optional; the user sets `VERNOT_API_KEY` in their own environment.
- Do not sign up, accept terms or pay for anything. Ask before changing existing code.
