# Error codes of the checking tools

Codes for a message, a caller or a receipt are in the protocol: Section 14 of
[the specification](../spec/VERNOT-SPEC.md). They are frozen. The tools below sit on top of the protocol and have
their own codes. TypeScript and Python give the same code for the same input, and the same shared test files check both.
A code is never given a new meaning; a later version may add codes.

A program should act on the code, not on the sentence printed beside it.

## Proof packages

`vernot verify-pack` on a proof package, `verifyProofPackage`, `verify_proof_package`, the Verify page and the MCP
tool `vernot_proof_package_check`. With `pack_receipt_failed`, `failures` holds the receipt's own code from
Section 14. Shared cases: `test-vectors/vernot-proof-package.json`.

| Code | Meaning |
| --- | --- |
| `pack_manifest_invalid` | The file list is missing or unreadable |
| `pack_manifest_changed` | The file list is not the one you were given the hash of |
| `pack_file_changed` | A file was changed after the package was made |
| `pack_file_missing` | A file is missing |
| `pack_file_unlisted` | A file was added |
| `pack_file_unexpected` | A file that no proof package has was added |
| `pack_receipt_failed` | A receipt does not check out |
| `pack_message_unmatched` | A message has no receipt |
| `pack_file_not_stamped` | A file is not listed in any stamped record |
| `pack_page_changed` | A page says something the receipts do not |
| `pack_page_disagrees` | A page shows a name or time that your keys do not support |
| `pack_cover_version_unknown` | The package was made by a different version, so its cover pages cannot be checked here (vernot verify-pack --ignore-cover checks only the receipts) |
| `trust_refused` | Your trust file was refused |
| `trust_unreadable` | Your trust file could not be read |
| `pack_no_receipts` | It holds no receipts |
| `pack_about_invalid` | Its title page data is missing or unreadable |
| `pack_trust_invalid` | Its key file is missing or unreadable |
| `pack_anchors_invalid` | Its timestamp file is missing or unreadable |
| `pack_receipt_invalid` | A receipt is unreadable |
| `pack_receipt_misnamed` | A receipt has the wrong name |

## Audit packs and scheduled exports

`vernot verify-pack` on an audit pack or a folder of exports, `verify_audit_pack` and `verify_audit_exports` in
Python, the Verify page (one pack at a time) and the MCP tool `vernot_proof_package_check`. With
`audit_receipt_failed`, `failures` holds the receipt's own code from Section 14. Shared cases:
`test-vectors/vernot-audit-pack.json`.

| Code | Meaning |
| --- | --- |
| `audit_manifest_invalid` | The file list is missing or unreadable |
| `audit_file_changed` | A file was changed after the pack was made |
| `audit_file_missing` | A file is missing |
| `audit_file_unlisted` | A file was added |
| `audit_bundle_invalid` | Bundle.json is missing or unreadable |
| `audit_keys_missing` | The pack holds no public keys; pass VERNOT's published keys with --trust |
| `audit_trust_refused` | The keys could not be used |
| `audit_checkpoint_invalid` | The log's signed checkpoint does not check out |
| `audit_log_inconsistent` | Two states of the log do not agree with each other |
| `audit_receipt_failed` | A receipt does not check out |
| `audit_receipt_twice` | A receipt is in the pack twice |
| `audit_receipt_outside_range` | A receipt was stamped outside the dates of the pack |
| `audit_time_changed` | A receipt's listed time is not the time that was signed |
| `audit_summary_wrong` | The summary does not match the receipts |
| `export_index_invalid` | An index file is unreadable |
| `export_index_missing` | There is no index file, so it cannot be shown that every part is here |
| `export_part_missing` | A part listed in the index is missing |
| `export_part_changed` | A part is not the one the index lists |
| `export_part_unlisted` | A pack is listed in no index |
| `export_part_failed` | A part does not check out |
| `export_part_mismatch` | A part is not about what the index says |

## File timestamps

`vernot verify-anchor`, `checkFileAnchor`, `check_file_anchor` and the MCP tool `vernot_file_anchor_check`. Shared
cases: `test-vectors/vernot-file-anchor.json`.

