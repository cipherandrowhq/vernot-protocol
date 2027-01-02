# State diagrams

Exact state changes for the three parts of VERNOT that keep state or depend on time: replay protection,
delegation grants and signing keys. Each arrow has an ID, and the table under the diagram says what causes it
and which code the receiver returns. `src/vernot/__tests__/stateMachines.spec.ts` walks every arrow against the
TypeScript code, and fails if this page and the test list different arrows.
`kit/vernot-py/tests/test_state_machines.py` does the same for Python, except R4 (its seen-set is only in memory)
and K1, K2 and K5 (it has no registry of its own).

The normative text is [the spec](../../spec/VERNOT-SPEC.md). What each part defends against is in
[THREAT-MODEL.md](THREAT-MODEL.md) (T2, T10 and T15).

## 1. Replay protection

One state per pair of sender `key_id` and message identifier, in the receiver's seen-set (spec 11). Nothing
enters this diagram until the signature has verified, so unsigned input cannot change it.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Unseen
    Unseen --> Seen: R1
    Unseen --> Unseen: R2 R3 R4 R5
    Seen --> Seen: R6
    Seen --> Forgotten: R7
    Forgotten --> Forgotten: R8
    Seen --> Unseen: R9
```

| ID | Cause | Result |
| --- | --- | --- |
| R1 | Signed time is at most 5 minutes old and at most 30 seconds ahead, and the store records the pair. Look-up and insert are one atomic step. | Accepted, once |
| R2 | Signed time is older than the window. Also every message while the receiver's clock is more than 30 seconds behind the latest time it has seen. | `stale` |
| R3 | Signed time is more than 30 seconds ahead. Nothing is recorded, so the same message can pass later (R1). | `future` |
| R4 | The seen-set cannot be read or written. The sender may retry. | `unavailable` |
| R5 | This `key_id` already holds its cap of unexpired pairs (1,000,000 by default). No unexpired pair is dropped to make room. | `replay` |
| R6 | The pair is in the seen-set. Once the window has passed the answer is `stale` instead. | `replay` |
| R7 | The clock passes the signed time plus the largest window (24 hours by default) plus 30 seconds. | Pair dropped |
| R8 | The pair is gone, but the message is now far outside the window. | `stale` |
| R9 | The process restarts and the store was only in memory. See below. | Can be accepted again inside its window (5 minutes by default, 24 hours at most) |

What to check:

- **A pair outlives its window.** It is kept for the largest window of any channel that shares the store, not
  for this channel's 5 minutes, so R7 can only lead to R8.
- **R9 is a real gap of the in-memory store.** Use a store that survives a restart (`ReplayStore`). Without one,
  `notBeforeMs` refuses what was signed before the start, and `aheadLog` covers senders whose clock runs ahead. The
  gateway sets both (keep its `.ahead` file across restarts), the x402 adapter sets only the first, the SDK sets
  neither, and the Python guard has neither yet. Both assume a clock that does not step back across the restart.
- **A window above 5 minutes needs a store that survives a restart** (spec 11.2). Both guards warn when it is in memory.
- **R5 belongs to the store.** `MemoryReplayStore` applies the cap. A store of your own has to do it too, or one
  sender can fill it.
- **Several machines must share one seen-set.** With separate ones, each accepts the message once.
- **The slot is used before the action runs.** A message that passes R1 and is then refused, for example
  because it does not decrypt or its delegation does not hold, cannot be sent again. The sender signs a new one.
- **Archive checks skip this diagram** and never authorize an action (spec 11.4).

Code: `src/vernot/replayGuard.ts`, `ReplayGuard` in `kit/vernot-py/vernot/verify.py`.
Formal model: `docs/spec/proofs/v2/vernot-replay.spthy`.

## 2. Delegation grants

### Life of one grant

A grant is a signed object that the sender carries. Its state is what a receiver concludes from the clock, the
issuer's key and, when it has one, a status source (spec 12.8, 12.8.1).

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Waiting: G1
    [*] --> InForce: G2
    Waiting --> InForce: G3
    InForce --> InForce: G4 G5
    InForce --> Expired: G6
    InForce --> Revoked: G7
    Waiting --> Revoked: G7
    InForce --> IssuerKeyEnded: G8
    Waiting --> IssuerKeyEnded: G8
```

| ID | Cause | Result |
| --- | --- | --- |
| G1 | The issuer signs a grant whose `not_before` is in the future. | `delegation_expired` until it starts |
| G2 | The issuer signs a grant that starts now. It lasts 7 days at most. | Usable |
| G3 | The clock reaches `not_before`, with up to 30 seconds of skew. | Usable |
| G4 | The action is in scope and every caveat holds. `once` and `budget` uses are recorded in one atomic step. | Authorized |
| G5 | The action is out of scope, breaks a caveat, or would pass a `once` or `budget` limit. Nothing is recorded. | `delegation_scope`, `delegation_caveat` or `delegation_exhausted` |
| G6 | The clock reaches `expires_at`. There is no skew allowance at this end. | `delegation_expired` |
| G7 | The issuer's key, or another key of the same owner, signs a revocation and the registry records it. | `delegation_revoked` |
| G8 | The issuer's key is revoked or expires. This ends every grant it signed. | `delegation_untrusted` |

No arrow leaves Expired, Revoked or Issuer key ended.

- **G7 reaches only receivers that have a status source.** The packages and the gateway ask VERNOT Cloud unless told
  otherwise (`grantStatus`). Without a source, or one that was ever reached, a grant ends at G6 or G8. An `active`
  answer may be up to 5 minutes old, or 5 seconds for a chain with a `live_status` caveat.
