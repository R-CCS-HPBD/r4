"""D-30: local venue-start storage failures never reach the remote worker."""

from __future__ import annotations

import json
import sqlite3
from argparse import Namespace
from types import SimpleNamespace
from typing import Any

import pytest

from r4._cli import sessions
from r4.companion.web_access import WebAccess

_SESSION_ID = "session-start-storage"


class _FakeClient:
    def __init__(self) -> None:
        self.config = SimpleNamespace(profile="default", gateway_url="http://gw.test")
        self.posts: list[tuple[str, dict[str, Any], int]] = []

    def post(self, path: str, *, json: dict[str, Any], timeout: int) -> dict[str, Any]:
        self.posts.append((path, json, timeout))
        raise AssertionError("remote start must not be called after local storage failure")


class _FakeStore:
    def __init__(self, session: SimpleNamespace, error: Exception, stage: str) -> None:
        self.session = session
        self.error = error
        self.stage = stage
        self.saved: list[SimpleNamespace] = []
        self.adopted: list[SimpleNamespace] = []

    def load(self, _session_id: str, _client: _FakeClient) -> SimpleNamespace:
        return self.session

    def save(self, session: SimpleNamespace) -> None:
        self.saved.append(session)
        if self.stage == "save":
            raise self.error

    def adopt_newer_journal(
        self, session: SimpleNamespace, _client: _FakeClient
    ) -> SimpleNamespace | None:
        self.adopted.append(session)
        if self.stage == "adopt":
            raise self.error
        return None


def _assert_storage_output(captured: Any, *, as_json: bool, message: str) -> None:
    if as_json:
        assert json.loads(captured.out) == {"ok": False, "error": message}
        assert captured.err == ""
    else:
        assert captured.out == ""
        assert captured.err == f"{message}\n"
    assert "Traceback" not in captured.out + captured.err


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
@pytest.mark.parametrize("stage", ["save", "adopt"])
@pytest.mark.parametrize(
    "storage_error",
    [OSError("disk is read-only"), sqlite3.OperationalError("database is locked")],
    ids=["oserror", "sqlite"],
)
def test_start_reports_local_storage_failure_without_remote_start(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    as_json: bool,
    stage: str,
    storage_error: Exception,
) -> None:
    session = SimpleNamespace(
        session_id=_SESSION_ID,
        metadata={"config": {"project_id": "project-x"}},
    )
    client = _FakeClient()
    store = _FakeStore(session, storage_error, stage)
    monkeypatch.setattr(sessions, "_venue_client_and_store", lambda: (client, store))
    monkeypatch.setattr(
        "r4._cli.web_access_prompt.remote_web_access",
        lambda *_args, **_kwargs: WebAccess(mode="off", source="test"),
    )
    args = Namespace(
        session_id=_SESSION_ID,
        venue_sources="source-a,source-b",
        venue_default_source="source-a",
        as_json=as_json,
    )

    assert sessions._handle_venue_start(args) == 1

    assert client.posts == []
    assert session.metadata["venue"] == "frontend"
    assert store.saved == [session]
    assert store.adopted == ([] if stage == "save" else [session])
    captured = capsys.readouterr()
    message = f"start failed: local storage error for {_SESSION_ID}: {storage_error}"
    _assert_storage_output(captured, as_json=as_json, message=message)
