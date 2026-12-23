"""The model-source command spellings share the existing source implementation."""

from __future__ import annotations

import pytest

from r4._cli.source import SourceCommand
from r4.cli import _build_parser
from r4.source import Source, get_source_store


def _invoke(parser, argv: list[str]) -> int:
    args = parser.parse_args(argv)
    assert args.command == "source"
    return SourceCommand().handle(args)


def _add_public_source(parser) -> None:
    assert (
        _invoke(
            parser,
            [
                "model",
                "source",
                "add",
                "public",
                "--url",
                "https://models.example.test/v1",
                "--kind",
                "public",
            ],
        )
        == 0
    )
    assert get_source_store().get("public").url == "https://models.example.test/v1"


def _use_public_source(parser) -> None:
    assert _invoke(parser, ["model", "source", "use", "public"]) == 0
    selected = get_source_store()
    assert selected.get_active() == "public"
    assert selected.get_active_platform() == "platform"


def _list_public_source(parser, capsys) -> None:
    assert _invoke(parser, ["model", "source", "list", "--json"]) == 0
    listing = capsys.readouterr().out
    assert '"name": "public"' in listing
    assert '"active": true' in listing
    assert '"active_platform": true' in listing


def _remove_public_source(parser) -> None:
    assert _invoke(parser, ["model", "source", "remove", "public"]) == 0
    remaining = get_source_store()
    assert remaining.get("public") is None
    assert remaining.get("platform") is not None
    assert remaining.get_active() == "platform"


def test_model_source_aliases_add_list_use_and_remove(monkeypatch, capsys, tmp_path) -> None:
    """All four aliases persist and select through the one existing SourceStore."""
    monkeypatch.delenv("R4_SOURCE", raising=False)
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    monkeypatch.setattr("r4._cli.source._unpush_after_remove", lambda _name: None)
    store = get_source_store()
    store.add(Source(name="platform", kind="platform", url="https://platform.example.test"))
    store.set_active("platform")
    parser = _build_parser()

    _add_public_source(parser)
    _use_public_source(parser)
    _list_public_source(parser, capsys)
    _remove_public_source(parser)

    compatibility = parser.parse_args(["source", "list"])
    assert compatibility.command == "source"
    assert compatibility.source_command == "list"


def test_model_source_help_names_model_sources_and_compatibility(capsys) -> None:
    parser = _build_parser()
    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["model", "source", "--help"])

    assert exc_info.value.code == 0
    help_text = capsys.readouterr().out
    assert "model sources" in help_text
    for command in ("add", "list", "use", "remove"):
        assert f"r4 model source {command}" in help_text
    assert "r4 source add|list|use|remove" in help_text
