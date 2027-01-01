"""``r4 usage`` command handler — LLM token usage summary and export.

Queries the UMRS usage endpoints (``{api_prefix}/usage/*``) to display
billing-relevant token consumption grouped by model, day, user, or project.
Mode-aware 2026-10-19 (cleanup C-2(iii)): the paths ride ``_api_prefix``
(``/gw`` behind the edge, ``/umrs`` direct); hard-coded ``/umrs/*`` paths
404 behind the gateway (the only ``/umrs/`` location there is
``/umrs/zmq/``).
"""

from __future__ import annotations

import json
import math
import sys
from argparse import ArgumentParser, ArgumentTypeError, Namespace
from decimal import Decimal, DecimalException
from json import encoder as _json_encoder
from json.encoder import INFINITY, encode_basestring, encode_basestring_ascii
from typing import Any, cast

from .base import CommandHandler
from .registry import command

_make_iterencode = getattr(_json_encoder, "_make_iterencode")
_MAX_EXACT_DIGITS = 100_000


class _DecimalJSONFloat(float):
    """Float marker whose JSON representation is supplied by a Decimal."""

    decimal_value: Decimal

    def __new__(cls, value: Decimal) -> _DecimalJSONFloat:
        instance = super().__new__(cls, 0.0)
        instance.decimal_value = value
        return instance


class _UsageJSONEncoder(json.JSONEncoder):
    """Encode finite Decimal values without rounding them through a float."""

    def default(self, obj: object) -> Any:
        if isinstance(obj, Decimal) and obj.is_finite():
            return _DecimalJSONFloat(obj)
        return str(obj)

    def iterencode(self, obj: object, _one_shot: bool = False) -> Any:
        # The C encoder ignores float-subclass __repr__; use the stdlib's
        # Python encoder so the Decimal marker can supply its exact spelling.
        markers: dict[int, object] | None = {} if self.check_circular else None
        encoder = encode_basestring_ascii if self.ensure_ascii else encode_basestring

        def floatstr(value: float, allow_nan: bool = self.allow_nan) -> str:
            if isinstance(value, _DecimalJSONFloat):
                return str(value.decimal_value)
            if value != value:
                text = "NaN"
            elif value == INFINITY:
                text = "Infinity"
            elif value == -INFINITY:
                text = "-Infinity"
            else:
                return float.__repr__(value)
            if not allow_nan:
                raise ValueError(f"Out of range float values are not JSON compliant: {value!r}")
            return text

        if self.indent is None or isinstance(self.indent, str):
            indent = self.indent
        else:
            indent = " " * self.indent
        iterator = _make_iterencode(
            markers,
            self.default,
            encoder,
            indent,
            floatstr,
            self.key_separator,
            self.item_separator,
            self.sort_keys,
            self.skipkeys,
            _one_shot,
        )
        return iterator(obj, 0)


def _fmt_tokens(n: int | float | None) -> str:
    if n is None:
        return "0"
    n = int(n)
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(n)


def _estimated_cost_suffix(row: dict[str, object]) -> str:
    value = row.get("estimated_cost_usd")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return ""
    return f"  est. cost ${value:.6f}"


def _estimated_cost_value(row: dict[str, object]) -> Decimal | None:
    value = row.get("estimated_cost_usd")
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        return None
    parsed = value if isinstance(value, Decimal) else Decimal(str(value))
    return parsed if parsed.is_finite() else None


def _non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise ArgumentTypeError("must be a non-negative integer") from exc
    if parsed < 0:
        raise ArgumentTypeError("must be a non-negative integer")
    return parsed


def _non_negative_decimal(value: str) -> Decimal:
    try:
        parsed = Decimal(value)
    except Exception as exc:
        raise ArgumentTypeError("must be a finite non-negative decimal") from exc
    if not parsed.is_finite() or parsed < 0:
        raise ArgumentTypeError("must be a finite non-negative decimal")
    return parsed


def _budget_status(total_tokens: int, budget_tokens: int) -> dict[str, int | str]:
    remaining = budget_tokens - total_tokens
    return {
        "max_tokens": budget_tokens,
        "status": "exceeded" if remaining < 0 else "within_budget",
        "remaining_tokens": max(remaining, 0),
        "over_budget_tokens": max(-remaining, 0),
    }


