# Run your own key registry: rotate and revoke without a hosted service

VERNOT verifiers check key status on every message (spec 12.4): a key that is revoked or expired
fails with `key_revoked` or `key_expired`. Someone has to publish that status. The hosted service
does it for you; this page is for running it yourself.

`vernot registry` keeps your agents' key records and a revocation feed, signs them with two keys
of its own, and serves the same read routes as the hosted registry. So the existing clients work
against it unchanged: `SignedRegistryResolver` for live checks, `RevocationFeedClient` and registry
snapshots (spec 12.4.1) for archive and air gapped checks.

From a checkout of this repo, `vernot registry ...` below is `npx tsx src/vernot/selfRegistryCli.ts ...`.

## Set up

```sh
vernot registry init --dir ./registry --owner example.com
```

This writes `registry/registry.json` (the records and feed, public) and `registry/registry-keys.json`
(the two signing seeds, secret, mode 600). Back the seeds up and never commit them. It prints the
two public keys: pin them in every verifier (trust.json `registry` and `revocation_log`, or the
`SignedRegistryResolver` / `RevocationFeedClient` constructors).

## Add, rotate, revoke

```sh
vernot registry add    --dir ./registry --public-key planner.pub --agent planner     # 180 days at most
vernot registry rotate <old_key_id> --dir ./registry --public-key planner2.pub       # old key ends within 7 days
vernot registry revoke <key_id> --dir ./registry --reason compromised
vernot registry revoke <key_id> --dir ./registry --compromised-since 2026-12-18T09:00:00Z
vernot registry list   --dir ./registry
```

`--public-key` takes a file (raw bytes or base64) or base64 inline.

The rules are the hosted registry's (spec 12.3, 12.4):

- A key lives at most 180 days. A rotation keeps the old key for at most 7 days and does not revoke
  it, so what it signed stays valid. If the old key was stolen, revoke it as well.
- `add` gives an agent an additional key and leaves the others alone. Use `rotate` to replace one.
- A revocation writes exactly one entry to the feed, and so does each later correction.
  `compromised_since` (default: the revocation time) disowns what the key signed from then on. It can
  only move earlier (a later time is refused), at most 3 times, and only within 7 days of the revocation.

## Serve it

```sh
vernot registry serve --dir ./registry --port 8787
```

Routes (all `GET`, no state changes): `/api/vernot/public-keys/<key_id>?signed=1`,
`/api/vernot/revocations?since=N`, `/api/vernot/revocations/consistency?from=M&to=N`,
`/api/vernot/trust-keys`, `/api/vernot/snapshot`. It listens on 127.0.0.1; put it behind HTTPS
before others use it. A `revoke` run in another terminal shows on the next request.

Verifiers then use it like this:

```ts
import { SignedRegistryResolver, vernot } from "@vernotprotocol/sdk";

const peers = new SignedRegistryResolver(async (keyId) => {
  const r = await fetch(`https://keys.example.com/api/vernot/public-keys/${keyId}?signed=1`);
  return r.ok ? r.json() : null;
}, pinnedRegistryKey);
const agent = vernot({ identity, peers });   // pinnedRegistryKey: the registry public key (Uint8Array)
```

A signed record goes stale after 5 minutes, so a verifier always sees a revocation within that time.

## Offline and air gapped

```sh
vernot registry snapshot --dir ./registry --out snapshot.json
```

writes a registry snapshot (spec 12.4.1). Check receipts against it with
`vernot verify ... --snapshot snapshot.json --max-age 24h`, as in VERIFY-WITHOUT-CLOUD.md.

## In code

`SelfRegistry` (`src/vernot/selfRegistry.ts`, exported by the SDK) is the same thing as a library:
state is plain JSON, so you can keep it in a database instead of a file, and `handle(request)`
answers the routes above inside any server that speaks `Request` / `Response`.
