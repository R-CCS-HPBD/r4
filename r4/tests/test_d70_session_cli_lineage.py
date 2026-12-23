"""D-70: read-only CLI inventory for durable subagent child sessions."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pytest

from r4._cli.sessions import SessionsCommand
from r4.companion import session_store as store_module
from r4.companion.session_store import CompanionSessionStore


class _Config:
    profile = "default"
    gateway_url = ""
    project_id = ""
    model = "test-model"
    auto_retry = False


class _Client:
    config = _Config()
    _config = _Config()


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    SessionsCommand().register(parser.add_subparsers())
    return parser


def _save_child(
    store: CompanionSessionStore,
    *,
    child_id: str,
    parent_id: str,
    agent_id: str,
    execution_kind: str,
    status: str,
) -> None:
    store.save_subagent(
        session_id=child_id,
        name=child_id,
        model="test-model",
        messages=[],
        metadata={
            "session_kind": "subagent",
            "parent_session_id": parent_id,
            "parent_agent_id": f"parent-agent-{parent_id}",
            "agent_id": agent_id,
            "execution_kind": execution_kind,
            "subagent_status": status,
        },
    )


def _run_list(parser: argparse.ArgumentParser, *arguments: str) -> int:
    args = parser.parse_args(["session", "list", *arguments])
    return SessionsCommand().handle(args)


def _assert_json_children(rows: list[dict[str, Any]], parent_id: str) -> None:
    assert {row["id"] for row in rows} == {"child-one", "child-two"}
    assert all(row["parent_session_id"] == parent_id for row in rows)
    by_id = {row["id"]: row for row in rows}
    assert (
        by_id["child-one"]["agent_id"],
        by_id["child-one"]["execution_kind"],
        by_id["child-one"]["subagent_status"],
    ) == ("agent-one", "background", "completed")
    assert (
        by_id["child-two"]["agent_id"],
        by_id["child-two"]["execution_kind"],
        by_id["child-two"]["subagent_status"],
    ) == ("agent-two", "sync", "failed")


def _assert_human_children(human: str, parent_id: str) -> None:
    assert parent_id in human
    assert "child-one" in human
    assert "completed" in human
    assert "child-two" in human
    assert "failed" in human
    assert "other-child" not in human


def _assert_ordinary_rows(
    rows: list[dict[str, Any]], parent_ids: set[str], child_ids: set[str]
) -> None:
    ordinary_ids = {row["id"] for row in rows}
    assert ordinary_ids == parent_ids
    assert ordinary_ids.isdisjoint(child_ids)


def test_session_list_subagents_filters_by_parent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    store_module.set_snapshot_enabled(None)
    db_path = tmp_path / "sessions.db"
    monkeypatch.setattr("r4.companion.session.DB_PATH", db_path)
    store = CompanionSessionStore(db_path=db_path)
    parent = store.create_session(_Client(), name="selected parent")
    other_parent = store.create_session(_Client(), name="other parent")
    children = (
        ("child-one", parent.session_id, "agent-one", "background", "completed"),
        ("child-two", parent.session_id, "agent-two", "sync", "failed"),
        ("other-child", other_parent.session_id, "agent-other", "background", "running"),
    )
    for child_id, parent_id, agent_id, execution_kind, status in children:
        _save_child(
            store,
            child_id=child_id,
            parent_id=parent_id,
            agent_id=agent_id,
            execution_kind=execution_kind,
            status=status,
        )

    parser = _parser()
    assert (
        _run_list(
            parser,
            "--subagents",
            "--parent-session-id",
            parent.session_id,
            "--json",
        )
        == 0
    )
    rows: list[dict[str, Any]] = json.loads(capsys.readouterr().out)
    _assert_json_children(rows, parent.session_id)

    assert _run_list(parser, "--subagents", "--parent-session-id", parent.session_id) == 0
    _assert_human_children(capsys.readouterr().out, parent.session_id)

    assert _run_list(parser, "--json", "--include-empty", "--no-remote") == 0
    ordinary_rows: list[dict[str, Any]] = json.loads(capsys.readouterr().out)
    _assert_ordinary_rows(
        ordinary_rows,
        {parent.session_id, other_parent.session_id},
        {child[0] for child in children},
    )


def test_subagent_status_filter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    store_module.set_snapshot_enabled(None)
    db_path = tmp_path / "sessions.db"
    monkeypatch.setattr("r4.companion.session.DB_PATH", db_path)
    store = CompanionSessionStore(db_path=db_path)
    parent = store.create_session(_Client(), name="status parent")
    _save_child(
        store,
        child_id="completed-child",
        parent_id=parent.session_id,
        agent_id="completed-agent",
        execution_kind="background",
        status="completed",
    )
    _save_child(
        store,
        child_id="failed-child",
        parent_id=parent.session_id,
        agent_id="failed-agent",
        execution_kind="sync",
        status="failed",
    )

    parser = _parser()
    assert (
        _run_list(
            parser,
            "--subagents",
            "--subagent-status",
            "failed",
            "--json",
            "--no-remote",
        )
        == 0
    )
    rows: list[dict[str, Any]] = json.loads(capsys.readouterr().out)

    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == "failed-child"
    assert row["parent_session_id"] == parent.session_id
    assert row["agent_id"] == "failed-agent"
    assert row["execution_kind"] == "sync"
    assert row["subagent_status"] == "failed"


def test_subagent_json_inventory_preserves_nested_lineage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    store_module.set_snapshot_enabled(None)
    db_path = tmp_path / "sessions.db"
    monkeypatch.setattr("r4.companion.session.DB_PATH", db_path)
    store = CompanionSessionStore(db_path=db_path)
    root = store.create_session(_Client(), name="root parent")
    _save_child(
        store,
        child_id="direct-child",
        parent_id=root.session_id,
        agent_id="direct-agent",
        execution_kind="background",
        status="completed",
    )
    _save_child(
        store,
        child_id="grandchild",
        parent_id="direct-child",
        agent_id="grandchild-agent",
        execution_kind="sync",
        status="failed",
    )

    parser = _parser()
    assert _run_list(parser, "--subagents", "--json", "--no-remote") == 0
    rows: list[dict[str, Any]] = json.loads(capsys.readouterr().out)

    by_id = {row["id"]: row for row in rows}
    assert set(by_id) == {"direct-child", "grandchild"}
    assert (
        by_id["direct-child"]["parent_session_id"],
        by_id["direct-child"]["agent_id"],
        by_id["grandchild"]["parent_session_id"],
        by_id["grandchild"]["agent_id"],
    ) == (root.session_id, "direct-agent", "direct-child", "grandchild-agent")

    assert (
        _run_list(
            parser,
            "--subagents",
            "--parent-session-id",
            "direct-child",
            "--json",
            "--no-remote",
        )
        == 0
    )
    filtered: list[dict[str, Any]] = json.loads(capsys.readouterr().out)

    assert len(filtered) == 1
    assert (
        filtered[0]["id"],
        filtered[0]["parent_session_id"],
        filtered[0]["agent_id"],
    ) == ("grandchild", "direct-child", "grandchild-agent")
