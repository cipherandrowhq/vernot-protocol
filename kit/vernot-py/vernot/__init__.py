# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Python: post-quantum signed messages for AI agents (ML-DSA-44, optional ML-DSA-44 + Ed25519).

    from vernot import create_identity, public_record, Vernot
"""
from .jcs import jcs, parse_ijson
from .message import VernotError, VernotJ, assert_signable, now_iso
from .sdk import BROADCAST, MESSAGE_TYPES, Identity, Vernot, create_identity, fresh_id, new_message, public_record
from .verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyResult
from .spiffe import SpiffeCheck, check_spiffe_caller, parse_spiffe_id
from .owner import OWNER_DOC_PATH, OwnerCheck, OwnerDomainChecker, owner_document
from .stamp import STAMP_MANY_MAX, JsonFileStampStore, MemoryStampStore, QueuedStamp, StampManyOutcome, StampOutcome, Stamper, register_agent_key
from .batch_stream import stream_stamp_wires
from .ephemeral import Ephemeral, ephemeral_stamper
from .trail import Trail, TrailReport, check_value_digest, load_trail, redact_trail, verify_trail
from .record import RecordReport, StampRecordResult, hash_file, infer_kind, resolve_scope, stamp_record, stamp_scope_allows, verify_record
from .session import SessionReport, SessionStamper, session_head, verify_session
from .identity_file import default_identity_path, load_or_create_identity
from .blind import BLIND_RULE_SET, blind_digest_hex, blind_stamp_request, check_blind_request
from .a2a_card import sign_agent_card, verify_agent_card
from .delegation import ARCHIVE_LEDGER, MemoryGrantLedger, check_message_delegation, issue_grant, verify_delegation
from .grant_revocation import read_grant_status, registry_grant_status, revoke_grant, verify_grant_revocation
from .acceptance import ACCEPT_META_KEY, acceptance_message, check_acceptance, parse_acceptance
from .tools import signed_tool
from .wag import WAG_ATH_KEY, WagCheck, check_wag_caller, wag_token_hash
from .approval import action_target, approval_hash, note_hash, parse_approval, sign_approval, verify_approval
from .provenance import MODEL_META_KEY, check_provenance, encode_provenance, model_provenance, parse_provenance, prompt_hash

__all__ = [
    "stream_stamp_wires", "Ephemeral", "ephemeral_stamper", "STAMP_MANY_MAX", "StampManyOutcome",
    "jcs", "parse_ijson", "VernotError", "VernotJ", "assert_signable", "now_iso", "BROADCAST", "Identity", "Vernot", "create_identity",
    "fresh_id", "new_message", "MESSAGE_TYPES", "public_record", "KeyRecord", "ReplayGuard", "StaticKeyResolver", "VerifyResult",
    "SpiffeCheck", "check_spiffe_caller", "parse_spiffe_id", "OWNER_DOC_PATH", "OwnerCheck", "OwnerDomainChecker",
    "owner_document", "JsonFileStampStore", "MemoryStampStore", "QueuedStamp", "StampOutcome", "Stamper", "register_agent_key",
    "Trail", "TrailReport", "check_value_digest", "load_trail", "redact_trail", "verify_trail",
    "stamp_record", "verify_record", "hash_file", "infer_kind", "resolve_scope", "stamp_scope_allows", "StampRecordResult", "RecordReport",
    "SessionStamper", "SessionReport", "verify_session", "session_head", "default_identity_path", "load_or_create_identity",
    "BLIND_RULE_SET", "blind_digest_hex", "blind_stamp_request", "check_blind_request",
    "sign_agent_card", "verify_agent_card",
    "issue_grant", "verify_delegation", "check_message_delegation", "MemoryGrantLedger", "ARCHIVE_LEDGER",
    "revoke_grant", "verify_grant_revocation", "read_grant_status", "registry_grant_status",
    "acceptance_message", "check_acceptance", "parse_acceptance", "ACCEPT_META_KEY",
    "signed_tool", "WAG_ATH_KEY", "WagCheck", "check_wag_caller", "wag_token_hash",
    "sign_approval", "verify_approval", "parse_approval", "approval_hash", "action_target", "note_hash",
    "model_provenance", "encode_provenance", "parse_provenance", "check_provenance", "prompt_hash", "MODEL_META_KEY",
]
__version__ = "0.6.0"
