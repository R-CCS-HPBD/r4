"""Externalized sprint evaluation (G15, 2026-10-29).

The generator is a lenient judge of its own work (Anthropic's 2026-03
harness post: out-of-box agents praise mediocre work and test
superficially; a tuned **fresh-context evaluator** with explicit rubric and
hard thresholds is the tractable fix). This module is the r4 choreography:

generator builds → ``build_contract_review`` spawns a ``review`` sub-agent
(ADR-127 S3: that type's prompt, tools and model) with a clean context, the
contract JSON and a rubric — its JSON verdict (thresholds are hard: any
failing criterion fails the review) goes back to the generator as findings,
and is recorded on the contract (``reviews.jsonl`` + progress log).

A finding names a file and a line where one exists. A failure without one (a
check that does not run) stays a failure: ``fail`` is never softened, and a
``pass`` that lists a blocking finding is read as ``fail``.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from typing import Any

from .build_contract import _PROGRESS_FILE, _active

logger = logging.getLogger(__name__)

_RUBRIC = """\
You are the QA evaluator for one sprint of an ongoing build. You did NOT
write this work — grade it like a skeptical reviewer, not like its author.

Grading criteria (each is a HARD threshold — one failure fails the review):
1. Functionality: the claimed behavior actually works when you run it. Run
   the project's checks or the smallest honest end-to-end probe. "Looks
   right in code" is not evidence.
2. No stubs: no TODO bodies, dead buttons, display-only features, or
   numeric-only placeholders where interaction is claimed.
3. Evidence: for every feature marked passing, the recorded evidence names
   the check that proves it (test run, command output, diff) — not vibes.
4. Focus: the sprint holds to its features; gold-plating is a finding too.

Contract under review:
```json
{contract}
```

{focus}

List only findings that fail the review. Each names the file (relative path)
and line it is about. Where there is none, for example a check that does not
run, use null for both and give the command and its output in "detail"; it
fails the review all the same.

Reply with ONLY a JSON object (no prose, no fences):
{{"verdict": "pass" | "fail",
 "findings": [{{"criterion": "...", "file": "src/x.py", "line": 12, "detail": "..."}}],
 "summary": "one or two sentences, evidence first"}}\
"""

_REVIEW_FILE = "reviews.jsonl"
_MAX_VERDICT_CHARS = 500


def review_task(contract: dict[str, Any], focus: str) -> str:
    """The evaluator sub-agent's task text (rubric + contract + focus)."""
    return _RUBRIC.format(
        contract=json.dumps(contract, indent=2)[:8_000],
        focus=f"Review focus: {focus}" if focus else "",
    ).strip()


_NOTHING_RE = re.compile(
    r"|none( found)?|n/?a|null|nil|nothing|-+|no( blocking)? (finding|issue|problem)s?( found)?",
    re.IGNORECASE,
)
#: Severities that do not fail a review.
_NOT_BLOCKING = ("warn", "warning", "info", "note")


def _says_nothing(value: Any) -> bool:
    """True for an empty value or a placeholder such as ``none`` or ``n/a``."""
    text = "" if value is None else str(value)
    return _NOTHING_RE.fullmatch(text.strip(" .\t\r\n")) is not None


def _is_placeholder(raw: Any) -> bool:
    """True for a row that reports no finding (next to its criterion, if any)."""
    if not isinstance(raw, dict):
        return _says_nothing(raw)
    said = [v for k, v in raw.items() if k != "criterion" or "detail" not in raw]
    return all(_says_nothing(value) for value in said)


def _line_number(value: Any) -> int | None:
    """The (first) line number in ``12``, ``"12-14"``, ``"L12"`` or ``"line 12"``."""
    match = re.match(r"\s*(?:lines?|L)?\s*(\d+)", str(value or ""), re.IGNORECASE)
    return int(match.group(1)) or None if match else None


def _place(row: dict[str, Any]) -> tuple[str | None, int | None]:
    """The finding's file and line; ``a.py:12`` as the file names both."""
    if _says_nothing(row.get("file")):
        return None, None
    name = str(row["file"]).strip()
    match = re.fullmatch(r"(.+?):(L?\d+)(?:[-:]\S*)?", name)
    name, suffix = match.groups() if match else (name, None)
    return name, _line_number(row.get("line")) or _line_number(suffix)


def _finding(raw: Any) -> dict[str, Any]:
    """One finding with ``file`` and ``line`` always present (None: no place)."""
    row = dict(raw) if isinstance(raw, dict) else {"detail": str(raw)}
    row["file"], row["line"] = _place(row)
    return row


def _findings(raw: Any) -> list[dict[str, Any]]:
    rows = raw if isinstance(raw, list) else [raw] if raw else []
    return [_finding(row) for row in rows if not _is_placeholder(row)]


def _settled(verdict: Any, findings: list[dict[str, Any]]) -> str:
    """``pass``, ``fail`` or ``error``; a blocking finding outranks ``pass``."""
    said = str(verdict or "").strip().lower()
    if said not in ("pass", "fail"):
        return "error"
    blocking = any(
        str(row.get("severity") or "").strip().lower() not in _NOT_BLOCKING for row in findings
    )
    return "fail" if blocking else said


def fail_note(findings: list[dict[str, Any]]) -> str:
    """What the author does about a failed review."""
    note = (
        "Sprint failed review — fix the findings, then re-run build_contract_review "
        "before marking anything passing."
    )
    if any(row.get("file") for row in findings):
        return note
    return (
        f"{note} No finding names a file; the review failed all the same. Reproduce the "
        "failure first (run the check it is about)."
    )


def parse_verdict(text: str) -> dict[str, Any]:
    """The evaluator's verdict object, tolerating fences and prose framing."""
    candidate = (text or "").strip()
    match = re.search(r"\{[^{}]*\"verdict\"[\s\S]*\}", candidate)
    if match:
        candidate = match.group(0)
    try:
        verdict = json.loads(candidate)
    except ValueError:
        verdict = None
    if not isinstance(verdict, dict):
        return {
            "verdict": "error",
            "findings": [],
            "summary": "evaluator returned no parseable JSON verdict",
            "raw_head": (text or "")[:_MAX_VERDICT_CHARS],
        }
    findings = _findings(verdict.get("findings"))
    return {
        "verdict": _settled(verdict.get("verdict"), findings),
        "findings": findings,
        "summary": str(verdict.get("summary") or "")[:_MAX_VERDICT_CHARS],
    }


def record_review(root: str, verdict: dict[str, Any], focus: str) -> None:
    """Append the verdict to the contract's review ledger and progress log."""
    directory, _ = _active(root)
    if directory is None:
        return
    line = json.dumps(
        {
            "at": datetime.now(timezone.utc).isoformat(),
            "verdict": verdict.get("verdict", "error"),
            "focus": focus[:200],
            "summary": verdict.get("summary", ""),
            "findings": verdict.get("findings", []),
        }
    )
    with (directory / _REVIEW_FILE).open("a") as handle:
        handle.write(line + "\n")
    with (directory / _PROGRESS_FILE).open("a") as handle:
        handle.write(
            f"- [{datetime.now(timezone.utc).isoformat()}] REVIEW "
            f"{str(verdict.get('verdict', 'error')).upper()} — {verdict.get('summary', '')}\n"
        )