def _print_budget_status(total_tokens: int, budget_tokens: int) -> None:
    budget = _budget_status(total_tokens, budget_tokens)
    if budget["status"] == "exceeded":
        print(
            f"WARNING: Token budget exceeded by {budget['over_budget_tokens']} tokens "
            f"({total_tokens} used, budget {budget_tokens})."
        )
    else:
        print(
            f"Token budget: {budget['remaining_tokens']} tokens remaining "
            f"({total_tokens} used, budget {budget_tokens})."
        )


def _cost_budget_status(
    rows: list[dict[str, object]], budget_usd: Decimal | float
) -> dict[str, object]:
    budget = budget_usd if isinstance(budget_usd, Decimal) else Decimal(str(budget_usd))
    estimates = [_estimated_cost_value(row) for row in rows]
    missing = sum(estimate is None for estimate in estimates)
    known = [estimate for estimate in estimates if estimate is not None]
    estimated, remaining = _cost_budget_amounts(known, budget)
    status = _cost_budget_status_name(remaining, missing)
    return {
        "budget_usd": budget,
        "estimated_usd": estimated,
        "remaining_usd": remaining if remaining > 0 else Decimal("0"),
        "over_budget_usd": remaining.copy_negate() if remaining < 0 else Decimal("0"),
        "missing_cost_rows": missing,
        "status": status,
    }


def _cost_budget_status_name(remaining: Decimal, missing: int) -> str:
    if remaining < 0:
        return "exceeded"
    if missing:
        return "incomplete"
    return "within_budget"


def _cost_budget_amounts(known: list[Decimal], budget: Decimal) -> tuple[Decimal, Decimal]:
    estimated = _exact_decimal_sum(known)
    remaining = _exact_decimal_sum([budget, estimated.copy_negate()])
    return estimated, remaining


def _exact_decimal_sum(values: list[Decimal]) -> Decimal:
    """Add finite decimals without context rounding or unbounded alignment."""
    nonzero = [value for value in values if not value.is_zero()]
    if not nonzero:
        return Decimal("0")
    if len(nonzero) == 1:
        return nonzero[0]
    parts = [_decimal_coefficient(value) for value in nonzero]
    exponent = min(item[1] for item in parts)
    coefficient = _aligned_decimal_coefficient_sum(nonzero, parts, exponent)
    return _decimal_from_coefficient(coefficient, exponent)


def _aligned_decimal_coefficient_sum(
    values: list[Decimal], parts: list[tuple[int, int]], exponent: int
) -> int:
    widths = [
        len(value.as_tuple().digits) + item[1] - exponent for value, item in zip(values, parts)
    ]
    if max(widths) + len(str(len(parts))) > _MAX_EXACT_DIGITS:
        raise ValueError("exact estimated-cost arithmetic requires too many digits")
    return sum(item[0] * 10 ** (item[1] - exponent) for item in parts)


def _decimal_coefficient(value: Decimal) -> tuple[int, int]:
    parts = value.as_tuple()
    coefficient = 0
    for digit in parts.digits:
        coefficient = coefficient * 10 + digit
    return (-coefficient if parts.sign else coefficient), cast(int, parts.exponent)


def _decimal_from_coefficient(coefficient: int, exponent: int) -> Decimal:
    if coefficient == 0:
        return Decimal("0")
    sign = 1 if coefficient < 0 else 0
    try:
        digits = Decimal(abs(coefficient)).as_tuple().digits
        return Decimal((sign, digits, exponent))
    except DecimalException as exc:
        raise ValueError("exact estimated-cost result exceeds Decimal limits") from exc


def _print_cost_budget_status(budget: dict[str, object]) -> None:
    estimated = Decimal(str(budget["estimated_usd"]))
    limit = Decimal(str(budget["budget_usd"]))
    over_budget = Decimal(str(budget["over_budget_usd"]))
    if budget["status"] == "exceeded":
        print(
            f"WARNING: Estimated cost budget exceeded by ${over_budget:.6f} "
            f"(${estimated:.6f} estimated, budget ${limit:.6f})."
        )
    elif budget["status"] == "incomplete":
        missing = budget["missing_cost_rows"]
        row_label = "row" if missing == 1 else "rows"
        print(
            f"WARNING: Estimated cost is incomplete: ${estimated:.6f} known, "
            f"{missing} {row_label} without a usable estimate (budget ${limit:.6f})."
        )
    else:
        print(
            f"Estimated cost: ${estimated:.6f} used, "
            f"${Decimal(str(budget['remaining_usd'])):.6f} remaining (budget ${limit:.6f})."
        )


