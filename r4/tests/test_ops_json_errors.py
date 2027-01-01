"""Machine-readable backend errors for operational introspection reads."""

from __future__ import annotations

import json
from argparse import Namespace
from types import SimpleNamespace

import pytest

from r4._cli.ops import OpsCommand
from r4._cli.provenance import ProvenanceCommand

_ERROR = "operational backend unavailable"
_OPS_ACTIONS = ["health", "topology", "timeline"]
_PROVENANCE_ACTIONS = ["show", "list", "lineage", "diff"]
_OPERATIONAL_CASES = [("ops", action) for action in _OPS_ACTIONS] + [
    ("provenance", action) for action in _PROVENANCE_ACTIONS
]
_CASE_IDS = [f"{command}-{action}" for command, action in _OPERATIONAL_CASES]


class _FakeClient:
    _api_prefix = "/gw"

    def __init__(self, *, error: Exception | None = None, payload=None) -> None:
        self.config = SimpleNamespace(gateway_url="https://example.invalid")
        self.http = SimpleNamespace(request=self._request)
        self.calls: list[tuple[str, str, dict | None]] = []
        self._error = error
        self._payload = payload

    def _request(self, method: str, url: str, params=None):
        self.calls.append((method, url, params))
        if self._error is not None:
            raise self._error
        return self._payload


def _args(command: str, action: str, *, as_json: bool) -> Namespace:
    if command == "ops":
        return Namespace(ops_command=action, as_json=as_json, window=30, limit=20)
    return Namespace(
        prov_command=action,
        as_json=as_json,
        job_id="job-1",
        job_id_a="job-1",
        job_id_b="job-2",
        project=None,
        status=None,
        job_type=None,
        limit=20,
    )


def _handle(monkeypatch, command: str, action: str, *, as_json: bool, client: _FakeClient) -> int:
    monkeypatch.setattr("r4.client.Client", lambda *args, **kwargs: client)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_: None)
    handler_class = OpsCommand if command == "ops" else ProvenanceCommand
    return handler_class().handle(_args(command, action, as_json=as_json))


def _expected_call(command: str, action: str) -> tuple[str, str, dict | None]:
    base = "https://example.invalid/gw"
    if command == "ops":
        params = {"window_minutes": 30, "limit": 20} if action == "timeline" else None
        return ("GET", f"{base}/ops/{action}", params)
    if action == "show":
        return ("GET", f"{base}/provenance/job-1", None)
    if action == "list":
        return ("GET", f"{base}/provenance", {"limit": 20})
    if action == "lineage":
        return ("GET", f"{base}/provenance/job-1/lineage", None)
    return ("GET", f"{base}/provenance/diff", {"job_a": "job-1", "job_b": "job-2"})


@pytest.mark.parametrize(("command", "action"), _OPERATIONAL_CASES, ids=_CASE_IDS)
def test_operational_json_failure_is_machine_readable(
    monkeypatch, capsys, command: str, action: str
):
    client = _FakeClient(error=RuntimeError(_ERROR))

    result = _handle(monkeypatch, command, action, as_json=True, client=client)

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert json.loads(captured.err) == {"error": _ERROR}
    assert captured.err.count("\n") == 1
    assert "Traceback" not in captured.err
    assert "Error:" not in captured.err
    assert client.calls == [_expected_call(command, action)]


@pytest.mark.parametrize(("command", "action"), _OPERATIONAL_CASES, ids=_CASE_IDS)
def test_operational_non_json_failure_keeps_human_error(
    monkeypatch, capsys, command: str, action: str
):
    client = _FakeClient(error=RuntimeError(_ERROR))

    result = _handle(monkeypatch, command, action, as_json=False, client=client)

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == f"Error: {_ERROR}\n"


@pytest.mark.parametrize(("command", "action"), _OPERATIONAL_CASES, ids=_CASE_IDS)
def test_operational_json_success_keeps_response_unwrapped(
    monkeypatch, capsys, command: str, action: str
):
    if command == "ops" and action == "timeline":
        payload = {"events": [{"event": "created", "job_id": "job-1"}]}
        expected = payload["events"]
    elif command == "provenance" and action == "list":
        payload = {"records": [{"job_id": "job-1"}]}
        expected = payload["records"]
    else:
        payload = {"job_id": "job-1", "status": "completed"}
        expected = payload
    client = _FakeClient(payload=payload)

    result = _handle(monkeypatch, command, action, as_json=True, client=client)

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == expected
    assert client.calls == [_expected_call(command, action)]
