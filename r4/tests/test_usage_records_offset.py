"""Offset forwarding for raw usage record exports."""

from __future__ import annotations

import json
from argparse import ArgumentParser

import pytest

from r4._cli.usage import UsageHandler


class _StubClient:
    _api_prefix = "/gw"

    def __init__(self, payload: dict):
        self.payload = payload
        self.requests: list[tuple[str, dict]] = []

    def get(self, path: str, params=None):
        self.requests.append((path, params))
        return self.payload


def _parser() -> ArgumentParser:
    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    return parser


def _run_usage(monkeypatch, capsys, cli_args: list[str], payload: dict):
    client = _StubClient(payload)
    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: client)
    args = _parser().parse_args(["usage", *cli_args])

    assert UsageHandler().handle(args) == 0
    return client, json.loads(capsys.readouterr().out)


def test_records_offset_is_forwarded_and_preserved(monkeypatch, capsys):
    payload = {"records": [], "limit": 100, "offset": 25}
    client, output = _run_usage(
        monkeypatch,
        capsys,
        ["--records", "--offset", "25", "--json"],
        payload,
    )

    assert client.requests == [("/gw/usage/records", {"limit": 100, "offset": 25})]
    assert output == payload

    for mode in ([], ["--billing"], ["--billing", "--records"]):
        client, _ = _run_usage(
            monkeypatch,
            capsys,
            [*mode, "--offset", "25", "--json"],
            {"group_by": "model", "rows": []},
        )
        assert "offset" not in client.requests[0][1]
        assert "limit" not in client.requests[0][1]

    with pytest.raises(SystemExit):
        _parser().parse_args(["usage", "--records", "--offset", "-1"])
