"""ADR-123 slice 4 on the r4 client: trigger-time endpoint overrides and keep.

``r4 workflow run|trigger --serve-for D --keep-endpoints`` send the reserved
run parameter ``endpoint_overrides`` (``{"serve_sec": n, "keep": "window"}``,
D-7); ``r4 endpoint keep <id>`` posts ``/endpoints/{id}/keep`` (D-5) and
prints the server's refusal whole. Hermetic: no HTTP leaves the process.
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from r4._cli import endpoint as endpoint_cli
from r4._cli import workflow as workflow_cli
from r4._cli._serve_window import endpoint_overrides
from r4.cli import _build_parser
from r4.client import Client
from r4.errors import APIError


class _FakeWorkflows:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    def trigger(self, workflow_id, **kwargs):
        self.calls.append({"workflow_id": workflow_id, **kwargs})
        return SimpleNamespace(execution_id="x1", status="queued")


def _trigger(monkeypatch, argv: list[str]) -> dict:
    wf = _FakeWorkflows()
    monkeypatch.setattr(workflow_cli, "_print_trigger_summary", lambda *a, **k: 0)
    args = _build_parser().parse_args(["workflow", "trigger", *argv])
    assert workflow_cli._cmd_trigger(wf, args) == 0
    return wf.calls[0]["parameters"]


def test_overrides_object_from_the_flags():
    assert endpoint_overrides(None, False) is None
    assert endpoint_overrides(7200, False) == {"serve_sec": 7200}
    assert endpoint_overrides(None, True) == {"keep": "window"}
    assert endpoint_overrides(1800, True) == {"serve_sec": 1800, "keep": "window"}


def test_trigger_sends_serve_for_and_keep_as_endpoint_overrides(monkeypatch):
    params = _trigger(monkeypatch, ["wf1", "-p", "a=1", "--serve-for", "2h", "--keep-endpoints"])
    assert params["endpoint_overrides"] == {"serve_sec": 7200, "keep": "window"}
    assert params["a"] == "1"


def test_trigger_without_the_flags_sends_no_overrides(monkeypatch):
    params = _trigger(monkeypatch, ["wf1", "-p", "a=1"])
    assert "endpoint_overrides" not in params


def test_run_accepts_the_same_flags():
    args = _build_parser().parse_args(["workflow", "run", "./wf", "--serve-for", "30m"])
    assert (args.serve_for, args.keep_endpoints) == (1800, False)


def test_a_malformed_serve_for_is_a_usage_error(capsys):
    with pytest.raises(SystemExit) as exc:
        _build_parser().parse_args(["workflow", "trigger", "wf1", "--serve-for", "soon"])
    assert exc.value.code == 2
    assert "invalid duration" in capsys.readouterr().err


# -- r4 endpoint keep ---------------------------------------------------------


def _client() -> Client:
    cfg = SimpleNamespace(
        model="m",
        gateway_url="https://gw.example",
        api_key="jwt",
        endpoint_url=None,
        endpoint_provider=None,
        model_routes={},
    )
    client = Client(config=cfg)
    client._is_umrs_direct = False  # the edge route /gw, no prefix probe
    return client


_KEPT = {
    "job_id": "e1",
    "started_by_run": "exec-9",
    "release": "kept",
    "kept_by": "alice",
    "expires_at": "2026-12-05T13:00:00Z",
    "serve_remaining_sec": 3540,
}


def test_keep_endpoint_posts_to_the_keep_route(monkeypatch):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(url=url, body=json_body)
        return dict(_KEPT)

    monkeypatch.setattr(client.http, "post", post)
    assert client.keep_endpoint("e1")["release"] == "kept"
    assert sent == {"url": "https://gw.example/gw/endpoints/e1/keep", "body": {}}


def test_endpoint_keep_prints_the_window(monkeypatch, capsys):
    client = _client()
    monkeypatch.setattr(client.http, "post", lambda url, json_body=None, **k: dict(_KEPT))
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    args = _build_parser().parse_args(["endpoint", "keep", "e1"])
    assert endpoint_cli._cmd_endpoint_keep(args, client) == 0
    out = capsys.readouterr().out
    assert "Kept endpoint e1: it no longer stops when exec-9 ends" in out
    assert "Serving window: 59m left" in out
    assert "Expires: 2026-12-05T13:00:00Z" in out


def test_endpoint_keep_refusal_is_shown_whole(monkeypatch, capsys):
    client = _client()
    refusal = "endpoint e1 was not started by a workflow run; nothing to keep. " * 6

    def post(url, json_body=None, **kwargs):
        body = json.dumps({"detail": refusal.strip()})
        raise APIError("API error: 409", status_code=409, response_body=body)

    monkeypatch.setattr(client.http, "post", post)
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    args = _build_parser().parse_args(["endpoint", "keep", "e1"])
    with pytest.raises(SystemExit):
        endpoint_cli._cmd_endpoint_keep(args, client)
    err = " ".join(capsys.readouterr().err.split())
    assert "Failed to keep endpoint" in err
    assert refusal.strip() in err
