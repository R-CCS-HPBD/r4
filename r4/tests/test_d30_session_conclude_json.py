"""JSON and human output coverage for ``r4 session conclude``."""

from __future__ import annotations

import json
import sqlite3
from argparse import Namespace
from types import SimpleNamespace

import pytest

from r4._cli.sessions import _handle_conclude

_SESSION_ID = "session-conclude-json"


class _FakeStore:
    """Small store double backed by one fake stored session."""

    def __init__(
        self,
        session: SimpleNamespace | None,
        *,
        pull_outcome: str = "not-found",
        pull_error: Exception | None = None,
        set_state_succeeds: bool = True,
        set_state_error: Exception | None = None,
    ) -> None:
        self.session = session
        self.pull_outcome = pull_outcome
        self.pull_error = pull_error
        self.set_state_succeeds = set_state_succeeds
        self.set_state_error = set_state_error
        self.client: object | None = None
        self.pull_calls: list[tuple[object, str]] = []
        self.set_state_calls: list[tuple[str, str]] = []

    def get_session_record(self, session_id: str) -> dict[str, str] | None:
        if self.session is None or session_id != self.session.session_id:
            return None
        return {"session_id": session_id}

    def pull_session(self, client: object, session_id: str) -> str:
        self.pull_calls.append((client, session_id))
        if self.pull_error is not None:
            raise self.pull_error
        if self.pull_outcome in ("pulled", "already-local") and self.session is None:
            self.session = SimpleNamespace(session_id=session_id, state="ongoing")
        return self.pull_outcome

    def set_state(self, session_id: str, state: str) -> bool:
        self.set_state_calls.append((session_id, state))
        if self.set_state_error is not None:
            raise self.set_state_error
        if (
            not self.set_state_succeeds
            or self.session is None
            or session_id != self.session.session_id
        ):
            return False
        self.session.state = state
        return True


def _run_conclude(monkeypatch: pytest.MonkeyPatch, store: _FakeStore, *, as_json: bool) -> int:
    client = object()
    store.client = client
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4.companion.session_store.CompanionSessionStore", lambda: store)
    return _handle_conclude(Namespace(session_id=_SESSION_ID, as_json=as_json))


