"""Server-venue follower rendering for durable workflow commit records."""

from __future__ import annotations

import json
from typing import Any

import pytest

from r4.teams import server_venue


def _record_line(record: dict[str, Any]) -> str:
    return server_venue._record_line({"record": json.dumps(record)})


def test_workflow_commit_line_names_the_execution() -> None:
    line = _record_line(
        {
            "kind": "workflow",
            "label": "Relax the structure",
            "step": "relax",
            "node": "relax-0",
            "ok": True,
            "output": {
                "status": "committed",
                "execution_id": "execution-123",
                "parameters": {"private": "full-payload-marker"},
            },
            "attempt": "attempt-1",
        }
    )

    assert line == "[workflow] Relax the structure committed execution=execution-123"
    assert "[agent]" not in line
    assert "full-payload-marker" not in line


def test_workflow_commit_line_falls_back_to_run_id() -> None:
    line = _record_line(
        {
            "kind": "workflow",
            "label": "Relax the structure",
            "node": "relax-0",
            "ok": True,
            "output": {"status": "committed", "run_id": "run-123"},
        }
    )

    assert line == "[workflow] Relax the structure committed execution=run-123"


@pytest.mark.parametrize(
    ("output", "expected"),
    [
        (
            {"status": "failed", "execution_id": "execution-failed"},
            "[workflow] Relax the structure failed execution=execution-failed",
        ),
        (
            {"status": "failed"},
            "[workflow] Relax the structure failed execution=unknown",
        ),
    ],
)
def test_failed_workflow_commit_line_keeps_status_and_identity(
    output: dict[str, Any], expected: str
) -> None:
    line = _record_line(
        {
            "kind": "workflow",
            "label": "Relax the structure",
            "node": "relax-0",
            "ok": False,
            "output": output,
            "reason": "workflow_failed: details stay out of the follower line",
        }
    )

    assert line == expected
    assert "details stay out" not in line
