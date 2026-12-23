"""C-6a-2 (D-37): public routes ride the /gw/infer relay on a workstation lease."""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace

import pytest

import r4.client as client_module
import r4.infer_lease as infer_lease
from r4.client import Client
from r4.errors import ModelRouteRefusedError
from r4.project import ProjectConfig
from r4.source import Source, get_source_store

GW = "https://univ.example"
PUBLIC_URL = "https://api.public.example"
PROVIDER_KEY = "provider-key-not-for-the-wire"
MODEL = "gpt-x@pub"
CHAT_REPLY = {"choices": [{"message": {"role": "assistant", "content": "hi"}}]}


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
    """Records every request the client sends; answers the platform's routes."""

    def __init__(
        self, *, sealed: list[str], data_class: str = "non_sensitive", expected_source: str = "pub"
    ):
        self.sealed = sealed
        self.data_class = data_class
        self.expected_source = expected_source
        self.sent: list[tuple[str, str, dict]] = []
        self.minted = 0

    def _record(self, method: str, url: str, kwargs: dict) -> None:
        self.sent.append((method, url, dict(kwargs.get("headers") or {})))

    def get(self, url, **kwargs):
        self._record("GET", url, kwargs)
        if url.endswith("/user-sources/sealed"):
            return [{"name": name} for name in self.sealed]
        return {"status": "ok", "project": {"data_class": self.data_class}}

    def post(self, url, json_body=None, **kwargs):
        self._record("POST", url, kwargs)
        if url == f"{GW}/gw/infer/leases":
            return self._mint(json_body)
        return CHAT_REPLY

    def _mint(self, body: dict) -> dict:
        self.minted += 1
        assert body["sources"] == [self.expected_source]
        assert body["default_source"] == self.expected_source
        sid = f"ws-{self.minted}"
        return {
            "lease_id": f"lease-{self.minted}",
            "token": f"lease-token-{self.minted}",
            "session_id": sid,
            "relay_path": f"/gw/infer/{sid}",
            "project": body["project"],
            "source_ids": ["src-1"],
        }

    def delete(self, url, **kwargs):
        self._record("DELETE", url, kwargs)
        return {}

    def iter_sse_content(self, url, **kwargs):
        self._record("STREAM", url, kwargs)
        yield "hi"

    def chat_calls(self) -> list[tuple[str, str, dict]]:
        return [call for call in self.sent if call[1].endswith("/v1/chat/completions")]

    def lease_posts(self) -> int:
        return sum(1 for m, url, _ in self.sent if m == "POST" and url.endswith("/infer/leases"))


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
        endpoint_url=None,
        endpoint_provider=None,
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


def _chat(client: Client, model: str = MODEL) -> tuple[str, str]:
    payload = {"model": model, "messages": [{"role": "user", "content": "x"}]}
    blocking = client._request(dict(payload)).content
    streamed = "".join(client._stream_request(dict(payload)))
    return blocking, streamed


def _assert_no_provider_key(wire: _Wire) -> None:
    """Nothing reaches the provider host and no header carries its key."""
    assert not [url for _, url, _ in wire.sent if url.startswith(PUBLIC_URL)]
    assert PROVIDER_KEY not in repr([headers for _, _, headers in wire.sent])


