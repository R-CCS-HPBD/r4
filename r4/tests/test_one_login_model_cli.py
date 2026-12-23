"""Scriptable model listing and info for separate source/platform selections."""

from __future__ import annotations

import json

import pytest

from r4._cli.model import ModelCommand
from r4.cli import _build_parser
from r4.models import ModelInfo, ModelScope, ModelType
from r4.source import Source, SourceStore


@pytest.fixture
def selected_sources(tmp_path, monkeypatch):
    """Select a public model source without replacing the active platform."""
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    for name in ("R4_SOURCE", "R4_GATEWAY_URL", "R4_PROJECT_ID"):
        monkeypatch.delenv(name, raising=False)

    import r4.config as config_module

    monkeypatch.setattr(config_module, "_config", None)
    store = SourceStore()
    store.add(Source(name="platform-one", kind="platform", url="https://platform.example"))
    store.add(Source(name="public-models", kind="public", url="https://models.example/v1"))
    store.set_active("platform-one")
    store.set_active("public-models")
    return store


def _model(name: str) -> ModelInfo:
    return ModelInfo(
        model_id=f"{name}-id",
        name=name,
        scope=ModelScope.SYSTEM,
        model_type=ModelType.LLM,
        storage_path="",
    )


class _RegistryClient:
    def __init__(self, models):
        self._models = list(models)

    def list_models(self, **kwargs):
        return list(self._models)

    def get_model_by_name(self, name):
        return next((model for model in self._models if model.name == name), None)

    def get_model(self, name):
        return None


class _PublicClient:
    def __init__(self, config=None):
        pass

    def list_public_models(self):
        return ["public-model"]


def _invoke_json(monkeypatch, capsys, argv, models=()):
    """Parse and dispatch a model command, returning its stdout JSON."""
    args = _build_parser().parse_args(["model", *argv])
    registry = _RegistryClient(models)
    monkeypatch.setattr("r4.models.ModelClient", lambda: registry)
    monkeypatch.setattr("r4.client.Client", _PublicClient)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **kwargs: None)

    assert ModelCommand().handle(args) in (None, 0)
    captured = capsys.readouterr()
    assert captured.err == ""
    return json.loads(captured.out)


def _assert_selection(payload, source, active_platform):
    assert {key: payload[key] for key in ("source", "active_platform")} == {
        "source": source,
        "active_platform": active_platform,
    }


def test_model_list_json_reports_source_and_active_platform(selected_sources, monkeypatch, capsys):
    public_list = _invoke_json(monkeypatch, capsys, ["list", "--source", "public-models", "--json"])
    _assert_selection(public_list, "public-models", "platform-one")
    assert [row["name"] for row in public_list["models"]] == ["public-model"]

    public_info = _invoke_json(
        monkeypatch, capsys, ["info", "public-model@public-models", "--json"]
    )
    _assert_selection(public_info, "public-models", "platform-one")
    assert public_info["name"] == "public-model"

    selected_sources.set_active("platform-one")
    platform_list = _invoke_json(
        monkeypatch,
        capsys,
        ["list", "--source", "platform-one", "--json"],
        [_model("platform-model")],
    )
    _assert_selection(platform_list, "platform-one", "platform-one")
    assert [row["name"] for row in platform_list["models"]] == ["platform-model"]

    platform_info = _invoke_json(
        monkeypatch, capsys, ["info", "platform-model", "--json"], [_model("platform-model")]
    )
    _assert_selection(platform_info, "platform-one", "platform-one")
    assert platform_info["name"] == "platform-model"

    selected_sources.set_active("public-models")
    inline_info = _invoke_json(monkeypatch, capsys, ["info", "public-model@platform-one", "--json"])
    _assert_selection(inline_info, "platform-one", "platform-one")
    assert inline_info["name"] == "public-model"

    monkeypatch.setenv("R4_SOURCE", "public-models")
    monkeypatch.setattr("r4.model_routing.count_registered_sources", lambda: 1)
    env_list = _invoke_json(monkeypatch, capsys, ["list", "--json"])
    _assert_selection(env_list, "public-models", "platform-one")


def test_model_list_all_sources_json_keeps_per_source_list(selected_sources, monkeypatch, capsys):
    def probe(source, timeout):
        return ([f"{source.name}-model"], None)

    monkeypatch.setattr("r4.model_routing.probe_source_models", probe)
    payload = _invoke_json(monkeypatch, capsys, ["list", "--all-sources", "--json"])

    assert payload == [
        {"name": "platform-one-model", "source": "platform-one", "kind": "platform"},
        {"name": "public-models-model", "source": "public-models", "kind": "public"},
    ]


def test_model_list_all_sources_json_fails_when_every_probe_fails(
    selected_sources, monkeypatch, capsys
):
    def probe(source, timeout):
        return [], f"{source.name} unavailable"

    monkeypatch.setattr("r4.model_routing.probe_source_models", probe)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **kwargs: None)
    args = _build_parser().parse_args(["model", "list", "--all-sources", "--json"])

    exit_code = ModelCommand().handle(args)

    captured = capsys.readouterr()
    assert exit_code != 0
    assert captured.out == ""
    assert "Failed to list models from every source" in captured.err
    assert "platform-one: platform-one unavailable" in captured.err
    assert "public-models: public-models unavailable" in captured.err


def test_model_list_all_sources_json_allows_an_empty_successful_source(
    selected_sources, monkeypatch, capsys
):
    def probe(source, timeout):
        if source.name == "platform-one":
            return [], None
        return [], f"{source.name} unavailable"

    monkeypatch.setattr("r4.model_routing.probe_source_models", probe)
    payload = _invoke_json(monkeypatch, capsys, ["list", "--all-sources", "--json"])

    assert payload == []
