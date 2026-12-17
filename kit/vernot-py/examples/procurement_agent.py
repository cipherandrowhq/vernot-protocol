# SPDX-License-Identifier: Apache-2.0
"""A purchasing agent whose every quote request and purchase order is signed, then checked by the vendor.

    python examples/procurement_agent.py

The buyer's agent signs each tool call and result into a trail. The vendor gets a copy with the values removed
(amounts, SKUs, account numbers are salted digests) and checks it: every step is signed by the buyer's key, in
order, nothing cut. If the buyer later disputes the order, the sealed trail shows what the agent sent.

This signs and records only. It does not cap spend or ask a person: those controls are a Vernot Cloud
(paid gateway) feature, and `before_buy` below is the one place the open kit leaves for them.
"""
from vernot import Vernot, create_identity, public_record
from vernot.trail import Trail, verify_trail

buyer = create_identity()
v = Vernot(buyer, [public_record(buyer)], format="json")
trail = Trail(v, redactable=True)


def before_buy(sku: str, qty: int, unit_price_cents: int) -> None:
    """Hook point. Open kit: does nothing. The paid gateway plugs spend caps and approvals in here."""


def request_quote(sku: str, qty: int) -> dict:
    trail.call("q1", "request_quote", {"sku": sku, "qty": qty})
    quote = {"sku": sku, "qty": qty, "unit_price_cents": 1250, "valid_for_s": 900}
    trail.result("q1", quote)
    return quote


def place_order(quote: dict) -> dict:
    before_buy(quote["sku"], quote["qty"], quote["unit_price_cents"])
    trail.call("o1", "place_order", {"sku": quote["sku"], "qty": quote["qty"], "unit_price_cents": quote["unit_price_cents"]})
    order = {"po": "PO-1042", "total_cents": quote["qty"] * quote["unit_price_cents"]}
    trail.result("o1", order)
    return order


order = place_order(request_quote("WIDGET-9", 400))
trail.output(f"ordered {order['po']}")
trail.seal()

from vernot.trail import redact_trail  # the copy that goes to the vendor: no values, no salts

shared = redact_trail(trail.records)
rep = verify_trail(shared, [public_record(buyer)], require_sealed=True)
print(f"vendor check: ok={rep.ok} sealed={rep.sealed} records={rep.records}")
assert "WIDGET-9" not in str(shared) and "PO-1042" not in str(shared)
print("shared copy holds no SKU, quantity, price or PO number")
