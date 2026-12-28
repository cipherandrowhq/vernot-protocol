# If VERNOT Cloud is gone: checking your receipts on your own

A receipt is a signed statement plus a Merkle proof under a signed log checkpoint. Everything
needed to check it is public keys and files you hold, so receipts keep checking out if VERNOT
Cloud stops answering, changes hands, or you leave. This page says what to save now, while the
service is up, and how to check one receipt or a whole folder with the `vernot` command.

The command runs fully offline. It never calls VERNOT Cloud or any other service.

## What to save now, and keep

| Save | Why | Where it comes from |
|---|---|---|
| **Every wire you sign** (the signed message bytes) | A receipt holds only a hash. With blind stamps (the default) VERNOT Cloud never sees the message, so you are the only one who has it. Without the wire a receipt is still valid, but you cannot show what was signed. | Your agents, at signing time |
| **Every receipt** | The stamp's proof: attestation, signature, inclusion proof, checkpoint. | The stamp answer (`receipt`), or `GET /api/vernot/receipts/<log_index>` |
| **trust.json** | The public keys a checker needs. | `GET /api/vernot/trust-keys` (open, no key), then add `signers` (below) |
| **Your signers' key records** | Whether each agent key was trusted at the receipt's time. | `GET /api/vernot/public-keys/<key_id>?signed=1` (signed by the registry key), or the public keys you already hold |
| **A revocation feed snapshot** | Revocations recorded before the service went away. | `GET /api/vernot/revocations?since=0` (pages: keep calling with `since` = the last size) |
| **Anchor records** | Outside time: TSA time-stamps, a Sigstore Rekor entry and an OpenTimestamps file over the log checkpoints, so the receipt's time does not rest on our keys alone. | `GET /api/vernot/anchors?limit=48`, then `&before=<oldest id>` to page back |

Save them on a schedule: wires and receipts as you go, trust keys and signer records when a key
is added or rotated, the revocation feed and anchors daily. Keep copies somewhere VERNOT Cloud
does not control.

## trust.json

The answer of `GET /api/vernot/trust-keys` is already a valid trust.json. Add the rest by hand
or with a script:

```json
{
  "attester": { "key_id": "…", "public_key": "<base64url>", "algorithm": "ML-DSA-44" },
  "receipt_log": { "public_key": "<base64url>", "origin": "…", "log_id": "…" },
  "registry": { "public_key": "<base64url>" },
  "revocation_log": { "public_key": "<base64url>", "origin": "…" },

  "signers": [
    { "record": { "key_id": "…", "public_key": "…", "algorithm": "ML-DSA-44", "…": "…" }, "issued_at": "…", "signature": "…" },
    { "public_key": "<base64 of an agent public key you hold>" }
  ],
  "revocation_feed": [ { "checkpoint": "…", "entries": [], "consistency": [], "since": 0 } ],
  "tsa_pins": ["<hex SHA-256 of a TSA's SPKI>"],
  "min_tsa": 2,
  "rekor": { "anchor_spki": "<base64 SPKI of the anchor key>", "rekor_key": "<PEM, optional>" }
}
```

| Field | Required | Notes |
|---|---|---|
| `attester` or `attesters` | yes | One key, or a list across a rotation. Add `revoked_at` / `compromised_since` if one was revoked. |
| `receipt_log` or `receipt_logs` | yes | Public key and origin of each receipt log you trust. |
| `signers` | for every signer | A signed registry record (checked against `registry`, judged as of its `issued_at`) or a plain record you vouch for: `public_key`, and optionally `algorithm`, `expires_at`, `revoked_at`, `compromised_since`, `formats`. A receipt whose signer is not listed fails with `signer_key_unknown`. |
| `registry` | with signed records | The registry public key. |
| `revocation_feed` | no | One feed page or a list of pages in order. Needs `revocation_log`. It can only make a key less trusted: the earliest revocation wins. |
| `tsa_pins`, `min_tsa` | no | Default: the built-in pins of the SDK, at least 2 distinct TSAs. |
| `rekor` | no | When set, an anchor must also carry a valid Rekor entry under that key. |

Keys are base64 or base64url.

## Enterprise: the check kit

Where it is turned on, scheduled exports bring everything in the table above except the messages: a `vernot-keys-....json`
file and a `vernot-check-kit-....zip` beside the audit packs. Unzip the kit, turn the network off, open
`check-receipts.html` and choose the folder, or run:

