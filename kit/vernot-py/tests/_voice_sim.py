# SPDX-License-Identifier: Apache-2.0
"""Simulated Twilio and LiveKit side for the red-team tests: callback forms, relay messages, a fake network.
Nothing here opens a socket or holds a real key."""
import http.client
import io
import urllib.request

SID = "CA0123456789abcdef0123456789abcdef"
RE = "RE0123456789abcdef0123456789abcdef"
ACCT = "AC" + "0123456789abcdef" * 2  # fake id, built so secret scanners do not flag it
SETUP = {"type": "setup", "callSid": SID, "direction": "inbound", "from": "+14155550123", "to": "+14155550000"}


def prompt(text, last=True):
    return {"type": "prompt", "voicePrompt": text, "lang": "en-US", "last": last}


def callback(**kw):
    return {"CallSid": SID, "RecordingSid": RE, "RecordingStatus": "completed", "RecordingDuration": "42",
            "RecordingUrl": f"https://api.twilio.com/2010-04-01/Accounts/{ACCT}/Recordings/{RE}", **kw}


def ok(body=b"audio"):
    return 200, {}, body


def redirect(to, code=302):
    return code, {"Location": to}, b""


class _Sock:
    def __init__(self, raw):
        self._raw = raw

    def makefile(self, *a, **k):
        return io.BytesIO(self._raw)


class FakeNet:
    """Routes by host name; logs scheme, host, path and request headers. Install with install(monkeypatch)."""

    def __init__(self, routes):
        self.routes, self.hits = routes, []

    def install(self, monkeypatch):
        for k in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
            monkeypatch.delenv(k, raising=False)
        monkeypatch.setattr(urllib.request, "_opener", None)
        net = self

        def conn_for(scheme):
            class Conn:
                debuglevel = 0
                _http_vsn = 11
                _http_vsn_str = "HTTP/1.1"

                def __init__(self, host, port=None, timeout=None, **kw):
                    self.host, self.sock, self._r = host.split(":")[0].lower().strip("[]"), None, None

                def set_debuglevel(self, n): pass
                def set_tunnel(self, *a, **k): pass
                def close(self): pass

                def request(self, method, url, body=None, headers=None, **kw):
                    h = {k.lower(): v for k, v in (headers or {}).items()}
                    net.hits.append({"scheme": scheme, "host": self.host, "path": url, "headers": h})
                    status, hd, data = net.routes.get(self.host, lambda p: (502, {}, b"no route"))(url)
                    head = f"HTTP/1.1 {status} X\r\n" + "".join(f"{k}: {v}\r\n" for k, v in hd.items()) + (f"Content-Length: {len(data)}\r\n" if "Content-Length" not in hd else "") + "\r\n"
                    self._r = http.client.HTTPResponse(_Sock(head.encode() + data))

                def getresponse(self):
                    self._r.begin()
                    return self._r
            return Conn

        monkeypatch.setattr(http.client, "HTTPSConnection", conn_for("https"))
        monkeypatch.setattr(http.client, "HTTPConnection", conn_for("http"))
        return self


class BigBody(io.RawIOBase):
    """n bytes of audio that are never held whole; `.read_total` counts what was actually pulled."""

    def __init__(self, n):
        self.n, self.read_total = n, 0

    def readable(self): return True

    def readinto(self, b):
        k = min(len(b), self.n - self.read_total)
        b[:k] = b"\x07" * k
        self.read_total += k
        return k