def _print_summary_table(rows: list[dict], group_by: str) -> None:
    if not rows:
        print("No usage records found.")
        return

    # Determine group column header
    group_label = group_by.replace("_", " ").title()

    # Build table
    headers = [
        group_label,
        "Requests",
        "Prompt",
        "Completion",
        "Reasoning",
        "Total",
        "Cached Read",
        "Avg ms",
    ]
    widths = [max(len(h), 12) for h in headers]

    def _row_vals(r: dict) -> list[str]:
        # The group value might be under different keys depending on group_by
        group_val = ""
        for key in (group_by, "model", "user_id", "project_id", "event_time"):
            if key in r:
                group_val = str(r[key])
                break
        return [
            group_val[:40],
            str(int(r.get("request_count", 0))),
            _fmt_tokens(r.get("total_prompt_tokens", 0)),
            _fmt_tokens(r.get("total_completion_tokens", 0)),
            _fmt_tokens(r.get("total_reasoning_tokens", 0)),
            _fmt_tokens(r.get("total_tokens", 0)),
            _fmt_tokens(r.get("total_cached_read_tokens", 0)),
            f"{float(r.get('avg_duration_ms') or 0):.0f}",
        ]

    # Compute column widths
    all_rows = [_row_vals(r) for r in rows]
    for vals in all_rows:
        for i, v in enumerate(vals):
            widths[i] = max(widths[i], len(v))

    fmt = "  ".join(f"{{:<{w}}}" for w in widths)
    print(fmt.format(*headers))
    print(fmt.format(*("-" * w for w in widths)))
    for row, vals in zip(rows, all_rows):
        print(fmt.format(*vals) + _estimated_cost_suffix(row))

    # Totals
    total_req = sum(int(r.get("request_count", 0)) for r in rows)
    total_prompt = sum(int(r.get("total_prompt_tokens", 0)) for r in rows)
    total_comp = sum(int(r.get("total_completion_tokens", 0)) for r in rows)
    total_reasoning = sum(int(r.get("total_reasoning_tokens", 0)) for r in rows)
    total_tok = sum(int(r.get("total_tokens", 0)) for r in rows)
    print()
    print(
        f"Total: {total_req} requests, {_fmt_tokens(total_prompt)} prompt, "
        f"{_fmt_tokens(total_comp)} completion, {_fmt_tokens(total_reasoning)} reasoning, "
        f"{_fmt_tokens(total_tok)} tokens"
    )


def _build_query_params(args: Namespace) -> dict:
    params: dict = {}
    if args.since:
        params["since"] = args.since
    if args.until:
        params["until"] = args.until
    if getattr(args, "user", None):
        params["user_id"] = args.user
    if args.project:
        params["project_id"] = args.project
    if args.model:
        params["model"] = args.model
    if getattr(args, "records", False) and not getattr(args, "billing", False):
        offset = getattr(args, "offset", 0)
        if offset:
            params["offset"] = offset
    return params


def _response_payload(resp: Any) -> Any:
    return resp.json() if hasattr(resp, "json") else resp


def _print_record_rows(records: list[dict]) -> None:
    if not records:
        print("No usage records found.")
        return

    for rec in records:
        ts = rec.get("event_time", "")[:19]
        model = rec.get("model", "")
        prompt = rec.get("prompt_tokens", 0)
        comp = rec.get("completion_tokens", 0)
        reasoning = rec.get("reasoning_tokens", 0)
        total = rec.get("total_tokens", 0)
        cached = rec.get("cached_read_tokens", 0)
        user = rec.get("user_id", "")
        streaming = "stream" if rec.get("is_streaming") else "batch"
        print(
            f"{ts}  {model:<30s}  {streaming:<6s}  "
            f"p={prompt:<6d} c={comp:<6d} r={reasoning:<6d} "
            f"cache={cached:<6d} t={total:<6d}  user={user}"
            f"{_estimated_cost_suffix(rec)}"
        )


def _print_payload(data: dict, *, as_json: bool, group_by: str) -> None:
    if as_json:
        if "cost_budget" in data:
            print(json.dumps(data, indent=2, cls=_UsageJSONEncoder))
            return
        print(json.dumps(data, indent=2, default=str))
        return
    _print_summary_table(data.get("rows", []), group_by)


