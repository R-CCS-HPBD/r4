"""Owner workflow-execution list bridge contract, and the detail's serving block."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from bridge_rpc_harness import (
    Case,
    Harness,
    case_ids,
    make_harness,
    run_verb,
    schema_errors,
    uncovered,
)

from r4 import workflow_serving
from r4.companion.ui.rpc_schema_workflows import WORKFLOWS_RESULT_TYPES

_SERVING_VIEWS: dict[str, Any] = json.loads(
    (
        Path(__file__).resolve().parents[2] / "contracts" / "workflow-serving" / "v1" / "cases.json"
    ).read_text(encoding="utf-8")
)["views"]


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


def _detail_with(view: str) -> Any:
    """workflow.detail relaying a record whose ``serving`` is a fixture view."""

    def setup(h: Harness) -> dict[str, Any]:
        record = {"execution_id": "ex-serve-1", "status": "running", **_SERVING_VIEWS[view]}
        h.client.workflows.get_execution_detail = lambda _id: dict(record)
        return {"execution_id": "ex-serve-1"}

    return setup


CASES: list[Case] = [
    ("workflow.executions.list", "last_page", _execution_page(None)),
    ("workflow.executions.list", "next_page", _execution_page("opaque-next")),
]

SERVING_CASES: list[Case] = [
    ("workflow.detail", f"serving_{view}", _detail_with(view))
    for view in ("mock", "terminal", "empty", "not_in_memory", "server_error", "absent")
]


@pytest.mark.parametrize(("method", "label", "setup"), CASES, ids=case_ids(CASES))
def test_handler_output_matches_schema(
    harness: Harness, method: str, label: str, setup: Any
) -> None:
    _ = label
    assert schema_errors(harness, method, setup) == []


def test_every_workflow_inventory_verb_has_a_case() -> None:
    assert uncovered(WORKFLOWS_RESULT_TYPES, CASES) == set()


@pytest.mark.parametrize(("method", "label", "setup"), SERVING_CASES, ids=case_ids(SERVING_CASES))
def test_detail_serving_matches_schema(
    harness: Harness, method: str, label: str, setup: Any
) -> None:
    _ = label
    assert schema_errors(harness, method, setup) == []


@pytest.mark.parametrize("view", ["mock", "terminal", "not_in_memory", "absent"])
def test_detail_serving_round_trips(harness: Harness, view: str) -> None:
    """The bridge relays ``serving`` verbatim: the TUI parses what UMRS sent."""
    out = run_verb(harness, "workflow.detail", _detail_with(view))
    sent = _SERVING_VIEWS[view]
    assert out["execution"].get("serving") == sent.get("serving")
    assert workflow_serving.serving_view(out["execution"]) == workflow_serving.serving_view(sent)
