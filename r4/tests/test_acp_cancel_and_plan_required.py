"""ADR-139 on the editor protocol: a cancel answer says how far the cancel
got, and a start refused for want of a plan keeps its typed code and names
the next step."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4._cli.workflow import _VERSION_ERROR_HINTS
from r4.acp import ERR_INTERNAL, create_default_server
from r4.cancel_state import cancel_sentence
from r4.errors import R4Error

SERVER_TEXT = "This project starts a workflow only from a plan."
STATES = ["cancel_requested", "cancel_acknowledged", "cancelled", None]


def _invoke(client: Any, method: str, params: dict[str, Any]) -> dict[str, Any]:
    server = create_default_server(client_factory=lambda: client)
    output: list[dict[str, Any]] = []
    server._write = output.append  # type: ignore[method-assign]
    server._handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
    return output[-1]


def _job(**extra: Any) -> SimpleNamespace:
    return SimpleNamespace(job_id="job-1", job_type="script", status="running", **extra)


def _execution(**extra: Any) -> SimpleNamespace:
    return SimpleNamespace(execution_id="exec-1", workflow_name="demo", status="running", **extra)


def _cancel(method: str, answer: Any) -> dict[str, Any]:
    client = SimpleNamespace(jobs=MagicMock(), workflows=MagicMock())
    client.jobs.cancel.return_value = answer
    client.workflows.cancel.return_value = answer
    params = {"job_id": "job-1", "execution_id": "exec-1"}
    return _invoke(client, method, params)["result"]


@pytest.mark.parametrize(
    "method, answer", [("jobs/cancel", _job), ("workflows/cancel", _execution)]
)
def test_cancel_answer_carries_the_state_and_its_sentence(method: str, answer: Any) -> None:
    results = [_cancel(method, answer(cancel_state=state)) for state in STATES]
    assert [(r["ok"], r["status"], r["cancel_state"], r["message"]) for r in results] == [
        (True, "running", state, cancel_sentence(state)) for state in STATES
    ]


@pytest.mark.parametrize(
    "method, answer", [("jobs/cancel", _job), ("workflows/cancel", _execution)]
)
def test_cancel_answer_of_an_older_server_claims_only_the_request(method: str, answer: Any) -> None:
    result = _cancel(method, answer())
    assert (result["cancel_state"], result["message"]) == (None, "Cancel requested.")


def _trigger(error: Exception) -> dict[str, Any]:
    client = SimpleNamespace(workflows=MagicMock())
    client.workflows.trigger.side_effect = error
    return _invoke(client, "workflows/trigger", {"workflow_name": "demo"})["error"]


def test_trigger_refused_for_want_of_a_plan_keeps_the_code_and_the_next_step() -> None:
    error = _trigger(R4Error(SERVER_TEXT, {"code": "workflows.plan_required"}))
    hint = _VERSION_ERROR_HINTS["workflows.plan_required"]
    assert (error["code"], error["data"], error["message"]) == (
        ERR_INTERNAL,
        {"code": "workflows.plan_required"},
        f"Internal error: {SERVER_TEXT} {hint}",
    )


def test_trigger_failing_another_way_is_reported_as_before() -> None:
    error = _trigger(R4Error("boom", {"code": "workflows.version_not_found"}))
    assert error == {"code": ERR_INTERNAL, "message": "Internal error: boom"}
