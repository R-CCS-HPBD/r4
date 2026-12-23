"""Project-local model-source allowlisting (ADR-135, PS-1)."""

from __future__ import annotations

from argparse import ArgumentParser
from dataclasses import dataclass, field
from typing import Optional

import pytest

from r4 import model_routing
from r4._cli.project import ProjectCommand, cmd_project
from r4.errors import ModelRouteRefusedError
from r4.project import ProjectConfig, ProjectManager
from r4.source import Source, SourceStore


def _project_parser() -> ArgumentParser:
    parser = ArgumentParser()
    ProjectCommand().register(parser.add_subparsers(dest="command", required=True))
    return parser


def _invoke(parser: ArgumentParser, *args: str):
    return cmd_project(parser.parse_args(["project", *args]))


def _assert_list_output(parser: ArgumentParser, capsys, allowed: str) -> None:
    assert _invoke(parser, "sources", "list") is None
    output = capsys.readouterr().out
    assert f"Allowed model sources: {allowed}" in output
    assert "Active model source: public" in output
    assert "platform" not in output


def _allow_twice(parser: ArgumentParser, capsys) -> None:
    assert _invoke(parser, "sources", "allow", "public") is None
    capsys.readouterr()
    assert _invoke(parser, "sources", "allow", "public") is None
    capsys.readouterr()


def _assert_persisted(project) -> None:
    assert project is not None
    assert project.allowed_sources == ["public"]
    assert project.metadata["allowed_sources"] == ["public"]


def _assert_unknown_refused(parser: ArgumentParser, capsys, projects_file) -> None:
    before_unknown = projects_file.read_bytes()
    with pytest.raises(SystemExit) as exc_info:
        _invoke(parser, "sources", "allow", "unknown")
    assert exc_info.value.code == 1
    assert "not a registered source" in capsys.readouterr().err
    assert projects_file.read_bytes() == before_unknown


def test_allow_and_list_project_model_sources(tmp_path, monkeypatch, capsys) -> None:
    config_dir = tmp_path / "r4-config"
    monkeypatch.setenv("R4_CONFIG_HOME", str(config_dir))
    monkeypatch.delenv("R4_SOURCE", raising=False)
    monkeypatch.delenv("R4_GATEWAY_URL", raising=False)

    manager = ProjectManager(config_dir=config_dir)
    manager.create(ProjectConfig(project_id="proj-a", name="Project A"))
    manager.set_current("proj-a")
    monkeypatch.setattr("r4.project._project_manager", manager)

    sources = SourceStore()
    sources.add(Source(name="platform", kind="platform", url="https://platform.example.invalid"))
    sources.add(Source(name="public", kind="public", url="https://public.example.invalid/v1"))
    sources.set_active("platform")
    sources.set_active("public")
    parser = _project_parser()

    _assert_list_output(parser, capsys, "(none)")
    _allow_twice(parser, capsys)

    fresh_manager = ProjectManager(config_dir=config_dir)
    _assert_persisted(fresh_manager.get("proj-a"))

    monkeypatch.setattr("r4.project._project_manager", fresh_manager)
    _assert_list_output(parser, capsys, "public")
    _assert_unknown_refused(parser, capsys, config_dir / "projects.json")


@dataclass
class _RoutingConfig:
    gateway_url: str = "https://platform.example.invalid"
    endpoint_url: Optional[str] = None
    endpoint_provider: Optional[str] = None
    model_routes: dict = field(default_factory=dict)


def test_disallowed_source_cannot_route_or_be_discovered(tmp_path, monkeypatch) -> None:
    """A sensitive project never probes or selects an unlisted public source."""
    manager = ProjectManager(config_dir=tmp_path / "config")
    manager.create(
        ProjectConfig(
            project_id="sensitive",
            metadata={"data_class": "sensitive", "allowed_sources": ["allowed"]},
        )
    )
    manager.set_current("sensitive")
    monkeypatch.setattr("r4.project._project_manager", manager)

    sources = SourceStore(path=tmp_path / "sources.json")
    sources.add(Source(name="platform", kind="platform", url="https://platform.example.invalid"))
    sources.add(Source(name="allowed", kind="public", url="https://allowed.example.invalid/v1"))
    sources.add(Source(name="blocked", kind="public", url="https://blocked.example.invalid/v1"))
    monkeypatch.setattr("r4.source.get_source_store", lambda: sources)
    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _url: "/gw")
    model_routing._PUBLIC_FALLBACK_CACHE.clear()
    probed: list[str] = []

    def fake_probe(source, *, timeout=5):
        probed.append(source.name)
        if source.kind == "platform":
            return ["platform-model"], None
        return ["shared-model"], None

    monkeypatch.setattr(model_routing, "probe_source_models", fake_probe)
    config = _RoutingConfig()

    with pytest.raises(ModelRouteRefusedError, match="blocked"):
        model_routing.resolve_model_route(config, "shared-model@blocked")

    allowed_route = model_routing.resolve_model_route(config, "shared-model@allowed")
    assert allowed_route.source_name == "allowed"
    platform_route = model_routing.resolve_model_route(config, "shared-model@platform")
    assert platform_route.kind == "platform"

    assert model_routing.discover_model_source("shared-model") == "allowed"
    assert "blocked" not in probed
    assert model_routing.resolve_model_route(config, "shared-model").source_name == "allowed"

    listed = model_routing.list_models_across_sources()
    assert {entry.source_name for entry in listed} == {"platform", "allowed"}
    assert "blocked" not in probed
