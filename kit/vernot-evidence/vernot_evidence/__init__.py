# SPDX-License-Identifier: Apache-2.0
"""Signed evidence logs for robots and self-driving vehicles. See core.py."""
from .core import EVIDENCE_KEY, EvidenceRecorder, EvidenceReport, load_salt, read_log, verify_evidence

__all__ = ["EvidenceRecorder", "EvidenceReport", "verify_evidence", "read_log", "load_salt", "EVIDENCE_KEY"]
__version__ = "0.1.0"
