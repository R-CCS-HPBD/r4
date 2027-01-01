"""Hermetic ``r4 session pause|resume`` coverage (WP-D09-c)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

_VERBS = (("pause", "handle_pause", "paused"), ("resume", "handle_resume", "running"))


class _Client:
    def __init__(self, answer: Any = None, error: Exception | None = None) -> None:
        self.answer = answer
        self.error = error
        self.calls: list[tuple[str, Any]] = []
        self.timeouts: list[int | None] = []

    def post(self, url: str, json: Any = None, timeout: int | None = None) -> Any:
        self.calls.append((url, json))
        self.timeouts.append(timeout)
        if self.error is not None:
            raise self.error
        return self.answer


class _ChildStore:
    def refuse_subagent_session(self, session_id: str) -> None:
        raise ValueError(f"{session_id} is a child inspection session and is read-only")


def _args(sid: str | None = "sess-1", as_json: bool = True) -> SimpleNamespace:
    return SimpleNamespace(session_id=sid, as_json=as_json)


def _answer(state: str) -> dict[str, Any]:
    return {
        "session_id": "sess-1",
        "venue": "frontend",
        "state": state,
        "source_names": ["openai-main"],
        "default_source": "openai-main",
        "web_policy": "public",
        "egress_ip": "172.20.0.2",
        "lease": {"expires_at": "2026-11-20T12:00:00+00:00", "is_valid": True},
        "runtime": {"phase": "idle", "turn_seq": 3},
        "job": None,
    }


def _handler(name: str) -> Any:
    from r4._cli import session_pause

    return getattr(session_pause, name)


@pytest.fixture
def patched(monkeypatch: pytest.MonkeyPatch) -> Any:
    def use(client: _Client, store: Any = None) -> None:
        monkeypatch.setattr("r4._cli.sessions._venue_client_and_store", lambda: (client, store))

    return use


@pytest.mark.parametrize(("verb", "handler_name", "state"), _VERBS)
def test_verb_posts_an_empty_body_and_prints_json(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    state: str,
) -> None:
    answer = _answer(state)
    client = _Client(answer=answer)
    patched(client)

    assert _handler(handler_name)(_args()) == 0
    assert client.calls == [(f"/umrs/companion/sessions/sess-1/venue/{verb}", {})]
    assert client.timeouts == [60]
    assert json.loads(capsys.readouterr().out) == answer


@pytest.mark.parametrize(("verb", "handler_name", "state"), _VERBS)
def test_verb_prints_the_normal_venue_row(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    state: str,
) -> None:
    client = _Client(answer=_answer(state))
    patched(client)

    assert _handler(handler_name)(_args(as_json=False)) == 0
    assert client.calls == [(f"/umrs/companion/sessions/sess-1/venue/{verb}", {})]
    output = capsys.readouterr().out
    assert "session:  sess-1" in output
    assert f"venue:    frontend  state: {state}" in output
    assert "sources:  openai-main  (default: openai-main)" in output
    assert "runtime:  phase=idle turn_seq=3" in output


@pytest.mark.parametrize(("verb", "handler_name", "_state"), _VERBS)
def test_missing_session_id_is_a_usage_error(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    _state: str,
) -> None:
    client = _Client()
    patched(client)

    assert _handler(handler_name)(_args(sid=None)) == 2
    assert f"session {verb} requires a session ID" in capsys.readouterr().err
    assert client.calls == []


@pytest.mark.parametrize(("verb", "handler_name", "_state"), _VERBS)
def test_server_refusal_exits_1_with_the_typed_code(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    _state: str,
) -> None:
    error = RuntimeError(f"cannot {verb} from state 'running'")
    error.details = {"code": "conflict"}  # type: ignore[attr-defined]
    client = _Client(error=error)
    patched(client)

    assert _handler(handler_name)(_args(as_json=False)) == 1
    assert f"{verb} failed: conflict: cannot {verb}" in capsys.readouterr().err


@pytest.mark.parametrize(("verb", "handler_name", "_state"), _VERBS)
def test_server_refusal_json_is_machine_readable(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    _state: str,
) -> None:
    error = RuntimeError(f"cannot {verb} from state 'running'")
    error.details = {"code": "conflict"}  # type: ignore[attr-defined]
    client = _Client(error=error)
    patched(client)

    assert _handler(handler_name)(_args()) == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "action": verb,
        "session_id": "sess-1",
        "error": f"conflict: cannot {verb} from state 'running'",
    }
    assert captured.err == ""


def test_pause_rejects_a_response_that_did_not_pause(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
) -> None:
    client = _Client(answer=_answer("running"))
    patched(client)

    assert _handler("handle_pause")(_args()) == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "action": "pause",
        "session_id": "sess-1",
        "error": "unexpected state 'running'; expected 'paused'",
    }
    assert captured.err == ""


def test_resume_rejects_a_response_that_did_not_resume(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
) -> None:
    client = _Client(answer=_answer("paused"))
    patched(client)

    assert _handler("handle_resume")(_args()) == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "action": "resume",
        "session_id": "sess-1",
        "error": "unexpected state 'paused'; expected 'running'",
    }
    assert captured.err == ""


@pytest.mark.parametrize(("verb", "handler_name", "_state"), _VERBS)
def test_subagent_session_is_refused_before_any_http(
    patched: Any,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    handler_name: str,
    _state: str,
) -> None:
    client = _Client()
    patched(client, _ChildStore())

    assert _handler(handler_name)(_args(as_json=False)) == 1
    error = capsys.readouterr().err
    assert f"{verb} failed:" in error
    assert "read-only" in error
    assert client.calls == []


def test_the_parser_accepts_both_verbs() -> None:
    from r4.cli import _build_parser

    for verb in ("pause", "resume"):
        args = _build_parser().parse_args(["session", verb, "sess-1"])
        assert args.session_subcommand == verb
