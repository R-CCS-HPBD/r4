"""JSON and human output coverage for ``r4 session remove``."""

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


def _patch_remove(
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
        "_remove_session",
        lambda _kind, session_id: outcomes[session_id],
    )


def _remove(args_json: bool) -> int:
    return sessions._handle_remove(Namespace(as_json=args_json, yes=True))


def test_remove_json_reports_each_result(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_remove(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _remove(args_json=True) == 1
    assert json.loads(capsys.readouterr().out) == {
        "results": [
            {"kind": "agent", "id": "agent-1", "removed": True},
            {"kind": "companion", "id": "companion-1", "removed": False},
        ]
    }


def test_remove_json_all_success_returns_zero(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_remove(monkeypatch, {"agent-1": True, "companion-1": True})

    assert _remove(args_json=True) == 0
    payload: dict[str, Any] = json.loads(capsys.readouterr().out)
    assert [result["removed"] for result in payload["results"]] == [True, True]


def test_remove_without_json_retains_human_messages(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_remove(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _remove(args_json=False) == 1
    captured = capsys.readouterr()
    assert captured.out == "Removed agent session agent-1\n"
    assert captured.err == ""
