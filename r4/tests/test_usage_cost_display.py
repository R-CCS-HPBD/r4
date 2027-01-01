"""Human usage views render only the server's optional USD estimates."""

from __future__ import annotations

import json
from decimal import Decimal

from r4._cli.usage import _show_records, _show_summary


class _StubClient:
    _api_prefix = "/gw"

    def __init__(self, path: str, payload: dict):
        self.path = path
        self.payload = payload

    def get(self, path: str, params=None):
        assert path == self.path
        return self.payload


def _summary_payload() -> dict:
    return {
        "rows": [
            {
                "model": "priced-model",
                "request_count": 1,
                "total_prompt_tokens": 70,
                "total_completion_tokens": 50,
                "total_tokens": 120,
                "estimated_cost_usd": 0.0123456,
                "cost_breakdown": {"total_cost": 0.0123456},
            },
            {
                "model": "unpriced-model",
                "request_count": 2,
                "total_prompt_tokens": 10,
                "total_completion_tokens": 20,
                "total_tokens": 30,
            },
            {
                "model": "old-server-model",
                "request_count": 1,
                "total_prompt_tokens": 1,
                "total_completion_tokens": 2,
                "total_tokens": 3,
                "estimated_cost_usd": "not-numeric",
            },
        ]
    }


def _line_starting(lines: list[str], prefix: str) -> str:
    return next(line for line in lines if line.startswith(prefix))


def test_human_summary_appends_cost_only_to_priced_rows(capsys):
    payload = _summary_payload()

    result = _show_summary(
        _StubClient("/gw/usage/summary", payload),
        {},
        as_json=False,
        group_by="model",
    )

    assert result == 0
    lines = capsys.readouterr().out.splitlines()
    priced = _line_starting(lines, "priced-model")
    unpriced = _line_starting(lines, "unpriced-model")
    nonnumeric = _line_starting(lines, "old-server-model")
    assert "est. cost $0.012346" in priced
    assert "cost" not in unpriced
    assert "cost" not in nonnumeric
    assert "Total: 4 requests, 81 prompt, 72 completion, 0 reasoning, 153 tokens" in lines[-1]


def test_human_records_append_cost_only_to_priced_rows(capsys):
    payload = {
        "records": [
            {
                "event_time": "2026-01-02T03:04:05Z",
                "model": "priced-model",
                "prompt_tokens": 70,
                "completion_tokens": 50,
                "total_tokens": 120,
                "user_id": "user-a",
                "estimated_cost_usd": 0,
                "cost_breakdown": {"total_cost": 0},
            },
            {
                "event_time": "2026-01-02T03:04:06Z",
                "model": "unpriced-model",
                "prompt_tokens": 10,
                "completion_tokens": 20,
                "total_tokens": 30,
                "user_id": "user-a",
            },
        ]
    }

    _show_records(
        _StubClient("/gw/usage/records", payload),
        {},
        as_json=False,
        limit=100,
    )

    lines = capsys.readouterr().out.splitlines()
    assert "user=user-a  est. cost $0.000000" in lines[0]
    assert "p=70" in lines[0] and "t=120" in lines[0]
    assert "cost" not in lines[1]
    assert "p=10" in lines[1] and "t=30" in lines[1]


def test_json_summary_and_records_preserve_server_payloads(capsys):
    summary = _summary_payload()
    records = {
        "records": [
            {
                "model": "priced-model",
                "estimated_cost_usd": 0.0123456,
                "cost_breakdown": {"prompt_cost": 0.01, "total_cost": 0.0123456},
            }
        ],
        "limit": 100,
        "offset": 0,
    }

    assert (
        _show_summary(
            _StubClient("/gw/usage/summary", summary),
            {},
            as_json=True,
            group_by="model",
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out) == summary

    _show_records(
        _StubClient("/gw/usage/records", records),
        {},
        as_json=True,
        limit=100,
    )
    assert json.loads(capsys.readouterr().out) == records


def test_usage_records_apply_estimated_cost_budget(capsys):
    records = {
        "records": [
            {"model": "priced-model", "estimated_cost_usd": 0.0123456},
            {"model": "unpriced-model", "estimated_cost_usd": None},
        ],
        "limit": 100,
        "offset": 0,
    }

    assert (
        _show_records(
            _StubClient("/gw/usage/records", records),
            {},
            as_json=True,
            limit=100,
            budget_usd=1,
            fail_on_exceeded=True,
        )
        == 1
    )
    incomplete = json.loads(capsys.readouterr().out)
    assert incomplete["records"] == records["records"]
    assert incomplete["cost_budget"] == {
        "budget_usd": 1.0,
        "estimated_usd": 0.0123456,
        "remaining_usd": 0.9876544,
        "over_budget_usd": 0.0,
        "missing_cost_rows": 1,
        "status": "incomplete",
    }

    assert (
        _show_records(
            _StubClient("/gw/usage/records", records),
            {},
            as_json=True,
            limit=100,
            budget_usd=0.01,
            fail_on_exceeded=True,
        )
        == 2
    )
    exceeded = json.loads(capsys.readouterr().out)
    assert exceeded["cost_budget"] == {
        "budget_usd": 0.01,
        "estimated_usd": 0.0123456,
        "remaining_usd": 0.0,
        "over_budget_usd": 0.0023456,
        "missing_cost_rows": 1,
        "status": "exceeded",
    }


def test_record_budgets_cover_all_matching_pages(capsys):
    first_page = {
        "records": [
            {"total_tokens": 60, "estimated_cost_usd": Decimal("0.100000000000000001")},
            {"total_tokens": 50, "estimated_cost_usd": None},
        ],
        "limit": 2,
        "offset": 4,
        "payload_field": "preserved",
    }
    second_page = {
        "records": [
            {"total_tokens": 40, "estimated_cost_usd": Decimal("0.200000000000000002")},
        ],
        "limit": 2,
        "offset": 6,
    }

    class PagedClient:
        _api_prefix = "/gw"

        def __init__(self):
            self.calls = []

        def get(self, path: str, params=None):
            assert path == "/gw/usage/records"
            self.calls.append(params)
            return {4: first_page, 6: second_page}[params["offset"]]

    client = PagedClient()
    assert (
        _show_records(
            client,
            {"model": "priced-model", "limit": 2, "offset": 4},
            as_json=True,
            limit=2,
            budget_tokens=120,
            budget_usd=Decimal("0.25"),
            fail_on_exceeded=True,
        )
        == 2
    )

    output = json.loads(capsys.readouterr().out, parse_float=Decimal)
    assert client.calls == [
        {"model": "priced-model", "limit": 2, "offset": 4},
        {"model": "priced-model", "limit": 2, "offset": 6},
    ]
    assert output["records"] == first_page["records"]
    assert output["limit"] == 2
    assert output["offset"] == 4
    assert output["payload_field"] == "preserved"
    assert output["budget"] == {
        "max_tokens": 120,
        "status": "exceeded",
        "remaining_tokens": 0,
        "over_budget_tokens": 30,
    }
    assert output["cost_budget"] == {
        "budget_usd": Decimal("0.25"),
        "estimated_usd": Decimal("0.300000000000000003"),
        "remaining_usd": Decimal("0"),
        "over_budget_usd": Decimal("0.050000000000000003"),
        "missing_cost_rows": 1,
        "status": "exceeded",
    }
