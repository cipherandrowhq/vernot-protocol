# SPDX-License-Identifier: Apache-2.0
"""Ed25519 verification with the same rules as the TypeScript SDK (@noble/curves, zip215=False).

RFC 8032 decoding (y < p, no "negative zero"), a small-order public key is refused, S < L, and the
cofactored equation [8][S]B == [8]R + [8][k]A. OpenSSL accepts small-order keys and checks the
cofactorless equation, so a hybrid signature could verify in one SDK and not the other.
Public data only, so plain integer arithmetic is fine here.
"""
from __future__ import annotations

import hashlib

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
D = (-121665 * pow(121666, P - 2, P)) % P
SQRT_M1 = pow(2, (P - 1) // 4, P)

_Point = tuple[int, int, int, int]  # extended coordinates (X, Y, Z, T)
IDENTITY: _Point = (0, 1, 1, 0)
_BY = 4 * pow(5, P - 2, P) % P


def _add(p: _Point, q: _Point) -> _Point:
    x1, y1, z1, t1 = p
    x2, y2, z2, t2 = q
    a = (y1 - x1) * (y2 - x2) % P
    b = (y1 + x1) * (y2 + x2) % P
    c = 2 * t1 * t2 * D % P
    d = 2 * z1 * z2 % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return (e * f % P, g * h % P, f * g % P, e * h % P)


def _mul(k: int, p: _Point) -> _Point:
    r = IDENTITY
    while k:
        if k & 1:
            r = _add(r, p)
        p = _add(p, p)
        k >>= 1
    return r


def _is_identity(p: _Point) -> bool:
    x, y, z, _ = p
    return x % P == 0 and (y - z) % P == 0


def _decode(b: bytes) -> _Point | None:
    """RFC 8032 5.1.3, strict: None for y >= p, a non-square, or x = 0 with the sign bit set."""
    if len(b) != 32:
        return None
    n = int.from_bytes(b, "little")
    sign = n >> 255
    y = n & ((1 << 255) - 1)
    if y >= P:
        return None
    u, v = (y * y - 1) % P, (D * y * y + 1) % P
    x = u * pow(v, 3, P) * pow(u * pow(v, 7, P), (P - 5) // 8, P) % P
    vx2 = v * x * x % P
    if vx2 == u % P:
        pass
    elif vx2 == (-u) % P:
        x = x * SQRT_M1 % P
    else:
        return None
    if x == 0 and sign:
        return None
    if (x & 1) != sign:
        x = P - x
    return (x, y, 1, x * y % P)


_B = _decode(_BY.to_bytes(32, "little"))
assert _B is not None


def verify(sig: bytes, msg: bytes, pk: bytes) -> bool:
    if len(sig) != 64 or len(pk) != 32:
        return False
    a, r = _decode(pk), _decode(sig[:32])
    if a is None or r is None:
        return False
    if _is_identity(_mul(8, a)):  # small-order public key
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= L:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pk + msg).digest(), "little") % L
    lhs = _mul(8, _mul(s, _B))
    rhs = _mul(8, _add(r, _mul(k, a)))
    x1, y1, z1, _ = lhs
    x2, y2, z2, _ = rhs
    return (x1 * z2 - x2 * z1) % P == 0 and (y1 * z2 - y2 * z1) % P == 0
