"""UX-W3 smoke: ``r4 web``'s hub and link over a real bridge server.

The HTTP journey (``test_web_local.py``) replays a recording. Here the
other side is the real ``CompanionBridgeServer`` stdin loop with a stub
model (no network, no store on disk), run in-process: the channel feeds the
bridge's ``StdinMultiplexer`` and the bridge's wire feeds the link. Create
returns the bridge's session id, and one turn streams to ``turn.close``.
The bridge's own emitter stays off (the link projects the wire itself).
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion.permissions import PermissionManager
from r4.companion.session_models import SessionMessage, UsageSummary
from r4.companion.skills import SkillRegistry
from r4.companion.ui import bridge_server as bs
from r4.web_local.hub import ExitSink, LineSink, LocalHub
from r4.web_local.process import VIEW_OPS_ENV
from r4.web_local.seam import CreateParams, LocalSession, Op


class _Store:
    def __init__(self, session: Any) -> None:
        self.session = session

    def create_session(self, client: Any, name: Any = None, *, model: Any = None) -> Any:
        self.session.client = client
        return self.session

    def load(self, session_id: str, client: Any) -> Any:
        return self.session if session_id == self.session.session_id else None

    def save(self, session: Any) -> None:
        return None

    def list_sessions(self, limit: int = 50) -> list[Any]:
        return []


def _client() -> SimpleNamespace:
    config = SimpleNamespace(
        profile="research",
        gateway_url="http://gateway.test",
        project_id="demo",
        model="stub-model",
        endpoint_url=None,
        endpoint_provider=None,
    )
    endpoints = {"endpoints": [{"instance_id": "ep-1", "status": "ready", "model": "stub-model"}]}
    return SimpleNamespace(
        config=config,
        readiness=MagicMock(return_value={"ready": True}),
        list_endpoints=MagicMock(return_value=endpoints),
    )


def _session() -> SimpleNamespace:
    messages: list[SessionMessage] = []

    def send(text: str, **_kwargs: Any) -> str:
        messages.append(SessionMessage(role="user", content=text))
        messages.append(SessionMessage(role="assistant", content="stub answer"))
        return "stub answer"

    return SimpleNamespace(
        session_id="session-web-1",
        name="Demo",
        client=_client(),
        created_at="2026-01-01T00:00:00",
        updated_at="2026-01-01T00:00:00",
        agent=SimpleNamespace(model="stub-model"),
        messages=messages,
        skills=SkillRegistry(),
        permissions=PermissionManager(),
        context=SimpleNamespace(_memory={}),
        usage_summary=UsageSummary(),
        active_endpoints=[],
        metadata={},
        _harness=None,
        send=send,
        request_turn_cancel=MagicMock(),
        usage_report=MagicMock(return_value={"total_tokens": 0}),
        export_markdown=MagicMock(return_value="# Demo"),
    )


class _Wire:
    """The bridge's stdout: each complete line goes to the link."""

    def __init__(self, on_line: LineSink) -> None:
        self._on_line = on_line
        self._buffer = ""

    def write(self, chunk: str) -> int:
        self._buffer += chunk
        *lines, self._buffer = self._buffer.split("\n")
        for line in lines:
            if line.strip():
                self._on_line(line)
        return len(chunk)

    def flush(self) -> None:
        return None


class _InProcessBridge:
    """A ``BridgeChannel`` over a real bridge server's stdin loop."""

    def __init__(self, on_line: LineSink, on_exit: ExitSink) -> None:
        session = _session()
        self.server = bs.CompanionBridgeServer(client=session.client, store=_Store(session))
        self.server._wire = _Wire(on_line)
        self.mux = bs.StdinMultiplexer()
        self._on_exit = on_exit
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self) -> None:
        try:
            bs._serve(self.server, self.mux)
        finally:
            self._on_exit(0)

    def write_line(self, line: str) -> None:
        self.mux._route(line + "\n")

    def close(self) -> None:
        self.mux._route("")


@pytest.fixture
def bridges(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[_InProcessBridge]]:
    monkeypatch.delenv(VIEW_OPS_ENV, raising=False)
    started: list[_InProcessBridge] = []
    yield started
    for bridge in started:
        bridge.close()
        bridge.thread.join(timeout=10)


def _hub(started: list[_InProcessBridge]) -> LocalHub:
    def spawn(on_line: LineSink, on_exit: ExitSink) -> _InProcessBridge:
        bridge = _InProcessBridge(on_line, on_exit)
        started.append(bridge)
        return bridge

    return LocalHub(spawn, create_timeout=30)


def _ops_until_close(session: LocalSession) -> list[Op]:
    """Every op from the start until the first ``turn.close`` (30 s at most)."""
    ops = list(session.initial(None))
    seen = ops[-1]["seq"] if ops else 0
    for _ in range(300):
        if any(op["op"] == "turn.close" for op in ops):
            return ops
        fresh = session.wait_after(seen, 0.1)
        ops.extend(fresh)
        seen = fresh[-1]["seq"] if fresh else seen
    return ops


def test_create_returns_the_bridge_session_id(bridges: list[_InProcessBridge]) -> None:
    session = _hub(bridges).create(CreateParams())
    assert session.sid == "session-web-1"
    assert session.row()["venue"] == "local"


def test_one_turn_streams_to_turn_close(bridges: list[_InProcessBridge]) -> None:
    hub = _hub(bridges)
    session = hub.create(CreateParams())
    assert session.send_text("hello") == "sent"
    ops = _ops_until_close(session)
    assert _closes(ops) == ["done"]
    assert "stub answer" in _block_text(ops)
    seqs = [op["seq"] for op in ops]
    assert seqs == sorted(set(seqs))
    assert hub.close(session.sid)


def _closes(ops: list[Op]) -> list[str]:
    return [op["status"] for op in ops if op["op"] == "turn.close"]


def _block_text(ops: list[Op]) -> str:
    return " ".join(str(op) for op in ops if op["op"].startswith("block."))
