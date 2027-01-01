"""Evidence reads reject successful HTTP replies with the wrong JSON shape."""

from __future__ import annotations

import json
from argparse import Namespace
from types import SimpleNamespace

import pytest

from r4._cli.evidence import cmd_evidence
from r4.client import Client
from r4.errors import R4Error

_COLLECTION_OPERATIONS = ["list_evidence", "search_evidence", "get_evidence_claim"]
_COLLECTION_SHAPE = "a top-level object with an 'evidence' list of object rows"
_ITEM_SHAPE = "one top-level evidence object"
_MEMORY_ITEM_SHAPE = "one top-level scientific-memory entry object"


class _ReplyHTTP:
    def __init__(self, payload):
        self.payload = payload

    def get(self, url, **kwargs):
        return self.payload


def _client_with_reply(payload) -> Client:
    client = Client.__new__(Client)
    client._config = SimpleNamespace(gateway_url="https://gateway.example")
    client._is_umrs_direct = False
    client._http_core = _ReplyHTTP(payload)
    return client


def _invoke_read(client: Client, operation: str):
    if operation == "list_evidence":
        return client.list_evidence(project_id="project-1", limit=5)
    if operation == "search_evidence":
        return client.search_evidence("needle", project_id="project-1", limit=5)
    if operation == "get_evidence_claim":
        return client.get_evidence_claim("claim-1")
    if operation == "get_evidence":
        return client.get_evidence("evidence-1")
    raise AssertionError(f"unknown evidence operation: {operation}")


@pytest.mark.parametrize("operation", _COLLECTION_OPERATIONS)
@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(None, id="null"),
        pytest.param([], id="array"),
        pytest.param("reply", id="scalar"),
        pytest.param({}, id="missing-evidence"),
        pytest.param({"evidence": None}, id="null-evidence"),
        pytest.param({"evidence": {}}, id="non-list-evidence"),
        pytest.param({"evidence": [None]}, id="null-row"),
        pytest.param({"evidence": [["row"]]}, id="array-row"),
        pytest.param({"evidence": ["row"]}, id="scalar-row"),
    ],
)
def test_collection_reads_reject_malformed_replies(operation: str, payload) -> None:
    client = _client_with_reply(payload)

    with pytest.raises(R4Error) as raised:
        _invoke_read(client, operation)

    assert raised.type is R4Error
    assert operation in str(raised.value)
    assert _COLLECTION_SHAPE in str(raised.value)


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(None, id="null"),
        pytest.param([], id="array"),
        pytest.param("reply", id="scalar"),
        pytest.param(1, id="number"),
    ],
)
def test_single_item_read_rejects_malformed_replies(payload) -> None:
    client = _client_with_reply(payload)

    with pytest.raises(R4Error) as raised:
        client.get_evidence("evidence-1")

    assert raised.type is R4Error
    assert "get_evidence" in str(raised.value)
    assert _ITEM_SHAPE in str(raised.value)


@pytest.mark.parametrize("operation", _COLLECTION_OPERATIONS)
@pytest.mark.parametrize("rows", [[], [{"evidence_id": "evidence-1", "status": "active"}]])
def test_collection_reads_return_valid_replies_unchanged(operation: str, rows: list) -> None:
    payload = {"evidence": rows, "count": len(rows), "project_id": "project-1"}
    client = _client_with_reply(payload)

    assert _invoke_read(client, operation) is payload


def test_single_item_read_returns_valid_reply_unchanged() -> None:
    payload = {
        "evidence_id": "evidence-1",
        "claim_id": "claim-1",
        "status": "active",
        "content": "A reproduced result.",
    }
    client = _client_with_reply(payload)

    assert client.get_evidence("evidence-1") is payload


def _args(command: str, *, as_json: bool, memory_command: str | None = None) -> Namespace:
    return Namespace(
        evidence_command=command,
        memory_command=memory_command,
        project="project-1",
        status=None,
        source_type=None,
        claim_id="claim-1",
        limit=5,
        evidence_id="evidence-1",
        entry_id="entry-1",
        query="needle",
        as_json=as_json,
    )


@pytest.mark.parametrize(
    ("command", "operation", "payload", "expected_shape"),
    [
        ("list", "list_evidence", {}, _COLLECTION_SHAPE),
        ("search", "search_evidence", {"evidence": None}, _COLLECTION_SHAPE),
        ("claim", "get_evidence_claim", {"evidence": ["row"]}, _COLLECTION_SHAPE),
        ("show", "get_evidence", [], _ITEM_SHAPE),
    ],
)
@pytest.mark.parametrize("as_json", [False, True], ids=["human-error", "json-error"])
def test_cli_reports_malformed_replies_without_rendering_evidence(
    monkeypatch,
    capsys,
    command: str,
    operation: str,
    payload,
    expected_shape: str,
    as_json: bool,
) -> None:
    client = _client_with_reply(payload)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = cmd_evidence(_args(command, as_json=as_json))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    if as_json:
        error = json.loads(captured.err)
        assert set(error) == {"error"}
        message = error["error"]
    else:
        assert captured.err.startswith("Error: ")
        message = captured.err.removeprefix("Error: ")
    assert operation in message
    assert expected_shape in message
    assert "No evidence rows." not in captured.err


@pytest.mark.parametrize(
    ("memory_command", "operation", "payload", "expected_shape"),
    [
        ("list", "list_memory_entries", [], "an 'entries' list of object rows"),
        ("list", "list_memory_entries", {}, "an 'entries' list of object rows"),
        (
            "list",
            "list_memory_entries",
            {"entries": {}},
            "an 'entries' list of object rows",
        ),
        (
            "list",
            "list_memory_entries",
            {"entries": ["row"]},
            "'entries'[0] must be an object",
        ),
        ("search", "search_memory", [], "a 'results' list of object rows"),
        ("search", "search_memory", {}, "a 'results' list of object rows"),
        (
            "search",
            "search_memory",
            {"results": {}},
            "a 'results' list of object rows",
        ),
        (
            "search",
            "search_memory",
            {"results": ["row"]},
            "'results'[0] must be an object",
        ),
        ("show", "get_memory_entry", [], _MEMORY_ITEM_SHAPE),
    ],
    ids=[
        "list-non-object",
        "list-missing-entries",
        "list-non-list-entries",
        "list-non-object-row",
        "search-non-object",
        "search-missing-results",
        "search-non-list-results",
        "search-non-object-row",
        "show-non-object",
    ],
)
@pytest.mark.parametrize("as_json", [False, True], ids=["human-error", "json-error"])
def test_scientific_memory_reads_reject_malformed_replies(
    monkeypatch,
    capsys,
    memory_command: str,
    operation: str,
    payload,
    expected_shape: str,
    as_json: bool,
) -> None:
    client = _client_with_reply(payload)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = cmd_evidence(_args("memory", memory_command=memory_command, as_json=as_json))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    if as_json:
        error = json.loads(captured.err)
        assert set(error) == {"error"}
        message = error["error"]
    else:
        assert captured.err.startswith("Error: ")
        message = captured.err.removeprefix("Error: ")
    assert message.startswith(f"Malformed {operation} response: ")
    assert expected_shape in message
    assert "No evidence rows." not in captured.err
