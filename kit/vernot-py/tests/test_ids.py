# SPDX-License-Identifier: Apache-2.0
import re

from vernot import fresh_id


def test_fresh_id_has_128_random_bits():
    assert re.fullmatch(r"msg_[0-9a-f]{32}", fresh_id())
    assert len({fresh_id() for _ in range(1000)}) == 1000
