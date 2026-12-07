"""Serving windows on the r4 client (ADR-122 Slice 3).

``r4 endpoint up --for`` / ``r4 up --for`` send ``serve_sec``; ``r4 endpoint
extend --by`` posts ``add_sec``; status and list render the remaining time and
the ceiling of a hard-deadline endpoint; the server's 409/422 explanations
reach the terminal whole. Hermetic: HTTP is stubbed on the client object.
"""

from __future__ import annotations

import json
from argparse import ArgumentTypeError
from types import SimpleNamespace

import pytest

from r4._cli import endpoint as endpoint_cli
from r4._cli import up as up_cli
from r4._cli._serve_window import parse_duration_sec
from r4.cli import _build_parser
from r4.client import Client
from r4.errors import APIError

_LONG_REFUSAL = (
    "serving window 18000 s is above this site's ceiling of 14400 s; "
    "ask for less with --for (e.g. --for 4h) " + "and the rest of the explanation " * 12
).strip()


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
    client._is_umrs_direct = False  # no prefix probe: the edge route /gw
    return client


def _api_error(status: int, detail: str) -> APIError:
    body = json.dumps({"detail": detail})
    return APIError(f"API error: {status}: {detail[:40]}", status_code=status, response_body=body)


# -- duration parser ---------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "seconds"),
    [("30m", 1800), ("2h", 7200), ("90s", 90), ("3600", 3600), (" 5M ", 300)],
)
def test_duration_parser_accepts_units_and_plain_seconds(text, seconds):
    assert parse_duration_sec(text) == seconds


@pytest.mark.parametrize("text", ["", "0", "0m", "-5m", "5d", "m", "1.5h", "2h30m"])
def test_duration_parser_refuses_malformed_or_zero(text):
    with pytest.raises(ArgumentTypeError, match="30m"):
        parse_duration_sec(text)


@pytest.mark.parametrize("text", ["١٢", "²", "١٢m"])
def test_duration_parser_refuses_non_ascii_digits_with_the_hint(text):
    with pytest.raises(ArgumentTypeError, match="30m"):
        parse_duration_sec(text)


@pytest.mark.parametrize("text", ["99999999999999999999999h", "721h", "2592001"])
def test_duration_parser_refuses_absurdly_long_durations(text):
    with pytest.raises(ArgumentTypeError, match="30 days"):
        parse_duration_sec(text)


def test_duration_parser_accepts_the_sanity_bound_itself():
    assert parse_duration_sec("720h") == 30 * 24 * 3600


def test_r4_up_for_is_refused_with_a_pool_file(tmp_path, capsys):
    args = _build_parser().parse_args(
        ["up", "--pool-file", str(tmp_path / "pool.yaml"), "--for", "2h"]
    )
    with pytest.raises(SystemExit) as exc:
        up_cli._cmd_up_pool(args, interactive=False)
    assert exc.value.code == 2
    assert "--for is single-endpoint only" in capsys.readouterr().err


def test_for_and_by_flags_parse_durations():
    parser = _build_parser()
    up = parser.parse_args(["endpoint", "up", "--model", "M", "--for", "30m"])
    assert up.serve_for == 1800
    assert parser.parse_args(["up", "--model", "M", "--for", "2h"]).serve_for == 7200
    extend = parser.parse_args(["endpoint", "extend", "e1", "--by", "45m"])
    assert (extend.endpoint_command, extend.instance_id, extend.by_sec) == ("extend", "e1", 2700)
    with pytest.raises(SystemExit):
        parser.parse_args(["endpoint", "up", "--model", "M", "--for", "soon"])


# -- up --for sends serve_sec --------------------------------------------------


def test_provision_payload_carries_serve_sec_only_when_set(monkeypatch):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(body=json_body)
        return {"status": "pending", "job_id": "e1"}

    monkeypatch.setattr(client.http, "post", post)
    client.provision_endpoint(model="M", serve_sec=1800, wait=False)
    assert sent["body"]["serve_sec"] == 1800
    client.provision_endpoint(model="M", wait=False)
    assert "serve_sec" not in sent["body"]


def test_endpoint_up_for_sends_serve_sec(monkeypatch, capsys):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(url=url, body=json_body)
        return {"status": "pending", "job_id": "e1"}

    monkeypatch.setattr(client.http, "post", post)
    args = _build_parser().parse_args(["endpoint", "up", "--model", "M", "--for", "30m", "--json"])
    assert endpoint_cli._cmd_endpoint_up(args, client) == 0
    assert sent["url"].endswith("/gw/endpoints/provision")
    assert sent["body"]["serve_sec"] == 1800
    assert "ttl_sec" not in sent["body"]
    assert json.loads(capsys.readouterr().out)["instance_id"] == "e1"


