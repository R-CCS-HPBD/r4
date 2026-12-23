"""``r4 usage`` wiring (cleanup C-2(iii), 2026-10-19).

The handler used to hard-code ``/umrs/usage/*`` — behind the gateway those
404 (the edge's only ``/umrs/`` location is ``/umrs/zmq/``), so a registered
command would still fail for every gateway user. These pins fail on the old
code: the paths must ride ``Client._api_prefix`` (``/gw`` behind the edge,
``/umrs`` in direct-UMRS mode), and the command must be registered in all
three CLI tables.
"""

from __future__ import annotations

import json
from argparse import ArgumentParser

import pytest

_SUMMARY = {
    "rows": [
        {
            "model": "test-model",
            "request_count": 2,
            "total_prompt_tokens": 70,
            "total_completion_tokens": 50,
            "total_tokens": 120,
        }
    ],
}


def test_usage_registered_in_all_three_cli_tables():
    from r4.cli import _DISPATCH_MODULES, _PRE_REGISTER_COMMANDS, _PRE_REGISTER_MODULES

    assert "usage" in _PRE_REGISTER_MODULES
    assert "usage" in _PRE_REGISTER_COMMANDS
    assert "usage" in _DISPATCH_MODULES


def test_usage_handler_resolves_through_the_registry():
    # `usage` is imported for the registration run (@command decorator) before
    # the registry is queried; isort sorts this block alphabetically.
    from r4._cli import registry as cli_registry
    from r4._cli import usage as usage_mod  # noqa: F401

    handler = cli_registry.get("usage")
    assert type(handler).__name__ == "UsageHandler"


class _StubClient:
    def __init__(self, prefix: str, payload: dict | None = None) -> None:
        self._api_prefix = prefix
        self.calls: list[str] = []
        self.params: list[dict] = []
        self.payload = payload or {"rows": [], "records": []}

    def get(self, path: str, params=None):
        self.calls.append(path)
        self.params.append(params)
        return self.payload


def test_summary_path_is_mode_aware(capsys):
    from r4._cli.usage import _show_summary

    for prefix, expected in (("/gw", "/gw/usage/summary"), ("/umrs", "/umrs/usage/summary")):
        client = _StubClient(prefix)
        _show_summary(client, {}, as_json=True, group_by="model")
        assert client.calls == [expected]
    capsys.readouterr()


def test_records_and_billing_paths_are_mode_aware(capsys):
    from r4._cli.usage import _show_billing, _show_records

    client = _StubClient("/gw")
    _show_records(client, {}, as_json=True, limit=5)
    _show_billing(client, {}, as_json=True)
    assert client.calls == ["/gw/usage/records", "/gw/usage/billing"]
    capsys.readouterr()


def test_usage_summary_warns_when_configured_token_budget_is_exceeded(capsys):
    from r4._cli.usage import _show_summary

    client = _StubClient("/gw", payload=_SUMMARY)
    _show_summary(client, {}, as_json=False, group_by="model", budget_tokens=100)

    human = capsys.readouterr()
    assert "test-model" in human.out
    assert "Total" in human.out
    assert "WARNING: Token budget exceeded by 20 tokens (120 used, budget 100)." in human.out

    _show_summary(client, {}, as_json=True, group_by="model", budget_tokens=100)

    payload = json.loads(capsys.readouterr().out)
    assert payload["rows"] == _SUMMARY["rows"]
    assert payload["budget"] == {
        "max_tokens": 100,
        "status": "exceeded",
        "remaining_tokens": 0,
        "over_budget_tokens": 20,
    }
    assert client.calls == ["/gw/usage/summary", "/gw/usage/summary"]
    assert client.params == [{"group_by": "model"}, {"group_by": "model"}]


def test_usage_summary_reports_remaining_tokens_below_budget(capsys):
    from r4._cli.usage import _show_summary

    client = _StubClient("/gw", payload=_SUMMARY)
    _show_summary(client, {}, as_json=False, group_by="model", budget_tokens=200)

    human = capsys.readouterr()
    assert "Token budget: 80 tokens remaining (120 used, budget 200)." in human.out
    assert "exceeded" not in human.out.lower()

    _show_summary(client, {}, as_json=True, group_by="model", budget_tokens=200)

    payload = json.loads(capsys.readouterr().out)
    assert payload["budget"] == {
        "max_tokens": 200,
        "status": "within_budget",
        "remaining_tokens": 80,
        "over_budget_tokens": 0,
    }


def test_usage_summary_without_budget_preserves_json_shape(capsys):
    from r4._cli.usage import _show_summary

    _show_summary(_StubClient("/gw", payload=_SUMMARY), {}, as_json=True, group_by="model")

    assert json.loads(capsys.readouterr().out) == _SUMMARY


def test_usage_budget_tokens_is_a_non_negative_integer(capsys):
    from r4._cli.usage import UsageHandler

    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(["usage", "--budget-tokens", "0"])
    assert args.budget_tokens == 0

    for invalid in ("-1", "1.5"):
        with pytest.raises(SystemExit) as exc_info:
            parser.parse_args(["usage", "--budget-tokens", invalid])
        assert exc_info.value.code == 2
        assert "must be a non-negative integer" in capsys.readouterr().err
