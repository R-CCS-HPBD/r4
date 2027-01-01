"""D-30: concluding from the CLI mirrors the completed session state."""

from __future__ import annotations

import json
from argparse import Namespace
from datetime import datetime
from typing import Any
from unittest.mock import MagicMock

import r4.companion.session as session_module
import r4.companion.session_store as session_store
from r4._cli.sessions import _handle_conclude
from r4.companion.session_store import CompanionSessionStore


class _Journal:
    """Snapshot journal with the server's newer-row-wins rule and detail GET."""

    def __init__(self) -> None:
        self.rows: dict[str, dict[str, Any]] = {}
        self.post_paths: list[str] = []

    def post(self, path: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
        self.post_paths.append(path)
        sid = path.rsplit("/", 2)[-2]
        stored = self.rows.get(sid)
        if stored and _instant(stored["updated_at"]) > _instant(json["updated_at"]):
            return {"status": "ok", "applied": False}
        self.rows[sid] = {**json, "session_id": sid}
        return {"status": "ok", "applied": True}

    def get(self, path: str, **_kw: Any) -> dict[str, Any]:
        sid = path.rsplit("/", 1)[-1]
        row = self.rows.get(sid)
        return {**row, "venue": row.get("venue") or "frontend"} if row else {}


def _instant(marker: str) -> datetime:
    return datetime.fromisoformat(marker.replace("Z", "+00:00")).astimezone()


def test_conclude_cli_mirrors_completed_state_to_journal(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(session_module, "DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(session_store, "_SNAPSHOT_ENABLED", False)
    journal = _Journal()
    client = MagicMock()
    client._api_prefix = "/umrs"
    client.post.side_effect = journal.post
    client.get.side_effect = journal.get

    store = CompanionSessionStore()
    session = store.create_session(client, name="CLI conclude mirror")
    session_id = session.session_id
    monkeypatch.setattr(session_store, "_SNAPSHOT_ENABLED", True)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    assert _handle_conclude(Namespace(session_id=session_id, as_json=True)) == 0

    assert journal.post_paths == [f"/umrs/companion/sessions/{session_id}/snapshot"]
    payload = json.loads(journal.rows[session_id]["payload"])
    assert json.loads(payload["metadata"])["state"] == "completed"
    assert store.get_session_record(session_id)["metadata"]["state"] == "completed"


def test_conclude_cli_degrades_when_client_cannot_be_constructed(
    tmp_path, monkeypatch, capsys
) -> None:
    monkeypatch.setattr(session_module, "DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(session_store, "_SNAPSHOT_ENABLED", False)
    store = CompanionSessionStore()
    session = store.create_session(MagicMock(), name="Offline CLI conclude")
    session_id = session.session_id

    def offline_client():
        raise ConnectionError("journal offline")

    monkeypatch.setattr("r4.client.Client", offline_client)

    assert _handle_conclude(Namespace(session_id=session_id, as_json=True)) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out)["state"] == "completed"
    assert captured.err == ""
    assert store.get_session_record(session_id)["metadata"]["state"] == "completed"
