# SPDX-License-Identifier: Apache-2.0
"""What a receiver does about cancelled grants (spec 12.8.1) when it was not given a status source.

DEFAULT_GRANT_STATUS is the one line that decides it. Mirrors src/vernot/grantStatusDefault.ts:

    every   ask VERNOT Cloud about every grant of every delegated call
    risky   the same, only for A2A messages and for calls that look like they move money or cannot be undone (looks_risky)
    warn    do not ask; warn once
    off     do not ask
"""
from __future__ import annotations

import logging
import re
import time
from typing import Any, Callable, Optional, Union

from .delegation import Grant, GrantStatusCheck
from .grant_revocation import registry_lookup
from .verify import from_b64url

__all__ = ["DEFAULT_GRANT_STATUS", "GRANT_STATUS_MODES", "cloud_grant_status", "grant_status_for", "looks_risky"]

_log = logging.getLogger("vernot")

DEFAULT_GRANT_STATUS = "every"
GRANT_STATUS_MODES = ("every", "risky", "warn", "off")

CLOUD_REGISTRY_URL = "https://api.vernot.dev"
# VERNOT Cloud's registry key, as GET /api/vernot/trust-keys publishes it.
CLOUD_REGISTRY_PUBLIC_KEY = (
    "p4DOcGQ3Ap3T39iFB--R2VhtgEteNL3Wfr3eSLregvQUPQNMAGZeTbWuJj7MLa-8pVnezFA7H1Qpx5BYFKpV7hp0sdHsGb72sP0UCQeSj90eIz"
    "Mmj0TEOhLWrntdp0k_RsJW-gYOGUeBgo8dpmvj9cTK27cOXfcZ6iqgjREPkN6KS4p3AxJSDa0AK-5ulCsuzDQMDl2c5yzxSR_GrJmtj0BWJ5UV"
    "wRqgWjZgwvxlJgT6UMTj2sGS5UO-mCTmbI1qNATBslADBbj8pB-VPV1uwjrw3t-cPNrouls9VVjfPcy745kImTqS62tjsgGV3MRZAJgg3lK4Am"
    "ftxkFLen1Q7wYuxMT4axtc5I5SRtIjdXsFvk05ySTn6CmS0C-VtV7G8RIr_4aQrIqxgkI6M_CIlLyEt6CDMHAnX_6aIgCllVkmuQsR3byh1TLS"
    "c_DYiprFLDsxGtGzc5re0MV5K5JsyevLLsDwzRnl1zhInmNm18LCIN-qifjFg2nOtAZNXQDG8IAdVxc1AM-yfDYo7FxdtRSozBVeC5_tx0rE8j"
    "F12VbVsooz5Hq-iKIuv2GOIYSZeILeVhHMnz8ztU_Jm_xsMZLtVaS6jBSHYRUmXN_Zp8e6onq_6F6NvJvaJ98LYEI97jK9x337lIrU-ObRdUiv"
    "pI0K6Lfybo7YBYTSjmqJheuKUQ45Zpq80TNR2ZYMUjyJt70_akx_FhQO_1etqD_Kspf7NsYW23UtNEWMDdbJUHmJMiNOx6yIwxeCr84Giwji2m"
    "-fA4V92F6qQf9m6ajCEnEzE_amHIgRK6S4j1JwuF49KwFLzpJttljMVqMMemgDdn0JYo6QT5kVuDiUzHPDbx1eDseOtxCfvTjzIdHMg_h4svxP"
    "yu68XhRE0fAn8SKea3-5pVaFr_vGIlzbONmcw4iQd1dOl8WIQuSTZ5X8PbngkO0S9pFLStlXpD9beZW4I66lmawJJH6hlNr7WxRIL4o7sUFNYJ"
    "EMs49wjg5u2qT54RS37b8SY2qlS21uShEv3qDW7o8FHyRAkfGr-rN0IAk0Q3oMhFCNucxeFoFGdX90XOmZEjDbL6apQhXZ4nebinOmgDZrI0LN"
    "KrBrMLPPKT87v2a3a3hSHOp2W--_6N_WuBqw4foTrj9p8FxmVY3QhkpACjqwcZpODM-Lirze_lySPhioe8pLbNCD9ydDqyShpOreAnAZqc4X4I"
    "RajvIFjqug_RZNJ2ac-SRA3kkWDV6a8otofUB6rdympz-QfjEejKEbqoRJpN0Kl0OAHHLNu_-1uJQC8PptcBcz0g5DC-fuk3pQD5EiD0PP1GT4"
    "oF4FqP82cOpz-YRFW6zpWCrROZ00JME0hFFDoKoOTf8Ec4322563zH5rESKFFzsgOHt2CLR-sjTE3zvwjq-BSNr3dX4CFSdm5LEE5zO_TUWYLR"
    "RESRt11acuCyNmcZoQ66dfVzVdTtuSyjTOkZ-y4hIK4LAvbguZFSEq8xSyXQ8SwJmrgXISR7zD9owgLak5yx7WgeABg5aO2o1l18-bc8SIy-cO"
    "SMDQFPMFz-qa8JMzAp25W1eXAeIDgiuEXn1QYtxUqpyO_GEdibcVS5jpIjxJN6K92GP3J-Y91HUs7iV7pRsSMu73EUjbCSRsRgHp8bnYOj4o8g"
    "ZB2IVGFJmpSeS8YJgKJ9Etn9LFsZ7HxpwjoZAH1OS5cQJ1nZgFWpDvBWOUd9flS9o7w6O-2ZjyuVB2Ra96KzUORuryc_m_HbsHQg"
)

