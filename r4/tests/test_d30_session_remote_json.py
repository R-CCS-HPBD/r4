"""JSON results for remote session stop and answer commands."""

from __future__ import annotations

import json
from argparse import Namespace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from r4._cli import sessions


def _remote_client(payload: object = None, error: Exception | None = None) -> SimpleNamespace:
    post = Mock(return_value=payload)
    if error is not None:
        post.side_effect = error
    return SimpleNamespace(post=post, _api_prefix="")


def _wire_client(monkeypatch: pytest.MonkeyPatch, client: SimpleNamespace) -> None:
    monkeypatch.setattr(sessions, "_venue_client_and_store", lambda: (client, object()))


def test_stop_json_returns_venue_payload(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = {"session_id": "sess-1", "venue": "frontend", "state": "stopped"}
    client = _remote_client(payload)
    _wire_client(monkeypatch, client)

    result = sessions._handle_venue_stop(Namespace(session_id="sess-1", as_json=True))

    assert result == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == payload
    assert captured.err == ""
    client.post.assert_called_once_with(
        "/umrs/companion/sessions/sess-1/venue/stop", json={}, timeout=120
    )


def test_answer_json_returns_answered_question(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    question = {"question_id": "q-1", "answer": "use B", "status": "answered"}
    client = _remote_client({"question": question})
    _wire_client(monkeypatch, client)
    args = Namespace(session_id="sess-1", answer_args=["q-1", "use", "B"], as_json=True)

    result = sessions._handle_venue_answer(args)

    assert result == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {"question": question}
    assert captured.err == ""
    client.post.assert_called_once_with(
        "/umrs/companion/sessions/sess-1/questions/q-1/answer",
        json={"answer": "use B"},
        timeout=15,
    )


@pytest.mark.parametrize("operation", ["stop", "answer"])
def test_remote_json_transport_failure_returns_json_error(
    operation: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    client = _remote_client(error=RuntimeError("connection refused"))
    _wire_client(monkeypatch, client)
    if operation == "stop":
        args = Namespace(session_id="sess-1", as_json=True)
        handler = sessions._handle_venue_stop
    else:
        args = Namespace(session_id="sess-1", answer_args=["q-1", "use", "B"], as_json=True)
        handler = sessions._handle_venue_answer

    assert handler(args) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "ok": False,
        "error": f"{operation} failed: connection refused",
    }
    assert captured.err == ""
