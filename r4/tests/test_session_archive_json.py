"""JSON and human output coverage for ``r4 session archive``."""

from __future__ import annotations

import json
from argparse import Namespace
from typing import Any

import pytest

from r4._cli import sessions

_TARGETS = [
    {"kind": "agent", "id": "agent-1"},
    {"kind": "companion", "id": "companion-1"},
]


def _patch_archive(
    monkeypatch: pytest.MonkeyPatch,
    outcomes: dict[str, bool],
) -> None:
    monkeypatch.setattr(
        sessions,
        "_action_targets",
        lambda *_args, **_kwargs: (_TARGETS, None),
    )
    monkeypatch.setattr(
        sessions,
        "_archive_session",
        lambda _kind, session_id: outcomes[session_id],
    )


def _archive(args_json: bool) -> int:
    return sessions._handle_archive(Namespace(as_json=args_json))


def test_archive_json_reports_each_result(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _archive(args_json=True) == 1
    assert json.loads(capsys.readouterr().out) == {
        "results": [
            {"kind": "agent", "id": "agent-1", "archived": True},
            {"kind": "companion", "id": "companion-1", "archived": False},
        ]
    }


def test_archive_json_all_success_returns_zero(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": True})

    assert _archive(args_json=True) == 0
    payload: dict[str, Any] = json.loads(capsys.readouterr().out)
    assert [result["archived"] for result in payload["results"]] == [True, True]


def test_archive_without_json_retains_human_messages(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _archive(args_json=False) == 1
    captured = capsys.readouterr()
    assert captured.out == "Archived agent session agent-1\n"
    assert captured.err == ""
