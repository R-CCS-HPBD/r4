"""`r4 project register` / the `project_register` bridge verb (2026-11-03).

Maintainer: "i was not sure [how] to register new project on server".
`r4 project create` wrote the local registry only and nothing in r4 called
POST /gw/projects (ADR-051 D-1: any verified user creates one), so a new
project was unknown to the server until someone ran curl.
"""

from __future__ import annotations

from argparse import Namespace
from typing import Any

import pytest

from r4.errors import APIError, AuthenticationError, R4ConnectionError
from r4.project import ProjectConfig, ProjectManager
from r4.project_classes import DEFAULT_DATA_CLASS, normalize_data_class
from r4.project_register import (
    LOCAL_ONLY_NOTE,
    RegisterError,
    error_text,
    register_project,
    registered_text,
)


class _Config:
    def __init__(self, gateway_url: str = "https://gw.example") -> None:
        self.gateway_url = gateway_url


class _Client:
    def __init__(
        self, gateway_url: str = "https://gw.example", fail: Exception | None = None
    ) -> None:
        self.config = _Config(gateway_url)
        self.fail = fail
        self.calls: list[tuple[str, str, str]] = []

    def create_platform_project(
        self, project_id: str, *, name: str = "", data_class: str = DEFAULT_DATA_CLASS
    ) -> dict[str, Any]:
        self.calls.append((project_id, name, data_class))
        if self.fail:
            raise self.fail
        return {
            "status": "ok",
            "project": {"project_id": project_id, "name": name, "owner_id": "alice"},
        }


@pytest.fixture
def pm(tmp_path) -> ProjectManager:
    return ProjectManager(config_dir=tmp_path)


def test_register_creates_the_server_row_and_the_local_entry(pm: ProjectManager) -> None:
    client = _Client()
    result = register_project(client, " mof5 ", name="MOF-5", pm=pm)
    assert client.calls == [("mof5", "MOF-5", "sensitive")]
    assert result["local"] == "added"
    assert result["owner"] == "alice"
    record = pm.get("mof5")
    assert record is not None and record.gateway_url == "https://gw.example"
    assert "registered on https://gw.example (owner: alice)" in registered_text(result)


def test_register_sends_and_stores_the_requested_data_class(
    pm: ProjectManager, monkeypatch, capsys
) -> None:
    """The CLI option reaches the real client body and the local registry."""
    from argparse import ArgumentParser

    import r4.client as client_module
    from r4._cli.project import ProjectCommand, _project_register

    parser = ArgumentParser()
    ProjectCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(
        ["project", "register", "mof5", "--name", "MOF-5", "--data-class", "sensitive"]
    )
    client = client_module.Client.__new__(client_module.Client)
    client._config = _Config()
    client._is_umrs_direct = False
    requests: list[dict[str, Any]] = []

    def post(path: str, **kwargs: Any) -> dict[str, Any]:
        requests.append({"path": path, **kwargs})
        return {
            "status": "ok",
            "project": {
                "project_id": args.project_id,
                "name": args.name,
                "owner_id": "alice",
                "data_class": "sensitive",
            },
        }

    client.post = post
    monkeypatch.setattr(client_module, "Client", lambda: client)
    _project_register(args, pm, "default", None, None)

    assert requests == [
        {
            "path": "/gw/projects",
            "json": {"project_id": "mof5", "name": "MOF-5", "data_class": "sensitive"},
            "headers": {"X-Project-ID": ""},
            "timeout": 15,
        }
    ]
    record = pm.get("mof5")
    assert record is not None and record.metadata["data_class"] == "sensitive"
    assert "✓ project mof5 is registered" in capsys.readouterr().out


def test_register_sends_explicit_data_class() -> None:
    """Creation always posts a class; spelling normalization is shared and offline."""
    from r4.cli import _build_parser
    from r4.client import Client

    args = _build_parser().parse_args(["project", "register", "mof5"])
    assert args.data_class == "sensitive"
    assert (
        normalize_data_class(None),
        normalize_data_class(" SENSITIVE "),
        normalize_data_class(" NON_SENSITIVE "),
        normalize_data_class("", default=""),
    ) == ("sensitive", "sensitive", "non_sensitive", "")

    client = Client.__new__(Client)
    client._is_umrs_direct = False
    client.post = lambda *args, **kwargs: kwargs
    reply = client.create_platform_project("mof5", name="MOF-5", data_class=" NON_SENSITIVE ")
    assert reply["json"] == {
        "project_id": "mof5",
        "name": "MOF-5",
        "data_class": "non_sensitive",
    }

    default_reply = client.create_platform_project("mof5", name="MOF-5")
    client.patch = lambda *args, **kwargs: kwargs
    set_reply = client.set_project_data_class("mof5", " NON_SENSITIVE ")
    assert (default_reply["json"]["data_class"], set_reply["json"]["data_class"]) == (
        "sensitive",
        "non_sensitive",
    )

    client.get = lambda *args, **kwargs: {"project": {"data_class": " NON_SENSITIVE "}}
    assert client._fetch_project_data_class("mof5") == ("non_sensitive", 0)
    client.get = lambda *args, **kwargs: {"project": {}}
    assert client._fetch_project_data_class("mof5") == ("", 0)


def test_create_project_omits_an_unrequested_data_class() -> None:
    """The historical omission case now explicitly sends the safe default."""
    from r4.client import Client

    client = Client.__new__(Client)
    client._is_umrs_direct = False
    client.post = lambda *args, **kwargs: kwargs
    reply = client.create_platform_project("mof5", name="MOF-5")
    assert reply["json"] == {
        "project_id": "mof5",
        "name": "MOF-5",
        "data_class": "sensitive",
    }


