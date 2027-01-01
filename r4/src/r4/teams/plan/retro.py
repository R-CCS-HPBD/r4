"""Fixed-rule review of one plan run's agent records (ADR-127).

The journal contains agent calls alongside gate answers and other markers.
This module reads the records supplied by :meth:`PlanJournal.records` and
summarises only the agent calls.  It is deliberately a pure function: no
files, network, model, or retry state are involved.

Stdlib only: the plan package's import fence (ADR-092 D-2).
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import Any

# A reason must occur this often before it can dominate the failure review.
FAILURE_REASON_MIN = 3
# The share of all failures needed for the dominant-reason finding.
FAILURE_REASON_SHARE = 0.40
# A step repeating one reason this often is stuck on that reason.
STEP_REASON_MIN = 3
# Machinery must account for this many failures and this share to be named.
MACHINERY_MIN = 3
MACHINERY_SHARE = 0.50
# Tokens spent by a step without any successful record before it is named.
WASTED_TOKENS_MIN = 2_000_000

_MACHINERY_REASONS = {"cancelled", "agent broker not wired"}
_MACHINERY_PREFIXES = ("broker_error:", "budget_exhausted:")


def layer(reason: str) -> str:
    """Return ``machinery`` for infrastructure failures, else ``work``."""
    reason = str(reason or "")
    if reason in _MACHINERY_REASONS or reason.startswith(_MACHINERY_PREFIXES):
        return "machinery"
    return "work"


def _reason(record: dict[str, Any]) -> str:
    """The comparable reason: detail after the first colon is not a new reason."""
    return str(record.get("reason") or "").split(":", 1)[0]


def _tokens(record: dict[str, Any]) -> int | float:
    usage = record.get("usage")
    if not isinstance(usage, dict):
        return 0
    value = usage.get("total_tokens")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return int(value) if isinstance(value, int) else float(value)


def _agent_records(records: Iterable[Any]) -> list[dict[str, Any]]:
    return [record for record in records if isinstance(record, dict) and "kind" not in record]


def _step_stats(records: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    stats: dict[str, dict[str, Any]] = {}
    for record in records:
        step = str(record.get("step") or "")
        row = stats.setdefault(step, {"tokens": 0, "ok": False, "reasons": Counter()})
        row["tokens"] += _tokens(record)
        row["ok"] = row["ok"] or bool(record.get("ok"))
        if not record.get("ok"):
            row["reasons"][_reason(record)] += 1
    return stats


def _dominant_findings(failures: Counter[str], total_failures: int) -> list[str]:
    return [
        f"Failure reason '{reason}' accounts for {count} of {total_failures} "
        f"failures ({count / total_failures:.0%})."
        for reason, count in sorted(failures.items())
        if count >= FAILURE_REASON_MIN and count / total_failures >= FAILURE_REASON_SHARE
    ]


def _step_findings(stats: dict[str, dict[str, Any]]) -> list[str]:
    found = []
    for step, row in sorted(stats.items()):
        for reason, count in sorted(row["reasons"].items()):
            if count >= STEP_REASON_MIN:
                found.append(f"Step '{step}' failed {count} times with reason '{reason}'.")
    return found


def _machinery_finding(layers: Counter[str], total_failures: int) -> list[str]:
    count = layers["machinery"]
    if count < MACHINERY_MIN or count / total_failures < MACHINERY_SHARE:
        return []
    return [
        f"{count} of {total_failures} failures are machinery failures; "
        "the plan's steps are not the cause."
    ]


def _wasted_findings(stats: dict[str, dict[str, Any]]) -> list[str]:
    return [
        f"Step '{step}' used {row['tokens']:,} tokens and no record of that step ended ok."
        for step, row in sorted(stats.items())
        if not row["ok"] and row["tokens"] >= WASTED_TOKENS_MIN
    ]


def _wasted_tokens(stats: dict[str, dict[str, Any]]) -> int | float:
    total: int | float = 0
    for row in stats.values():
        tokens = row["tokens"]
        if not row["ok"] and isinstance(tokens, (int, float)):
            total += tokens
    return total


def review(records: Iterable[Any]) -> dict[str, Any]:
    """Summarise agent records and return fixed-rule plain-sentence findings.

    Records carrying a ``kind`` key are journal markers, not agent calls, and
    are ignored together with non-dict entries.  Failure reasons are grouped
    by their prefix before the first colon; token totals include every agent
    record, while ``wasted_tokens`` includes only steps with no ok record.
    """
    agents = _agent_records(records)
    failures = [record for record in agents if not record.get("ok")]
    reasons = Counter(_reason(record) for record in failures)
    layers = Counter(layer(str(record.get("reason") or "")) for record in failures)
    stats = _step_stats(agents)
    total_failures = len(failures)
    total_tokens = sum(_tokens(record) for record in agents)
    wasted_tokens = _wasted_tokens(stats)
    findings = [
        *_dominant_findings(reasons, total_failures),
        *_step_findings(stats),
        *_machinery_finding(layers, total_failures),
        *_wasted_findings(stats),
    ]
    return {
        "calls": len(agents),
        "ok": sum(bool(record.get("ok")) for record in agents),
        "failures": dict(reasons),
        "layers": dict(layers),
        "tokens": total_tokens,
        "wasted_tokens": wasted_tokens,
        "findings": findings,
    }
