"""Durable-job owner-list bridge contract."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from bridge_rpc_harness import (
    Case,
    Harness,
    Setup,
    case_ids,
    make_harness,
    schema_errors,
    uncovered,
)

from r4.companion.ui.rpc_schema_jobs import JOBS_RESULT_TYPES


@pytest.fixture
def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def _job_row() -> dict[str, Any]:
    """The full UMRS JobResponse, not get_job's smaller projection."""
    return {
        "job_id": "job-owner-1",
        "project_id": "demo",
        "user_id": "scientist-1",
        "job_type": "workflow_run",
        "spec": {"workflow_name": "fit"},
        "status": "running",
        "priority": 0,
        "desired_max_attempts": 3,
        "restart_policy": "on_crash",
        "ttl_seconds": None,
        "remaining_alive_seconds": None,
        "fan_out_child_job_ids": [],
        "venue": "frontend",
        "next_run_at": None,
        "active_attempt_id": "attempt-1",
        "commit_attempt_id": None,
        "created_at": "2026-11-29T00:00:00Z",
        "updated_at": "2026-11-29T00:00:01Z",
        "last_state_change_at": "2026-11-29T00:00:01Z",
        "attempts": None,
        "execution_id": "ex-owner-1",
    }


def _job_page(next_cursor: str | None) -> Setup:
    def setup(h: Harness) -> dict[str, Any]:
        payload = {
            "jobs": [_job_row()],
            "total": 1,
            "limit": 50,
            "offset": 0,
            "items": None,
            "next_cursor": next_cursor,
            "summary": None,
        }
        h.client.jobs = SimpleNamespace(list_shaped=lambda _params: payload)
        return {}

    return setup


CASES: list[Case] = [
    ("jobs.durable.list", "last_page", _job_page(None)),
    ("jobs.durable.list", "next_page", _job_page("opaque-next")),
]


@pytest.mark.parametrize(("method", "label", "setup"), CASES, ids=case_ids(CASES))
def test_handler_output_matches_schema(
    harness: Harness, method: str, label: str, setup: Setup
) -> None:
    _ = label
    assert schema_errors(harness, method, setup) == []


def test_every_durable_job_inventory_verb_has_a_case() -> None:
    assert uncovered(JOBS_RESULT_TYPES, CASES) == set()
