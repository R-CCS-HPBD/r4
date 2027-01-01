"""Machine-readable backend errors for evidence and scientific memory."""

from __future__ import annotations

import json
from argparse import Namespace
from unittest.mock import Mock

import pytest

from r4._cli.evidence import EvidenceCommand

_CLIENT_METHODS = [
    "list_evidence",
    "search_evidence",
    "get_evidence",
    "get_evidence_claim",
    "update_evidence_status",
    "list_memory_entries",
    "search_memory",
    "get_memory_entry",
    "update_memory_status",
]

_COMMANDS = [
    ("list", None, "list_evidence"),
    ("search", None, "search_evidence"),
    ("show", None, "get_evidence"),
    ("claim", None, "get_evidence_claim"),
    ("status", None, "update_evidence_status"),
    ("memory", "list", "list_memory_entries"),
    ("memory", "search", "search_memory"),
    ("memory", "show", "get_memory_entry"),
    ("memory", "status", "update_memory_status"),
]

_COMMAND_IDS = [
    "evidence-list",
    "evidence-search",
    "evidence-show",
    "evidence-claim",
    "evidence-status",
    "memory-list",
    "memory-search",
    "memory-show",
    "memory-status",
]


def _args(command: str, memory_command: str | None, *, as_json: bool) -> Namespace:
    return Namespace(
        evidence_command=command,
        memory_command=memory_command,
        project=None,
        status="retracted" if command == "status" or memory_command == "status" else None,
        source_type=None,
        claim_id="claim-1",
        limit=50,
        evidence_id="evidence-1",
        entry_id="entry-1",
        query="failed experiment",
        as_json=as_json,
    )


def _handle(monkeypatch, args: Namespace, client: Mock) -> int:
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **kwargs: None)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    return EvidenceCommand().handle(args)


@pytest.mark.parametrize(("command", "memory_command", "method"), _COMMANDS, ids=_COMMAND_IDS)
def test_evidence_json_failure_is_machine_readable(
    monkeypatch, capsys, command: str, memory_command: str | None, method: str
):
    client = Mock(spec=_CLIENT_METHODS)
    getattr(client, method).side_effect = RuntimeError("evidence backend unavailable")

    result = _handle(monkeypatch, _args(command, memory_command, as_json=True), client)

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == json.dumps({"error": "evidence backend unavailable"}) + "\n"
    assert "Traceback" not in captured.err
    assert [call[0] for call in client.method_calls] == [method]


@pytest.mark.parametrize(("command", "memory_command", "method"), _COMMANDS, ids=_COMMAND_IDS)
def test_evidence_non_json_failure_keeps_human_error(
    monkeypatch, capsys, command: str, memory_command: str | None, method: str
):
    client = Mock(spec=_CLIENT_METHODS)
    getattr(client, method).side_effect = RuntimeError("evidence backend unavailable")

    result = _handle(monkeypatch, _args(command, memory_command, as_json=False), client)

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == "Error: evidence backend unavailable\n"
    assert "Traceback" not in captured.err
    assert [call[0] for call in client.method_calls] == [method]


@pytest.mark.parametrize(
    ("command", "memory_command", "method", "payload"),
    [
        ("list", None, "list_evidence", {"evidence": []}),
        ("search", None, "search_evidence", {"evidence": []}),
        ("show", None, "get_evidence", {"evidence_id": "evidence-1"}),
        ("claim", None, "get_evidence_claim", {"evidence": []}),
        ("status", None, "update_evidence_status", {"updated": True}),
        ("memory", "list", "list_memory_entries", {"entries": []}),
        ("memory", "search", "search_memory", {"results": []}),
        ("memory", "show", "get_memory_entry", {"entry_id": "entry-1"}),
        ("memory", "status", "update_memory_status", {"updated": True}),
    ],
    ids=_COMMAND_IDS,
)
def test_evidence_json_success_stays_unwrapped(
    monkeypatch,
    capsys,
    command: str,
    memory_command: str | None,
    method: str,
    payload: dict,
):
    client = Mock(spec=_CLIENT_METHODS)
    getattr(client, method).return_value = payload

    result = _handle(monkeypatch, _args(command, memory_command, as_json=True), client)

    captured = capsys.readouterr()
    assert result == 0
    assert captured.out == json.dumps(payload, indent=2, default=str) + "\n"
    assert captured.err == ""
    assert [call[0] for call in client.method_calls] == [method]