def _check_relay(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    assert _chat(client) == ("hi", "hi")

    _assert_relayed(wire.chat_calls())
    assert wire.lease_posts() == 1
    _assert_no_provider_key(wire)
    client.close()


def _assert_relayed(calls: list[tuple[str, str, dict]]) -> None:
    assert [method for method, _, _ in calls] == ["POST", "STREAM"]
    for _method, url, headers in calls:
        assert url == f"{GW}/gw/infer/ws-1/v1/chat/completions"
        assert headers["Authorization"] == "Bearer lease-token-1"


def _check_unsealed_refused(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["someone-else"])
    client = _client(monkeypatch, wire)

    with pytest.raises(ModelRouteRefusedError, match=r"r4 source push pub"):
        _chat(client)
    assert wire.lease_posts() == 0
    assert wire.chat_calls() == []


def _check_direct_without_advertisement(monkeypatch, advertised) -> None:
    _register_sources(advertised=advertised)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    assert _chat(client) == ("hi", "hi")

    calls = wire.chat_calls()
    assert len(calls) == 2
    for _method, url, headers in calls:
        assert url == f"{PUBLIC_URL}/v1/chat/completions"
        assert headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
    assert wire.lease_posts() == 0


def _check_sensitive_still_refused(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"], data_class="sensitive")
    client = _client(monkeypatch, wire)

    with pytest.raises(ModelRouteRefusedError, match="data_class=sensitive"):
        _chat(client)
    assert wire.lease_posts() == 0
    assert wire.chat_calls() == []


def test_public_route_uses_the_lease_relay_and_no_provider_key(monkeypatch) -> None:
    _check_relay(monkeypatch)
    _check_unsealed_refused(monkeypatch)
    for advertised in (False, None):
        _check_direct_without_advertisement(monkeypatch, advertised)
    _check_sensitive_still_refused(monkeypatch)


def test_bedrock_public_route_is_refused_for_platform_bound_project(monkeypatch) -> None:
    _register_sources(advertised=True)
    get_source_store().add(
        Source(
            name="bedrock",
            kind="public",
            url=PUBLIC_URL,
            provider="bedrock",
            api_key=PROVIDER_KEY,
        )
    )
    wire = _Wire(sealed=["pub", "bedrock"], expected_source="bedrock")
    client = _client(monkeypatch, wire)

    from r4.providers.bedrock import BedrockProvider

    bedrock = BedrockProvider(region="us-east-1", api_key=PROVIDER_KEY)
    client._provider_registry = SimpleNamespace(
        get=lambda name: bedrock if name == "bedrock" else None
    )

    def bedrock_must_not_be_called(*args, **kwargs):
        raise AssertionError("Bedrock provider called for a relay-required route")

    monkeypatch.setattr(BedrockProvider, "chat", bedrock_must_not_be_called)

    with pytest.raises(ModelRouteRefusedError, match="Bedrock") as exc:
        _chat(client, model="anthropic.claude-sonnet-4-6@bedrock")

    message = str(exc.value)
    assert "'bedrock'" in message
    assert "'p1'" in message
    assert "OpenAI-compatible" in message
    assert "platform-free" in message
    assert wire.lease_posts() == 0
    assert wire.chat_calls() == []
    _assert_no_provider_key(wire)
    assert wire.sent == [("GET", f"{GW}/gw/projects/p1", {})]


def test_legacy_bedrock_route_is_refused_for_platform_bound_project(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(
        monkeypatch,
        wire,
        model="legacy",
        endpoint_provider="bedrock",
        model_routes={"legacy": "public"},
    )

    with pytest.raises(ModelRouteRefusedError, match="route 'bedrock'.*Bedrock"):
        client._resolve_gated_route("legacy")

    assert wire.lease_posts() == 0
    assert wire.chat_calls() == []


def test_unnamed_public_route_is_refused_not_dialled(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)
    client._config.endpoint_url = PUBLIC_URL
    client._config.endpoint_api_key = PROVIDER_KEY

    with pytest.raises(ModelRouteRefusedError, match=r"r4 source push <name>"):
        client._request({"model": "gpt-x", "messages": []})
    assert wire.lease_posts() == 0
    assert wire.chat_calls() == []


@contextmanager
def _clock(monkeypatch, start: float = 1000.0):
    now = [start]
    monkeypatch.setattr(infer_lease.time, "monotonic", lambda: now[0])
    yield now


def test_lease_is_cached_until_shortly_before_expiry_then_refreshed(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)
    ttl, margin = infer_lease.LEASE_TTL_SECONDS, infer_lease.REFRESH_MARGIN_SECONDS

    with _clock(monkeypatch) as now:
        first = client._resolve_gated_route(MODEL)
        now[0] += ttl - margin - 1
        assert client._resolve_gated_route(MODEL).lease_token == first.lease_token
        assert wire.lease_posts() == 1
        now[0] += 2
        refreshed = client._resolve_gated_route(MODEL)

    assert wire.lease_posts() == 2
    assert refreshed.lease_token == "lease-token-2"
    assert refreshed.base_url == f"{GW}/gw/infer/ws-2"
    assert "lease-token" not in repr(refreshed)


def test_close_revokes_every_cached_lease_once(monkeypatch) -> None:
    _register_sources(advertised=True)
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)
    client._resolve_gated_route(MODEL)

    client.close()
    client.close()

    deletes = [url for method, url, _ in wire.sent if method == "DELETE"]
    assert deletes == [f"{GW}/gw/infer/leases/lease-1"]
