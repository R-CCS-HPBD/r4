"""Owner workflow-execution list bridge contract."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from bridge_rpc_harness import Case, Harness, case_ids, make_harness, schema_errors, uncovered

from r4.companion.ui.rpc_schema_workflows import WORKFLOWS_RESULT_TYPES


@pytest.fixture
def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def _execution_page(next_cursor: str | None) -> Any:
    def setup(h: Harness) -> dict[str, Any]:
        row = {
            "execution_id": "ex-owner-1",
            "workflow_name": "fit",
            "workflow_version": "1.2.0",
            "user_id": "scientist-1",
            "status": "running",
            "progress": 0.5,
            "submitted_at": 100.0,
            "started_at": 101.0,
            "finished_at": None,
            "error": None,
            "steps_done": 1,
            "steps_total": 2,
            "durable_job_id": "job-owner-1",
            # Detail-shaped keys stay direct too when an owner supplies them.
            "steps": [{"name": "prepare", "status": "succeeded"}],
        }
        h.client.workflows.list_executions = lambda _params: {
            "status": "ok",
            "count": 1,
            "executions": [row],
            "next_cursor": next_cursor,
            "summary": None,
        }
        return {}

    return setup


CASES: list[Case] = [
    ("workflow.executions.list", "last_page", _execution_page(None)),
    ("workflow.executions.list", "next_page", _execution_page("opaque-next")),
]


@pytest.mark.parametrize(("method", "label", "setup"), CASES, ids=case_ids(CASES))
def test_handler_output_matches_schema(
    harness: Harness, method: str, label: str, setup: Any
) -> None:
    _ = label
    assert schema_errors(harness, method, setup) == []


def test_every_workflow_inventory_verb_has_a_case() -> None:
    assert uncovered(WORKFLOWS_RESULT_TYPES, CASES) == set()
