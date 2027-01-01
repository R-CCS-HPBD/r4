"""C-6a-1: cache the relay advertisement and label direct provider calls."""

from __future__ import annotations

import io
import json
from types import SimpleNamespace

import pytest

import r4.client as client_module
from r4._cli import login as login_cli
from r4.client import Client
from r4.project import ProjectConfig
from r4.source import Source, get_source_store

GW = "https://univ.example"
PUBLIC_URL = "https://api.public.example"


@pytest.fixture(autouse=True)
def _isolate_diagnostics():
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()
    yield
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()


class _Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class _Projects:
    def __init__(self, project: ProjectConfig):
        self.project = project

    def get_current(self):
        return self.project.project_id

    def get(self, project_id):
        return self.project if project_id == self.project.project_id else None


def _login(monkeypatch, connect_info: dict) -> None:
    monkeypatch.setattr(login_cli, "_resolve_jwt_token", lambda profile, api_key: "jwt")
    monkeypatch.setattr(
        "r4._no_redirect.open_without_redirect",
        lambda req, timeout=None: _Reply(json.dumps(connect_info).encode()),
    )
    monkeypatch.setattr("r4.source.sync_umrs_connection_profile", lambda source: None)
    login_cli._autodiscover_zmq_ports("univ", GW, "")


def _client(monkeypatch, project: ProjectConfig, *, platform_row: bool = True) -> Client:
    monkeypatch.setattr("r4.project.get_project_manager", lambda: _Projects(project))
    config = SimpleNamespace(
        model="gpt-x",
        gateway_url=GW,
        api_key="jwt",
        endpoint_url=PUBLIC_URL,
        endpoint_provider=None,
        model_routes={},
    )
    client = Client(config=config)
    if platform_row:
        monkeypatch.setattr(
            client,
            "get",
            lambda path, **kwargs: {
                "status": "ok",
                "project": {"data_class": "non_sensitive"},
            },
        )
    else:
        monkeypatch.setattr(client, "get", lambda path, **kwargs: SimpleNamespace(status_code=404))
    return client


def _direct_route(client: Client) -> str:
    route = client._resolve_gated_route("gpt-x")
    assert route.kind == "public"
    assert route.base_url == PUBLIC_URL
    return route.base_url


def _clear_diagnostics(capsys) -> None:
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()
    capsys.readouterr()


def _check_direct_notice(monkeypatch, capsys, store, project, advertised) -> None:
    connect_info = {"zmq": {}}
    if advertised is not None:
        connect_info["public_via_proxy"] = advertised
    else:
        source = store.get("univ")
        source.public_via_proxy = None
        store.add(source)
    _login(monkeypatch, connect_info)
    assert store.get("univ").public_via_proxy is advertised

    _clear_diagnostics(capsys)
    client = _client(monkeypatch, project)
    assert _direct_route(client) == PUBLIC_URL
    assert _direct_route(client) == PUBLIC_URL
    error = capsys.readouterr().err
    assert error.count("deprecated") == 1
    assert "public_via_proxy" in error
    assert "local-only direct call" not in error


def _check_local_only_label(monkeypatch, capsys) -> None:
    local_project = ProjectConfig(project_id="local", gateway_url=None)
    _clear_diagnostics(capsys)
    local_client = _client(monkeypatch, local_project, platform_row=False)
    assert _direct_route(local_client) == PUBLIC_URL
    assert _direct_route(local_client) == PUBLIC_URL
    local_error = capsys.readouterr().err
    assert local_error.count("local-only direct call") == 1
    assert "deprecated" not in local_error


def test_login_keeps_public_via_proxy_and_direct_dial_notice_once(monkeypatch, capsys) -> None:
    store = get_source_store()
    store.add(Source(name="univ", kind="platform", url=GW))
    project = ProjectConfig(project_id="p1", gateway_url=GW)

    _login(monkeypatch, {"zmq": {}, "public_via_proxy": True})
    assert store.get("univ").public_via_proxy is True
    assert Source.from_dict(store.get("univ").to_dict()).public_via_proxy is True

    for advertised in (False, None):
        _check_direct_notice(monkeypatch, capsys, store, project, advertised)
    _check_local_only_label(monkeypatch, capsys)
