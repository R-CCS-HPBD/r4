"""V-07 pins: ``r4 evidence`` CLI maps onto the evidence/scimem routes."""

from __future__ import annotations

import argparse
import json
from argparse import Namespace
from types import SimpleNamespace

import pytest

from r4.client import Client
from r4.errors import APIError


def _args(**over) -> Namespace:
    base = {
        "evidence_command": None,
        "memory_command": None,
        "project": None,
        "status": None,
        "source_type": None,
        "source_id": "",
        "claim_id": None,
        "content": "",
        "content_uri": "",
        "relevance_score": 0.0,
        "citation": "",
        "limit": 50,
        "evidence_id": "ev-1",
        "entry_id": "m-1",
        "query": "failure",
        "as_json": False,
    }
    base.update(over)
    return Namespace(**base)


class _FakeClient:
    def __init__(self):
        self.calls = []

    def list_evidence(self, **kw):
        self.calls.append(("list_evidence", kw))
        return {"evidence": [{"evidence_id": "ev-1", "status": "active", "content": "c"}]}

    def get_evidence_claim(self, claim_id):
        self.calls.append(("claim", claim_id))
        return {"evidence": []}

    def search_evidence(self, query, **kw):
        self.calls.append(("search", query, kw))
        return {"evidence": [{"evidence_id": "ev-2", "status": "active", "content": "match"}]}

    def get_evidence(self, evidence_id):
        self.calls.append(("show", evidence_id))
        return {"evidence_id": evidence_id, "status": "active", "content": "one record"}

    def update_evidence_status(self, eid, status):
        self.calls.append(("ev_status", eid, status))
        return {"evidence_id": eid, "status": status}

    def create_evidence(self, project_id, claim_id, **kw):
        self.calls.append(("create_evidence", project_id, claim_id, kw))
        return {"evidence_id": "ev-created"}

    def list_memory_entries(self, **kw):
        self.calls.append(("mem_list", kw))
        return {"entries": []}

    def search_memory(self, query, **kw):
        self.calls.append(("mem_search", query, kw))
        return {"results": [{"id": "m-1", "status": "retracted", "summary": "failed"}]}

    def get_memory_entry(self, entry_id):
        self.calls.append(("mem_show", entry_id))
        return {
            "entry_id": entry_id,
            "status": "active",
            "content": "failed experiment",
            "summary": "negative result",
        }

    def update_memory_status(self, eid, status):
        self.calls.append(("mem_status", eid, status))
        return {"updated": True}


@pytest.fixture()
def fake(monkeypatch):
    from r4._cli import evidence as cli_mod

    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    return cli_mod, client


def test_list_passes_filters(fake, capsys):
    cli, client = fake
    rc = cli.cmd_evidence(_args(evidence_command="list", status="retracted"))
    assert rc == 0
    _, kw = client.calls[0]
    assert kw["status"] == "retracted"
    assert "ev-1" in capsys.readouterr().out


def test_claim_uses_claims_route(fake, capsys):
    cli, client = fake
    rc = cli.cmd_evidence(_args(evidence_command="claim", claim_id="c-9"))
    assert rc == 0
    assert client.calls[0] == ("claim", "c-9")
    assert "No evidence rows." in capsys.readouterr().out


def test_status_transition(fake):
    cli, client = fake
    rc = cli.cmd_evidence(_args(evidence_command="status", status="retracted"))
    assert rc == 0
    assert client.calls[0] == ("ev_status", "ev-1", "retracted")


def test_evidence_add_parser_arguments():
    from r4._cli import evidence as cli

    parser = argparse.ArgumentParser()
    cli.EvidenceCommand().register(parser.add_subparsers())

    args = parser.parse_args(["evidence", "add", "--project", "p-1", "--claim", "c-1"])
    assert args.source_type == "manual"
    assert args.source_id == ""
    assert args.content == ""
    assert args.content_uri == ""
    assert args.relevance_score == 0.0
    assert args.citation == ""

    for missing in ("--project", "--claim"):
        argv = ["evidence", "add", "--project", "p-1", "--claim", "c-1"]
        index = argv.index(missing)
        del argv[index : index + 2]
        with pytest.raises(SystemExit):
            parser.parse_args(argv)


