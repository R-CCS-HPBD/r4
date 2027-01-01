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
from decimal import Decimal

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


def test_usage_billing_applies_token_and_cost_budgets(capsys):
    from r4._cli.usage import _show_billing, _show_summary

    rows = [
        {"user_id": "a", "model": "a", "total_tokens": 10, "estimated_cost_usd": 0.1},
        {"user_id": "b", "model": "b", "total_tokens": 20, "estimated_cost_usd": 0.2},
    ]

    def client(billing_rows):
        return _StubClient("/gw", payload={"rows": billing_rows})

    summary_status = _show_summary(
        client(rows),
        {},
        as_json=True,
        group_by="model",
        budget_tokens=15,
        budget_usd=0.2,
        fail_on_exceeded=True,
    )
    summary = json.loads(capsys.readouterr().out)
    billing_status = _show_billing(
        client(rows),
        {},
        as_json=True,
        budget_tokens=15,
        budget_usd=0.2,
        fail_on_exceeded=True,
    )
    billing = json.loads(capsys.readouterr().out)
    assert (summary_status, billing_status) == (2, 2)
    assert billing["rows"] == rows
    assert (billing["budget"], billing["cost_budget"]) == (
        summary["budget"],
        summary["cost_budget"],
    )

    assert (
        _show_billing(
            client(rows),
            {},
            as_json=True,
            budget_tokens=15,
            fail_on_exceeded=True,
        ),
        _show_billing(
            client(rows),
            {},
            as_json=True,
            budget_tokens=100,
            budget_usd=0.2,
            fail_on_exceeded=True,
        ),
    ) == (2, 2)
    capsys.readouterr()

    incomplete_rows = [rows[0], {**rows[1], "estimated_cost_usd": None}]
    summary_incomplete_status = _show_summary(
        client(incomplete_rows),
        {},
        as_json=True,
        group_by="model",
        budget_tokens=100,
        budget_usd=1,
        fail_on_exceeded=True,
    )
    summary_incomplete = json.loads(capsys.readouterr().out)
    billing_incomplete_status = _show_billing(
        client(incomplete_rows),
        {},
        as_json=True,
        budget_tokens=100,
        budget_usd=1,
        fail_on_exceeded=True,
    )
    incomplete = json.loads(capsys.readouterr().out)
    assert (
        summary_incomplete_status,
        billing_incomplete_status,
        incomplete["rows"],
        incomplete["cost_budget"],
    ) == (1, 1, incomplete_rows, summary_incomplete["cost_budget"])

    assert (
        _show_billing(
            client(rows),
            {},
            as_json=True,
            budget_tokens=100,
            budget_usd=1,
            fail_on_exceeded=True,
        )
        == 0
    )
    capsys.readouterr()

    _show_billing(
        client(rows),
        {},
        as_json=False,
        budget_tokens=15,
        budget_usd=0.2,
        fail_on_exceeded=True,
    )
    human = capsys.readouterr().out
    assert "WARNING: Token budget exceeded by 15 tokens (30 used, budget 15)." in human
    assert "WARNING: Estimated cost budget exceeded by $0.100000" in human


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


def _cost_summary_client(rows=None):
    if rows is None:
        rows = [
            {"model": "a", "total_tokens": 10, "estimated_cost_usd": 0.1},
            {"model": "b", "total_tokens": 20, "estimated_cost_usd": 0.2},
        ]
    return _StubClient("/gw", payload={"rows": rows})


def _assert_cost_budget_parser(capsys):
    from r4._cli.usage import UsageHandler

    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(["usage", "--budget-usd", "0.30"])
    assert args.budget_usd == Decimal("0.30")
    precise = parser.parse_args(["usage", "--budget-usd", "0.099999999999999999"])
    assert precise.budget_usd == Decimal("0.099999999999999999")
    for invalid in ("-0.01", "-1e-324", "NaN", "inf", "-inf"):
        with pytest.raises(SystemExit) as exc_info:
            parser.parse_args(["usage", f"--budget-usd={invalid}"])
        assert exc_info.value.code == 2
        assert "must be a finite non-negative decimal" in capsys.readouterr().err


