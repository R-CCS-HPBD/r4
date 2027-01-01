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


def _plural_lifecycle(parser, store, capsys) -> None:
    assert (
        _invoke(
            parser,
            [
                "model",
                "sources",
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
    assert store.get("public").url == "https://models.example.test/v1"
    capsys.readouterr()

    assert _invoke(parser, ["model", "sources", "list", "--json"]) == 0
    assert '"name": "public"' in capsys.readouterr().out
    assert _invoke(parser, ["model", "sources", "use", "public"]) == 0
    assert store.get_active() == "public"


def _plural_platform_refusal(parser, store, capsys) -> None:
    before = store._path.read_bytes()
    result = _invoke(
        parser,
        [
            "model",
            "sources",
            "add",
            "platform",
            "--url",
            "https://platform.example.test",
            "--kind",
            "platform",
            "--api-key-env",
            "R4_TEST_SOURCE_KEY",
            "--api-key-stdin",
        ],
    )

    assert result != 0
    assert "r4 source add" in capsys.readouterr().err
    assert store._path.read_bytes() == before
    assert store.get("platform") is None


def test_model_sources_plural_alias_shares_source_handlers(monkeypatch, capsys, tmp_path) -> None:
    """The plural spelling uses the same lifecycle and platform-add guard."""
    monkeypatch.delenv("R4_SOURCE", raising=False)
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    monkeypatch.setattr("r4._cli.source._unpush_after_remove", lambda _name: None)
    parser = _build_parser()
    store = get_source_store()
    key_reads = []

    def read_key(args):
        key_reads.append(args.name)
        return None, None

    monkeypatch.setattr("r4._cli.source._add_key_material", read_key)
    _plural_lifecycle(parser, store, capsys)
    _plural_platform_refusal(parser, store, capsys)
    assert key_reads == ["public"]

    assert _invoke(parser, ["model", "sources", "remove", "public"]) == 0
    assert store.get("public") is None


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


def test_model_source_add_refuses_platform_and_names_source_command(
    monkeypatch, tmp_path, capsys
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path))
    store = get_source_store()
    store.add(Source(name="existing", kind="public", url="https://existing.example.test"))
    before = store._path.read_bytes()
    key_reads = []

    def read_key(args):
        key_reads.append(args)
        return None, None

    monkeypatch.setattr("r4._cli.source._add_key_material", read_key)
    result = _invoke(
        _build_parser(),
        [
            "model",
            "source",
            "add",
            "platform",
            "--url",
            "https://platform.example.test",
            "--kind",
            "platform",
            "--api-key-env",
            "R4_TEST_SOURCE_KEY",
            "--api-key-stdin",
        ],
    )

    assert result != 0
    assert "r4 source add" in capsys.readouterr().err
    assert key_reads == []
    assert store._path.read_bytes() == before
    assert store.get("platform") is None


def _assert_platform_use_refused(parser, store, before, profile_calls, capsys) -> None:
    assert _invoke(parser, ["model", "source", "use", "platform"]) == 1
    assert "r4 source use" in capsys.readouterr().err
    assert store.get_active() == "public"
    assert store._path.read_bytes() == before
    assert profile_calls == []


def _assert_platform_remove_refused(parser, store, before, cleanup_calls, capsys) -> None:
    assert _invoke(parser, ["model", "source", "remove", "platform"]) == 1
    assert "r4 source remove" in capsys.readouterr().err
    assert store.get("platform") is not None
    assert store.get_active() == "public"
    assert store._path.read_bytes() == before
    assert cleanup_calls == []


def _assert_platform_source_commands_work(parser, store, profile_calls, cleanup_calls) -> None:
    _remove_public_source(parser)
    assert _invoke(parser, ["source", "use", "platform"]) == 0
    assert store.get_active() == "platform"
    assert profile_calls == ["platform"]
    assert _invoke(parser, ["source", "remove", "platform"]) == 0
    assert store.get("platform") is None
    assert cleanup_calls == [
        ("public", "https://models.example.test/v1"),
        ("platform", "https://platform.example.test"),
    ]


def test_model_source_aliases_refuse_platform_use_and_remove(monkeypatch, tmp_path, capsys) -> None:
    monkeypatch.delenv("R4_SOURCE", raising=False)
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    monkeypatch.setattr("r4._cli.source._unpush_after_remove", lambda _name: None)
    profile_calls = []
    cleanup_calls = []

    def select_profile(name):
        profile_calls.append(name)
        return True

    def cleanup(name, url=None):
        cleanup_calls.append((name, url))
        return {}

    monkeypatch.setattr("r4.source.set_umrs_active_profile", select_profile)
    monkeypatch.setattr("r4.source.remove_source_credential_artifacts", cleanup)
    store = get_source_store()
    store.add(Source(name="platform", kind="platform", url="https://platform.example.test"))
    parser = _build_parser()
    _add_public_source(parser)
    _use_public_source(parser)
    _list_public_source(parser, capsys)
    before = store._path.read_bytes()

    _assert_platform_use_refused(parser, store, before, profile_calls, capsys)
    _assert_platform_remove_refused(parser, store, before, cleanup_calls, capsys)
    _assert_platform_source_commands_work(parser, store, profile_calls, cleanup_calls)
