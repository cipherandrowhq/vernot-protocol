"""Card numbers never reach Cloud in the words an agent sends. Same cases as the TypeScript package's hideCards.spec.ts."""
import json

import pytest

from vernot.ask_wire import read_per, words_of
from vernot.summary import clean_summary, hide_cards

CARDS = ["4242424242424242", "4242 4242 4242 4242", "4242-4242-4242-4242", "5555555555554444", "2223003122003222", "378282246310005", "3782 822463 10005", "6011111111111117", "30569309025904", "3566002020360505", "6200000000000005"]
FINE = ["4242424242424241", "1798830000000", "APP-42621", "order 1234567890123456", "+1 415 555 0132 ext 4455", "GB29 NWBK 6016 1331 9268 19", "0.4242424242424242", "42424242424242424242424", "4006381333931", "2027-01-10 15:00:00"]


@pytest.mark.parametrize("card", CARDS)
def test_leaves_the_last_four_digits_of_a_card(card):
    last = "".join(c for c in card if c.isdigit())[-4:]
    assert hide_cards(f"Charge {card} 12/27 now") == f"Charge (looks like a card number, ends {last}) 12/27 now"


@pytest.mark.parametrize("text", FINE)
def test_leaves_other_numbers_alone(text):
    assert hide_cards(text) == text


def test_finds_them_wherever_they_are():
    assert hide_cards("ref 12 4242 4242 4242 4242") == "ref 12 (looks like a card number, ends 4242)"
    assert hide_cards("4242424242424242,378282246310005") == "(looks like a card number, ends 4242),(looks like a card number, ends 0005)"
    once = clean_summary("Pay 4242424242424242")
    assert once and clean_summary(once) == once
    w = json.dumps(words_of({"note": "card 4242 4242 4242 4242", "pay": {"pan": 4242424242424242, "list": ["378282246310005"]}, "long": "x" * 1_990 + "4242424242424242"}, "Pay", "5555555555554444"))
    assert not any(x in w for x in ("4242 4242", "42424242", "3782", "5555"))
    assert read_per(4242424242424242) == "(looks like a card number, ends 4242)"
