"""Regression coverage for the durable job receipt ACP read."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

from r4.acp import ERR_INVALID_PARAMS, create_default_server


def _invoke(server: Any, method: str, params: dict[str, Any]) -> dict[str, Any]:
    output: list[dict[str, Any]] = []
    server._write = output.append  # type: ignore[method-assign]
    server._handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
    return output[-1]


def _server() -> tuple[Any, Any]:
    client = SimpleNamespace(jobs=MagicMock())
    return create_default_server(client_factory=lambda: client), client


def test_jobs_receipt_returns_server_payload() -> None:
    receipt = {
        "job_id": "job-123",
        "status": "completed",
        "outputs": {"result": "server payload"},
    }
    server, client = _server()
    client.jobs.receipt.return_value = receipt

    response = _invoke(server, "jobs/receipt", {"job_id": "job-123"})

    assert response == {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {"ok": True, "receipt": receipt},
    }
    client.jobs.receipt.assert_called_once_with("job-123")


def test_jobs_receipt_requires_job_id() -> None:
    server, client = _server()

    response = _invoke(server, "jobs/receipt", {})

    assert response["error"]["code"] == ERR_INVALID_PARAMS
    assert response["error"]["message"] == "job_id must be a non-empty string"
    client.jobs.receipt.assert_not_called()


def test_jobs_receipt_is_registered_by_default_server() -> None:
    server, _ = _server()

    assert "jobs/receipt" in server._methods
