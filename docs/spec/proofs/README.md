# Formal models of VERNOT

Symbolic (Dolev-Yao) models of the signed formats in `docs/spec/VERNOT-SPEC.md`,
checked with Tamarin and ProVerif. This file is the status of record for the models:
every result below is in a committed output file, and anything not listed here is not
claimed.

A symbolic proof says the protocol logic holds against an attacker who controls the
network and the parties listed, with ideal primitives. It says nothing about
implementation bugs, side channels, parsing, or the concrete security of ML-DSA,
ML-KEM, X25519, HKDF or AES-GCM.

## Contents

| Directory | Model | Tool | Status |
| --- | --- | --- | --- |
| `v2/` | Proofs v2: NQ v1/v2/v3, BQE 0x02/0x03/0x04, registry, compromise, confidentiality, disclosure, replay with per-verifier clocks | Tamarin | Current. Results in `v2/results.md` |
| `.` (`bqe-v2.pv.m4`) | Proofs v1: BQE suite 0x02 only | ProVerif | Kept for history; superseded by v2 |
| `tamarin/` | Proofs v1: BQE 0x02/0x03, a never-expiring seen-set, and an expiry model | Tamarin | Kept for history; superseded by v2 |

## How to run

Tool versions used for every committed output: Tamarin 1.12.0, Maude 3.5.1,
ProVerif 2.05, all from nixpkgs revision `478c8314389ef60a6286b825d8ab363ab62f73bd`.

```sh
# Tools (any machine with Nix):
for p in tamarin-prover maude proverif; do
  export PATH="$(nix build --no-link --print-out-paths github:NixOS/nixpkgs/478c8314389ef60a6286b825d8ab363ab62f73bd#$p)/bin:$PATH"
done

docs/spec/proofs/v2/run.sh            # v2: every lemma and mutant; fails on any difference from expected.txt
docs/spec/proofs/v2/run.sh replay     # one theory only (name filter)
PROVERIF=proverif docs/spec/proofs/run.sh                 # v1 ProVerif
TAMARIN=tamarin-prover docs/spec/proofs/tamarin/run.sh    # v1 Tamarin, main model and mutants
TAMARIN=tamarin-prover docs/spec/proofs/tamarin/run-expiry.sh
```

`.github/workflows/proofs.yml` runs all of these on every pull request that touches
`docs/spec/proofs/`, with the pinned tools. For v2 it fails if any result (mutants
included) differs from `v2/expected.txt`. For v1 ProVerif it fails if the outputs differ
from the committed `out-*.txt`. For v1 Tamarin it fails only on a wellformedness warning
in the main model: its lemma and mutant results are not compared with the committed
outputs, so a change there would not fail CI.

Observed run times on a 4-core machine: the BQE theory 5348 s, its `NO_XWING_CHALLENGE`
mutant 588 s and `OLD_SENDSUITE` mutant 1226 s, the recipient theory 1019 s and its
mutant 2287 s (these five on 2026-12-04, with the BQE and recipient runs sharing the
machine for about an hour), the disclosure theory 265 s, the secrecy theory and its
mutant 188 s and 237 s, everything else under 45 s each. BQE needs up to 6 GB of memory.

## Proofs v2 (`v2/`)

Six Tamarin theories. `common.splib` holds what the NQ and BQE theories share.