def test_r4_up_for_sends_serve_sec(monkeypatch, capsys):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(body=json_body)
        return {"status": "pending", "job_id": "e1"}

    monkeypatch.setattr(client.http, "post", post)
    monkeypatch.setattr("r4.client.Client", lambda *a, **k: client)
    monkeypatch.setattr(up_cli, "_preflight_up", lambda: None)
    monkeypatch.setattr(up_cli, "_up_is_interactive", lambda: False)
    monkeypatch.setattr(up_cli, "_save_up_model_route", lambda args, model: None)
    monkeypatch.setattr(up_cli, "_finish_up_response", lambda *a, **k: 0)
    args = _build_parser().parse_args(["up", "--model", "M", "--for", "2h", "--json"])
    assert up_cli.cmd_up(args) == 0
    assert sent["body"]["serve_sec"] == 7200


def test_endpoint_up_ceiling_refusal_is_shown_whole(monkeypatch, capsys):
    client = _client()

    def post(url, json_body=None, **kwargs):
        raise _api_error(422, _LONG_REFUSAL)

    monkeypatch.setattr(client.http, "post", post)
    args = _build_parser().parse_args(["endpoint", "up", "--model", "M", "--for", "5h"])
    with pytest.raises(SystemExit):
        endpoint_cli._cmd_endpoint_up(args, client)
    assert len(_LONG_REFUSAL) > 400
    assert _LONG_REFUSAL in " ".join(capsys.readouterr().err.split())


# -- extend --by ---------------------------------------------------------------


_EXTENDED = {
    "job_id": "e1",
    "expires_at": "2026-12-04T13:30:00Z",
    "serve_ceiling_at": "2026-12-04T16:00:00Z",
    "serve_remaining_sec": 3540,
    "granted_sec": 1800,
}


def test_extend_endpoint_posts_add_sec(monkeypatch):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(url=url, body=json_body)
        return dict(_EXTENDED)

    monkeypatch.setattr(client.http, "post", post)
    assert client.extend_endpoint("e1", 1800)["granted_sec"] == 1800
    assert sent["url"] == "https://gw.example/gw/endpoints/e1/extend"
    assert sent["body"] == {"add_sec": 1800}


def test_endpoint_extend_prints_the_new_deadline(monkeypatch, capsys):
    client = _client()
    sent = {}

    def post(url, json_body=None, **kwargs):
        sent.update(body=json_body)
        return dict(_EXTENDED)

    monkeypatch.setattr(client.http, "post", post)
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    args = _build_parser().parse_args(["endpoint", "extend", "e1", "--by", "30m"])
    assert endpoint_cli._cmd_endpoint_extend(args, client) == 0
    out = capsys.readouterr().out
    assert sent["body"] == {"add_sec": 1800}
    assert "Extended endpoint e1 by 30m" in out
    assert "Expires: 2026-12-04T13:30:00Z" in out
    assert "Serving window: 59m left" in out
    assert "Ceiling: 2026-12-04T16:00:00Z" in out


def test_endpoint_extend_refusal_is_shown_whole(monkeypatch, capsys):
    client = _client()
    refusal = "endpoint e1 is already at its serving ceiling 2026-12-04T16:00:00Z; " * 8

    def post(url, json_body=None, **kwargs):
        raise _api_error(409, refusal.strip())

    monkeypatch.setattr(client.http, "post", post)
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    args = _build_parser().parse_args(["endpoint", "extend", "e1", "--by", "1h"])
    with pytest.raises(SystemExit):
        endpoint_cli._cmd_endpoint_extend(args, client)
    err = " ".join(capsys.readouterr().err.split())
    assert "Failed to extend endpoint" in err
    assert refusal.strip() in err


# -- status / list render the window ------------------------------------------


_HARD_ROW = {
    "job_id": "e1",
    "model": "M",
    "status": "ready",
    "hard_deadline": True,
    "serve_remaining_sec": 3900,
    "serve_ceiling_at": "2026-12-04T16:00:00Z",
}


