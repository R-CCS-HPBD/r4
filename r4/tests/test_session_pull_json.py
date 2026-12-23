"""JSON and human output coverage for ``r4 session pull``."""

from __future__ import annotations

import json
from argparse import Namespace
from unittest.mock import Mock

import pytest

from r4._cli.sessions import SessionsCommand

_SESSION_ID = "session-123"


def _run_pull(monkeypatch: pytest.MonkeyPatch, outcome: str, as_json: bool) -> int:
    client = object()
    store = Mock()
    store.pull_session.return_value = outcome
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        lambda: store,
    )

    result = SessionsCommand().handle(
        Namespace(session_subcommand="pull", session_id=_SESSION_ID, as_json=as_json)
    )

    store.pull_session.assert_called_once_with(client, _SESSION_ID)
    return result


@pytest.mark.parametrize("outcome", ["pulled", "already-local"])
def test_pull_json_reports_outcome(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=True) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "outcome": outcome,
        "ok": True,
    }
    assert captured.err == ""


@pytest.mark.parametrize("outcome", ["not-found", "subagent", "unavailable"])
def test_pull_json_failure_reports_outcome(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=True) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "outcome": outcome,
        "ok": False,
    }
    assert captured.err == ""


@pytest.mark.parametrize(
    ("outcome", "expected_rc", "expected_out", "expected_err"),
    [
        (
            "pulled",
            0,
            f"Pulled session {_SESSION_ID} from the server journal.\n",
            "",
        ),
        ("already-local", 0, f"Session {_SESSION_ID} already local (no pull performed).\n", ""),
        (
            "not-found",
            1,
            "",
            f"Not found remotely: {_SESSION_ID} "
            "(absent in the journal, or owned by another user).\n",
        ),
        (
            "subagent",
            1,
            "",
            f"subagent session {_SESSION_ID} is read-only; use inspect_subagent\n",
        ),
        (
            "unavailable",
            1,
            "",
            f"pull failed: snapshot journal unreachable for {_SESSION_ID}\n",
        ),
    ],
)
def test_pull_without_json_retains_human_output(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
    expected_rc: int,
    expected_out: str,
    expected_err: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=False) == expected_rc

    captured = capsys.readouterr()
    assert captured.out == expected_out
    assert captured.err == expected_err