def test_memory_search(fake, capsys):
    cli, client = fake
    rc = cli.cmd_evidence(_args(evidence_command="memory", memory_command="search"))
    assert rc == 0
    assert client.calls[0][0] == "mem_search"
    assert "failed" in capsys.readouterr().out


def test_memory_show_reads_one_entry(fake, capsys):
    cli, client = fake
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers()
    cli.EvidenceCommand().register(subparsers)

    args = parser.parse_args(["evidence", "memory", "show", "m/1 ?"])
    assert args.memory_command == "show"
    assert args.entry_id == "m/1 ?"
    rc = cli.cmd_evidence(args)
    assert rc == 0
    assert client.calls[-1] == ("mem_show", "m/1 ?")
    human = capsys.readouterr().out
    assert "m/1 ?" in human
    assert "failed experiment" in human

    args = parser.parse_args(["evidence", "memory", "show", "m/1 ?", "--json"])
    rc = cli.cmd_evidence(args)
    assert rc == 0
    assert json.loads(capsys.readouterr().out)["entry_id"] == "m/1 ?"


@pytest.mark.parametrize("memory_command", ["list", "search", "show"])
def test_memory_human_rows_include_entry_id(fake, capsys, memory_command: str):
    cli, client = fake
    row = {"entry_id": "m-1", "status": "active", "summary": "failed"}
    if memory_command == "list":
        client.list_memory_entries = lambda **kw: {"entries": [row]}
    elif memory_command == "search":
        client.search_memory = lambda query, **kw: {"results": [row]}
    else:
        client.get_memory_entry = lambda entry_id: row
    rc = cli.cmd_evidence(_args(evidence_command="memory", memory_command=memory_command))

    assert rc == 0
    assert "m-1" in capsys.readouterr().out


def test_memory_status(fake):
    cli, client = fake
    rc = cli.cmd_evidence(
        _args(evidence_command="memory", memory_command="status", status="retracted")
    )
    assert rc == 0
    assert client.calls[0] == ("mem_status", "m-1", "retracted")


def test_search_and_show_use_evidence_routes(fake, capsys):
    cli, client = fake
    _assert_search_cli(cli, client, capsys)
    _assert_show_cli(cli, client, capsys)
    _assert_client_routes()


def _assert_search_cli(cli, client, capsys) -> None:
    rc = cli.cmd_evidence(_args(evidence_command="search", query="needle", project="p-1", limit=7))
    assert rc == 0
    assert client.calls[-1] == (
        "search",
        "needle",
        {"project_id": "p-1", "limit": 7},
    )
    assert "match" in capsys.readouterr().out

    rc = cli.cmd_evidence(_args(evidence_command="search", query="needle", as_json=True))
    assert rc == 0
    assert json.loads(capsys.readouterr().out)["evidence"][0]["evidence_id"] == "ev-2"


def _assert_show_cli(cli, client, capsys) -> None:
    rc = cli.cmd_evidence(_args(evidence_command="show", evidence_id="ev-9"))
    assert rc == 0
    assert client.calls[-1] == ("show", "ev-9")
    assert "one record" in capsys.readouterr().out

    rc = cli.cmd_evidence(_args(evidence_command="show", evidence_id="ev-9", as_json=True))
    assert rc == 0
    assert json.loads(capsys.readouterr().out)["evidence_id"] == "ev-9"


def _assert_client_routes() -> None:
    route_client = Client.__new__(Client)
    route_client._config = SimpleNamespace(gateway_url="https://gateway.example")
    route_client._is_umrs_direct = False
    http = _RecordingHTTP()
    route_client._http_core = http

    route_client.search_evidence("needle", project_id="p-1", limit=7)
    assert http.calls[-1] == (
        "https://gateway.example/gw/evidence/search",
        {"params": {"query": "needle", "project_id": "p-1", "limit": 7}, "timeout": 10},
    )
    route_client.get_evidence("ev/1 ?")
    assert http.calls[-1] == (
        "https://gateway.example/gw/evidence/ev%2F1%20%3F",
        {"timeout": 10},
    )
    route_client.get_memory_entry("m/1 ?")
    assert http.calls[-1] == (
        "https://gateway.example/gw/scientific-memory/entries/m%2F1%20%3F",
        {"timeout": 10},
    )

    missing = APIError("Evidence ev-404 not found", status_code=404)
    http.error = missing
    with pytest.raises(APIError) as raised:
        route_client.get_evidence("ev-404")
    assert raised.value is missing
    assert raised.value.status_code == 404


