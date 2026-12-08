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
from .stamp import JsonFileStampStore, MemoryStampStore, QueuedStamp, StampOutcome, Stamper
from .trail import Trail, TrailReport, load_trail, verify_trail
from .identity_file import default_identity_path, load_or_create_identity
from .blind import BLIND_RULE_SET, blind_digest_hex, blind_stamp_request
from .a2a_card import sign_agent_card, verify_agent_card
from .delegation import check_message_delegation, issue_grant, verify_delegation

__all__ = [
    "jcs", "parse_ijson", "VernotError", "VernotJ", "assert_signable", "now_iso", "BROADCAST", "Identity", "Vernot", "create_identity",
    "fresh_id", "new_message", "MESSAGE_TYPES", "public_record", "KeyRecord", "ReplayGuard", "StaticKeyResolver", "VerifyResult",
    "SpiffeCheck", "check_spiffe_caller", "parse_spiffe_id", "OWNER_DOC_PATH", "OwnerCheck", "OwnerDomainChecker",
    "owner_document", "JsonFileStampStore", "MemoryStampStore", "QueuedStamp", "StampOutcome", "Stamper",
    "Trail", "TrailReport", "load_trail", "verify_trail", "default_identity_path", "load_or_create_identity",
    "BLIND_RULE_SET", "blind_digest_hex", "blind_stamp_request",
    "sign_agent_card", "verify_agent_card",
    "issue_grant", "verify_delegation", "check_message_delegation",
]
__version__ = "0.1.0"