def test_conclude_json_reports_the_completed_session(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(stored_session)

    assert _run_conclude(monkeypatch, store, as_json=True) == 0

    assert store.pull_calls == []
    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    assert json.loads(capsys.readouterr().out) == {
        "session_id": _SESSION_ID,
        "concluded": True,
        "state": "completed",
    }
    assert stored_session.state == "completed"


def test_conclude_json_missing_session_returns_one(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _run_conclude(monkeypatch, _FakeStore(None), as_json=True) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "concluded": False,
        "state": None,
    }
    assert captured.err == ""


def test_conclude_without_json_retains_human_success(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(stored_session)

    assert _run_conclude(monkeypatch, store, as_json=False) == 0

    captured = capsys.readouterr()
    assert store.pull_calls == []
    assert captured.out == f"Concluded companion session {_SESSION_ID} (state=completed).\n"
    assert captured.err == ""


def test_conclude_without_json_retains_missing_session_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    store = _FakeStore(None)

    assert _run_conclude(monkeypatch, store, as_json=False) == 1

    captured = capsys.readouterr()
    assert store.set_state_calls == []
    assert captured.out == ""
    assert captured.err == (
        f"Conclude failed: no remote snapshot for {_SESSION_ID} "
        "(absent in the journal, or owned by another user); "
        "a local row must be pulled before concluding\n"
    )


def test_conclude_pulls_a_remote_only_session_before_completing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    store = _FakeStore(None, pull_outcome="pulled")

    assert _run_conclude(monkeypatch, store, as_json=True) == 0

    assert store.pull_calls == [(store.client, _SESSION_ID)]
    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    assert store.session.state == "completed"
    assert json.loads(capsys.readouterr().out) == {
        "session_id": _SESSION_ID,
        "concluded": True,
        "state": "completed",
    }


@pytest.mark.parametrize(
    ("outcome", "expected_error"),
    [
        (
            "not-found",
            f"Conclude failed: no remote snapshot for {_SESSION_ID} "
            "(absent in the journal, or owned by another user); "
            "a local row must be pulled before concluding\n",
        ),
        (
            "subagent",
            f"Conclude failed: subagent session {_SESSION_ID} is read-only; use inspect_subagent\n",
        ),
        (
            "unavailable",
            f"Conclude failed: snapshot journal unreachable for {_SESSION_ID}; "
            "a local row must be pulled before concluding\n",
        ),
    ],
)
@pytest.mark.parametrize("as_json", [True, False])
def test_conclude_unsuccessful_pull_does_not_complete(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
    expected_error: str,
    as_json: bool,
) -> None:
    store = _FakeStore(None, pull_outcome=outcome)

    assert _run_conclude(monkeypatch, store, as_json=as_json) == 1

    assert store.pull_calls == [(store.client, _SESSION_ID)]
    assert store.set_state_calls == []
    captured = capsys.readouterr()
    if as_json:
        assert json.loads(captured.out) == {
            "session_id": _SESSION_ID,
            "concluded": False,
            "state": None,
        }
        assert captured.err == ""
    else:
        assert captured.out == ""
        assert captured.err == expected_error


def test_conclude_does_not_complete_when_the_pulled_row_transition_fails(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    store = _FakeStore(None, pull_outcome="pulled", set_state_succeeds=False)

    assert _run_conclude(monkeypatch, store, as_json=True) == 1

    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    assert json.loads(capsys.readouterr().out) == {
        "session_id": _SESSION_ID,
        "concluded": False,
        "state": None,
    }


def test_conclude_completes_a_row_created_during_the_pull(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    store = _FakeStore(None, pull_outcome="already-local")

    assert _run_conclude(monkeypatch, store, as_json=False) == 0

    assert store.pull_calls == [(store.client, _SESSION_ID)]
    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    assert capsys.readouterr().out == (
        f"Concluded companion session {_SESSION_ID} (state=completed).\n"
    )


def test_conclude_storage_failure_returns_json_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(stored_session, set_state_error=OSError("disk is read-only"))

    assert _run_conclude(monkeypatch, store, as_json=True) == 1

    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "concluded": False,
        "state": None,
    }
    assert "Traceback" not in captured.out + captured.err


def test_conclude_storage_failure_reports_human_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(stored_session, set_state_error=OSError("disk is read-only"))

    assert _run_conclude(monkeypatch, store, as_json=False) == 1

    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == (
        "Conclude failed: the local state transition to completed failed for "
        f"{_SESSION_ID}: disk is read-only\n"
    )
    assert "Traceback" not in captured.err


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_conclude_state_transition_sqlite_failure_is_reported(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    as_json: bool,
) -> None:
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(
        stored_session,
        set_state_error=sqlite3.OperationalError("database is locked"),
    )

    assert _run_conclude(monkeypatch, store, as_json=as_json) == 1

    assert (store.set_state_calls, stored_session.state) == (
        [(_SESSION_ID, "completed")],
        "ongoing",
    )
    captured = capsys.readouterr()
    if as_json:
        assert json.loads(captured.out) == {
            "session_id": _SESSION_ID,
            "concluded": False,
            "state": None,
        }
        assert captured.err == ""
    else:
        assert captured.out == ""
        assert captured.err == (
            "Conclude failed: the local state transition to completed failed for "
            f"{_SESSION_ID}: database is locked\n"
        )
    assert "Traceback" not in captured.out + captured.err


def test_conclude_read_only_subagent_returns_json_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    message = f"subagent session {_SESSION_ID} is read-only; use inspect_subagent"
    stored_session = SimpleNamespace(session_id=_SESSION_ID, state="ongoing")
    store = _FakeStore(stored_session, set_state_error=ValueError(message))

    assert _run_conclude(monkeypatch, store, as_json=True) == 1

    assert store.set_state_calls == [(_SESSION_ID, "completed")]
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "concluded": False,
        "state": None,
    }
    assert "Traceback" not in captured.out + captured.err


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
@pytest.mark.parametrize(
    ("pull_error", "error_text"),
    [
        (sqlite3.OperationalError("database is locked"), "database is locked"),
        (OSError("disk is read-only"), "disk is read-only"),
    ],
    ids=["sqlite", "os"],
)
def test_conclude_pull_storage_failure_is_reported(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    pull_error: Exception,
    error_text: str,
    as_json: bool,
) -> None:
    store = _FakeStore(None, pull_error=pull_error)

    assert _run_conclude(monkeypatch, store, as_json=as_json) == 1

    assert (store.pull_calls, store.set_state_calls) == (
        [(store.client, _SESSION_ID)],
        [],
    )
    captured = capsys.readouterr()
    message = f"local storage error for {_SESSION_ID}: {error_text}"
    if as_json:
        assert json.loads(captured.out) == {
            "session_id": _SESSION_ID,
            "concluded": False,
            "state": None,
        }
        assert captured.err == ""
    else:
        assert captured.out == ""
        assert captured.err == f"Conclude failed: {message}\n"
    assert "Traceback" not in captured.out + captured.err