| Theory | Covers |
| --- | --- |
| `vernot-nq.spthy` | NQ v1 (legacy, policy), v2 (signed `to`, broadcast), v3 (HashML-DSA, opt-in) against the registry |
| `vernot-bqe.spthy` | BQE suites 0x02, 0x03, 0x04 against the registry: authenticity, the sender suite rule, downgrade, recipient binding |
| `vernot-recipient.spthy` | BQE recipient binding at agent level with the X-Wing registration challenge, split out of the BQE theory so that its mutant finishes |
| `vernot-secrecy.spthy` | Confidentiality of BQE 0x02/0x03/0x04 under X-Wing, with either half (or the sender's keys) compromised |
| `vernot-disclosure.spthy` | Third-party check of a disclosed suite 0x03 message key (spec 15.5) |
| `vernot-replay.spthy` | Freshness and the shared seen-set with one clock per verifier (spec 11.2) |

### What is modelled

- **One signing key for every format.** In each theory the honest ML-DSA-44 key also
  signs the other family (`Sign_BQE_Oracle` in the NQ theory, `Sign_NQ_Oracle` in the
  BQE theory) on any message the attacker chooses, and the legacy NQ v1 (empty
  context) signer runs with the same key. Pure and pre-hash modes are distinct tags,
  each with its own context.
- **Header fields in the events.** `Sent` and `Accept` carry sender agent, sender
  `key_id`, format, recipient (`to` or recipient `key_id`), type, confidence, flags,
  id or nonce, time and body, so changing any of them is a counterexample.
- **Keys come from a registry, not handed to the receiver.** Honest agents create any
  number of keys (rotation) and publish them before registering. Registration needs a
  proof of possession as in `registry.ts`: an ML-DSA-44 key signs its own claim under
  `vernot-register-v1`; an X-Wing key's claim is signed by an active ML-DSA-44 key of
  the same agent, and the registrant must also answer a decapsulation challenge
  (`issueXWingChallenge`): the registry encapsulates to the key and the registrant
  returns `HMAC(SHA-256(ss), "vernot-xwing-pop-v1" || claim)` over its agent, the
  `key_id` and the challenge id, single use. HMAC is modelled as a hash of key and
  message. `key_id` is unique, `agent_id` belongs to its first owner, and the attacker
  can claim any `agent_id` no honest owner holds and register its own keys under it. It
  can also ask for a challenge on an honest agent's published X-Wing key under its own
  `agent_id`, and registers it if it can answer. The `NO_XWING_CHALLENGE` mutant keeps
  the earlier signature-only rule.
- **Revocation and compromise.** Owners revoke at any time; the resolver reports live
  status (no cache). Any signing key or either X-Wing half can be revealed at any time.
  Authenticity lemmas exclude only compromise *before* acceptance, and
  `forgery_after_compromise` shows nothing is claimed after it.
- **X-Wing as a KEM** with the [XWING] combiner shape
  `SHA3-256(ssM || ssX || ctX || pkX || label)` (no `ctM`), recipient key ID
  `SHA-256(pkM || pkX)`, HKDF with the spec's `info` (label, suite, both key IDs,
  nonce), the signed key commitment, and AES-GCM with the header as AAD.
- **Sender suite rule** (spec 15.6b, `sendSuiteFor`): 3 if listed, else 4, else 2 only
  when the record lists 2 alone. All seven non-empty lists are in the model.
- **Confidentiality** is proved in its own theory (`vernot-secrecy.spthy`) with honest
  keys only and no registry, because the secrecy lemma did not finish within 30 minutes
  in the registry theory. It covers what secrecy depends on: the recipient's X-Wing key,
  either half revealed, and the sender's signing key revealed.
- **Recipient binding** is proved twice: in `vernot-bqe.spthy`, and in
  `vernot-recipient.spthy`, which has the same registry (with the challenge), senders,
  receivers, compromise and NQ signing oracle but leaves out the suite table (a sender
  may use any suite for any record), revocation and the `formats` check for 0x04. Each
  of those only adds traces, so the all-traces lemma there still covers the full rules.
  The split exists because the mutant's falsification of `recipient_agent_bqe` did not
  finish within 3600 s in `vernot-bqe.spthy`; in the smaller theory it does.
- **Replay** with an explicit store: each `(namespace, key_id, id)` slot is an
  empty/full state machine with one atomic insert-if-absent step, entries are evicted
  by whichever verifier calls with its own clock (as `VernotRegistryDO.addIfAbsent`
  does), and each verifier has its own clock. The only assumption relating clocks is
  `skew_bound`: once any verifier reads `now >= ts + W + D + 1`, no verifier reads `ts`
  as fresh again (clocks move forward and differ by at most `D`, which is
  `ReplayGuard.verifierSkewMs`).