_TIMEOUT_S = 3.0  # a registry that hangs must not hold the call
# Half of what the registry allows one address, so that no one grant uses up the lookups of the rest.
_PER_ROOT_PER_MINUTE = 300
_RETRY_MS = 2_000  # after a failed lookup, until the next try
_RETRY_OFFLINE_MS = 60_000  # the same while VERNOT Cloud was never reached (an offline receiver)
# A check as of a time longer ago than this is a check of a record, not of a live call.
_PAST_MS = 300_000

_RISKY_WORDS = {
    "pay", "payment", "payout", "transfer", "refund", "purchase", "buy", "order", "checkout", "wire", "withdraw", "withdrawal",
    "charge", "invoice", "send", "delete", "remove", "drop", "destroy", "wipe", "cancel", "deploy", "revoke",
}
_MONEY = re.compile(r"(^|_)(amount|price|total|cost)s?(_?(cents|usd|eur))?\Z")


def _snake(s: str) -> str:
    """camelCase as snake_case, in lower case."""
    return re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", s).lower()


def looks_risky(action: dict, chain: list[Grant]) -> bool:
    """A guess, from the action's name, its top-level arguments and the grants' own limits. An A2A action names no tool,
    so it always counts."""
    if str(action.get("action", "")).startswith("a2a:"):
        return True
    words = re.split(r"[^a-z0-9]+", _snake(str(action.get("action", ""))))
    if any(w in _RISKY_WORDS or w.removesuffix("s") in _RISKY_WORDS for w in words):
        return True
    args = action.get("args")
    if isinstance(args, dict) and any(isinstance(k, str) and _MONEY.search(_snake(k)) for k in args):
        return True
    for g in chain:
        for c in g["caveats"]:
            f = c.get("field")
            if c["type"] in ("budget", "once") or (c["type"] in ("max", "min") and isinstance(f, str) and _MONEY.search(_snake(f.split("/")[-1]))):
                return True
    return False