def test_endpoint_status_renders_remaining_time_and_ceiling(monkeypatch, capsys):
    client = _client()
    monkeypatch.setattr(client.http, "get", lambda url, **kwargs: dict(_HARD_ROW))
    args = SimpleNamespace(instance_id="e1", endpoint_command="status", as_json=False)
    endpoint_cli._cmd_endpoint_status(args, client)
    out = capsys.readouterr().out
    assert "Serving window: 1h05m left" in out
    assert "Ceiling: 2026-12-04T16:00:00Z" in out
    assert "r4 endpoint extend e1 --by 30m" in out


def test_endpoint_status_before_ready_says_the_clock_has_not_started(capsys):
    row = {**_HARD_ROW, "status": "pending", "serve_remaining_sec": None}
    endpoint_cli._print_endpoint_status_response(SimpleNamespace(instance_id="e1"), row)
    assert "Serving window: starts when the endpoint is READY" in capsys.readouterr().out


def test_endpoint_list_renders_remaining_time(monkeypatch, capsys):
    client = _client()
    plain = {"job_id": "e2", "model": "N", "status": "ready"}
    monkeypatch.setattr(
        client.http, "get", lambda url, **kwargs: {"endpoints": [dict(_HARD_ROW), plain]}
    )
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    args = SimpleNamespace(source=None, all_sources=False, tier=None, all=False, as_json=False)
    endpoint_cli._cmd_endpoint_list(args, client)
    rows = {line.split()[0]: line for line in capsys.readouterr().out.splitlines()[2:]}
    assert "ready 1h05m left" in rows["e1"]
    assert "left" not in rows["e2"]


def test_endpoint_list_json_keeps_the_window_fields(monkeypatch):
    client = _client()
    monkeypatch.setattr(client.http, "get", lambda url, **kwargs: {"endpoints": [dict(_HARD_ROW)]})
    row = client.list_endpoints()["endpoints"][0]
    assert row["hard_deadline"] is True
    assert row["serve_remaining_sec"] == 3900
    assert row["serve_ceiling_at"] == "2026-12-04T16:00:00Z"


# -- what up --for prints when the reply does not show the window --------------

_REUSED = {"status": "ready", "job_id": "e9", "endpoint": {"job_id": "e9", "status": "ready"}}


def _up_for(monkeypatch, capsys, reply: dict) -> str:
    client = _client()
    monkeypatch.setattr(client.http, "post", lambda url, json_body=None, **kw: dict(reply))
    args = _build_parser().parse_args(["endpoint", "up", "--model", "M", "--for", "30m"])
    args.wait = False
    assert endpoint_cli._cmd_endpoint_up(args, client) == 0
    return capsys.readouterr().out


def test_endpoint_up_for_on_a_reused_endpoint_says_it_has_no_window(monkeypatch, capsys):
    out = _up_for(monkeypatch, capsys, _REUSED)
    assert "--for 30m was not applied" in out
    assert "r4 endpoint down e9" in out


def test_endpoint_up_for_on_a_fresh_provision_names_the_asked_window(monkeypatch, capsys):
    out = _up_for(monkeypatch, capsys, {"status": "provisioning", "job_id": "e1"})
    assert "Serving window: 30m, starts when the endpoint is READY" in out
    assert "not applied" not in out


def test_endpoint_up_for_on_a_windowed_reuse_prints_the_window_only(monkeypatch, capsys):
    record = {"job_id": "e5", "status": "ready", "hard_deadline": True, "serve_remaining_sec": 1200}
    out = _up_for(monkeypatch, capsys, {"status": "ready", "job_id": "e5", "endpoint": record})
    assert "Serving window: 20m left" in out
    assert "not applied" not in out


def test_window_request_lines_is_silent_without_for_or_on_failure():
    from r4._cli._serve_window import window_request_lines

    assert window_request_lines({"status": "ready", "hard_deadline": False}, None) == []
    assert window_request_lines({"status": "failed"}, 1800) == []
    assert window_request_lines({"status": "ready", "hard_deadline": True}, 1800) == []


def test_r4_up_prints_the_window_or_the_note(monkeypatch, capsys):
    monkeypatch.setattr(up_cli, "_wait_for_endpoint_ready", lambda *a, **k: None)
    reused = {"instance_id": "e2", "status": "ready", "hard_deadline": False}
    up_cli._finish_up_response(None, reused, "M", 60, as_json=False, serve_sec=3600)
    assert "--for 1h00m was not applied" in capsys.readouterr().out
    fresh = {"instance_id": "e3", "status": "provisioning"}
    up_cli._finish_up_response(None, fresh, "M", 60, as_json=False, serve_sec=3600)
    assert "Serving window: 1h00m, starts when" in capsys.readouterr().out