def _assert_cost_budget_json_and_exits(capsys):
    from r4._cli.usage import _show_summary

    assert (
        _show_summary(
            _cost_summary_client(),
            {},
            as_json=True,
            group_by="model",
            budget_usd=0.3,
            fail_on_exceeded=True,
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["cost_budget"] == {
        "budget_usd": 0.3,
        "estimated_usd": 0.3,
        "remaining_usd": 0.0,
        "over_budget_usd": 0.0,
        "missing_cost_rows": 0,
        "status": "within_budget",
    }
    assert (
        _show_summary(
            _cost_summary_client(),
            {},
            as_json=True,
            group_by="model",
            budget_usd=0.2,
            fail_on_exceeded=True,
        )
        == 2
    )
    assert json.loads(capsys.readouterr().out)["cost_budget"] == {
        "budget_usd": 0.2,
        "estimated_usd": 0.3,
        "remaining_usd": 0.0,
        "over_budget_usd": 0.1,
        "missing_cost_rows": 0,
        "status": "exceeded",
    }
    incomplete_rows = [
        {"model": "priced", "total_tokens": 10, "estimated_cost_usd": 0.3},
        {"model": "unpriced", "total_tokens": 20},
    ]
    assert (
        _show_summary(
            _cost_summary_client(incomplete_rows),
            {},
            as_json=True,
            group_by="model",
            budget_usd=1.0,
            fail_on_exceeded=True,
        )
        == 1
    )
    assert json.loads(capsys.readouterr().out)["cost_budget"] == {
        "budget_usd": 1.0,
        "estimated_usd": 0.3,
        "remaining_usd": 0.7,
        "over_budget_usd": 0.0,
        "missing_cost_rows": 1,
        "status": "incomplete",
    }


def _assert_cost_budget_precision(capsys):
    from r4._cli.usage import UsageHandler, _show_summary

    precise = ArgumentParser()
    UsageHandler().register(precise.add_subparsers())
    args = precise.parse_args(["usage", "--budget-usd", "0.099999999999999999"])
    assert (
        _show_summary(
            _cost_summary_client([{"estimated_cost_usd": 0.1}]),
            {},
            as_json=True,
            group_by="model",
            budget_usd=args.budget_usd,
            fail_on_exceeded=True,
        )
        == 2
    )
    precise_output = capsys.readouterr().out
    precise_budget = json.loads(precise_output, parse_float=Decimal)["cost_budget"]
    assert precise_budget == {
        "budget_usd": Decimal("0.099999999999999999"),
        "estimated_usd": Decimal("0.1"),
        "remaining_usd": Decimal("0"),
        "over_budget_usd": Decimal("0.000000000000000001"),
        "missing_cost_rows": 0,
        "status": "exceeded",
    }
    assert '"budget_usd": 0.099999999999999999' in precise_output

    large_rows = [
        {"estimated_cost_usd": Decimal("1e28")},
        {"estimated_cost_usd": Decimal("1.0")},
    ]
    assert (
        _show_summary(
            _cost_summary_client(large_rows),
            {},
            as_json=True,
            group_by="model",
            budget_usd=Decimal("1e28"),
            fail_on_exceeded=True,
        )
        == 2
    )
    large_budget = json.loads(capsys.readouterr().out, parse_float=Decimal)["cost_budget"]
    assert large_budget == {
        "budget_usd": Decimal("1e28"),
        "estimated_usd": Decimal("10000000000000000000000000001.0"),
        "remaining_usd": Decimal("0"),
        "over_budget_usd": Decimal("1.0"),
        "missing_cost_rows": 0,
        "status": "exceeded",
    }


def _assert_cost_budget_large_finite(capsys):
    from r4._cli.usage import _show_summary

    huge_budget = Decimal("1e10000")
    assert (
        _show_summary(
            _cost_summary_client(),
            {},
            as_json=True,
            group_by="model",
            budget_usd=huge_budget,
        )
        == 0
    )
    huge_output = capsys.readouterr().out
    huge_payload = json.loads(huge_output, parse_float=Decimal)
    assert huge_payload["cost_budget"]["budget_usd"] == huge_budget
    assert huge_payload["cost_budget"]["remaining_usd"] < huge_budget
    assert huge_payload["cost_budget"]["status"] == "within_budget"
    assert "Infinity" not in huge_output


def _assert_cost_budget_human_output(capsys):
    from r4._cli.usage import _show_summary

    assert (
        _show_summary(
            _cost_summary_client(),
            {},
            as_json=False,
            group_by="model",
            budget_usd=0.3,
        )
        == 0
    )
    assert (
        "Estimated cost: $0.300000 used, $0.000000 remaining (budget $0.300000)."
        in capsys.readouterr().out
    )
    assert (
        _show_summary(
            _cost_summary_client(),
            {},
            as_json=False,
            group_by="model",
            budget_usd=0.2,
        )
        == 0
    )
    assert (
        "WARNING: Estimated cost budget exceeded by $0.100000 "
        "($0.300000 estimated, budget $0.200000)."
    ) in capsys.readouterr().out
    incomplete_rows = [{"estimated_cost_usd": 0.3}, {}]
    assert (
        _show_summary(
            _cost_summary_client(incomplete_rows),
            {},
            as_json=False,
            group_by="model",
            budget_usd=1,
        )
        == 0
    )
    assert (
        "WARNING: Estimated cost is incomplete: $0.300000 known, "
        "1 row without a usable estimate (budget $1.000000)."
    ) in capsys.readouterr().out


def _assert_missing_cost_estimates(capsys):
    from r4._cli.usage import _show_summary

    for invalid_cost in (None, "not-numeric", float("nan"), float("inf"), True):
        rows = [{"model": "invalid", "estimated_cost_usd": invalid_cost}]
        _show_summary(_cost_summary_client(rows), {}, as_json=True, group_by="model", budget_usd=1)
        budget = json.loads(capsys.readouterr().out)["cost_budget"]
        assert budget["missing_cost_rows"] == 1
        assert budget["status"] == "incomplete"


def test_usage_summary_enforces_estimated_cost_budget(capsys):
    _assert_cost_budget_parser(capsys)
    _assert_cost_budget_json_and_exits(capsys)
    _assert_cost_budget_precision(capsys)
    _assert_cost_budget_large_finite(capsys)
    _assert_cost_budget_human_output(capsys)
    _assert_missing_cost_estimates(capsys)
