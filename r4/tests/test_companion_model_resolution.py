from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.companion.model_resolution import (
    ensure_model_ready,
    model_is_provisioned,
    resolve_initial_model,
    session_model_info,
)
from r4.errors import ModelRouteRefusedError, R4Error
from r4.model_routing import ModelRoute


def _client(
    *,
    model: str = "rivault-gpt-oss-static",
    endpoint_url: str | None = None,
    list_endpoints: dict | None = None,
) -> SimpleNamespace:
    client = SimpleNamespace(
        config=SimpleNamespace(model=model, endpoint_url=endpoint_url, endpoint_provider=None),
        list_endpoints=MagicMock(
            return_value=list_endpoints or {"endpoints": []},
        ),
    )
    return client


def _session(*, agent_model: str | None, client: SimpleNamespace) -> SimpleNamespace:
    return SimpleNamespace(
        agent=SimpleNamespace(model=agent_model),
        client=client,
    )


def test_session_model_info_without_explicit_model() -> None:
    info = session_model_info(_session(agent_model=None, client=_client()))

    assert info["model"] is None
    assert info["profile_default"] == "rivault-gpt-oss-static"
    assert info["needs_selection"] is True
    assert info["provisioned"] is False


def test_resolve_initial_model_auto_selects_single_ready_endpoint() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
            ]
        }
    )

    assert resolve_initial_model(client, explicit=None, saved=None) == "qwen-7b"


def test_resolve_initial_model_prefers_profile_default_when_ready() -> None:
    client = _client(
        model="qwen-7b",
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
                {"instance_id": "ep-2", "status": "ready", "model": "llama-8b"},
            ]
        },
    )

    assert resolve_initial_model(client, explicit=None, saved=None) == "qwen-7b"


def test_resolve_initial_model_leaves_unset_when_unprovisioned_default() -> None:
    client = _client()

    assert resolve_initial_model(client, explicit=None, saved=None) is None


def test_model_is_provisioned_for_ready_endpoint() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
            ]
        }
    )

    assert model_is_provisioned(client, "qwen-7b") is True
    assert model_is_provisioned(client, "rivault-gpt-oss-static") is False


@pytest.mark.parametrize(
    ("ready_model", "requested_model", "expected"),
    [
        ("qwen-7b", "qwen", False),
        ("qwen-7b-instruct", "qwen-7b", False),
        ("qwen-7b", "qwen-7b", True),
        (
            "Qwen3.6-35B-A3B-NVFP4-qwen3.6-35b-a3b-nvfp4",
            "Qwen3.6-35B-A3B-NVFP4",
            True,
        ),
        (
            "Qwen3.6-35B-A3B-NVFP4",
            "Qwen3.6-35B-A3B-NVFP4-qwen3.6-35b-a3b-nvfp4",
            True,
        ),
    ],
)
def test_model_is_provisioned_rejects_unrelated_prefix_models(
    ready_model: str,
    requested_model: str,
    expected: bool,
) -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": ready_model},
            ]
        }
    )

    assert model_is_provisioned(client, requested_model) is expected


def test_site_model_is_provisioned_through_the_clients_gated_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "r4.source.get_source_store",
        lambda: pytest.fail("the gated route consulted the global source registry"),
    )
    client = _client(model="qwen3-8b@site")
    client._resolve_gated_route = MagicMock(
        return_value=ModelRoute(kind="public", base_url="http://rail.invalid/site")
    )

    assert model_is_provisioned(client, "qwen3-8b@site") is True
    client._resolve_gated_route.assert_called_once_with("qwen3-8b@site")
    client.list_endpoints.assert_not_called()

    refused = _client(
        model="qwen3-8b@site",
        list_endpoints={
            "endpoints": [{"instance_id": "ep-1", "status": "ready", "model": "qwen3-8b@site"}]
        },
    )
    refused._resolve_gated_route = MagicMock(
        side_effect=ModelRouteRefusedError("public route refused (ADR-062)")
    )
    with pytest.raises(ModelRouteRefusedError, match="ADR-062"):
        model_is_provisioned(refused, "qwen3-8b@site")
    refused.list_endpoints.assert_not_called()

    monkeypatch.setattr(
        "r4.source.get_source_store",
        lambda: SimpleNamespace(list=lambda: []),
    )
    unknown = _client(
        model="qwen3-8b@unknown",
        endpoint_url="https://public.invalid/v1",
    )
    unknown.config.endpoint_provider = "openai"
    unknown._resolve_gated_route = MagicMock(
        return_value=ModelRoute(kind="public", base_url="http://public.invalid/v1")
    )
    assert model_is_provisioned(unknown, "qwen3-8b@unknown") is False

    legacy = _client(endpoint_url="https://public.invalid/v1")
    legacy.config.endpoint_provider = "openai"
    assert model_is_provisioned(legacy, "legacy-model") is True
    legacy.list_endpoints.assert_not_called()


