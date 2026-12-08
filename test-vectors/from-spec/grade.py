#!/usr/bin/env python3
"""Grades an implementation built only from the spec against the published test vectors.

    python3 test-vectors/from-spec/grade.py <dir with impl.py> [--json out.json]

impl.py must expose:
    j_digest(message: dict) -> str                      hex, spec 6.2
    encode_n(message: dict) -> bytes                    spec 7
    decode_n(wire: bytes) -> dict                       spec 7, raises an exception with .code on reject
    confidence_to_uint16(confidence: float) -> int      spec 7.1
    make_verifier(keys: dict, config: dict) -> V        V.verify(wire: bytes, clock_ms: int) -> str
                                                        "verified" or the spec 14 error code

A failing vector points at a part of the spec that a careful reader got wrong.
"""
import base64
import importlib.util
import json
import sys
import traceback
from datetime import datetime
from pathlib import Path

VEC = Path(__file__).resolve().parent.parent


def ms(iso: str) -> int:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)


def b64(s: str) -> bytes:
    s = s.replace("-", "+").replace("_", "/")
    return base64.b64decode(s + "=" * (-len(s) % 4))


def load(impl_dir: str):
    spec = importlib.util.spec_from_file_location("impl", Path(impl_dir) / "impl.py")
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, impl_dir)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    impl = load(sys.argv[1])
    out_json = sys.argv[sys.argv.index("--json") + 1] if "--json" in sys.argv else None
    rows = []

    def record(group, section, desc, want, got):
        rows.append({"group": group, "section": section, "description": desc, "want": want, "got": got, "pass": want == got})

    def attempt(fn):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001
            code = getattr(e, "code", None)
            return code if isinstance(code, str) else f"exception: {type(e).__name__}: {e}"[:200]

    core = json.loads((VEC / "vernot-core.json").read_text())
    neg = json.loads((VEC / "vernot-negative.json").read_text())

    for i, v in enumerate(core["core"]):
        m = v["message"]
        record("j_digest", "6.2", f"core[{i}]", v["j_digest_hex"], attempt(lambda: impl.j_digest(m)))
        record("n_encode", "7", f"core[{i}]", v["n_wire_hex"], attempt(lambda: impl.encode_n(m).hex()))
        record("n_decode", "7", f"core[{i}] id and content", [m["id"], m["content"]],
               attempt(lambda: (lambda d: [d.get("id"), d.get("content")])(impl.decode_n(bytes.fromhex(v["n_wire_hex"])))))

    for i, v in enumerate(core["nq"]):
        record("nq_verify", "8", f"nq[{i}]", "verified",
               attempt(lambda: impl.make_verifier(core["keys"], core["verifier"]).verify(b64(v["wire_b64"]), ms(v["message"]["timestamp"]))))

    for i, v in enumerate(core["bqe"]):
        record("bqe_verify", "9", f"bqe[{i}]", "verified",
               attempt(lambda: impl.make_verifier(core["keys"], core["verifier"]).verify(b64(v["wire_b64"]), v["sent_at_ms"])))

    base = core["bqe"][0]
    for v in core["bqe_negative"]:
        w = bytearray(b64(base["wire_b64"]))
        # The vector file does not say which bqe entry these edit; bqe[0] is assumed.
        if "xor" in v:
            w[v["byte_offset"]] ^= v["xor"]
        else:
            w[v["byte_offset"]] = v["set"]
        record("bqe_negative", "9", v["description"], v["expect"],
               attempt(lambda: impl.make_verifier(core["keys"], core["verifier"]).verify(bytes(w), base["sent_at_ms"])))

    for v in neg["n_decode_reject"]:
        got = attempt(lambda: impl.decode_n(bytes.fromhex(v["wire_hex"])) and "accepted")
        record("n_decode_reject", v["section"], v["description"], v["expect"], got)

    for v in neg["n_decode_accept"]:
        # Vectors with "confidence" check its decoded value; the rest only need to decode.
        if "confidence" in v:
            want, fn = v["confidence"], lambda: impl.decode_n(bytes.fromhex(v["wire_hex"])).get("confidence")
        else:
            want, fn = "accepted", lambda: impl.decode_n(bytes.fromhex(v["wire_hex"])) and "accepted"
        record("n_decode_accept", v["section"], v["description"], want, attempt(fn))

    for v in neg["confidence_encoding"]:
        record("confidence", "7.1", f"confidence {v['confidence']}", v["uint16"], attempt(lambda: impl.confidence_to_uint16(v["confidence"])))

    verifier = None
    for v in neg["verify"]:
        cfg = {**neg["verifier_defaults"], **v["verifier"]}
        if not v.get("shares_state_with_previous") or verifier is None:
            verifier = attempt(lambda: impl.make_verifier(neg["keys"], cfg))
        for n, d in enumerate(v["deliveries"]):
            label = v["description"] + (f" (delivery {n + 1})" if len(v["deliveries"]) > 1 else "")
            got = verifier if isinstance(verifier, str) else attempt(lambda: verifier.verify(b64(v["wire_b64"]), ms(d["clock"])))
            record("verify", v["section"], label, d["expect"], got)

    groups: dict = {}
    for r in rows:
        g = groups.setdefault(r["group"], [0, 0])
        g[0] += r["pass"]
        g[1] += 1
    for g, (p, t) in groups.items():
        print(f"{g:16} {p:3} / {t}")
    total = sum(r["pass"] for r in rows)
    print(f"{'total':16} {total:3} / {len(rows)}")
    print("\nFailing vectors:")
    for r in rows:
        if not r["pass"]:
            print(f"  [{r['section']}] {r['group']}: {r['description']}: want {r['want']!r}, got {r['got']!r}"[:300])
    if out_json:
        Path(out_json).write_text(json.dumps({"total": total, "of": len(rows), "groups": groups, "rows": rows}, indent=2))
    return 0 if total == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