def _show_billing(
    client,
    params: dict,
    *,
    as_json: bool,
    budget_tokens: int | None = None,
    budget_usd: Decimal | float | None = None,
    fail_on_exceeded: bool = False,
) -> int:
    resp = client.get(f"{client._api_prefix}/usage/billing", params=params)
    data = _response_payload(resp)
    if budget_tokens is not None:
        total_tokens = sum(int(row.get("total_tokens") or 0) for row in data.get("rows", []))
        data["budget"] = _budget_status(total_tokens, budget_tokens)
    cost_budget = None
    if budget_usd is not None:
        cost_budget = _cost_budget_status(data.get("rows", []), budget_usd)
        data["cost_budget"] = cost_budget
    _print_payload(data, as_json=as_json, group_by="user")
    if budget_tokens is not None and not as_json:
        _print_budget_status(total_tokens, budget_tokens)
    if cost_budget is not None and not as_json:
        _print_cost_budget_status(cost_budget)
    return _summary_exit_code(data, cost_budget, fail_on_exceeded, budget_tokens)


def _show_records(
    client,
    params: dict,
    *,
    as_json: bool,
    limit: int,
    budget_tokens: int | None = None,
    budget_usd: Decimal | float | None = None,
    fail_on_exceeded: bool = False,
) -> int:
    query = dict(params)
    query["limit"] = limit
    resp = client.get(f"{client._api_prefix}/usage/records", params=query)
    data = _response_payload(resp)
    records = _records_for_budget(
        client, query, data, limit, budget_tokens=budget_tokens, budget_usd=budget_usd
    )
    total_tokens = 0
    if budget_tokens is not None:
        total_tokens = sum(int(rec.get("total_tokens") or 0) for rec in records)
        data["budget"] = _budget_status(total_tokens, budget_tokens)
    cost_budget = None
    if budget_usd is not None:
        cost_budget = _cost_budget_status(records, budget_usd)
        data["cost_budget"] = cost_budget
    if as_json:
        if cost_budget is not None:
            print(json.dumps(data, indent=2, cls=_UsageJSONEncoder))
        else:
            print(json.dumps(data, indent=2, default=str))
        return _summary_exit_code(data, cost_budget, fail_on_exceeded, budget_tokens)
    _print_record_rows(data.get("records", []))
    if budget_tokens is not None:
        _print_budget_status(total_tokens, budget_tokens)
    if cost_budget is not None:
        _print_cost_budget_status(cost_budget)
    return _summary_exit_code(data, cost_budget, fail_on_exceeded, budget_tokens)


def _records_for_budget(
    client: Any,
    query: dict[str, Any],
    first_page: dict[str, Any],
    limit: int,
    *,
    budget_tokens: int | None,
    budget_usd: Decimal | float | None,
) -> list[dict[str, Any]]:
    """Read later offset pages without changing the requested response payload."""
    page_records = first_page.get("records", [])
    records = list(page_records)
    if budget_tokens is None and budget_usd is None:
        return records
    offset = query.get("offset", 0)
    while limit > 0 and len(page_records) == limit:
        offset += limit
        page_query = {**query, "offset": offset}
        page = _response_payload(
            client.get(f"{client._api_prefix}/usage/records", params=page_query)
        )
        page_records = page.get("records", [])
        records.extend(page_records)
    return records


def _summary_exit_code(
    data: dict[str, Any],
    cost_budget: dict[str, Any] | None,
    fail_on_exceeded: bool,
    budget_tokens: int | None,
) -> int:
    if not fail_on_exceeded:
        return 0
    if budget_tokens is not None and data["budget"]["status"] == "exceeded":
        return 2
    if cost_budget is None:
        return 0
    if cost_budget["status"] == "exceeded":
        return 2
    return 1 if cost_budget["status"] == "incomplete" else 0


def _summary_query(params: dict[str, Any], group_by: str, own_usage: bool) -> dict[str, Any]:
    query = dict(params)
    if own_usage:
        query = {key: value for key, value in query.items() if key in ("since", "until")}
    query["group_by"] = group_by
    return query


def _print_summary_budgets(
    data: dict[str, Any],
    cost_budget: dict[str, Any] | None,
    budget_tokens: int | None,
    as_json: bool,
) -> None:
    if as_json:
        return
    if budget_tokens is not None:
        total_tokens = sum(int(row.get("total_tokens") or 0) for row in data.get("rows", []))
        _print_budget_status(total_tokens, budget_tokens)
    if cost_budget is not None:
        _print_cost_budget_status(cost_budget)


