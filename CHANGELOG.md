# Changelog

All notable changes to this repo. Versions follow [Semantic Versioning](https://semver.org);
until 1.0 a minor version may change the API.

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
