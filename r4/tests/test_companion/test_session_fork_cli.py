"""Pins for `r4 session fork` (ADR-057 D-4 leg 4)."""

from __future__ import annotations

import json
from argparse import Namespace
from unittest.mock import MagicMock

import pytest

from r4._cli.sessions import _handle_fork
from r4.companion.session_store import CompanionSessionStore


def _args(**over):
    base = dict(
        session_id="src",
        new_id=None,
        name="",
        from_turn="",
        as_json=False,
    )
    base.update(over)
    return Namespace(**base)


def _seed(store: CompanionSessionStore, session_id="src") -> None:
    session = MagicMock()
    session.session_id = session_id
    session.name = "original"
    session.created_at = "2026-09-06T10:00:00+00:00"
    session.updated_at = "2026-09-06T10:00:00+00:00"
    session.client = MagicMock()
    session.client.config = MagicMock(profile="default", gateway_url="", project_id="")

    def _msg(role, content, tid=""):
        return MagicMock(
            role=role,
            content=content,
            timestamp="t",
            metadata={"turn_id": tid} if tid else {},
        )

    session.messages = [
        _msg("user", "m1", "t1"),
        _msg("assistant", "r1", "t1"),
        _msg("user", "m2", "t2"),
        _msg("assistant", "r2", "t2"),
    ]
    session.skills._active = set()
    session.context._memory = {}
    session.metadata = {"config": {}, "turn_seq": 2}
    session.agent.model = "m"
    session._sync_metadata_usage_state = lambda: None
    store.save(session)


def _remote_detail(session_id="remote", *, subagent=False):
    metadata = {"config": {}, "turn_seq": 2}
    if subagent:
        metadata["session_kind"] = "subagent"
    payload = {
        "id": session_id,
        "name": "remote original",
        "created_at": "2026-09-06T10:00:00+00:00",
        "updated_at": "2026-09-06T10:00:00+00:00",
        "messages": json.dumps(
            [
                {"role": "user", "content": "m1", "metadata": {"turn_id": "t1"}},
                {"role": "assistant", "content": "r1", "metadata": {"turn_id": "t1"}},
                {"role": "user", "content": "m2", "metadata": {"turn_id": "t2"}},
                {"role": "assistant", "content": "r2", "metadata": {"turn_id": "t2"}},
            ]
        ),
        "active_skills": "[]",
        "memory": "{}",
        "metadata": json.dumps(metadata),
        "model": "m",
    }
    return {
        "session_id": session_id,
        "name": payload["name"],
        "payload": json.dumps(payload),
        "updated_at": payload["updated_at"],
        "venue": "local",
        "state": "",
    }


class _JournalClient:
    def __init__(self, detail=None, error=None):
        self.detail = detail
        self.error = error
        self.requests = []
        self.config = MagicMock(profile="default", gateway_url="", project_id="")

    def get(self, path, timeout=15):
        self.requests.append(path)
        if self.error is not None:
            raise self.error
        return self.detail if self.detail is not None else {"detail": "not found"}


@pytest.fixture
def store(tmp_path, monkeypatch):
    s = CompanionSessionStore(db_path=tmp_path / "sessions.db")
    _seed(s)
    # _handle_fork imports the class inside the function via the module
    # namespace — patch the source module's attribute.
    import r4.companion.session_store as store_mod

    monkeypatch.setattr(store_mod, "CompanionSessionStore", lambda *a, **k: s)
    return s


class TestSessionForkCli:
    def test_full_fork_json(self, store, capsys):
        rc = _handle_fork(_args(new_id="fork-1", as_json=True))
        assert rc == 0
        out = json.loads(capsys.readouterr().out)
        assert out["session_id"] == "fork-1"
        assert out["messages"] == 4
        assert out["forked_from"] == "src"

    def test_fork_from_turn_slices_messages(self, store, capsys):
        rc = _handle_fork(_args(new_id="fork-2", from_turn="t1"))
        assert rc == 0
        forked = store.load("fork-2", client=MagicMock())
        assert [m.content for m in forked.messages] == ["m1", "r1"]
        assert forked.metadata["forked_from_turn"] == "t1"

    def test_unknown_turn_exits_1_with_named_error(self, store, capsys):
        rc = _handle_fork(_args(new_id="fork-3", from_turn="t99"))
        assert rc == 1
        err = capsys.readouterr().err
        assert "fork.turn_not_found: t99" in err

    def test_missing_session_exits_1(self, store, capsys):
        rc = _handle_fork(_args(session_id="nope"))
        assert rc == 1
        assert "session not found: nope" in capsys.readouterr().err

    def test_generated_id_when_unspecified(self, store, capsys):
        rc = _handle_fork(_args())
        assert rc == 0
        out = capsys.readouterr().out
        assert "Forked src" in out
        assert "sess-" in out

    def test_remote_only_fork_pulls_then_slices(self, store, monkeypatch, capsys):
        client = _JournalClient(_remote_detail())
        monkeypatch.setattr("r4.client.Client", lambda: client)

        rc = _handle_fork(
            _args(
                session_id="remote",
                new_id="fork-remote",
                name="remote copy",
                from_turn="t1",
                as_json=True,
            )
        )

        assert rc == 0
        assert client.requests == ["/umrs/companion/sessions/remote"]
        assert store.get_session_record("remote") is not None
        summary = json.loads(capsys.readouterr().out)
        assert (summary["session_id"], summary["forked_from"], summary["messages"]) == (
            "fork-remote",
            "remote",
            2,
        )
        forked = store.load("fork-remote", client=MagicMock())
        assert forked.name == "remote copy"
        assert [m.content for m in forked.messages] == ["m1", "r1"]
        assert forked.metadata["forked_from_turn"] == "t1"

    @pytest.mark.parametrize(
        ("client", "error"),
        [
            pytest.param(_JournalClient(), "session not found: remote", id="journal-absent"),
            pytest.param(
                _JournalClient(error=RuntimeError("offline")),
                "snapshot journal unreachable",
                id="journal-unavailable",
            ),
            pytest.param(
                _JournalClient(_remote_detail(subagent=True)),
                "read-only; use inspect_subagent",
                id="subagent-refused",
            ),
        ],
    )
    def test_remote_fork_refusals_create_no_fork(self, store, monkeypatch, capsys, client, error):
        monkeypatch.setattr("r4.client.Client", lambda: client)

        rc = _handle_fork(_args(session_id="remote", new_id="fork-remote"))

        assert rc == 1
        assert error in capsys.readouterr().err
        assert store.get_session_record("remote") is None
        assert store.get_session_record("fork-remote") is None

    def test_local_fork_does_not_construct_journal_client(self, store, monkeypatch):
        def _unexpected_client():
            raise AssertionError("local fork must not construct a journal client")

        monkeypatch.setattr("r4.client.Client", _unexpected_client)
        assert _handle_fork(_args(new_id="local-only")) == 0
