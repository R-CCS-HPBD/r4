"""Platform membership listing for ``r4 project list --mine``."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4._cli import project as cli
from r4.client import Client
from r4.errors import APIError, AuthenticationError, R4ConnectionError


def _platform_client(rows: list[dict] | None = None) -> Client:
    """Build a client without reading config or opening a connection."""
    client = Client.__new__(Client)
    client._is_umrs_direct = False
    client._config = SimpleNamespace(gateway_url="https://gw.example")
    client.get = MagicMock(return_value={"projects": rows or []})
    return client


def _args(*, mine: bool, as_json: bool = False) -> Namespace:
    return Namespace(mine=mine, as_json=as_json)


def test_project_list_mine_filters_on_the_platform(monkeypatch, capsys) -> None:
    rows = [
        {
            "project_id": "shared-project",
            "name": "Shared project",
            "status": "active",
            "owner_id": "owner",
        }
    ]
    client = _platform_client(rows)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    pm = MagicMock()

    cli._project_list(_args(mine=True), pm, "default", None, None)

    client.get.assert_called_once_with("/gw/projects", params={"mine": "true"}, timeout=10)
    pm.list.assert_not_called()
    pm.get_current.assert_not_called()
    out = capsys.readouterr().out
    assert "shared-project" in out
    assert "Shared project" in out
    assert "owner" in out


def test_project_list_mine_json_returns_membership_rows(monkeypatch, capsys) -> None:
    rows = [{"project_id": "shared-project", "name": "Shared project"}]
    client = _platform_client(rows)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    cli._project_list(_args(mine=True, as_json=True), MagicMock(), "default", None, None)

    assert json.loads(capsys.readouterr().out) == rows
    client.get.assert_called_once_with("/gw/projects", params={"mine": "true"}, timeout=10)


def test_project_list_mine_empty_platform_result(monkeypatch, capsys) -> None:
    client = _platform_client()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    cli._project_list(_args(mine=True), MagicMock(), "default", None, None)

    assert "no projects" in capsys.readouterr().out.lower()


@pytest.mark.parametrize(
    ("failure", "message"),
    [
        (R4ConnectionError("offline"), "cannot reach the platform"),
        (AuthenticationError(status_code=401), "not signed in"),
        (APIError("platform denied", status_code=500), "platform API error"),
    ],
    ids=["connection", "authentication", "api"],
)
def test_project_list_mine_uses_platform_error_path(
    monkeypatch, capsys, failure: Exception, message: str
) -> None:
    client = _platform_client()
    client.get.side_effect = failure
    monkeypatch.setattr("r4.client.Client", lambda: client)

    with pytest.raises(SystemExit) as raised:
        cli._project_list(_args(mine=True), MagicMock(), "default", None, None)

    assert raised.value.code == 1
    assert message in capsys.readouterr().err


def test_project_list_default_stays_local_and_offline(monkeypatch, capsys) -> None:
    pm = MagicMock()
    pm.list.return_value = [SimpleNamespace(project_id="local-project", name="Local project")]
    pm.get_current.return_value = "local-project"

    def no_platform_client() -> Client:
        raise AssertionError("ordinary project list must not construct a platform client")

    monkeypatch.setattr("r4.client.Client", no_platform_client)

    cli._project_list(_args(mine=False), pm, "default", None, None)

    pm.list.assert_called_once_with()
    pm.get_current.assert_called_once_with()
    out = capsys.readouterr().out
    assert "local-project" in out
    assert "Local project" in out


def test_project_list_parser_accepts_mine_and_json() -> None:
    parser = ArgumentParser()
    cli.ProjectCommand().register(parser.add_subparsers(dest="command"))

    args = parser.parse_args(["project", "list", "--mine", "--json"])
    assert args.mine is True
    assert args.as_json is True
    assert parser.parse_args(["project", "list"]).mine is False
