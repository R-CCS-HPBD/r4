"""Real UMRS owner-inventory reads: bounds, scope, denial and concurrency."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from bridge_rpc_harness import Harness, make_harness
from test_side_question import _run_turn_with_rpc, _wait_for_reply, mid_turn_server  # noqa: F401

from r4.errors import APIError, AuthenticationError

METHODS = ("workflow.executions.list", "jobs.durable.list")
REAL_CURSOR = "eyJrIjoiMDEyMzQ1Njc4OWFiY2RlZiIsInAiOnsiaiI6ImpvYi0xIn0sInYiOjF9"


@pytest.fixture
def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def _payload(method: str) -> dict[str, Any]:
    if method == "workflow.executions.list":
        return {
            "status": "ok",
            "count": 1,
            "executions": [
                {
                    "execution_id": "ex-owner",
                    "durable_job_id": "job-owner",
                    "status": "running",
                    "steps": [{"name": "prepare", "status": "succeeded"}],
                }
            ],
            "next_cursor": None,
        }
    return {
        "jobs": [
            {
                "job_id": "job-owner",
                "execution_id": "ex-owner",
                "status": "running",
            }
        ],
        "total": 1,
        "limit": 50,
        "offset": 0,
        "next_cursor": None,
    }


def _install(h: Harness, method: str, owner: MagicMock) -> None:
    if method == "workflow.executions.list":
        h.session.client.workflows.list_executions = owner
        return
    h.session.client.jobs = SimpleNamespace(list_shaped=owner)


@pytest.mark.parametrize("method", METHODS)
def test_default_is_one_bounded_page_and_raw_owner_fields_survive(
    harness: Harness, method: str
) -> None:
    payload = _payload(method)
    owner = MagicMock(return_value=payload)
    _install(harness, method, owner)

    result = harness.server._dispatch(method, {})

    owner.assert_called_once_with({"limit": 50})
    assert result == payload
    if method == "workflow.executions.list":
        assert result["executions"][0]["execution_id"] == "ex-owner"
        assert result["executions"][0]["steps"][0]["name"] == "prepare"
    else:
        assert result["jobs"][0]["job_id"] == "job-owner"
        assert result["jobs"][0]["execution_id"] == "ex-owner"


@pytest.mark.parametrize("method", METHODS)
def test_opaque_cursor_reaches_the_actual_owner_method(harness: Harness, method: str) -> None:
    owner = MagicMock(return_value=_payload(method))
    _install(harness, method, owner)

    harness.server._dispatch(method, {"limit": 7, "cursor": REAL_CURSOR})

    owner.assert_called_once_with({"limit": 7, "cursor": REAL_CURSOR})


def test_workflow_status_filter_reaches_the_actual_owner_method(harness: Harness) -> None:
    owner = MagicMock(return_value=_payload("workflow.executions.list"))
    _install(harness, "workflow.executions.list", owner)

    harness.server._dispatch(
        "workflow.executions.list",
        {"status": "running", "limit": 2, "cursor": REAL_CURSOR},
    )

    owner.assert_called_once_with({"status": "running", "limit": 2, "cursor": REAL_CURSOR})


@pytest.mark.parametrize("limit", [0, 101, True, "10"])
@pytest.mark.parametrize("method", METHODS)
def test_invalid_or_unbounded_limit_never_reaches_the_owner(
    harness: Harness, method: str, limit: Any
) -> None:
    owner = MagicMock(return_value=_payload(method))
    _install(harness, method, owner)

    with pytest.raises(ValueError, match="limit"):
        harness.server._dispatch(method, {"limit": limit})
    owner.assert_not_called()


@pytest.mark.parametrize("override", ["project_id", "user_id"])
@pytest.mark.parametrize("method", METHODS)
def test_project_and_principal_overrides_are_refused(
    harness: Harness, method: str, override: str
) -> None:
    owner = MagicMock(return_value=_payload(method))
    _install(harness, method, owner)

    with pytest.raises(ValueError, match="unsupported parameters") as refused:
        harness.server._dispatch(method, {override: "other-tenant-secret"})
    owner.assert_not_called()
    assert "other-tenant-secret" not in str(refused.value)


@pytest.mark.parametrize("method", METHODS)
def test_read_uses_the_sessions_current_client(harness: Harness, method: str) -> None:
    owner = MagicMock(return_value=_payload(method))
    if method == "workflow.executions.list":
        harness.session.client = SimpleNamespace(workflows=SimpleNamespace(list_executions=owner))
    else:
        harness.session.client = SimpleNamespace(jobs=SimpleNamespace(list_shaped=owner))

    harness.server._dispatch(method, {})

    owner.assert_called_once_with({"limit": 50})


@pytest.mark.parametrize(
    "denial",
    [
        APIError(
            "denied: backend-secret-detail",
            status_code=403,
            response_body='{"detail":"backend-secret-body","token":"backend-secret-token"}',
        ),
        AuthenticationError("denied: backend-secret-detail", status_code=403),
    ],
    ids=["api_error", "authentication_error"],
)
@pytest.mark.parametrize("method", METHODS)
def test_typed_403_is_sanitized_and_never_a_fake_empty_success(
    harness: Harness, method: str, denial: Exception
) -> None:
    owner = MagicMock(side_effect=denial)
    _install(harness, method, owner)

    reply = harness.server._handle_now(42, method, {})

    assert reply["id"] == 42 and reply["ok"] is False
    assert "result" not in reply
    assert reply["error"]["type"] == "APIError"
    assert method in reply["error"]["message"] and "403" in reply["error"]["message"]
    wire = json.dumps(reply)
    assert "backend-secret" not in wire


@pytest.mark.parametrize(
    ("method", "handler", "rows_key"),
    [
        ("workflow.executions.list", "workflow_executions_list", "executions"),
        ("jobs.durable.list", "jobs_durable_list", "jobs"),
    ],
)
def test_owner_list_answers_during_a_turn_without_starting_one(
    mid_turn_server: Any,  # noqa: F811
    method: str,
    handler: str,
    rows_key: str,
) -> None:
    server, events, emitted = mid_turn_server
    setattr(server, handler, lambda _params: {rows_key: [], "next_cursor": None})
    request = json.dumps({"id": 9, "method": method, "params": {}})

    turn = _run_turn_with_rpc(server, request, "send_message")
    reply = _wait_for_reply(emitted, 9)

    assert reply == {"id": 9, "ok": True, "result": {rows_key: [], "next_cursor": None}}
    assert events.index(("emit", 9)) < events.index("turn_end")
    assert turn["response"]["result"]["response"] == "final answer"