def _show_summary(
    client,
    params: dict,
    *,
    as_json: bool,
    group_by: str,
    budget_tokens: int | None = None,
    budget_usd: Decimal | float | None = None,
    fail_on_exceeded: bool = False,
    own_usage: bool = False,
) -> int:
    query = _summary_query(params, group_by, own_usage)
    endpoint = "/usage/me" if own_usage else "/usage/summary"
    resp = client.get(f"{client._api_prefix}{endpoint}", params=query)
    data = _response_payload(resp)
    if budget_tokens is not None:
        total_tokens = sum(int(row.get("total_tokens") or 0) for row in data.get("rows", []))
        data["budget"] = _budget_status(total_tokens, budget_tokens)
    cost_budget = None
    if budget_usd is not None:
        cost_budget = _cost_budget_status(data.get("rows", []), budget_usd)
        data["cost_budget"] = cost_budget
    _print_payload(data, as_json=as_json, group_by=group_by)
    _print_summary_budgets(data, cost_budget, budget_tokens, as_json)
    return _summary_exit_code(data, cost_budget, fail_on_exceeded, budget_tokens)


@command
class UsageHandler(CommandHandler):
    """Query LLM token usage for billing."""

    name = "usage"
    help = "Show LLM token usage summary"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(
            self.name,
            help=self.help,
            description="Display LLM token usage summary for billing and quota tracking.",
        )
        p.add_argument(
            "--group-by",
            "-g",
            default="model",
            choices=["model", "day", "user", "user_model", "project", "model_day"],
            help="Group usage by (default: model)",
        )
        p.add_argument(
            "--me",
            action="store_true",
            help="Show only the authenticated user's usage (no admin-only filters)",
        )
        p.add_argument("--since", help="Start date (YYYY-MM-DD, inclusive)")
        p.add_argument("--until", help="End date (YYYY-MM-DD, exclusive)")
        p.add_argument("--user", help="Filter by user ID (admin only)")
        p.add_argument("--project", help="Filter by project ID")
        p.add_argument("--model", help="Filter by model name")
        p.add_argument(
            "--json",
            dest="as_json",
            action="store_true",
            help="Output as JSON",
        )
        p.add_argument(
            "--budget-tokens",
            type=_non_negative_int,
            default=None,
            metavar="N",
            help="Warn when total tokens exceed a local, non-negative budget",
        )
        p.add_argument(
            "--budget-usd",
            type=_non_negative_decimal,
            default=None,
            metavar="USD",
            help="Warn when the known estimated cost exceeds a local, non-negative USD budget",
        )
        p.add_argument(
            "--fail-on-exceeded",
            action="store_true",
            help="Return exit status 2 for an exceeded budget (1 for incomplete cost estimates)",
        )
        p.add_argument(
            "--records",
            action="store_true",
            help="Show raw records instead of summary",
        )
        p.add_argument(
            "--limit",
            type=int,
            default=100,
            help="Max records to return (with --records, default: 100)",
        )
        p.add_argument(
            "--offset",
            type=_non_negative_int,
            default=0,
            help="Records to skip (with --records, default: 0)",
        )
        p.add_argument(
            "--billing",
            action="store_true",
            help="Show per-user billing aggregation (admin only)",
        )
        return p

    def handle(self, args: Namespace) -> int:
        from ..client import Client
        from ..config import get_config

        config = get_config()
        client = Client(config=config)
        params = _build_query_params(args)

        try:
            if args.billing:
                return _show_billing(
                    client,
                    params,
                    as_json=args.as_json,
                    budget_tokens=getattr(args, "budget_tokens", None),
                    budget_usd=getattr(args, "budget_usd", None),
                    fail_on_exceeded=getattr(args, "fail_on_exceeded", False),
                )
            elif args.records:
                return _show_records(
                    client,
                    params,
                    as_json=args.as_json,
                    limit=args.limit,
                    budget_tokens=getattr(args, "budget_tokens", None),
                    budget_usd=getattr(args, "budget_usd", None),
                    fail_on_exceeded=getattr(args, "fail_on_exceeded", False),
                )
            else:
                return _show_summary(
                    client,
                    params,
                    as_json=args.as_json,
                    group_by=args.group_by,
                    budget_tokens=getattr(args, "budget_tokens", None),
                    budget_usd=getattr(args, "budget_usd", None),
                    fail_on_exceeded=getattr(args, "fail_on_exceeded", False),
                    own_usage=getattr(args, "me", False),
                )

        except Exception as exc:
            if args.as_json:
                print(json.dumps({"error": str(exc)}), file=sys.stderr)
            else:
                print(f"Error querying usage: {exc}", file=sys.stderr)
            return 1

        return 0
