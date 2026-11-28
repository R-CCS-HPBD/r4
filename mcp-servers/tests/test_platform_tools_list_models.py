"""platform-tools ``list_models`` on a stand-alone stack (dry run 2026-11-23).

The tool queried only the model registry (``/gw/models``), which is empty on
a stand-alone stack whose chat model is served through the LLM proxy, so it
answered ``[]`` and the agent said the platform has no models. It now falls
back to the served list (``/gw/llm/v1/models``) when the registry is empty.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

import pytest

_SERVER = (
    Path(__file__).resolve().parents[1]
    / "hatch-registry"
    / "packages"
    / "platform-tools"
    / "server.py"
)


def _load():
    spec = importlib.util.spec_from_file_location("pkg_platform_tools_models", _SERVER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(autouse=True)
def _scratch_env(monkeypatch, tmp_path):
    for var in ("R4_GATEWAY_URL", "R4_GATEWAY_TOKEN", "R4_SOURCE"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))


def _fake_gateway(mod, monkeypatch, answers: dict[str, Any]) -> list[str]:
    calls: list[str] = []

    def _get(path, params=None):
        calls.append(path)
        return answers.get(path, {"error": "HTTP 404", "detail": ""})

    monkeypatch.setattr(mod, "_gateway_get", _get)
    return calls


def test_an_empty_registry_falls_back_to_the_served_models(monkeypatch):
    mod = _load()
    _fake_gateway(
        mod,
        monkeypatch,
        {
            "/gw/models": {"models": [], "total": 0},
            "/gw/llm/v1/models": {"object": "list", "data": [{"id": "qwen2.5:7b"}]},
        },
    )
    out = mod.create_server().invoke("list_models", {})
    assert [m["id"] for m in out["models"]] == ["qwen2.5:7b"]
    assert out["total"] == 1
    assert "served" in out["source"]


def test_a_filled_registry_is_answered_as_it_is(monkeypatch):
    mod = _load()
    registry = {"models": [{"id": "glm-5.3"}], "total": 1}
    calls = _fake_gateway(mod, monkeypatch, {"/gw/models": registry})
    assert mod.create_server().invoke("list_models", {}) == registry
    assert calls == ["/gw/models"]


def test_nothing_served_either_keeps_the_registry_answer(monkeypatch):
    mod = _load()
    registry = {"models": [], "total": 0}
    _fake_gateway(mod, monkeypatch, {"/gw/models": registry})
    assert mod.create_server().invoke("list_models", {}) == registry
