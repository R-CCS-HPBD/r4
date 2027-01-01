from __future__ import annotations

from types import SimpleNamespace

import pytest

import r4.client as client_module
from r4.client import Client
from r4.errors import ModelRouteRefusedError
from r4.project import ProjectConfig
from r4.source import Source, get_source_store

GW = "https://univ.example"
PUBLIC_URL = "https://api.public.example"
PROVIDER_KEY = "provider-key-not-for-the-wire"
MODEL = "gpt-x@pub"
MODELS_REPLY = {"data": [{"id": "gpt-x"}]}


@pytest.fixture(autouse=True)
def _isolate_diagnostics():
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()
    yield
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()


class _Projects:
    def __init__(self, project: ProjectConfig):
        self.project = project

    def get_current(self):
        return self.project.project_id

    def get(self, project_id):
        return self.project if project_id == self.project.project_id else None


class _Wire:
    """Records requests and answers the platform and provider model routes."""

    def __init__(self, *, sealed: list[str], data_class: str = "non_sensitive"):
        self.sealed = sealed
        self.data_class = data_class
        self.sent: list[tuple[str, str, dict]] = []
        self.minted = 0

    def _record(self, method: str, url: str, kwargs: dict) -> None:
        self.sent.append((method, url, dict(kwargs.get("headers") or {})))

    def get(self, url, **kwargs):
        self._record("GET", url, kwargs)
        if url.endswith("/user-sources/sealed"):
            return [{"name": name} for name in self.sealed]
        if "/projects/" in url and url.endswith("/data-class"):
            return {"data_class": self.data_class}
        if url.endswith("/v1/models"):
            return MODELS_REPLY
        raise AssertionError(f"unexpected GET {url}")

    def post(self, url, **kwargs):
        self._record("POST", url, kwargs)
        if url.endswith("/infer/leases"):
            self.minted += 1
            return {
                "lease_id": f"lease-{self.minted}",
                "token": f"lease-token-{self.minted}",
                "relay_path": f"/gw/infer/ws-{self.minted}",
                "expires_in": 900,
            }
        raise AssertionError(f"unexpected POST {url}")

    def delete(self, url, **kwargs):
        self._record("DELETE", url, kwargs)
        return {}

    def lease_posts(self) -> int:
        return sum(
            1 for method, url, _ in self.sent if method == "POST" and url.endswith("/infer/leases")
        )

    def model_gets(self) -> list[tuple[str, str, dict]]:
        return [call for call in self.sent if call[0] == "GET" and call[1].endswith("/v1/models")]


def _register_sources(advertised) -> None:
    store = get_source_store()
    store.add(Source(name="univ", kind="platform", url=GW, public_via_proxy=advertised))
    store.add(Source(name="pub", kind="public", url=PUBLIC_URL, api_key=PROVIDER_KEY))


def _client(monkeypatch, wire: _Wire, **config_overrides) -> Client:
    project = ProjectConfig(project_id="p1", gateway_url=GW)
    monkeypatch.setattr("r4.project.get_project_manager", lambda: _Projects(project))
    config = SimpleNamespace(
        model=MODEL,
        gateway_url=GW,
        api_key="jwt",
        endpoint_url=PUBLIC_URL,
        endpoint_provider=None,
        endpoint_api_key=PROVIDER_KEY,
        model_routes={},
    )
    for key, value in config_overrides.items():
        setattr(config, key, value)
    client = Client(config=config)
    client._is_umrs_direct = False
    client._http_core = wire
    client._platform_http_core = wire
    client._provider_registry = SimpleNamespace(get=lambda name: None)
    return client


def _assert_relay_get(wire: _Wire) -> None:
    calls = wire.model_gets()
    assert len(calls) == 1
    _, url, headers = calls[0]
    assert url == f"{GW}/gw/infer/ws-1/v1/models"
    assert headers == {"Authorization": "Bearer lease-token-1"}


def _assert_no_provider_key(wire: _Wire) -> None:
    assert not [url for _, url, _ in wire.sent if url.startswith(PUBLIC_URL)]
    assert PROVIDER_KEY not in repr(wire.sent)


@pytest.mark.parametrize(
    ("method", "expected"),
    [("list_public_models", ["gpt-x"]), ("model_entries", MODELS_REPLY["data"])],
)
def test_public_model_listing_uses_lease_relay(monkeypatch, method, expected) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    assert getattr(client, method)() == expected

    _assert_relay_get(wire)
    assert wire.lease_posts() == 1
    _assert_no_provider_key(wire)
    client.close()


def test_model_entry_uses_lease_relay(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)
    relay_reads = []
    public_models_get = client._public_models_get

    def record_public_models_get(route, *, timeout):
        relay_reads.append(route)
        return public_models_get(route, timeout=timeout)

    monkeypatch.setattr(client, "_public_models_get", record_public_models_get)

    assert client.model_entry(MODEL) == MODELS_REPLY["data"][0]

    assert len(relay_reads) == 1
    _assert_relay_get(wire)
    assert wire.lease_posts() == 1
    assert client.model_entry("absent@pub") is None
    assert wire.lease_posts() == 1
    _assert_no_provider_key(wire)
    client.close()


@pytest.mark.parametrize(
    ("method", "expected"),
    [("list_public_models", ["gpt-x"]), ("model_entries", MODELS_REPLY["data"])],
)
def test_source_only_public_model_listing_uses_lease_relay(monkeypatch, method, expected) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire, endpoint_url=None, endpoint_api_key=None)

    assert getattr(client, method)() == expected

    _assert_relay_get(wire)
    assert wire.lease_posts() == 1
    _assert_no_provider_key(wire)
    client.close()


@pytest.mark.parametrize("advertised", [False, None])
@pytest.mark.parametrize(
    ("method", "expected"),
    [("list_public_models", []), ("model_entries", [])],
)
def test_public_model_listing_is_empty_without_relay_advertisement(
    monkeypatch, advertised, method, expected
) -> None:
    _register_sources(advertised=advertised)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    assert getattr(client, method)() == expected

    assert wire.model_gets() == []
    assert wire.lease_posts() == 0
    _assert_no_provider_key(wire)
    client.close()


def test_model_entries_does_not_fall_back_to_direct_public_endpoint(monkeypatch) -> None:
    _register_sources(advertised=False)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    assert client.model_entries() == []

    assert wire.model_gets() == []
    assert wire.lease_posts() == 0
    _assert_no_provider_key(wire)
    client.close()


def test_platform_route_without_public_endpoint_still_returns_empty(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(
        monkeypatch,
        wire,
        model="gpt-x",
        model_routes={"gpt-x": "platform"},
        endpoint_url=None,
        endpoint_api_key=None,
    )

    assert client.list_public_models() == []
    assert wire.sent == []
    assert wire.lease_posts() == 0
    client.close()


@pytest.mark.parametrize(
    ("method", "args"),
    [
        ("list_public_models", ()),
        ("model_entries", ()),
        ("model_entry", ("gpt-x",)),
    ],
)
def test_relay_required_unnamed_public_route_is_refused(monkeypatch, method, args) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire, model="gpt-x")

    with pytest.raises(ModelRouteRefusedError, match="route names no source"):
        getattr(client, method)(*args)

    assert not [
        url for method, url, _ in wire.sent if method == "GET" and url.startswith(PUBLIC_URL)
    ]
    assert wire.lease_posts() == 0
    client.close()