def test_evidence_add_posts_complete_record(monkeypatch, capsys) -> None:
    from r4._cli import evidence as cli

    http = _RecordingHTTP()
    route_client = Client.__new__(Client)
    route_client._config = SimpleNamespace(gateway_url="https://gateway.example")
    route_client._is_umrs_direct = False
    route_client._http_core = http
    monkeypatch.setattr("r4.client.Client", lambda: route_client)

    parser = argparse.ArgumentParser()
    cli.EvidenceCommand().register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "evidence",
            "add",
            "--project",
            "p-1",
            "--claim",
            "c-1",
            "--source-type",
            "experiment",
            "--source-id",
            "run-7",
            "--content",
            "Measured 42",
            "--content-uri",
            "catalog://runs/7",
            "--relevance-score",
            "0.75",
            "--citation",
            "doi:10.0000/example",
            "--json",
        ]
    )

    assert cli.cmd_evidence(args) == 0
    assert http.calls == [
        (
            "https://gateway.example/gw/evidence",
            {
                "json_body": {
                    "project_id": "p-1",
                    "claim_id": "c-1",
                    "source_type": "experiment",
                    "source_id": "run-7",
                    "content": "Measured 42",
                    "content_uri": "catalog://runs/7",
                    "relevance_score": 0.75,
                    "citation": "doi:10.0000/example",
                },
                "timeout": 10,
            },
        )
    ]
    assert json.loads(capsys.readouterr().out) == {"evidence_id": "ev-1"}


def test_evidence_add_human_output_uses_server_id(fake, capsys) -> None:
    cli, client = fake
    args = _args(
        evidence_command="add",
        project="p-1",
        claim_id="c-1",
        source_type="manual",
        source_id="observation-1",
        content="Measured 42",
        citation="doi:10.0000/example",
    )

    assert cli.cmd_evidence(args) == 0
    assert client.calls == [
        (
            "create_evidence",
            "p-1",
            "c-1",
            {
                "source_type": "manual",
                "source_id": "observation-1",
                "content": "Measured 42",
                "content_uri": "",
                "relevance_score": 0.0,
                "citation": "doi:10.0000/example",
            },
        )
    ]
    assert capsys.readouterr().out == "Created evidence ev-created.\n"


def test_evidence_add_backend_error_uses_existing_handler(fake, capsys, monkeypatch) -> None:
    cli, client = fake

    def fail_create(*args, **kwargs):
        raise APIError("Evidence backend unavailable", status_code=503)

    monkeypatch.setattr(client, "create_evidence", fail_create)
    args = _args(evidence_command="add", project="p-1", claim_id="c-1")

    assert cli.cmd_evidence(args) == 1
    assert "Error: Evidence backend unavailable" in capsys.readouterr().err


class _RecordingHTTP:
    def __init__(self):
        self.calls = []
        self.error = None

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.error is not None:
            raise self.error
        return {"evidence": []}

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.error is not None:
            raise self.error
        return {"evidence_id": "ev-1"}

    def put(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.error is not None:
            raise self.error
        return {"updated": True}


def test_evidence_status_encodes_identifier_path_segments() -> None:
    route_client = Client.__new__(Client)
    route_client._config = SimpleNamespace(gateway_url="https://gateway.example")
    route_client._is_umrs_direct = False
    http = _RecordingHTTP()
    route_client._http_core = http

    route_client.update_evidence_status("ev/1?status=old#row", "retracted")
    route_client.update_memory_status("m/1?status=old#row", "archived")

    assert http.calls == [
        (
            "https://gateway.example/gw/evidence/ev%2F1%3Fstatus%3Dold%23row/status",
            {"json_body": {"status": "retracted"}, "timeout": 10},
        ),
        (
            "https://gateway.example/gw/scientific-memory/entries/"
            "m%2F1%3Fstatus%3Dold%23row/status",
            {"json_body": {"status": "archived"}, "timeout": 10},
        ),
    ]


def test_evidence_group_registered() -> None:
    from r4.cli import _DISPATCH_MODULES, _PRE_REGISTER_COMMANDS, _PRE_REGISTER_MODULES

    assert "evidence" in _DISPATCH_MODULES
    assert "evidence" in _PRE_REGISTER_COMMANDS
    assert "evidence" in _PRE_REGISTER_MODULES
