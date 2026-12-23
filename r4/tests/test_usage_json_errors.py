"""Machine-readable query errors for ``r4 usage --json``."""

from __future__ import annotations

import json
from argparse import Namespace

import pytest

from r4._cli.usage import UsageHandler


class _FailingClient:
    _api_prefix = "/gw"

    def get(self, path: str, params=None):
        raise RuntimeError("usage backend unavailable")


def _args(*, as_json: bool, records: bool = False, billing: bool = False) -> Namespace:
    return Namespace(
        as_json=as_json,
        records=records,
        billing=billing,
        group_by="model",
        since=None,
        until=None,
        user=None,
        project=None,
        model=None,
        limit=100,
    )


def _handle_failure(monkeypatch, args: Namespace) -> int:
    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: _FailingClient())
    return UsageHandler().handle(args)


@pytest.mark.parametrize(
    ("records", "billing"),
    [(False, False), (True, False), (False, True)],
    ids=["summary", "records", "billing"],
)
def test_usage_json_failure_is_machine_readable(monkeypatch, capsys, records: bool, billing: bool):
    result = _handle_failure(
        monkeypatch,
        _args(as_json=True, records=records, billing=billing),
    )

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert json.loads(captured.err) == {"error": "usage backend unavailable"}
    assert captured.err.count("\n") == 1
    assert "Error querying usage:" not in captured.err


def test_usage_non_json_failure_keeps_human_error(monkeypatch, capsys):
    result = _handle_failure(monkeypatch, _args(as_json=False))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == "Error querying usage: usage backend unavailable\n"
