"""Companion HPC selection is independent of the model source (ADR-135, XS-4)."""

from __future__ import annotations

import pytest

from r4.companion.client_extra_tools import _NEXT_SESSION, build_client_extra_tools
from r4.companion.permissions import (
    NEVER_AUTO_APPROVE,
    RISKY_TOOLS,
    SAFE_TOOLS,
    PermissionManager,
    PermissionMode,
)
from r4.companion.tools import get_builtin_tools
from r4.source import Source, get_source_store


def _execute(tools: list[dict], name: str, **arguments) -> str:
    tool = {item["name"]: item for item in tools}[name]
    return tool["execute"](**arguments)


@pytest.fixture
def selected_sources(tmp_path, monkeypatch):
    """Registered platform sites and a separately selected model source."""
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4-config"))
    for name in ("R4_SOURCE", "R4_GATEWAY_URL", "R4_PROJECT_ID"):
        monkeypatch.delenv(name, raising=False)

    import r4.config as config_module

    monkeypatch.setattr(config_module, "_config", None)
    store = get_source_store()
    store.add(Source(name="site-one", kind="platform", url="https://one.example"))
    store.add(Source(name="site-two", kind="platform", url="https://two.example"))
    store.add(Source(name="public-models", kind="public", url="https://models.example/v1"))
    store.set_active("site-one")
    store.set_active("public-models")
    return store


def test_hpc_use_preserves_model_source(selected_sources) -> None:
    output = _execute(build_client_extra_tools(None), "hpc_use", site="site-two")

    assert selected_sources.get_active_platform() == "site-two"
    assert selected_sources.get_active() == "public-models"
    assert "Active site: site-two" in output
    assert "Model source stays: public-models" in output
    assert _NEXT_SESSION in output


def test_hpc_use_refuses_unknown_site_without_changing_either_selection(
    selected_sources,
) -> None:
    before = (selected_sources.get_active_platform(), selected_sources.get_active())

    output = _execute(build_client_extra_tools(None), "hpc_use", site="missing-site")

    after = (selected_sources.get_active_platform(), selected_sources.get_active())
    assert after == before
    assert output.startswith("Error: site 'missing-site' is not a registered platform source.")
    assert _NEXT_SESSION in output


def test_hpc_use_refuses_unselectable_site_without_changing_either_selection(
    selected_sources,
) -> None:
    before = (selected_sources.get_active_platform(), selected_sources.get_active())

    output = _execute(build_client_extra_tools(None), "hpc_use", site="public-models")

    after = (selected_sources.get_active_platform(), selected_sources.get_active())
    assert after == before
    assert output.startswith("Error: site 'public-models' is not a registered platform source.")
    assert _NEXT_SESSION in output


def test_hpc_use_catalog_describes_required_independent_site_selection() -> None:
    tool = {item["name"]: item for item in get_builtin_tools(None)}["hpc_use"]

    assert tool["parameters"]["required"] == ["site"]
    assert tool["parameters"]["properties"]["site"]["type"] == "string"
    assert "HPC site" in tool["description"]
    assert "model source" in tool["description"]
    assert "without changing" in tool["description"]


@pytest.mark.parametrize("tool_name", ["source_use", "hpc_use"])
def test_selection_mutations_require_approval(tool_name: str) -> None:
    prompts: list[str] = []

    def refuse(name: str, _description: str, _arguments: dict) -> bool:
        prompts.append(name)
        return False

    manager = PermissionManager(mode=PermissionMode.AUTO_SAFE, approval_callback=refuse)

    assert tool_name in RISKY_TOOLS
    assert tool_name not in SAFE_TOOLS
    assert tool_name not in NEVER_AUTO_APPROVE
    assert manager.check(tool_name, {"site": "site-two"}) is False
    assert prompts == [tool_name]
