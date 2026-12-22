# SPDX-License-Identifier: Apache-2.0
"""Byte links for the proxy. Spec strings:

  tcp:HOST:PORT      connect out (SITL: tcp:127.0.0.1:5760)
  tcpin:HOST:PORT    listen, serve one peer at a time
  udp:HOST:PORT      send to HOST:PORT and read replies on the same socket
  udpin:HOST:PORT    listen; the first sender becomes the peer (a ground station connecting in). Datagrams from anyone else
                     are ignored while the peer is active; after 10 s of silence a new sender may take over (a restarted
                     ground station gets a new port). MAVLink has no login: bind to the interface the ground station uses,
                     not 0.0.0.0, and use MAVLink 2 message signing if the network is not yours alone.
  serial:PATH:BAUD   serial port (needs pyserial)
"""
from __future__ import annotations

import select
import socket
import threading
import time
from typing import Optional

__all__ = ["open_link", "Link"]


class Link:
    kind = ""

    def read(self, timeout: float = 0.2) -> Optional[bytes]:
        """Bytes, b"" for nothing yet, or None when the link is closed for good."""
        raise NotImplementedError

    def write(self, b: bytes) -> bool:
        """True if sent; False if there is no peer (yet)."""
        raise NotImplementedError

    def close(self) -> None:
        pass


class TcpClient(Link):
    kind = "tcp"

    def __init__(self, host: str, port: int) -> None:
        self.s = socket.create_connection((host, port), 10)
        self.s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.closed = False

    def read(self, timeout: float = 0.2) -> Optional[bytes]:
        try:  # select, not settimeout: a socket timeout would also cut a send from the other thread short
            if not select.select([self.s], [], [], timeout)[0]:
                return b""
            b = self.s.recv(65536)
        except (OSError, ValueError):
            return None
        return b if b else None

    def write(self, b: bytes) -> bool:
        try:
            self.s.sendall(b)
            return True
        except OSError:
            return False

    def close(self) -> None:
        try:
            self.s.close()
        except OSError:
            pass


class TcpServer(Link):
    kind = "tcpin"

    def __init__(self, host: str, port: int) -> None:
        self.srv = socket.socket()
        self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind((host, port))
        self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        self.conn: Optional[socket.socket] = None
        self._lock = threading.Lock()
        self.closed = False

    def _accept(self, timeout: float) -> Optional[socket.socket]:
        with self._lock:
            if self.conn is not None:
                return self.conn
        self.srv.settimeout(timeout)
        try:
            c, _ = self.srv.accept()
        except socket.timeout:
            return None
        except OSError:
            return None
        c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        with self._lock:
            self.conn = c
        return c

    def read(self, timeout: float = 0.2) -> Optional[bytes]:
        if self.closed:
            return None
        c = self._accept(timeout)
        if c is None:
            return b""
        try:
            if not select.select([c], [], [], timeout)[0]:
                return b""
            b = c.recv(65536)
        except (OSError, ValueError):
            b = b""
        if not b:  # peer left: wait for the next one
            with self._lock:
                if self.conn is c:
                    self.conn = None
            try:
                c.close()
            except OSError:
                pass
            return b""
        return b

    def write(self, b: bytes) -> bool:
        with self._lock:
            c = self.conn
        if c is None:
            return False
        try:
            c.sendall(b)
            return True
        except OSError:
            return False

    def close(self) -> None:
        self.closed = True
        for s in (self.conn, self.srv):
            try:
                if s:
                    s.close()
            except OSError:
                pass


class Udp(Link):
    PEER_SILENCE_S = 10.0

    def __init__(self, host: str, port: int, listen: bool) -> None:
        self.kind = "udpin" if listen else "udp"
        self.s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.peer: Optional[tuple[str, int]] = None
        self._peer_at = 0.0
        if listen:
            self.s.bind((host, port))
        else:
            self.peer = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_DGRAM)[0][4][:2]  # type: ignore[assignment]  # replies come from the address, not the name
            self.s.bind(("0.0.0.0", 0))
        self.port = self.s.getsockname()[1]
        self.closed = False

    def read(self, timeout: float = 0.2) -> Optional[bytes]:
        if self.closed:
            return None
        try:
            if not select.select([self.s], [], [], timeout)[0]:
                return b""
            b, addr = self.s.recvfrom(65536)
        except (OSError, ValueError):
            return None
        now = time.monotonic()
        if self.kind == "udpin" and (self.peer is None or addr == self.peer or now - self._peer_at > self.PEER_SILENCE_S):
            self.peer = addr
        elif addr != self.peer:  # only the established peer, or for udp: only the vehicle's own address
            return b""
        self._peer_at = now
        return b

    def write(self, b: bytes) -> bool:
        if self.peer is None:
            return False
        try:
            self.s.sendto(b, self.peer)
            return True
        except OSError:
            return False

    def close(self) -> None:
        self.closed = True
        try:
            self.s.close()
        except OSError:
            pass


class Serial(Link):
    kind = "serial"

    def __init__(self, path: str, baud: int) -> None:
        try:
            import serial  # type: ignore[import-not-found]
        except ImportError as e:
            raise RuntimeError("serial links need pyserial: pip install 'vernot-mavlink[serial]'") from e
        self.p = serial.Serial(path, baud, timeout=0.2)

    def read(self, timeout: float = 0.2) -> Optional[bytes]:
        try:
            self.p.timeout = timeout
            return self.p.read(self.p.in_waiting or 1)
        except Exception:
            return None

    def write(self, b: bytes) -> bool:
        try:
            self.p.write(b)
            return True
        except Exception:
            return False

    def close(self) -> None:
        try:
            self.p.close()
        except Exception:
            pass


def open_link(spec: str) -> Link:
    kind, _, rest = spec.partition(":")
    if kind == "serial":
        path, _, baud = rest.rpartition(":")
        return Serial(path, int(baud or 57600))
    host, _, port = rest.rpartition(":")
    if kind not in ("tcp", "tcpin", "udp", "udpin") or not host or not port.isdigit():
        raise ValueError(f"bad link {spec!r}: use tcp:HOST:PORT, tcpin:HOST:PORT, udp:HOST:PORT, udpin:HOST:PORT or serial:PATH:BAUD")
    p = int(port)
    return {"tcp": lambda: TcpClient(host, p), "tcpin": lambda: TcpServer(host, p),
            "udp": lambda: Udp(host, p, False), "udpin": lambda: Udp(host, p, True)}[kind]()
