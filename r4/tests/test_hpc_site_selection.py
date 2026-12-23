"""Site selection is independent of the model source (ADR-135, OL-5)."""

from __future__ import annotations

import json

import pytest

from r4.cli import _build_parser, _load_dispatch_registry
from r4.source import Source, get_source_store


@pytest.fixture
def selected_sources(monkeypatch):
    """Two registered platforms and a separately selected public model source."""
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


def run_cli(argv: list[str]) -> int:
    args = _build_parser().parse_args(argv)
    return _load_dispatch_registry().get(args.command).handle(args)


def test_hpc_use_changes_only_the_selected_site(selected_sources, capsys) -> None:
    assert run_cli(["hpc", "use", "site-two"]) == 0

    assert selected_sources.get_active_platform() == "site-two"
    assert selected_sources.get_active() == "public-models"
    output = capsys.readouterr().out
    assert "site-two" in output
    assert "public-models" in output


def test_hpc_use_refuses_an_unknown_site_without_changing_either_selection(
    selected_sources, capsys
) -> None:
    before = (selected_sources.get_active_platform(), selected_sources.get_active())

    assert run_cli(["hpc", "use", "missing-site"]) == 1

    after = (selected_sources.get_active_platform(), selected_sources.get_active())
    assert after == before
    assert "missing-site" in capsys.readouterr().err


def test_status_prints_and_exports_the_same_three_facts(
    selected_sources, monkeypatch, capsys
) -> None:
    monkeypatch.setenv("R4_PROJECT_ID", "project-one")

    assert run_cli(["status"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "Site: site-one",
        "Model source: public-models",
        "Project: project-one",
    ]

    assert run_cli(["status", "--json"]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "site": "site-one",
        "model_source": "public-models",
        "project": "project-one",
    }