def test_a_local_only_project_gets_its_gateway_recorded(pm: ProjectManager) -> None:
    pm.create(ProjectConfig(project_id="mof5", name="mine"))
    result = register_project(_Client(), "mof5", pm=pm)
    assert result["local"] == "linked"
    record = pm.get("mof5")
    assert (
        record is not None and record.gateway_url == "https://gw.example" and record.name == "mine"
    )


def test_an_entry_with_its_own_gateway_is_kept(pm: ProjectManager) -> None:
    pm.create(ProjectConfig(project_id="mof5", gateway_url="https://other.example"))
    assert register_project(_Client(), "mof5", pm=pm)["local"] == "kept"
    assert pm.get("mof5").gateway_url == "https://other.example"  # type: ignore[union-attr]


def test_never_moves_the_current_project(pm: ProjectManager) -> None:
    pm.create(ProjectConfig(project_id="home"))
    pm.set_current("home")
    register_project(_Client(), "mof5", pm=pm)
    assert pm.get_current() == "home"


def test_no_platform_configured_says_so_without_a_call(pm: ProjectManager) -> None:
    client = _Client(gateway_url="")
    with pytest.raises(RegisterError, match="no platform is configured"):
        register_project(client, "mof5", pm=pm)
    assert client.calls == []


def test_an_empty_id_is_refused(pm: ProjectManager) -> None:
    with pytest.raises(RegisterError, match="project id is required"):
        register_project(_Client(), "  ", pm=pm)


@pytest.mark.parametrize(
    ("exc", "words"),
    [
        (APIError("project id is taken", status_code=409), "already taken on https://gw.example"),
        (
            APIError("projects.conflict", status_code=400, error_code="projects.conflict"),
            "already taken",
        ),
        (AuthenticationError(status_code=401), "not signed in to https://gw.example"),
        (R4ConnectionError("refused"), "cannot reach the platform at https://gw.example"),
        (APIError("boom", status_code=500), "refused to register 'mof5': boom"),
    ],
)
def test_failures_have_plain_words(pm: ProjectManager, exc: Exception, words: str) -> None:
    with pytest.raises(RegisterError, match=words.replace("(", r"\(").replace(".", r"\.")):
        register_project(_Client(fail=exc), "mof5", pm=pm)
    assert pm.get("mof5") is None  # nothing recorded locally on failure
    assert words in error_text(exc, "mof5", "https://gw.example")


def test_a_quota_refusal_is_not_an_id_collision(pm: ProjectManager) -> None:
    exc = APIError(
        "active project budget exceeded for alice: current=5 limit=5",
        status_code=429,
        error_code="quota.active_projects_exceeded",
    )
    with pytest.raises(RegisterError, match="r4 project retire <id>") as err:
        register_project(_Client(fail=exc), "mof5", pm=pm)
    assert "already taken" not in str(err.value)
    assert pm.get("mof5") is None


def test_client_sends_an_empty_project_header() -> None:
    """ADR-097: the gateway checks X-Project-ID against live memberships; the
    project being created is not one yet, so the header must not name it."""
    from r4.client import Client

    sent: dict[str, Any] = {}

    class _Probe(Client):
        def __init__(self) -> None:  # no config, no network
            self._is_umrs_direct = False

        def post(self, path: str, json: Any = None, **kwargs: Any) -> Any:
            sent.update(path=path, json=json, **kwargs)
            return {"project": {}}

    _Probe().create_platform_project("mof5", name="MOF-5")
    assert sent["path"] == "/gw/projects"
    assert sent["json"] == {
        "project_id": "mof5",
        "name": "MOF-5",
        "data_class": "sensitive",
    }
    assert sent["headers"] == {"X-Project-ID": ""}


def test_cli_register_prints_success_and_failure(pm: ProjectManager, monkeypatch, capsys) -> None:
    import r4.client as client_module
    from r4._cli import project as cli

    monkeypatch.setattr(client_module, "Client", lambda: _Client())
    cli._project_register(Namespace(project_id="mof5", name=""), pm, "default", None, None)
    out = capsys.readouterr().out
    assert "✓ project mof5 is registered on https://gw.example" in out
    assert "r4 project switch mof5" in out

    monkeypatch.setattr(
        client_module, "Client", lambda: _Client(fail=AuthenticationError(status_code=401))
    )
    with pytest.raises(SystemExit):
        cli._project_register(Namespace(project_id="other", name=""), pm, "default", None, None)
    assert "not signed in" in capsys.readouterr().err


def test_create_on_a_connected_profile_names_register(
    pm: ProjectManager, monkeypatch, capsys
) -> None:
    import r4.config as config_module
    from r4._cli import project as cli

    monkeypatch.setattr(config_module, "get_config", lambda: _Config("https://gw.example"))
    cli._print_local_only_note(ProjectConfig(project_id="mof5"))
    assert capsys.readouterr().out.strip() == LOCAL_ONLY_NOTE.format(project_id="mof5")
    cli._print_local_only_note(ProjectConfig(project_id="mof5", gateway_url="https://gw.example"))
    monkeypatch.setattr(config_module, "get_config", lambda: _Config(""))
    cli._print_local_only_note(ProjectConfig(project_id="mof5"))
    assert capsys.readouterr().out == ""