| Code | Meaning |
| --- | --- |
| `bad_record` | This is not a VERNOT file anchor |
| `wrong_file` | The file is not the one that was anchored: it has a different fingerprint |
| `too_few_tsa` | Too few time-stamp tokens from authorities you trust |
| `bad_ots` | The Bitcoin proof is broken or for another file |

## Several approvers

`checkApprovalQuorum` and `check_approval_quorum` (specification, Section 12.10). Shared cases: the
`approval_quorum.check` cases of the conformance suite.

| Code | Meaning |
| --- | --- |
| `quorum_not_met` | Fewer different people approved than the rule asks for; `have` and `need` say how many |
| `quorum_denied` | Someone in the set signed a denial, which ends it whoever else approved; `denied_by` names their key |
| `quorum_rule_invalid` | The rule cannot be used, for example it asks for more people than the set holds |
| `quorum_too_many_records` | More than 64 approvals were passed in |
| `quorum_target_missing` | The agent, action or target to compare with was not given |
| `unavailable` | A key could not be looked up. It may be a denial, so nothing is approved; try again |

## Key custody proofs

`verifyAndroidCustody`, `verifyAppleCustody` and `verifyTpmCustody` (TypeScript only), and `reason` in the answer of
`POST /api/vernot/keys` when a proof is refused. The key is not registered then.

| Code | Meaning |
| --- | --- |
| `evidence_invalid` | The proof is malformed or cannot be read |
| `evidence_untrusted` | The certificates do not lead to a hardware maker's root that is trusted here |
| `evidence_expired` | A certificate in the chain is not valid today; make a new proof on the device |
| `evidence_revoked` | The maker revoked a certificate in the chain |
| `evidence_mismatch` | The proof was made for another key, agent or account |
| `evidence_not_hardware` | The proof does not show a signing key made inside a secure chip |
| `evidence_unavailable` | The maker's revocation list could not be read; try again |

## Stopped agent

`AgentStoppedError`, code `agent_stopped`: someone pressed Stop on this agent in the VERNOT Cloud dashboard, so the tool did
not run. It works again after Start. Like `SpendLimitError`, it is a `ToolRefusedError`.

`StopUnknownError`, code `stop_unknown`: the trail was told to hold this tool back unless VERNOT Cloud says the agent may work
(`blockIfUnsure`, Python `block_if_unsure`), and it did not say so within 6 seconds. The tool did not run. Also a
`ToolRefusedError`. Off unless you turn it on.

## Spending limit

`spendLimit` and Python `SpendLimit`. The error is `SpendLimitError` with the code `spend_limit`, and its `reason` is one
of these. In every case the tool did not run.

| Reason | Meaning |
| --- | --- |
| `over_call` | The amount is over the limit for one call |
| `over_day` | The amount would take the UTC day over its limit |
| `over_month` | The amount would take the UTC month over its limit |
| `amount_unreadable` | The call has no plain amount where the limit looks for it |
| `state_unreadable` | The saved total is damaged or cannot be read or written |

## Key custody in the public log

`checkCustodyLog`, `checkCustodyInFeed` and `lookupCustody` (Python `check_custody_log`, `check_custody_in_feed`),
`vernot_key_custody_check` and `cloud custody` in the MCP package, and the warning `vernot verify` gives with a feed or
a snapshot. None of them changes whether a message or receipt is valid.

| Code | Meaning |
| --- | --- |
| `custody_not_checked` | The key record does not say that a hardware maker's proof was checked |
| `custody_log_missing` | The public log has no entry for this key's custody proof |
| `custody_log_bad_proof` | The log proof is not in a form this version can read |
| `custody_log_bad_checkpoint` | The checkpoint is not signed by the log you trust |
| `custody_log_not_included` | The entry is not in the log at that checkpoint |
| `custody_log_mismatch` | The entry is for another key, proof or date |
| `custody_log_bad_time` | The dates do not fit: the check, the entry and the checkpoint must follow each other |
