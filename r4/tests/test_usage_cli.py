"""Exceeded-budget exit status for the ``r4 usage`` summary."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from copy import deepcopy

import pytest

from r4._cli.usage import UsageHandler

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

_BUDGETS = {
    100: {
        "max_tokens": 100,
        "status": "exceeded",
        "remaining_tokens": 0,
        "over_budget_tokens": 20,
    },
    200: {
        "max_tokens": 200,
        "status": "within_budget",
        "remaining_tokens": 80,
        "over_budget_tokens": 0,
    },
}

_BUDGET_LINES = {
    100: "WARNING: Token budget exceeded by 20 tokens (120 used, budget 100).",
    200: "Token budget: 80 tokens remaining (120 used, budget 200).",
}


class _StubClient:
    _api_prefix = "/gw"

    def get(self, path: str, params=None):
        assert path == "/gw/usage/summary"
        assert params == {"group_by": "model"}
        return deepcopy(_SUMMARY)


def _run_summary(monkeypatch, capsys, *cli_args: str) -> tuple[int, str]:
    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: _StubClient())
    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(["usage", *cli_args])

    result = UsageHandler().handle(args)

    captured = capsys.readouterr()
    assert captured.err == ""
    return result, captured.out


def test_usage_me_uses_own_usage_endpoint(monkeypatch, capsys):
    calls = []

    class _OwnUsageClient:
        _api_prefix = "/gw"

        def get(self, path: str, params=None):
            calls.append((path, params))
            return deepcopy(_SUMMARY)

    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: _OwnUsageClient())
    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "usage",
            "--me",
            "--since",
            "2026-01-01",
            "--until",
            "2026-02-01",
            "--group-by",
            "model_day",
            "--user",
            "another-user",
            "--project",
            "another-project",
            "--model",
            "another-model",
            "--budget-tokens",
            "100",
            "--fail-on-exceeded",
            "--json",
        ]
    )

    result = UsageHandler().handle(args)

    assert calls == [
        (
            "/gw/usage/me",
            {
                "since": "2026-01-01",
                "until": "2026-02-01",
                "group_by": "model_day",
            },
        )
    ]
    assert result == 2
    assert json.loads(capsys.readouterr().out) == {**_SUMMARY, "budget": _BUDGETS[100]}


@pytest.mark.parametrize(
    ("as_json", "budget_tokens", "extra_args", "expected_status"),
    [
        (False, 100, ["--fail-on-exceeded"], 2),
        (True, 100, ["--fail-on-exceeded"], 2),
        (False, 200, ["--fail-on-exceeded"], 0),
        (True, 200, ["--fail-on-exceeded"], 0),
        (False, 100, [], 0),
        (True, 100, [], 0),
    ],
    ids=[
        "human-exceeded",
        "json-exceeded",
        "human-within-budget",
        "json-within-budget",
        "human-flag-absent",
        "json-flag-absent",
    ],
)
def test_summary_fail_on_exceeded_returns_nonzero(
    monkeypatch,
    capsys,
    as_json: bool,
    budget_tokens: int,
    extra_args: list[str],
    expected_status: int,
):
    cli_args = ["--budget-tokens", str(budget_tokens), *extra_args]
    if as_json:
        cli_args.append("--json")

    result, output = _run_summary(monkeypatch, capsys, *cli_args)

    assert result == expected_status
    if as_json:
        assert json.loads(output) == {**_SUMMARY, "budget": _BUDGETS[budget_tokens]}
    else:
        assert "Total: 2 requests, 70 prompt, 50 completion, 0 reasoning, 120 tokens" in output
        assert _BUDGET_LINES[budget_tokens] in output


def test_records_fail_on_exceeded_prints_cost_budget_warning(monkeypatch, capsys):
    class RecordsClient:
        _api_prefix = "/gw"

        def get(self, path: str, params=None):
            assert path == "/gw/usage/records"
            assert params == {"limit": 100}
            return {"records": [{"estimated_cost_usd": 0.3}, {"estimated_cost_usd": None}]}

    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: RecordsClient())
    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(["usage", "--records", "--budget-usd", "0.2", "--fail-on-exceeded"])

    assert UsageHandler().handle(args) == 2
    assert (
        "WARNING: Estimated cost budget exceeded by $0.100000 "
        "($0.300000 estimated, budget $0.200000)."
    ) in capsys.readouterr().out


_RECORDS = {
    "records": [
        {
            "event_time": "2026-01-02T03:04:05Z",
            "model": "model-a",
            "prompt_tokens": 40,
            "completion_tokens": 30,
            "total_tokens": 70,
            "estimated_cost_usd": 0.1,
            "record_field": "preserved-a",
        },
        {
            "event_time": "2026-01-02T03:04:06Z",
            "model": "model-b",
            "prompt_tokens": 20,
            "completion_tokens": 30,
            "total_tokens": 50,
            "estimated_cost_usd": 0.2,
            "record_field": "preserved-b",
        },
    ],
    "limit": 100,
    "offset": 0,
    "payload_field": "preserved",
}

_INCOMPLETE_RECORDS = deepcopy(_RECORDS)
_INCOMPLETE_RECORDS["records"][1]["estimated_cost_usd"] = None

_EXCEEDED_COST_BUDGET = {
    "budget_usd": 0.2,
    "estimated_usd": 0.3,
    "remaining_usd": 0.0,
    "over_budget_usd": 0.1,
    "missing_cost_rows": 0,
    "status": "exceeded",
}
_WITHIN_COST_BUDGET = {
    "budget_usd": 0.4,
    "estimated_usd": 0.3,
    "remaining_usd": 0.1,
    "over_budget_usd": 0.0,
    "missing_cost_rows": 0,
    "status": "within_budget",
}
_INCOMPLETE_COST_BUDGET = {
    "budget_usd": 0.2,
    "estimated_usd": 0.1,
    "remaining_usd": 0.1,
    "over_budget_usd": 0.0,
    "missing_cost_rows": 1,
    "status": "incomplete",
}


class _RecordsClient:
    _api_prefix = "/gw"

    def __init__(self, payload):
        self.payload = payload

    def get(self, path: str, params=None):
        assert path == "/gw/usage/records"
        assert params == {"limit": 100}
        return deepcopy(self.payload)


def _run_records(monkeypatch, capsys, payload, *cli_args: str) -> tuple[int, str]:
    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: _RecordsClient(payload))
    parser = ArgumentParser()
    UsageHandler().register(parser.add_subparsers())
    args = parser.parse_args(["usage", "--records", *cli_args])

    result = UsageHandler().handle(args)

    captured = capsys.readouterr()
    assert captured.err == ""
    return result, captured.out


@pytest.mark.parametrize(
    ("payload", "cli_args", "expected_status", "expected_extra", "expected_line"),
    [
        (
            _RECORDS,
            ["--budget-tokens", "100", "--fail-on-exceeded"],
            2,
            {"budget": _BUDGETS[100]},
            _BUDGET_LINES[100],
        ),
        (
            _RECORDS,
            ["--budget-tokens", "200", "--fail-on-exceeded"],
            0,
            {"budget": _BUDGETS[200]},
            _BUDGET_LINES[200],
        ),
        (
            _RECORDS,
            ["--budget-tokens", "100"],
            0,
            {"budget": _BUDGETS[100]},
            _BUDGET_LINES[100],
        ),
        (
            _RECORDS,
            ["--budget-tokens", "100", "--fail-on-exceeded", "--json"],
            2,
            {"budget": _BUDGETS[100]},
            None,
        ),
        (
            _RECORDS,
            ["--budget-tokens", "200", "--fail-on-exceeded", "--json"],
            0,
            {"budget": _BUDGETS[200]},
            None,
        ),
        (
            _RECORDS,
            ["--budget-usd", "0.2", "--fail-on-exceeded", "--json"],
            2,
            {"cost_budget": _EXCEEDED_COST_BUDGET},
            None,
        ),
        (
            _RECORDS,
            ["--budget-usd", "0.4", "--fail-on-exceeded", "--json"],
            0,
            {"cost_budget": _WITHIN_COST_BUDGET},
            None,
        ),
        (
            _INCOMPLETE_RECORDS,
            ["--budget-usd", "0.2", "--fail-on-exceeded", "--json"],
            1,
            {"cost_budget": _INCOMPLETE_COST_BUDGET},
            None,
        ),
        (_RECORDS, ["--fail-on-exceeded", "--json"], 0, {}, None),
        (_RECORDS, ["--fail-on-exceeded"], 0, {}, None),
    ],
    ids=[
        "human-token-exceeded",
        "human-token-within-budget",
        "human-token-flag-absent",
        "json-token-exceeded",
        "json-token-within-budget",
        "json-usd-exceeded",
        "json-usd-within-budget",
        "json-usd-incomplete",
        "json-no-budget",
        "human-no-budget",
    ],
)
def test_records_fail_on_exceeded_applies_token_and_cost_budgets(
    monkeypatch,
    capsys,
    payload,
    cli_args: list[str],
    expected_status: int,
    expected_extra: dict,
    expected_line: str | None,
):
    result, output = _run_records(monkeypatch, capsys, payload, *cli_args)

    assert result == expected_status
    if "--json" in cli_args:
        assert json.loads(output) == {**payload, **expected_extra}
    elif expected_line is not None:
        assert expected_line in output
    if not expected_extra:
        assert "budget" not in output.lower()
