# SPDX-License-Identifier: Apache-2.0
"""The Vernot-Receipt header; the shared cases are conformance/vectors/receipt_header-parse.json."""
import json
from pathlib import Path

import pytest

from vernot import ReceiptPointer, format_receipt_header, parse_receipt_header, pointer_for

A, B, LOG = "a" * 64, "b" * 64, "c" * 64
ITEM = f'"{A}";log="{LOG}";index=7'


def test_round_trip():
    items = [ReceiptPointer(A, LOG, 0), pointer_for(B, {"attestation": {"log_id": LOG, "log_index": 999_999_999_999_999}}, blind=True)]
    value = format_receipt_header(items)
    assert value == f'"{A}";log="{LOG}";index=0, "{B}";log="{LOG}";index=999999999999999;blind'
    assert parse_receipt_header(value) == items


@pytest.mark.parametrize("value", [
    "", " ", ",", ITEM + ",", "," + ITEM, f"({ITEM})", f'"{A}"', f'"{A}";log={LOG};index=7', f'"{A}";log="{LOG}";index=-1',
    f'"{A}";log="{LOG}";index=7.0', f'"{A}";log="{LOG}";index=1234567890123456', f'"{A}";log="{LOG}";index=٣',
    f'"{A.upper()}";log="{LOG}";index=7', ITEM + ";blind=1", ITEM + ' "x"', f'"{A}\n";log="{LOG}";index=7', '"\\', '"abc', ITEM + "\n",
    ", ".join([ITEM] * 17), ITEM + ";pad=\"" + "x" * 4096 + '"', "\ud800",
])
def test_refused(value):
    with pytest.raises(ValueError):
        parse_receipt_header(value)


@pytest.mark.parametrize("value", [ITEM + ";new=tok", "  " + ITEM + "\t", f'"{A}";index=1;log="{LOG}";index=7', ITEM + ";blind=?0"])
def test_accepted(value):
    assert parse_receipt_header(value) == [ReceiptPointer(A, LOG, 7)]


def test_shared_cases():
    f = Path(__file__).resolve().parents[3] / "conformance/vectors/receipt_header-parse.json"
    if not f.exists():
        pytest.skip("conformance vectors are not in this checkout")
    for c in json.loads(f.read_text())["cases"]:
        try:
            got = [(p.message_sha256, p.log_id, p.log_index, p.blind) for p in parse_receipt_header(c["input"]["value"])]
        except ValueError:
            got = None
        want = [(i["message_sha256"], i["log_id"], i["log_index"], i.get("blind", False)) for i in c["expect"]["items"]] if c["expect"]["valid"] else None
        assert got == want, c["id"]


@pytest.mark.parametrize("bad", [(A[:-1], LOG, 1), (A, LOG + "\n", 1), (A, LOG, -1), (A, LOG, True), (A, LOG, 10**15)])
def test_pointer_checks_its_fields(bad):
    with pytest.raises(ValueError):
        ReceiptPointer(*bad)
