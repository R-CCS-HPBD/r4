"""Read-only workflow log projection for the companion bridge (F-16)."""

from __future__ import annotations

import contextlib
import io
from argparse import Namespace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from bridge_rpc_harness import Harness, make_harness, run_verb

from r4._cli import workflow as cli
from r4.companion.ui.bridge_server import BRIDGE_RPC_NAMES, CompanionBridgeServer
from r4.companion.ui.rpc_concurrency import MUTATING_RPCS, READ_RPCS, RpcClass, rpc_class


@pytest.fixture
def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def _detail() -> dict[str, Any]:
    return {
        "execution_id": "ex-1",
        "workflow_name": "train",
        "status": "failed",
        "error": "fit failed",
        "steps": [
            {
                "name": "prepare",
                "status": "succeeded",
                "started_at": 1.0,
                "finished_at": 2.25,
                "error": None,
            },
            {
                "name": "fit",
                "status": "failed",
                "started_at": 2.25,
                "finished_at": 5.0,
                "error": "first\nsecond\nthird\nfourth",
            },
        ],
    }


def _install_detail(harness: Harness, detail: dict[str, Any]) -> list[str]:
    calls: list[str] = []

    def get_execution_detail(execution_id: str) -> dict[str, Any]:
        calls.append(execution_id)
        return detail

    harness.client.workflows.get_execution_detail = get_execution_detail
    return calls


def _logs(harness: Harness, **params: Any) -> dict[str, Any]:
    return run_verb(harness, "workflow.logs", lambda _h: params)


def _cli_lines(detail: dict[str, Any], *, step: str | None = None, tail: int = 40) -> list[str]:
    output = io.StringIO()
    errors = io.StringIO()
    workflows = SimpleNamespace(get_execution_detail=lambda _execution_id: detail)
    args = Namespace(execution_id="ex-1", step=step, tail=tail, as_json=False)
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
        assert cli._cmd_logs(workflows, args) == 0
    return (output.getvalue() + errors.getvalue()).splitlines()


def _structured_cli_lines(
    detail: dict[str, Any], *, step: str | None = None, tail: int = 40
) -> list[dict[str, str]]:
    return [{"kind": "info", "text": line} for line in _cli_lines(detail, step=step, tail=tail)]


def _line_texts(result: dict[str, Any]) -> list[str]:
    return [line["text"] for line in result["lines"]]


def test_logs_reuses_the_cli_projection_and_bounded_tail(harness: Harness) -> None:
    detail = _detail()
    calls = _install_detail(harness, detail)

    result = _logs(harness, execution_id="ex-1", step="fit", tail=2)

    assert calls == ["ex-1"]
    assert result["lines"] == _structured_cli_lines(detail, step="fit", tail=2)
    texts = _line_texts(result)
    assert "   first" not in texts
    assert "   second" not in texts
    assert "── fit  failed  2.8s" in texts
    assert "   third" in texts
    assert texts[-1] == cli._LOGS_NOTE
    assert result["empty"] is False


def test_logs_defaults_to_all_steps_and_the_cli_tail(harness: Harness) -> None:
    detail = _detail()
    _install_detail(harness, detail)

    result = _logs(harness, execution_id="ex-1")

    assert result["lines"] == _structured_cli_lines(detail)
    texts = _line_texts(result)
    assert any(line.startswith("── prepare") for line in texts)
    assert any(line.startswith("── fit") for line in texts)


def test_logs_zero_tail_and_empty_logs_match_the_cli(harness: Harness) -> None:
    detail = _detail()
    _install_detail(harness, detail)
    zero_tail = _logs(harness, execution_id="ex-1", step="fit", tail=0)
    assert zero_tail["lines"] == _structured_cli_lines(detail, step="fit", tail=0)

    empty = {"execution_id": "ex-1", "status": "running", "steps": []}
    _install_detail(harness, empty)
    result = _logs(harness, execution_id="ex-1")
    assert result["lines"] == _structured_cli_lines(empty)
    assert result["empty"] is True
    assert result["notice"] == "No logs recorded for this execution."


def test_logs_run_level_error_is_not_reported_as_empty(harness: Harness) -> None:
    detail = {"execution_id": "ex-1", "status": "failed", "error": "scheduler refused", "steps": []}
    _install_detail(harness, detail)
    result = _logs(harness, execution_id="ex-1")
    assert result["lines"] == _structured_cli_lines(detail)
    assert result["empty"] is False
    assert result["notice"] is None


def test_logs_preserves_serving_endpoint_notes(harness: Harness) -> None:
    detail = _detail()
    detail["serving"] = {
        "v": 1,
        "endpoints": [
            {
                "key": "e1",
                "model": "fit-model",
                "origin": "refused",
                "error": "quota exceeded",
            }
        ],
        "steps": {"fit": {"endpoint": "e1", "phase": "routed", "model": "fit-model"}},
    }
    _install_detail(harness, detail)

    result = _logs(harness, execution_id="ex-1", step="fit")

    assert result["lines"] == _structured_cli_lines(detail, step="fit")
    assert any("endpoint for fit-model" in line for line in _line_texts(result))


def test_logs_unknown_step_and_transport_failure_are_visible(harness: Harness) -> None:
    _install_detail(harness, _detail())
    with pytest.raises(ValueError, match="no step 'missing' in this execution"):
        _logs(harness, execution_id="ex-1", step="missing")

    def fail(_execution_id: str) -> dict[str, Any]:
        raise RuntimeError("transport unavailable")

    harness.client.workflows.get_execution_detail = fail
    with pytest.raises(RuntimeError, match="transport unavailable"):
        _logs(harness, execution_id="ex-1")


@pytest.mark.parametrize("params", [{}, {"execution_id": ""}, {"execution_id": "   "}])
def test_logs_requires_execution_id(harness: Harness, params: dict[str, Any]) -> None:
    with pytest.raises(ValueError, match="execution_id is required"):
        _logs(harness, **params)


def test_workflow_logs_is_a_bound_read_only_rpc() -> None:
    server = SimpleNamespace(session=SimpleNamespace(client=SimpleNamespace()))
    with pytest.raises(ValueError, match="execution_id is required"):
        CompanionBridgeServer.workflow_logs(server, {})  # type: ignore[arg-type]

    assert "workflow.logs" in BRIDGE_RPC_NAMES
    assert "workflow.logs" in READ_RPCS
    assert "workflow.logs" not in MUTATING_RPCS
    assert rpc_class("workflow.logs") is RpcClass.READ