def test_dynamic_mock_helper_keeps_legacy_public_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "r4.source.get_source_store",
        lambda: SimpleNamespace(list=lambda: []),
    )
    client = MagicMock()
    client.config = SimpleNamespace(
        model="legacy-model",
        endpoint_url="https://public.invalid/v1",
        endpoint_provider="openai",
    )
    client.list_endpoints = MagicMock(return_value={"endpoints": []})

    assert model_is_provisioned(client, "legacy-model") is True
    client._resolve_gated_route.assert_called_once_with("legacy-model")
    client.list_endpoints.assert_not_called()


def test_model_is_provisioned_keeps_explicit_source_qualifier() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen@source-b"},
            ]
        }
    )

    assert model_is_provisioned(client, "qwen@source-a") is False
    assert model_is_provisioned(client, "qwen@source-b") is True
    assert model_is_provisioned(client, "qwen") is True


def test_model_is_provisioned_accepts_bare_ready_model_for_explicit_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = SimpleNamespace(name="source-a", kind="platform", url="http://source-a.invalid")
    store = SimpleNamespace(
        get=lambda name: source if name == source.name else None,
        list=lambda: [source],
    )
    monkeypatch.setattr("r4.source.get_source_store", lambda: store)
    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _url: "/gw")
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen"},
            ]
        }
    )

    assert model_is_provisioned(client, "qwen@source-a") is True
    client.list_endpoints.assert_called_once_with(include_stopped=False)


def test_model_is_provisioned_route_map_platform_source_does_not_match_other_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = SimpleNamespace(name="source-a", kind="platform", url="http://source-a.invalid")
    store = SimpleNamespace(
        get=lambda name: source if name == source.name else None,
        list=lambda: [source],
    )
    monkeypatch.setattr("r4.source.get_source_store", lambda: store)
    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _url: "/gw")

    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-b", "status": "ready", "model": "qwen@source-b"},
            ]
        }
    )
    client.config.model_routes = {"qwen": "source-a"}

    assert model_is_provisioned(client, "qwen") is False

    matching_client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-a", "status": "ready", "model": "qwen@source-a"},
            ]
        }
    )
    matching_client.config.model_routes = {"qwen": "source-a"}

    assert model_is_provisioned(matching_client, "qwen") is True


@pytest.mark.parametrize("stored_active_source", ["source-a", "source-b", None])
def test_bare_model_requires_a_ready_model_on_the_selected_source(
    monkeypatch: pytest.MonkeyPatch,
    stored_active_source: str | None,
) -> None:
    from r4.companion import model_resolution
    from r4.model_routing import SourceModel

    sources = [
        SimpleNamespace(name="source-a", kind="platform", url="http://source-a.invalid"),
        SimpleNamespace(name="source-b", kind="platform", url="http://source-b.invalid"),
    ]
    store = SimpleNamespace(
        get=lambda name: next((source for source in sources if source.name == name), None),
        list=lambda: sources,
        get_active=lambda: stored_active_source,
    )
    monkeypatch.setattr("r4.source.get_source_store", lambda: store)
    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _config: "/gw")
    ready = [SourceModel(model="qwen", source_name="source-b", kind="platform")]
    monkeypatch.setattr("r4.model_routing.list_models_across_sources", lambda: ready)

    client = _client()
    client.config.gateway_url = sources[0].url
    client.config.model_routes = {}

    # Request routing selects the client gateway even when the stored active
    # source points at source-b; provisioning must use that same source-a.
    assert model_is_provisioned(client, "qwen") is False

    ready.append(SourceModel(model="qwen", source_name="source-a", kind="platform"))
    model_resolution._AGG_CACHE = None
    assert model_is_provisioned(client, "qwen") is True


def test_model_is_provisioned_for_degraded_endpoint() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "degraded", "model": "qwen-7b"},
            ]
        }
    )

    assert model_is_provisioned(client, "qwen-7b") is True


def test_model_is_not_provisioned_for_failed_endpoint() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "failed", "model": "qwen-7b"},
            ]
        }
    )

    assert model_is_provisioned(client, "qwen-7b") is False


def test_ensure_model_ready_requires_selection() -> None:
    session = _session(agent_model=None, client=_client())

    with pytest.raises(R4Error, match="No model selected") as exc:
        ensure_model_ready(session)

    assert "hint" in exc.value.details


def test_ensure_model_ready_falls_back_to_provisioned_profile_default() -> None:
    client = _client(
        model="qwen-7b",
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
            ]
        },
    )
    session = _session(agent_model=None, client=client)

    assert ensure_model_ready(session) == "qwen-7b"


def test_ensure_model_ready_blocks_unprovisioned_model() -> None:
    session = _session(agent_model="rivault-gpt-oss-static", client=_client())

    with pytest.raises(R4Error, match="not provisioned") as exc:
        ensure_model_ready(session)

    assert "/endpoint up rivault-gpt-oss-static" in exc.value.details["hint"]