def cloud_grant_status(pass_until_reached: bool = False, base_url: str = CLOUD_REGISTRY_URL, registry_public_key: Optional[bytes] = None,
                       fetch: Optional[Callable[[str], Any]] = None, now: Optional[Callable[[], int]] = None,
                       cache_ms: int = 30_000) -> GrantStatusCheck:
    """Asks VERNOT Cloud whether a grant was cancelled. Open to anyone: no account, no key.

    An active answer is used for 30 seconds, and for up to 5 minutes (the spec's limit) while the registry cannot be
    reached. Then calls are refused. With pass_until_reached, a process that never got an answer lets calls pass, as
    before this check existed, and warns once; after the first answer it refuses like any other.
    """
    clock = now or (lambda: int(time.time() * 1000))
    ask = registry_lookup(base_url, registry_public_key or from_b64url(CLOUD_REGISTRY_PUBLIC_KEY), fetch=fetch, now=now,
                          cache_ms=cache_ms, timeout_s=_TIMEOUT_S, stale_ms=300_000, retry_ms=_RETRY_MS,
                          per_root_per_minute=_PER_ROOT_PER_MINUTE)
    st = {"reached": False, "warned": False, "offline_until": 0}

    def check(issuer: str, grant_id: str, fresh: bool, root: Optional[str] = None) -> str:
        # live_status is the issuer asking for a real answer: it never passes without one.
        lenient = pass_until_reached and not st["reached"] and not fresh
        if lenient and clock() < st["offline_until"]:
            return "active"
        s, why = ask(issuer, grant_id, fresh, root)
        if s != "unavailable" or why in ("busy", "odd"):
            st["reached"] = True
            return s
        if not lenient or st["reached"]:
            return s
        if why == "down":
            st["offline_until"] = clock() + _RETRY_OFFLINE_MS
        if not st["warned"]:
            st["warned"] = True
            _log.warning(f"VERNOT: cannot reach {base_url} to ask whether a delegation was cancelled. Delegated calls still pass, and a "
                          'cancelled one is not noticed until it ends. Set grant_status to "off" if this is on purpose, or to "every" to '
                          "refuse instead.")
        return "active"

    check.blocking = True  # check_policy_async runs it in a thread
    check.with_root = lambda root: lambda issuer, grant_id, fresh: check(issuer, grant_id, fresh, root)
    return check


_made: dict[str, GrantStatusCheck] = {}
_told: set[str] = set()


def check_grant_status_setting(setting: Union[GrantStatusCheck, str, None]) -> None:
    """Raises on a mode that does not exist, so that a misspelling is found at start and never turns the check off."""
    if setting is not None and not callable(setting) and setting not in GRANT_STATUS_MODES:
        raise ValueError(f"grant_status must be a function or one of {', '.join(GRANT_STATUS_MODES)}")


def grant_status_for(setting: Union[GrantStatusCheck, str, None], action: dict, chain: list[Grant],
                     at: Optional[int] = None) -> Optional[GrantStatusCheck]:
    """The status source for one call: the receiver's own, the one its mode names, or None. Raises on an unknown mode."""
    if callable(setting):
        return setting
    # A record judged as of some past time: whether the grant was cancelled since says nothing about it.
    if setting is None and at is not None and at < time.time() * 1000 - _PAST_MS:
        return None
    check_grant_status_setting(setting)
    mode = DEFAULT_GRANT_STATUS if setting is None else setting
    if mode == "warn" and "warn" not in _told:
        _told.add("warn")
        _log.warning('VERNOT: this receiver does not ask whether a delegation was cancelled. Set grant_status to "every" to ask, or '
                      '"off" to hide this.')
    live = any(c["type"] == "live_status" for g in chain for c in g["caveats"])
    if mode in ("off", "warn") or (mode == "risky" and not live and not looks_risky(action, chain)):
        return None
    # Only a receiver that chose the check is refused before the first answer: nobody who works offline is stopped by an upgrade.
    kind = "default" if setting is None else "chosen"
    if kind not in _made:
        _made[kind] = cloud_grant_status(pass_until_reached=setting is None)
    source = _made[kind]
    return source.with_root(f"{chain[0]['issuer']}/{chain[0]['id']}") if chain and hasattr(source, "with_root") else source