```
node check-receipts.mjs ./exports ./messages --keys trust-keys.json
```

`trust-keys.json` is the answer of `GET /api/vernot/trust-keys`, saved on day one and kept outside the export folder. Exit
code: 0 for a pass, 1 for a problem, 2 when it cannot read what it was given.

## Checking one receipt

```
vernot verify receipt 1234.json --wire 1234.wire --trust trust.json
1234.json  ok  log_index 1234  attested 2026-12-11T17:53:14.971Z
```

Add `--anchors anchors.json` to date it by an outside time-stamp, and `--require-anchor` to
fail when no anchor dates it. `--json` prints the full result. Without `--wire` the answer is
`ok, wire missing` and the exit code is 1 (0 with `--warn-missing-wires`).

What is checked, in order: the attester key and its status at the receipt time, the attestation
signature, that the wire is the one attested (for a blind receipt, the wire is turned into its
blind request with the signer's public key and SHA-256 of mu is compared), the signer's key
status at the first checkpoint time, the signer's own signature on the wire, the inclusion
proof, the signed checkpoint, and, with anchors, two or more TSA tokens under the pinned TSAs,
the Rekor entry when `rekor` is set, and the shape of the OpenTimestamps file.

Bitcoin confirmation of the OpenTimestamps file is not checked offline. When an anchor has one,
the command prints the `ots verify -d <digest> anchor-<id>.ots` command to run with the
OpenTimestamps client after saving the anchor's `ots` field as a file:

```
jq -r '.anchors[] | select(.id == 42) | .ots' anchors.json | base64 -d > anchor-42.ots
ots verify -d <digest> anchor-42.ots
```

An anchor dates a receipt when it holds the receipt's own checkpoint, or a later (or earlier)
checkpoint of the same log plus a consistency proof between the two tree sizes. Add the proofs
to anchors.json as `"proofs": [{ "from": N, "to": M, "hashes": [...] }]`, from
`GET /api/vernot/receipts/consistency?from=N&to=M`.

## Checking a whole folder

```
vernot verify dir receipts/ --wires wires/ --trust trust.json
0.json  ok  log_index 0  attested 2026-12-11T17:53:14.971Z
1.json  ok  log_index 1  attested 2026-12-11T17:53:14.993Z
2.json  ok, wire missing  log_index 2  attested 2026-12-11T17:53:15.012Z
3 receipts: 2 ok, 1 wire missing, 0 wire mismatch, 0 failed
A receipt with its wire missing is valid, but you cannot show what was signed without the wire.
```

Every `.json` file in the receipts folder is a receipt. Wires are matched by digest, so their
file names do not matter: SHA-256 of the wire for full stamps, SHA-256 of mu for blind stamps.
A wire saved under the receipt's own name (`42.json` and `42.wire`) that does not match is
reported as `wire mismatch`.

| Status | Meaning |
|---|---|
| `ok` | The receipt checks out and the wire is the one attested. |
| `ok, wire missing` | The receipt checks out, but no wire matches its digest. |
| `wire mismatch` | The wire next to it is not the one attested. |
| any other code | The receipt fails: `bad_signature`, `bad_inclusion`, `bad_checkpoint`, `log_unknown`, `key_unknown`, `signer_key_unknown`, `signer_key_revoked`, `signer_key_expired`, `signer_bad_signature`, `unanchored`, `anchor_<reason>` and so on. |

Exit code: 0 when every receipt is ok, 1 when any fails or does not match, or a wire is missing
(add `--warn-missing-wires` to only warn), 2 on bad usage or an unusable trust.json.

## Handing evidence to someone else: a proof package

```
vernot pack receipts/ --messages wires/ --files files/ --trust trust.json --anchors anchors.json \
  --title "Purchase order 4471" --out proof.zip
vernot verify-pack proof.zip
```

`vernot pack` puts the receipts, the signed messages you kept, the files a stamped record lists, the
keys and the outside timestamps into one zip, with a cover page a lawyer or a business partner can read
(HTML and PDF). It runs on your machine and uploads nothing. With `VERNOT_API_KEY` set you can name
receipts or dates instead of a folder (`--receipts 17,s2/8`, or `--from` and `--to`), and it fetches
the receipts, keys and timestamps from VERNOT Cloud first.

A receipt covers the signed message, not a loose file. A file is tied to a receipt only when a signed
record (`vernot stamp`) lists it. A receipt whose message is not in the package shows as
"fingerprint only": it proves when something was stamped and by which key, not what it said.

`vernot verify-pack` checks every signature, log proof and timestamp offline, and that the cover says
what the evidence says. The keys inside a package are the sender's copy: pass your own `--trust` file
when you need to be sure whose they are.

## For an auditor: an audit pack or a folder of scheduled exports

```
curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys
vernot verify-pack ./exports --trust trust.json
```

The folder is where scheduled exports arrive: `vernot-audit-pack-...-part-001.zip` files and one
`vernot-audit-export-....json` index for each period. The command also takes a single audit pack downloaded from the
dashboard; a single pack can also be dropped on https://vernot.dev/verify. The command checks, offline:

- every file an index lists is there, with the right SHA-256, and no pack is left that no index lists
- every receipt: the attester's signature, its place in the log and the signed checkpoint
- every checkpoint in a pack is an earlier state of the newest one, so the log was only added to
- the counts add up, and it names any days between exports that nothing covers

What it does not show: which receipts belong to the account is what VERNOT Cloud says, so it cannot prove that one was
left off the list. A receipt with no signed checkpoint from its first day is counted apart, because only the service
vouches for its time. `summary.pdf` is a copy to read: the check covers `bundle.json`.

Exit code: 0 when everything checks out, 1 when anything fails, 2 on bad usage. `--json` gives the whole result, with a
code for each failure (`export_part_missing`, `export_part_changed`, `audit_receipt_failed` and so on), all listed in
[TOOL-ERROR-CODES.md](TOOL-ERROR-CODES.md). The Python command (`pip install vernot`) gives the same answers.

## Air gapped: refuse an old registry snapshot (fail closed)

A registry snapshot is the signed key records of the signers you check plus the whole revocation
feed, under a checkpoint signed and dated by the revocation log key (spec 12.4.1, draft). Nothing
in it is newly signed: it bundles what the registry and the feed already sign.

Pull one on a connected machine (needs `VERNOT_API_KEY`; trust.json must hold the `registry` and
`revocation_log` keys, as `GET /api/vernot/trust-keys` gives them):

```
vernot snapshot pull --trust trust.json --signer <key_id> --out snapshot.json
saved registry snapshot dated 2026-12-17T09:00:00.000Z: 3 revocations, 1 signer record: snapshot.json
```

`vernot snapshot pull` is in the Python package from 0.4.0 and the npm package from 0.7.0. Or save the same file by hand: `{"v": 1, "signers": [...], "revocation_feed": [...]}`,
with each signer from `GET /api/vernot/public-keys/<key_id>?signed=1` and the feed from
`GET /api/vernot/revocations?since=0`, then `?since=N` until a page comes back empty.

Carry it across the gap and check with a maximum age:

```
vernot verify dir receipts/ --wires wires/ --trust trust.json --snapshot snapshot.json --max-age 24h
```

The command exits 2 and checks nothing when the snapshot is older than `--max-age` (or dated more
than 5 minutes ahead), when a signer record or feed page does not verify under the keys pinned in
trust.json (tampered, or signed by another key), or when `--max-age` is missing. A key revoked
after the snapshot's date is unknown to you until the next pull; `--max-age` bounds how long.
`--max-age` without `--snapshot` dates the `revocation_feed` kept inside trust.json the same way.
Python's `vernot` command takes the same two options and gives the same answers.

## What you lose without VERNOT Cloud, and what you keep

You keep every receipt you already hold, and it checks out offline for as long as you keep the
files above. Anchors already made keep dating them.

You lose new stamps, new checkpoints and new anchors, and revocations after your last feed
snapshot. A key revoked after that snapshot is judged with what you saved, so the result says
when the feed was last checked (`feed_checked_at` in `--json`).

## Running the command

Both packages have the command. Python: `pip install vernot` (0.3.0 or newer), then `vernot verify ...`,
or `python -m vernot verify ...`. Node: `npx -p @vernotprotocol/sdk vernot verify ...` (0.7.0 or newer).
From Python code, `vernot.offline_verify` has `load_trust`,
`load_anchors`, `verify_one` and `verify_folder`.

From TypeScript code, `verifyReceipt` in `@vernotprotocol/sdk` checks one receipt and its wire; the
command covers folders and outside anchors.
