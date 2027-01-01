"""Bare-model public-source fallback in resolve_model_route (2026-10-02).

``r4 chat`` covers bare models via ``_maybe_discover_source``; the companion
bridge does not, so a bare model with a platform active source died with
gateway 400/503 even when a configured public source served the model. The
fallback in :func:`resolve_model_route` probes only ``kind=public`` sources;
platform sources stay governed, and the ADR-062 sensitive-project refusal
still fires on the resolved public route in ``r4.client``.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Optional

import pytest

from r4 import model_routing
from r4.errors import R4Error
from r4.model_routing import resolve_model_route
from r4.project import ProjectConfig
from r4.source import Source, get_source_store

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@dataclass
class _FakeConfig:
    gateway_url: str = "http://gw:8000"
    endpoint_url: Optional[str] = None
    endpoint_provider: Optional[str] = None
    endpoint_api_key: Optional[str] = None
    aws_region: Optional[str] = None
    aws_profile: Optional[str] = None
    model: str = "default-model"
    model_routes: dict = field(default_factory=dict)


@pytest.fixture()
def _env(tmp_path, monkeypatch):
    """Temp source store (platform + public) and an isolated TTL cache."""
    sources_file = tmp_path / "sources.json"
    data = {
        "sources": [
            {"name": "rccs-cloud", "kind": "platform", "url": "http://rccs:8000"},
            {
                "name": "rikyu",
                "kind": "public",
                "url": "https://api.rikyu.example",
                "api_key": "sk-x",
            },
        ],
        "active": "rccs-cloud",
    }
    sources_file.write_text(json.dumps(data))
    monkeypatch.setattr("r4.source._resolve_sources_path", lambda: sources_file)
    model_routing._PUBLIC_FALLBACK_CACHE.clear()
    yield
    model_routing._PUBLIC_FALLBACK_CACHE.clear()


def _patch_probe(monkeypatch, served: dict[str, list[str]], counter: dict | None = None):
    def _probe(source, *, timeout: float = 5):
        if counter is not None:
            counter["calls"] += 1
        return served.get(source.name, []), None

    monkeypatch.setattr(model_routing, "probe_source_models", _probe)


def test_bare_model_rejects_ambiguous_public_sources(_env, monkeypatch, tmp_path):
    sources_file = tmp_path / "sources.json"
    data = json.loads(sources_file.read_text())
    data["sources"].append(
        {
            "name": "public-b",
            "kind": "public",
            "url": "https://public-b.example",
        }
    )
    sources_file.write_text(json.dumps(data))
    _patch_probe(
        monkeypatch,
        {"rikyu": ["kimi-k3"], "public-b": ["kimi-k3"]},
    )

    with pytest.raises(R4Error) as exc_info:
        resolve_model_route(_FakeConfig(), "kimi-k3")

    message = str(exc_info.value)
    assert "ambiguous" in message.lower()
    assert "kimi-k3" in message
    assert "rikyu" in message
    assert "public-b" in message
    assert "model@source" in message
    assert "kimi-k3@rikyu" in message or "kimi-k3@public-b" in message


# ---------------------------------------------------------------------------
# resolve_model_route — bare-model public fallback
# ---------------------------------------------------------------------------


class TestResolveModelRoutePublicFallback:
    def test_adding_public_source_invalidates_negative_discovery_cache(self, _env, monkeypatch):
        counter = {"calls": 0}
        served = {"rikyu": []}
        _patch_probe(monkeypatch, served, counter)
        assert resolve_model_route(_FakeConfig(), "new-model").kind == "platform"
        assert counter["calls"] == 1

        get_source_store().add(
            Source(name="new-public", kind="public", url="https://new-public.example")
        )
        served["new-public"] = ["new-model"]
        route = resolve_model_route(_FakeConfig(), "new-model")

        assert (route.kind, route.source_name) == ("public", "new-public")
        assert counter["calls"] == 3

    def test_removing_public_source_invalidates_positive_discovery_cache(self, _env, monkeypatch):
        counter = {"calls": 0}
        _patch_probe(monkeypatch, {"rikyu": ["qwen"], "other": []}, counter)
        store = get_source_store()
        store.add(Source(name="other", kind="public", url="https://other.example"))
        assert resolve_model_route(_FakeConfig(), "qwen").source_name == "rikyu"
        assert counter["calls"] == 2

        assert store.remove("rikyu")
        assert model_routing.discover_public_source("qwen") is None
        assert counter["calls"] == 3

    def test_active_source_change_invalidates_discovery_cache(self, _env, monkeypatch):
        counter = {"calls": 0}
        _patch_probe(monkeypatch, {"rikyu": ["qwen"]}, counter)
        assert resolve_model_route(_FakeConfig(), "qwen").source_name == "rikyu"
        assert counter["calls"] == 1

        get_source_store().set_active("rikyu")
        assert resolve_model_route(_FakeConfig(), "qwen").source_name == "rikyu"
        assert counter["calls"] == 2

    def test_discover_model_source_refuses_ambiguous_public_matches(
        self, _env, monkeypatch, tmp_path
    ):
        sources_file = tmp_path / "sources.json"
        data = json.loads(sources_file.read_text())
        data["sources"].append(
            {
                "name": "public-b",
                "kind": "public",
                "url": "https://public-b.example",
            }
        )
        sources_file.write_text(json.dumps(data))
        _patch_probe(
            monkeypatch,
            {"rikyu": ["kimi-k3"], "public-b": ["kimi-k3"]},
        )
        with pytest.raises(R4Error) as exc_info:
            model_routing.discover_model_source("kimi-k3")

        message = str(exc_info.value)
        assert "ambiguous" in message.lower()
        assert "kimi-k3" in message
        assert "rikyu" in message
        assert "public-b" in message
        assert "model@source" in message
        assert "kimi-k3@rikyu" in message
        assert "kimi-k3@public-b" in message

    def test_discover_model_source_returns_single_public_match(self, _env, monkeypatch):
        _patch_probe(monkeypatch, {"rikyu": ["kimi-k3"]})

        assert model_routing.discover_model_source("kimi-k3") == "rikyu"


class TestPublicFallback:
    def test_bare_model_falls_back_to_public_source(self, _env, monkeypatch):
        _patch_probe(monkeypatch, {"rikyu": ["kimi-k3"]})
        route = resolve_model_route(_FakeConfig(), "kimi-k3")
        assert route.kind == "public"
        assert route.source_name == "rikyu"
        assert "api.rikyu.example" in route.base_url

    def test_platform_binding_wins_over_public_fallback(self, _env, monkeypatch):
        _patch_probe(monkeypatch, {"rikyu": ["kimi-k3"]})
        cfg = _FakeConfig(model_routes={"kimi-k3": "rccs-cloud"})
        route = resolve_model_route(cfg, "kimi-k3")
        assert route.kind == "platform"
        assert route.source_name == "rccs-cloud"
        assert route.base_url == "http://rccs:8000/gw/llm"

    def test_legacy_public_endpoint_wins_over_fallback(self, _env, monkeypatch):
        _patch_probe(monkeypatch, {"rikyu": ["kimi-k3"]})
        cfg = _FakeConfig(endpoint_url="https://api.legacy.example")
        route = resolve_model_route(cfg, "kimi-k3")
        assert route.kind == "public"
        assert route.source_name is None  # legacy endpoint, not the source
        assert route.base_url == "https://api.legacy.example"

    def test_no_public_match_returns_platform_route(self, _env, monkeypatch):
        _patch_probe(monkeypatch, {"rikyu": []})
        route = resolve_model_route(_FakeConfig(), "Bespoke-Nimble-9B")
        assert route.kind == "platform"
        assert route.source_name is None
        assert route.base_url == "http://gw:8000/gw/llm"

    def test_platform_sources_never_fallback_targets(self, _env, monkeypatch):
        # Only the platform source serves the model — no auto-fallback to it.
        _patch_probe(monkeypatch, {"rccs-cloud": ["Bespoke-Nimble-9B"]})
        route = resolve_model_route(_FakeConfig(), "Bespoke-Nimble-9B")
        assert route.kind == "platform"
        assert route.source_name is None  # default gateway, not rccs-cloud

    def test_fallback_result_cached(self, _env, monkeypatch):
        counter = {"calls": 0}
        _patch_probe(monkeypatch, {"rikyu": ["kimi-k3"]}, counter)
        first = resolve_model_route(_FakeConfig(), "kimi-k3")
        second = resolve_model_route(_FakeConfig(), "kimi-k3")
        assert first == second
        # one public source → one probe for the first resolve; second is cached
        assert counter["calls"] == 1

    def test_miss_also_cached(self, _env, monkeypatch):
        counter = {"calls": 0}
        _patch_probe(monkeypatch, {"rikyu": []}, counter)
        resolve_model_route(_FakeConfig(), "unknown-model")
        resolve_model_route(_FakeConfig(), "unknown-model")
        assert counter["calls"] == 1  # second resolve served by the miss cache

    def test_public_fallback_cache_is_scoped_to_source_registry(self, _env, monkeypatch, tmp_path):
        counter = {"calls": 0}
        served = {"rikyu": ["kimi-k3"], "public-b": ["kimi-k3"]}
        _patch_probe(monkeypatch, served, counter)
        sources_file = tmp_path / "sources.json"

        assert (
            model_routing.discover_public_source("kimi-k3"),
            model_routing.discover_public_source("kimi-k3"),
            counter["calls"],
        ) == ("rikyu", "rikyu", 1)

        data = json.loads(sources_file.read_text())
        data["sources"] = [
            {"name": "platform", "kind": "platform", "url": "http://platform.invalid"},
            {"name": "public-b", "kind": "public", "url": "https://public-b.example"},
        ]
        data["active"] = "public-b"
        sources_file.write_text(json.dumps(data))

        assert (model_routing.discover_public_source("kimi-k3"), counter["calls"]) == (
            "public-b",
            2,
        )

        data["active"] = "platform"
        sources_file.write_text(json.dumps(data))
        assert (model_routing.discover_public_source("kimi-k3"), counter["calls"]) == (
            "public-b",
            3,
        )

        assert (model_routing.discover_public_source("kimi-k3"), counter["calls"]) == (
            "public-b",
            3,
        )


class _RelayWire:
    def __init__(self):
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append(("GET", url, kwargs))
        if url.endswith("/user-sources/sealed"):
            return [{"name": "rikyu"}]
        if url.endswith("/data-class"):
            return {"data_class": "non_sensitive"}
        if url.endswith("/v1/models"):
            return {"data": [{"id": "relay-model"}]}
        raise AssertionError(f"unexpected GET {url}")

    def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs))
        if url.endswith("/infer/leases"):
            return {
                "lease_id": "ws-1",
                "token": "lease-token",
                "relay_path": "/gw/infer/ws-1",
                "expires_in": 900,
            }
        raise AssertionError(f"unexpected POST {url}")

    def delete(self, url, **kwargs):
        self.calls.append(("DELETE", url, kwargs))
        return {}


def _advertise_relay_sources(tmp_path):
    sources_file = tmp_path / "sources.json"
    data = json.loads(sources_file.read_text())
    data["sources"][0].update(public_via_proxy=True, project="p1")
    data["sources"][1]["provider"] = "openai"
    sources_file.write_text(json.dumps(data))


def _patch_relay_probe(monkeypatch):
    wire = _RelayWire()
    configs = []
    monkeypatch.setattr("r4.client.HTTPCore", lambda config: configs.append(config) or wire)
    project = ProjectConfig(project_id="p1", gateway_url="http://rccs:8000")
    projects = SimpleNamespace(
        get_current=lambda: project.project_id,
        get=lambda project_id: project if project_id == project.project_id else None,
    )
    monkeypatch.setattr("r4.project.get_project_manager", lambda: projects)
    return wire, configs


def test_probe_source_models_uses_lease_relay_for_advertised_public_source(
    _env, monkeypatch, tmp_path
):
    """An advertised public source is listed through its platform lease relay."""
    _advertise_relay_sources(tmp_path)
    wire, configs = _patch_relay_probe(monkeypatch)

    models, error = model_routing.probe_source_models(get_source_store().get("rikyu"))

    relay_gets = [
        call for call in wire.calls if call[0] == "GET" and call[1].endswith("/v1/models")
    ]
    config = configs[0]
    assert (
        (models, error),
        [(call[0], call[1], call[2]["headers"]) for call in relay_gets],
        "sk-x" in repr(wire.calls),
        any(call[1].startswith("https://api.rikyu.example") for call in wire.calls),
        (config.endpoint_url, config.endpoint_provider, config.gateway_url, config.project_id),
    ) == (
        (["relay-model"], None),
        [
            (
                "GET",
                "http://rccs:8000/gw/infer/ws-1/v1/models",
                {"Authorization": "Bearer lease-token"},
            )
        ],
        False,
        False,
        ("https://api.rikyu.example", "openai", "http://rccs:8000", "p1"),
    )
