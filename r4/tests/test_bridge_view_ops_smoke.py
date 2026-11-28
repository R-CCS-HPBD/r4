"""UX-V1 smoke: a real bridge with native view_op emission on.

A ``CompanionBridgeServer`` with a stub model (no network, no store on
disk) serves ``initialize`` and one ``send_message`` through its own stdin
loop. With ``R4_BRIDGE_VIEW_OPS=1`` every op it writes is schema-valid, the
replies are still on the wire, and the ops tell the session, the turn and
its answer.
"""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from r4.companion.permissions import PermissionManager
from r4.companion.session_models import SessionMessage, UsageSummary
from r4.companion.skills import SkillRegistry
from r4.companion.ui import bridge_server as bs

REPO = Path(__file__).resolve().parents[2]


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
        session_id="session-1",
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


def _line_validator() -> Draft202012Validator:
    view = json.loads((REPO / "contracts/view/v1/view.schema.json").read_text(encoding="utf-8"))
    path = REPO / "contracts/bridge/v1/lines/view_op.schema.json"
    line = json.loads(path.read_text(encoding="utf-8"))
    registry = Registry().with_resource(view["$id"], Resource.from_contents(view))
    return Draft202012Validator(line, registry=registry)


def _run_bridge(monkeypatch: pytest.MonkeyPatch, flag: bool) -> list[dict[str, Any]]:
    """initialize, one turn, EOF: the decoded lines the bridge wrote."""
    if flag:
        monkeypatch.setenv("R4_BRIDGE_VIEW_OPS", "1")
    else:
        monkeypatch.delenv("R4_BRIDGE_VIEW_OPS", raising=False)
    session = _session()
    server = bs.CompanionBridgeServer(client=session.client, store=_Store(session))
    wire = io.StringIO()
    server._wire = wire
    mux = bs.StdinMultiplexer()
    assert server._mount_view_ops(mux) is flag
    requests = [
        {"id": 1, "method": "initialize", "params": {}},
        {"id": 2, "method": "send_message", "params": {"text": "hello"}},
    ]
    for request in requests:
        mux._route(json.dumps(request) + "\n")
    mux._route("")
    worker = threading.Thread(target=bs._serve, args=(server, mux), daemon=True)
    worker.start()
    worker.join(timeout=30)
    assert not worker.is_alive()
    return [json.loads(raw) for raw in wire.getvalue().splitlines()]


def _ops(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [line["view_op"] for line in lines if "view_op" in line]


def test_a_bridge_without_the_flag_writes_no_op(monkeypatch: pytest.MonkeyPatch) -> None:
    lines = _run_bridge(monkeypatch, flag=False)
    assert _ops(lines) == []
    assert {line.get("id") for line in lines} >= {1, 2}


def test_a_real_bridge_writes_valid_op_lines_and_its_replies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lines = _run_bridge(monkeypatch, flag=True)
    validator = _line_validator()
    errors = [err for line in lines if "view_op" in line for err in validator.iter_errors(line)]
    assert errors == []
    assert {line.get("id") for line in lines if "view_op" not in line} >= {1, 2}


def test_a_real_bridge_tells_the_session_and_the_stub_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ops = _ops(_run_bridge(monkeypatch, flag=True))
    names = _names(ops)
    assert names[0] == "session.snapshot"
    assert ops[0]["session"]["id"] == "session-1"
    assert _seqs(ops) == list(range(1, len(ops) + 1))
    assert names.count("turn.open") == 1
    assert _closes(ops) == ["done"]
    assert "stub answer" in json.dumps(_blocks(ops))


def _names(ops: list[dict[str, Any]]) -> list[str]:
    return [op["op"] for op in ops]


def _seqs(ops: list[dict[str, Any]]) -> list[int]:
    return [op["seq"] for op in ops]


def _closes(ops: list[dict[str, Any]]) -> list[str]:
    return [op["status"] for op in ops if op["op"] == "turn.close"]


def _blocks(ops: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [op for op in ops if op["op"].startswith("block.")]