- **`once` and `budget` are counted per receiver.** Two receivers with separate ledgers each allow the full
  amount, so a grant with a budget should also name its receiver with a `to` caveat.
- **A restart empties an in-memory ledger too**, and the full amount is available again until the grant ends. Use a
  ledger that survives a restart (`GrantLedger`). The next message is a new one, so the replay check does not help.

### How a chain only narrows

A chain has 1 to 8 grants. The receiver checks the shape and links of the whole chain before it looks up any key.

| Between a grant and its child | Rule | If broken |
| --- | --- | --- |
| Link | The child carries the SHA-256 of its parent, signature included | `delegation_invalid` |
| Issuer | The child is signed by the key its parent names as `subject` | `delegation_invalid`, or `delegation_signature` when the signature fails |
| Actions | Every scope entry of the child is covered by the parent's scope | `delegation_invalid` |
| Time | The child starts no earlier and ends no later than the parent | `delegation_invalid` |
| Limits | Caveats add up. A child may leave out or loosen a parent's caveat, and the parent's still applies, because every caveat of every grant is checked | `delegation_caveat` |

### Checking a chain

```mermaid
stateDiagram-v2
    direction TB
    [*] --> Received: live message verified
    Received --> Linked: C1 shape and links hold
    Linked --> Allowed: C2 every grant holds
    Allowed --> Current: C3 no grant revoked
    Current --> Authorized: C4 uses recorded
    Received --> Refused: C5
    Linked --> Refused: C6
    Allowed --> Refused: C7
    Current --> Refused: C8
```

| ID | Cause | Result |
| --- | --- | --- |
| C1 | 1 to 8 well-formed grants, every rule of the table above holds, and the last `subject` is the key that signed the message. | Next step |
| C2 | For each grant in order: the issuer's key is known and active, the first issuer is one the receiver trusts, the signature verifies, the time is right, the scope allows the action and its caveats hold. | Next step |
| C3 | The status source says every grant is active. Skipped when the receiver has none. | Next step |
| C4 | All `once` and `budget` uses are recorded together, or none is. Skipped when there are none. | Authorized |
| C5 | No chain where one is required, or a broken shape or link. | `delegation_required`, `delegation_invalid` |
| C6 | A check of C2 fails. | `delegation_untrusted`, `delegation_signature`, `delegation_expired`, `delegation_scope`, `delegation_caveat`, `delegation_caveat_unknown`, or `unavailable` when the registry cannot be reached |
| C7 | A grant is revoked, or its status cannot be read. | `delegation_revoked`, `unavailable` |
| C8 | A limit would be passed, or the ledger cannot be reached. | `delegation_exhausted`, `unavailable` |

There is no default trusted issuer, a caveat the receiver does not know is refused, and a refused chain uses up
none of its limits.

Code: `src/vernot/delegation.ts`, `src/vernot/grantRevocation.ts`, `kit/vernot-py/vernot/delegation.py`,
`kit/vernot-py/vernot/grant_revocation.py`. Grants are not in the formal models (spec 15.13).

## 3. Signing keys

State of one key in a registry (spec 12.2 to 12.4). `Ending` is an active key whose end date was brought forward
because a newer key took over; verifiers treat it as active.

```mermaid
stateDiagram-v2
    direction TB
    [*] --> Active: K1 registered
    Active --> Ending: K2 newer key takes over
    Active --> Expired: K3 end date reached
    Ending --> Expired: K3
    Active --> Revoked: K4 owner revokes
    Ending --> Revoked: K4
    Expired --> Revoked: K4
    Revoked --> Revoked: K5 compromise time moved earlier
```

| ID | Cause | Result |
| --- | --- | --- |
| K1 | The owner registers a key. It lasts 180 days at most. A `key_id` can be registered once, ever. | Live messages verify |
| K2 | The owner rotates to a new key. The old one ends in 7 days or sooner. Both verify until then. | Live messages verify |
| K3 | The clock reaches `expires_at`. | `key_expired` |
| K4 | The owner revokes it. `revoked_at` is the registry's own time and never changes. One entry goes into the revocation feed. | `key_revoked` |
| K5 | The owner learns the key was stolen earlier and moves `compromised_since` back. Earlier only (a later time is refused), at most 3 times, within 7 days of the revocation, and never before the key was registered. Each move adds a feed entry. | `key_revoked`, and older messages lose their proof |

No arrow leads back to Active. What a receiver does in each state:

| State | Message checked now | Message checked later, with a trusted time |
| --- | --- | --- |
| Active, Ending | Verifies | Verifies |
| Expired | `key_expired` | Verifies if the trusted time is before `expires_at` |
| Revoked | `key_revoked` | Verifies if the trusted time is before both `revoked_at` and `compromised_since`, and before `expires_at` |
| Not registered | `key_unknown` | `key_unknown` |
| Registry unreachable | `unavailable` | `unavailable` |

The trusted time comes from a receipt or the receiver's own record, never from the signer's timestamp, because
a stolen key can backdate that. Without one, an expired or revoked key does not verify.

- **K4 takes up to 5 minutes to reach a receiver**, the longest it may keep a key record. The age counts from
  when the registry signed the record.
- **K2 replaces a key of the same algorithm.** In a self-hosted registry it is the `rotate` command, and `add` is for an
  additional key. A key of another algorithm leaves the old one alone, so revoke the old one (K4) after a migration.
- **Rotation is not revocation.** Messages signed before K2 stay good. If the old key was stolen, revoke it too.

Code: `src/vernot/verifier.ts`, `src/vernot/registryAuthority.ts`, `src/vernot/selfRegistry.ts`,
`kit/vernot-py/vernot/verify.py`.