### Results

The full table with step counts is `v2/results.md`, generated from `v2/out/` by
`run.sh`. Summary (Tamarin 1.12.0, Maude 3.5.1; "verified" on an exists-trace lemma
means a trace was found):

| Theory | Lemma | Observed | What it says |
| --- | --- | --- | --- |
| `vernot-nq.spthy` | `exec_nq1` | verified (9 steps) | NQ v1 runs end to end |
| `vernot-nq.spthy` | `exec_nq2` | verified (10 steps) | NQ v2 runs end to end |
| `vernot-nq.spthy` | `exec_nq2_broadcast` | verified (9 steps) | NQ v2 broadcast runs |
| `vernot-nq.spthy` | `exec_nq3` | verified (11 steps) | NQ v3 (HashML-DSA) runs |
| `vernot-nq.spthy` | `exec_adv_registers` | verified (8 steps) | the attacker can register its own agent and keys |
| `vernot-nq.spthy` | `exec_accept_then_revoke` | verified (12 steps) | a key can be used, then revoked |
| `vernot-nq.spthy` | `exec_accept_then_compromise` | verified (14 steps) | a key can be used, then revealed |
| `vernot-nq.spthy` | `authentic_nq` | verified (57 steps) | accepted NQ message was sent with every header field, unless the key was revealed before acceptance |
| `vernot-nq.spthy` | `forgery_after_compromise` | verified (15 steps) | after a reveal a forgery is accepted (nothing is claimed after compromise) |
| `vernot-nq.spthy` | `revoked_key_not_accepted` | verified (100 steps) | no acceptance after revocation; restates the live-resolver restriction |
| `vernot-nq.spthy` | `recipient_agent_nq` | verified (39 steps) | addressed NQ v2/v3 reaches the agent the sender resolved `to` to, unless the sender key was revealed before acceptance or the recipient key was ever revealed |
| `vernot-bqe.spthy` | `exec_bqe2` | verified (17 steps) | suite 0x02 runs end to end |
| `vernot-bqe.spthy` | `exec_bqe3` | verified (19 steps) | suite 0x03 runs end to end |
| `vernot-bqe.spthy` | `exec_bqe4` | verified (20 steps) | suite 0x04 runs end to end |
| `vernot-bqe.spthy` | `exec_suite2_to_L2` | verified (18 steps) | 0x02 is sent to a record that lists 2 alone |
| `vernot-bqe.spthy` | `authentic_bqe` | verified (106 steps) | accepted BQE message was sent in that suite, to that recipient key, with every header field, unless the sender key was revealed before acceptance; holds with the receiver X-Wing key fully revealed (KCI) |
| `vernot-bqe.spthy` | `exec_xwing_register_honest` | verified (8 steps) | an honest holder registers its X-Wing key by answering the challenge |
| `vernot-bqe.spthy` | `exec_xwing_register_adv` | verified (15 steps) | the attacker registers an X-Wing key it generated under its own agent |
| `vernot-bqe.spthy` | `recipient_agent_bqe` | verified (179 steps) | honest B accepts a BQE message under an honest sender key only if the sender encrypted it to B's own record, unless the sender key was revealed before acceptance or both halves of B's X-Wing key were revealed |
| `vernot-bqe.spthy` | `recipient_agent_bqe_registered_by_holder` | verified (208 steps) | once B registered its X-Wing key itself, an accepted message was sent to B |
| `vernot-bqe.spthy` | `no_downgrade_to_suite2` | verified (170 steps) | no 0x02 message is accepted for a record that lists 3 or 4 |
| `vernot-bqe.spthy` | `sender_picks_best_suite` | verified (480 steps) | the sender picks 3 if listed, else 4, else 2 only for a record that lists 2 alone |
| `vernot-recipient.spthy` | `exec_xwing_register_honest` | verified (7 steps) | honest registration with the challenge runs |
| `vernot-recipient.spthy` | `exec_xwing_register_adv` | verified (14 steps) | the attacker registers its own X-Wing key |
| `vernot-recipient.spthy` | `exec_copy_after_reveal` | verified (21 steps) | with both halves revealed the attacker answers the challenge for an honest key (the lemma's exception is reachable) |
| `vernot-recipient.spthy` | `exec_accept_registered` | verified (17 steps) | a message to a challenge-registered key is accepted end to end |
| `vernot-recipient.spthy` | `recipient_agent_bqe` | verified (105 steps) | as in `vernot-bqe.spthy`, in the smaller theory |
| `vernot-secrecy.spthy` | `exec_both_halves_leak` | verified (19 steps) | with both X-Wing halves revealed the plaintext leaks (secrecy is not vacuous) |
| `vernot-secrecy.spthy` | `bqe_secrecy` | verified (57 steps) | BQE plaintext sent to an honest X-Wing key stays secret unless both halves of that key leak, whatever signing keys are revealed |
| `vernot-disclosure.spthy` | `exec_disclose` | verified (30 steps) | disclosure and third-party check run |
| `vernot-disclosure.spthy` | `disclosure_sender_commitment` | verified (8 steps) | a disclosed key that checks is the one the sender committed to |
| `vernot-disclosure.spthy` | `disclosure_matches_recipient_key` | falsified (12 steps) | **falsified as expected** (CRY-06): with an attacker signer the disclosed key need not be the recipient's |
| `vernot-disclosure.spthy` | `disclosure_matches_recipient_key_honest_sender` | verified (10 steps) | with an honest sender the disclosed key is the recipient's |
| `vernot-replay.spthy` | `exec_accept` | verified (10 steps) | one verifier accepts |
| `vernot-replay.spthy` | `exec_two_verifiers` | verified (15 steps) | two verifiers share the store |
| `vernot-replay.spthy` | `exec_expire_then_accept` | verified (16 steps) | eviction then an unrelated accept |
| `vernot-replay.spthy` | `exec_stale_after_accept` | verified (9 steps) | a message goes stale after acceptance |
| `vernot-replay.spthy` | `replay_at_most_once` | verified (94 steps) | a signed `(namespace, key_id, id)` is accepted at most once across all verifiers sharing the store |
| `vernot-replay.spthy` | `replay_at_most_once_per_verifier` | verified (94 steps) | at most once per verifier |
| `vernot-replay.spthy` | `accepted_was_sent` | verified (11 steps) | every accepted message was sent |

### Mutants

The lemmas below have a mutant that must make them fail; CI fails if a mutant stops
failing. These lemmas have no mutant, so nothing checks that the model could falsify
them: `authentic_bqe`, `sender_picks_best_suite`, `disclosure_sender_commitment`,
`disclosure_matches_recipient_key_honest_sender` (its unconditional form
`disclosure_matches_recipient_key` is falsified, which shows the honest-sender
condition is needed), `recipient_agent_bqe_registered_by_holder`,
`replay_at_most_once_per_verifier`, `accepted_was_sent` and `revoked_key_not_accepted`
(the last restates a restriction). Exists-trace lemmas need none: a found trace is
checked by construction.

| Mutant (`-D=`) | Change | Lemma | Expected | Observed |
| --- | --- | --- | --- | --- |
| `NOPOP` | registration without proof of possession | `authentic_nq` | falsified | falsified (12 steps) |
| `NOPOP` | registration without proof of possession | `exec_nq2` | verified | verified (12 steps) |
| `NQ_TO_UNSIGNED` | NQ v2/v3 `to` not signed | `recipient_agent_nq` | falsified | falsified (13 steps) |
| `NQ_TO_UNSIGNED` | NQ v2/v3 `to` not signed | `exec_nq2` | verified | verified (10 steps) |
| `NO_CTX` | signing contexts removed | `authentic_nq` | falsified | falsified (12 steps) |
| `NO_CTX` | signing contexts removed | `exec_nq3` | verified | verified (10 steps) |
| `CTX_ONLY` | control: contexts kept, version byte dropped (must still hold) | `authentic_nq` | verified | verified (57 steps) |
| `OLD_SENDSUITE` | pre-round-3 sender rule (3, else 2) | `no_downgrade_to_suite2` | falsified | falsified (27 steps) |
| `NO_XWING_CHALLENGE` | X-Wing registration by signature only, no challenge (`vernot-bqe.spthy`) | `recipient_agent_bqe_uks_attack` | verified | verified (27 steps) |
| `NO_XWING_CHALLENGE` | the same (`vernot-recipient.spthy`) | `recipient_agent_bqe_uks_attack` | verified | verified (25 steps) |
| `NO_XWING_CHALLENGE` | the same (`vernot-recipient.spthy`) | `recipient_agent_bqe` | falsified | falsified (22 steps) |
| `XWING_NO_MLKEM` | X-Wing secret ignores the ML-KEM half | `bqe_secrecy` | falsified | falsified (18 steps) |
| `NONATOMIC` | seen-set lookup and insert are separate steps | `replay_at_most_once` | falsified | falsified (15 steps) |
| `PER_VERIFIER` | one seen-set per verifier | `replay_at_most_once` | falsified | falsified (13 steps) |
| `PER_VERIFIER` | one seen-set per verifier | `replay_at_most_once_per_verifier` | verified | verified (94 steps) |
| `EXPIRE_AT_W` | entries evicted at `ts + W` instead of `ts + W + D` | `replay_at_most_once` | falsified | falsified (14 steps) |
| `NO_SKEW_BOUND` | no bound on skew between verifiers | `replay_at_most_once` | falsified | falsified (14 steps) |
| `ROLLBACK` | a verifier clock may go backwards | `replay_at_most_once` | falsified | falsified (14 steps) |
| `UNSIGNED_TIME` | `sent_at` not signed | `replay_at_most_once` | falsified | falsified (13 steps) |

### What v2 found

1. **Unknown key share on X-Wing registration, closed by the challenge.** When an X-Wing
   key's only proof of possession was a signature by the registering agent's ML-DSA-44
   key, an attacker could register an honest agent B's published X-Wing key under its
   own `agent_id` E. An honest sender who resolves E encrypts to that key, and B accepts
   the message as addressed to B. With no key compromised, Tamarin finds this trace
   (`recipient_agent_bqe_uks_attack`, now run in the `NO_XWING_CHALLENGE` mutant), and
   in that mutant `recipient_agent_bqe` is falsified (`vernot-recipient.spthy`). The
   code now requires a decapsulation challenge, and the models
   have it: `recipient_agent_bqe` is verified in both `vernot-bqe.spthy` and
   `vernot-recipient.spthy`, with the exception that both halves of B's X-Wing key
   were revealed (then the attacker can answer the challenge, `exec_copy_after_reveal`)
   or the sender key was revealed before acceptance. B's own signing key plays no part.
2. **Suite downgrade closed (PRF-05).** With the round-3 sender rule (3, else 4, else 2
   only when the record lists 2 alone), no honest-key BQE 0x02 message is accepted for
   a record that lists 3 or 4 (`no_downgrade_to_suite2`). The old rule (3, else 2) gives
   a trace (`OLD_SENDSUITE`).
3. **Disclosure proves sender commitment only (CRY-06).** A disclosed suite 0x03 key
   proves what the sender committed to. When the sender's signing key is the
   attacker's, the disclosed key need not be the one the recipient derives
   (`disclosure_matches_recipient_key` falsified); with an honest sender it is.
4. **Seen-set retention must cover skew (PRF-06).** At-most-once acceptance across
   verifiers that share one store holds when an entry is kept until every verifier's
   clock reads it as stale (`ts + W + D`). Evicting at `ts + W` (`EXPIRE_AT_W`), dropping
   the skew bound, a verifier clock going backwards, a non-atomic insert, a per-verifier
   store, or an unsigned timestamp each give a replay trace.
5. **NQ recipient binding needs the recipient's own key uncompromised.**
   `recipient_agent_nq` holds unless the recipient's signing key is revealed at any
   time. Without that exception Tamarin falsified the lemma, so the exception is part of
   the stated lemma. A likely route is the one in finding 1: with the key, the attacker
   passes the proof of possession for it under its own `agent_id`.
6. **Contexts are a second layer.** With the signing contexts removed (`NO_CTX`)
   authenticity fails; with only the contexts and no version byte (`CTX_ONLY`) it holds.
   Symbolically the version byte alone also separates the formats, so the model cannot
   show which of the two carries the separation in the real byte encoding.
7. **Proof of possession matters.** Without it (`NOPOP`) the attacker registers an honest
   agent's public key under its own record and authenticity fails.

### Not modelled in v2

- The resolver cache. The model's resolver reports live status, so
  `revoked_key_not_accepted` holds by its restriction and is only a check that the
  model uses it. How long a revocation takes to reach a caching verifier (spec 12.4,
  round-3 PRF-04) is a timing property these models do not cover.
- Signed registry answers, their `issued_at`, the revocation feed and its log,
  attestation receipts and checkpoints (spec 10.4, 12.4).
- The PoP's `issued_at`, owner authentication itself (assumed: the registry knows which
  owner holds an `agent_id`), and a compromised registry.
