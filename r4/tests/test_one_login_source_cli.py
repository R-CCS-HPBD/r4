"""Scriptable source lifecycle coverage for the one-login OL-6 slice."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from typing import Any

import pytest

from r4._cli.source import SourceCommand
from r4.source import SourceStore


def _assert_safe(payload: Any, secret: str) -> None:
    encoded = json.dumps(payload)
    assert '"api_key":' not in encoded
    assert secret not in encoded


def _assert_source(payload: dict[str, Any], secret: str, active: bool) -> None:
    assert payload["name"] == "local-public"
    assert payload["active"] is active
    _assert_safe(payload, secret)


def _assert_listed(payload: list[dict[str, Any]], secret: str) -> None:
    assert len(payload) == 1
    _assert_source(payload[0], secret, True)
    assert payload[0]["has_api_key"] is True


@pytest.fixture
def isolated_source_store(tmp_path, monkeypatch):
    """Keep lifecycle commands away from the developer's source registry."""
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for name in ("R4_API_KEY", "R4_SOURCE", "R4_PROFILE", "UMRS_CONFIG"):
        monkeypatch.delenv(name, raising=False)
    return SourceStore()


def test_source_add_list_use_remove_json_round_trip(isolated_source_store, capsys):
    command = SourceCommand()

    def invoke(*argv: str) -> Any:
        parser = ArgumentParser()
        command.register(parser.add_subparsers(dest="command"))
        args = parser.parse_args(["source", *argv])
        assert command.handle(args) == 0
        captured = capsys.readouterr()
        assert captured.err == "" or "Warning:" in captured.err
        return json.loads(captured.out)

    secret = "test-only-not-a-credential"
    added = invoke(
        "add",
        "local-public",
        "--url",
        "http://localhost:11434",
        "--kind",
        "public",
        "--api-key",
        secret,
        "--json",
    )
    _assert_source(added, secret, True)
    assert added["has_api_key"] is True
    assert isolated_source_store.get_active() == "local-public"

    listed = invoke("list", "--json")
    _assert_listed(listed, secret)

    selected = invoke("use", "local-public", "--json")
    _assert_source(selected, secret, True)
    assert isolated_source_store.get_active() == "local-public"

    removed = invoke("remove", "local-public", "--json")
    _assert_source(removed, secret, False)
    assert isolated_source_store.get_active() is None
    assert isolated_source_store.list() == []


def test_add_platform_source_keeps_current_public_model_source(
    isolated_source_store, capsys
) -> None:
    command = SourceCommand()
    parser = ArgumentParser()
    command.register(parser.add_subparsers(dest="command"))

    public_args = parser.parse_args(
        [
            "source",
            "add",
            "public-model",
            "--url",
            "https://llm.example/v1",
            "--kind",
            "public",
            "--json",
        ]
    )
    assert command.handle(public_args) == 0
    assert json.loads(capsys.readouterr().out)["active"] is True

    platform_args = parser.parse_args(
        [
            "source",
            "add",
            "new-platform",
            "--url",
            "https://gw.example/platform",
            "--kind",
            "platform",
            "--json",
        ]
    )
    assert command.handle(platform_args) == 0
    added = json.loads(capsys.readouterr().out)

    assert added["active"] is False
    assert added["active_platform"] is True
    assert isolated_source_store.get_active() == "public-model"
    assert isolated_source_store.get_active_platform() == "new-platform"


def test_first_platform_add_also_selects_the_model_source(isolated_source_store, capsys) -> None:
    command = SourceCommand()
    parser = ArgumentParser()
    command.register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(
        [
            "source",
            "add",
            "first-platform",
            "--url",
            "https://gw.example/platform",
            "--kind",
            "platform",
            "--json",
        ]
    )

    assert command.handle(args) == 0
    added = json.loads(capsys.readouterr().out)

    assert added["active"] is True
    assert added["active_platform"] is True
    assert isolated_source_store.get_active() == "first-platform"
    assert isolated_source_store.get_active_platform() == "first-platform"