def test_aggregated_ready_models_cache_is_scoped_to_source_registry(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    from r4.companion import model_resolution
    from r4.model_routing import SourceModel

    sources_file = tmp_path / "sources.json"
    data = {
        "sources": [
            {"name": "source-a", "kind": "public", "url": "https://source-a.example"},
            {"name": "source-b", "kind": "public", "url": "https://source-b.example"},
        ],
        "active": "source-a",
    }
    sources_file.write_text(json.dumps(data))
    monkeypatch.setattr("r4.source._resolve_sources_path", lambda: sources_file)
    monkeypatch.setattr(model_resolution, "_AGG_CACHE", None)
    current_models = [SourceModel(model="qwen", source_name="source-a", kind="public")]
    calls = []

    def list_models():
        calls.append(1)
        return current_models

    monkeypatch.setattr("r4.model_routing.list_models_across_sources", list_models)

    assert (
        model_resolution._aggregated_ready_models(),
        model_resolution._aggregated_ready_models(),
        len(calls),
    ) == (["qwen@source-a"], ["qwen@source-a"], 1)

    data["sources"] = [
        {"name": "source-b", "kind": "public", "url": "https://source-b.example"},
        {"name": "source-c", "kind": "public", "url": "https://source-c.example"},
    ]
    data["active"] = "source-b"
    sources_file.write_text(json.dumps(data))
    current_models = [SourceModel(model="qwen", source_name="source-b", kind="public")]

    assert (model_resolution._aggregated_ready_models(), len(calls)) == (["qwen@source-b"], 2)

    data["active"] = "source-c"
    sources_file.write_text(json.dumps(data))
    assert (model_resolution._aggregated_ready_models(), len(calls)) == (["qwen@source-b"], 3)

    assert (model_resolution._aggregated_ready_models(), len(calls)) == (["qwen@source-b"], 3)


def test_resolve_initial_model_honors_provisioned_saved_model() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
            ]
        }
    )

    assert resolve_initial_model(client, explicit=None, saved="qwen-7b") == "qwen-7b"


def test_resolve_initial_model_drops_stale_saved_model_for_ready_endpoint() -> None:
    """A saved model targeting a retired deployment must not pin the session.

    Regression for the AI4S->RCCS migration 502: a resumed session whose saved
    model is no longer reachable should self-heal to a live ready endpoint
    instead of routing every turn to the dead gateway.
    """
    client = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-1", "status": "ready", "model": "qwen-7b"},
            ]
        }
    )

    resolved = resolve_initial_model(client, explicit=None, saved="retired-model@ai4s")

    assert resolved == "qwen-7b"


def test_resolve_initial_model_keeps_saved_when_no_ready_endpoints() -> None:
    """With no live endpoints, keep the saved name so the user gets a hint."""
    client = _client()

    resolved = resolve_initial_model(client, explicit=None, saved="retired-model@ai4s")

    assert resolved == "retired-model@ai4s"


def test_select_from_ready_prefers_active_source(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ready-model selection should target the active source, like `r4 chat`."""
    from r4.companion import model_resolution

    monkeypatch.setattr(model_resolution, "_active_source_name", lambda: "rccs")
    ready = ["llama3.2:latest@ollama", "Qwen3.6-35B@rccs"]

    assert model_resolution._select_from_ready(ready, profile_default=None) == "Qwen3.6-35B@rccs"


def test_select_from_ready_falls_back_to_first_without_active_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from r4.companion import model_resolution

    monkeypatch.setattr(model_resolution, "_active_source_name", lambda: None)
    ready = ["llama3.2:latest@ollama", "Qwen3.6-35B@rccs"]

    assert model_resolution._select_from_ready(ready, profile_default=None) == ready[0]


def test_resolve_initial_model_never_auto_selects_a_decision_model() -> None:
    """2026-10-02 (ADR-076): rccs served only Bespoke-Nimble-9B, which became
    every new session's chat model — a decision model scores choices and
    never chats, so auto-selection skips it."""
    only_nimble = _client(
        list_endpoints={
            "endpoints": [{"instance_id": "ep-n", "status": "ready", "model": "Bespoke-Nimble-9B"}]
        }
    )
    assert resolve_initial_model(only_nimble, explicit=None, saved=None) is None

    beside_chat = _client(
        list_endpoints={
            "endpoints": [
                {"instance_id": "ep-n", "status": "ready", "model": "Bespoke-Nimble-9B"},
                {"instance_id": "ep-q", "status": "ready", "model": "qwen-7b"},
            ]
        }
    )
    assert resolve_initial_model(beside_chat, explicit=None, saved=None) == "qwen-7b"


def test_a_configured_decision_model_is_skipped_too_but_explicit_choice_wins() -> None:
    client = _client(
        list_endpoints={
            "endpoints": [{"instance_id": "ep-j", "status": "ready", "model": "Other-Judge-1B"}]
        }
    )
    client.config.decision_model = "Other-Judge-1B"
    assert resolve_initial_model(client, explicit=None, saved=None) is None
    assert resolve_initial_model(client, explicit="Other-Judge-1B", saved=None) == "Other-Judge-1B"


def test_decision_evaluate_never_asks_for_approval() -> None:
    from r4.companion.permissions import RISKY_TOOLS, SAFE_TOOLS

    assert "decision_evaluate" in SAFE_TOOLS and "decision_evaluate" not in RISKY_TOOLS
