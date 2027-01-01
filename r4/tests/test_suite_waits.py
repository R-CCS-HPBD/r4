"""What ``conftest.py`` takes away is only the waiting (2026-12-25)."""

from __future__ import annotations

import os
import socket
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest


def test_sqlite_does_not_flush_and_still_locks(tmp_path) -> None:
    path = tmp_path / "a.db"
    first, second = sqlite3.connect(path, timeout=3), sqlite3.connect(path, timeout=0.01)
    assert first.execute("PRAGMA synchronous").fetchone() == (0,)
    assert first.execute("PRAGMA busy_timeout").fetchone() == (3000,)
    first.execute("CREATE TABLE t (x)")
    first.execute("BEGIN IMMEDIATE")
    with pytest.raises(sqlite3.OperationalError, match="locked"):
        second.execute("BEGIN IMMEDIATE")


def test_a_damaged_database_is_reported_by_the_first_statement(tmp_path) -> None:
    path = tmp_path / "a.db"
    path.write_text("no database " * 100)
    conn = sqlite3.connect(path)
    with pytest.raises(sqlite3.DatabaseError, match="not a database"):
        conn.execute("SELECT * FROM sqlite_master")


def test_a_flush_of_a_closed_file_still_fails(tmp_path) -> None:
    with open(tmp_path / "a", "w") as handle:
        os.fsync(handle.fileno())
        fd = handle.fileno()
    with pytest.raises(OSError):
        os.fsync(fd)


def test_only_this_machine_has_a_name() -> None:
    for host in ("localhost", "127.0.0.1", "::1", b"127.0.0.1", None):
        assert socket.getaddrinfo(host, 80)
    with pytest.raises(socket.gaierror):
        socket.getaddrinfo("example.com", 80)


def test_a_test_server_stops_at_once() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    spent = []
    for _ in range(3):  # the quickest of three: a busy machine may delay one
        began = time.monotonic()
        server.shutdown()
        spent.append(time.monotonic() - began)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    server.shutdown()
    server.server_close()
    assert min(spent) < 0.3