- Freshness of the PoP, the inner timestamp rule (spec 9.5), padding and the length
  prefix, the carried public key (flags bit 0 is in the events, the appended key is not
  modelled), the `formats` rule for pure formats (round-3 CRY-07), and suite 0x01
  (covered only by the v1 expiry model).
- Byte-level parsing: symbolic tuples never collide, so the signed version byte and
  the contexts each separate formats on their own (the `CTX_ONLY` control shows this).
  Real separation also rests on FIPS 204's `0x00`/`0x01` prefix and on unambiguous
  encodings, which are assumed.
- AEAD key commitment: symbolic AEAD only decrypts under the key it was made with, so
  it is committing by construction and the model cannot show what `kc` adds.
- The replay model abstracts the formats to one signed tuple
  `(namespace, key_id, id, time, body)`; the NQ and BQE theories prove those fields
  are bound by the signature. Clock values are not numbers: a reading is an event and
  the skew bound is a restriction on readings.

## Proofs v1 (kept for history)

Re-run on 2026-12-04 with the tools above; the outputs are committed. CI re-runs all
of them but compares only the ProVerif outputs (see How to run). They are superseded by v2 and their limits (round-2 audit, round-3 PRF-01 to
PRF-03) stand:

- `bqe-v2.pv.m4` (ProVerif, suite 0x02, `out-*.txt`): confidentiality with either
  X-Wing half leaked and non-injective authenticity are proved. The receiver is handed
  the sender key, the combiner is not X-Wing's, and `not AcceptLegacy` holds
  trivially (no process signs with the empty context), so it is not a downgrade result.
  The injective query is false in ProVerif, as before.
- `tamarin/vernot-bqe.spthy` (`out-tamarin.txt`, `out-mutants.txt`): all nine lemmas
  verify and both mutants fail. Two results do not mean what their names say:
  `no_replay` restates the `SeenOnce` restriction, and `no_legacy_accept` is vacuous
  (no honest signature can match the legacy shape). The model uses one key per
  identity from a trusted oracle and leaves type, confidence and flags out of the
  events. Use `v2/vernot-replay.spthy` and `v2/vernot-bqe.spthy` instead.
- `tamarin/vernot-bqe-expiry.spthy` (`results-expiry.md`): 10 of 10 as expected,
  both broken variants give replay traces. It has one global, attacker-advanced clock;
  `v2/vernot-replay.spthy` replaces it with per-verifier clocks.
