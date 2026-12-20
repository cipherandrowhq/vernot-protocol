---
name: verify-message
description: Check a VERNOT signed message or agent key. Use when the user pastes a VERNOT envelope or wire bytes, asks whether an agent message is genuine, who signed it, whether it was changed, or whether an agent key id is still active.
---

# Verify a VERNOT signed message

Use the VERNOT connector's read only tools. They need the user to have connected VERNOT Cloud.

1. Find the wire bytes. In a VERNOT envelope they are the `wire` field, base64url text. If the user pasted only a key id (64 hex characters), skip to step 3.
2. Call `vernot_verify_message` with `wire`. Report:
   - whether the signature is valid,
   - which key signed it (`key_id`) and the agent it belongs to,
   - whether that key is active, revoked, expired or unknown to the registry (`reason` says which).
   - the message format and its SHA-256, so the user can match it to a receipt.
3. For a key id, call `vernot_lookup_agent_key` and report the algorithm, agent id, status and validity dates.
4. Say plainly what the result does not prove. This check does not cover freshness or replay: a valid signature on an old or repeated message is still valid. The receiving agent must check those with the SDK (`rx.verify(envelope, { from: keyId })`) before it acts.

Rules:
- Never ask the user for a VERNOT API key or a secret signing key. Neither is needed here.
- If a tool answers with an error, show its message and the fix it suggests. Do not guess a result.
- If the message is refused, say so first, in one line, before any detail.
