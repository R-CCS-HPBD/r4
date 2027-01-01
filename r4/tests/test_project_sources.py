"""Server-owned project provider lists (ADR-135 D-6, PS-3)."""

from __future__ import annotations

from argparse import ArgumentParser
from dataclasses import dataclass, field
from typing import Optional

import pytest

from r4 import model_routing
from r4._cli.project import ProjectCommand
from r4._cli.project_sources import project_sources
from r4.errors import APIError, AuthenticationError
from r4.project import ProjectConfig, ProjectManager


@dataclass
class _Project:
    project_id: str
    metadata: dict = field(default_factory=dict)


class _Manager:
    def __init__(self, project: Optional[_Project] = None) -> None:
        self.project = project

    def get_current(self) -> Optional[str]:
        return self.project.project_id if self.project is not None else None

    def get_current_config(self):
        return self.project


class _Client:
    instances: list["_Client"] = []
    project: dict = {}
    response: dict = {}
    error: Optional[Exception] = None

    def __init__(self, *, project_id: str) -> None:
        self.project_id = project_id
        self.get_calls: list[str] = []
        self.patch_calls: list[tuple[str, dict]] = []
        type(self).instances.append(self)

    def get_platform_project(self, project_id: str) -> dict:
        self.get_calls.append(project_id)
        return dict(type(self).project)

    def change_project_provider(self, project_id: str, action: str, host: str) -> dict:
        self.patch_calls.append((project_id, {"action": action, "host": host}))
        if type(self).error is not None:
            raise type(self).error
        return type(self).response


@pytest.fixture(autouse=True)
def _client(monkeypatch: pytest.MonkeyPatch):
    _Client.instances = []
    _Client.project = {"project_id": "p1", "owner_id": "owner-1", "allowed_providers": []}
    _Client.response = {}
    _Client.error = None
    monkeypatch.setattr("r4._cli.project_sources.Client", _Client)
    return _Client


def _run(argv: list[str], manager: Optional[_Manager] = None) -> None:
    parser = ArgumentParser()
    ProjectCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["project", *argv])
    project_sources(args, manager or _Manager(_Project("p1")))


def _provider_response(host: str, *, changed: bool = True, action: str = "allow_provider") -> dict:
    hosts = [host] if action == "allow_provider" else []
    return {
        "status": "ok",
        "project": {"project_id": "p1", "allowed_providers": hosts},
        "provider": {
            "action": action,
            "host": host,
            "changed": changed,
            "allowed_providers": hosts,
        },
    }


def test_allow_sends_host_and_prints_stored_host(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.response = _provider_response("api.example.com")

    _run(
        [
            "sources",
            "allow",
            "https://api.example.com:8443/v1",
            "--confirm",
            "p1 allow https://api.example.com:8443/v1",
        ]
    )

    client = _Client.instances[0]
    assert client.get_calls == ["p1"]
    assert client.patch_calls == [
        ("p1", {"action": "allow_provider", "host": "https://api.example.com:8443/v1"})
    ]
    out = capsys.readouterr().out
    assert "api.example.com" in out
    assert "https://api.example.com:8443/v1" not in out


def test_allow_exact_host_sends_one_patch(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.response = _provider_response("api.example.com")

    _run(["sources", "allow", "api.example.com", "--confirm", "p1 allow api.example.com"])

    client = _Client.instances[0]
    assert client.patch_calls == [("p1", {"action": "allow_provider", "host": "api.example.com"})]
    assert "api.example.com" in capsys.readouterr().out


def test_allow_without_confirmation_sends_nothing(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        _run(["sources", "allow", "api.example.com"])

    assert exc.value.code == 1
    assert _Client.instances == []
    assert "--confirm 'p1 allow api.example.com'" in capsys.readouterr().err


def test_allow_with_wrong_confirmation_sends_nothing(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        _run(["sources", "allow", "api.example.com", "--confirm", "p1 allow other.example.com"])

    assert exc.value.code == 1
    assert _Client.instances == []
    assert "p1 allow api.example.com" in capsys.readouterr().err


def test_client_change_project_provider_uses_project_patch() -> None:
    from r4.client import Client

    client = object.__new__(Client)
    calls = []

    def patch(path: str, **kwargs):
        calls.append((path, kwargs))
        return {"status": "ok"}

    client.patch = patch
    client._is_umrs_direct = True
    reply = client.change_project_provider("p1", "allow_provider", "api.example.com")

    assert reply == {"status": "ok"}
    assert calls == [
        (
            "/umrs/projects/p1",
            {"json": {"action": "allow_provider", "host": "api.example.com"}},
        )
    ]


def test_allow_interactive_confirmation(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _Client.response = _provider_response("api.example.com")
    monkeypatch.setattr("r4._cli.project_sources.sys.stdin.isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _prompt: "p1 allow api.example.com")

    _run(["sources", "allow", "api.example.com"])

    assert _Client.instances[0].patch_calls == [
        ("p1", {"action": "allow_provider", "host": "api.example.com"})
    ]
    assert "api.example.com" in capsys.readouterr().out


def test_allow_already_listed_is_not_an_error(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.response = _provider_response("api.example.com", changed=False)

    _run(["sources", "allow", "api.example.com", "--confirm", "p1 allow api.example.com"])

    assert "already listed" in capsys.readouterr().out


def test_remove_sends_host_and_unchanged_is_success(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.response = _provider_response(
        "api.example.com", changed=False, action="remove_provider"
    )

    _run(["sources", "remove", "api.example.com"])

    assert _Client.instances[0].patch_calls == [
        ("p1", {"action": "remove_provider", "host": "api.example.com"})
    ]
    assert "was not listed" in capsys.readouterr().out


def test_list_reads_server_once_and_writes_nothing(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.project["allowed_providers"] = ["api.example.com", "other.example.com"]

    _run(["sources", "list"])

    client = _Client.instances[0]
    assert client.get_calls == ["p1"]
    assert client.patch_calls == []
    assert capsys.readouterr().out.splitlines() == [
        "Allowed provider hosts for project 'p1':",
        "  api.example.com",
        "  other.example.com",
    ]


def test_list_null_means_unreadable_and_nothing_allowed(
    capsys: pytest.CaptureFixture[str],
) -> None:
    _Client.project["allowed_providers"] = None

    _run(["sources", "list"])

    out = capsys.readouterr().out
    assert "could not be read" in out
    assert "nothing is allowed" in out


def test_list_json(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.project["allowed_providers"] = ["api.example.com"]

    _run(["sources", "list", "--json"])

    assert capsys.readouterr().out.strip() == (
        '{"project_id": "p1", "allowed_providers": ["api.example.com"]}'
    )


def test_change_json_uses_stored_host(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.response = _provider_response("api.example.com")

    _run(
        [
            "sources",
            "allow",
            "https://api.example.com/v1",
            "--confirm",
            "p1 allow https://api.example.com/v1",
            "--json",
        ]
    )

    assert capsys.readouterr().out.strip() == (
        '{"project_id": "p1", "action": "allow_provider", "host": "api.example.com", '
        '"changed": true, "allowed_providers": ["api.example.com"]}'
    )


def test_forbidden_names_owner_to_ask(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.error = AuthenticationError("Access denied (403): forbidden", status_code=403)

    with pytest.raises(SystemExit) as exc:
        _run(["sources", "remove", "api.example.com"])

    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "Only the project's owner or an admin may change the list" in err
    assert "project owner (owner-1)" in err


def test_bad_request_prints_server_reason(capsys: pytest.CaptureFixture[str]) -> None:
    _Client.error = APIError("provider_host_refused: credentials are not allowed", status_code=400)

    with pytest.raises(SystemExit) as exc:
        _run(["sources", "allow", "api.example.com", "--confirm", "p1 allow api.example.com"])

    assert exc.value.code == 1
    assert "provider_host_refused: credentials are not allowed" in capsys.readouterr().err


def test_explicit_project_id() -> None:
    _Client.response = _provider_response(
        "api.example.com", changed=False, action="remove_provider"
    )

    _run(["sources", "remove", "api.example.com", "other-project"])

    assert _Client.instances[0].project_id == "other-project"
    assert _Client.instances[0].get_calls == ["other-project"]


def test_no_current_project_fails_without_client(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        _run(["sources", "list"], _Manager())

    assert exc.value.code == 1
    assert _Client.instances == []
    assert "No current project" in capsys.readouterr().err


def test_legacy_local_name_list_does_not_filter_routing(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    """A legacy metadata name neither allows nor refuses another public host."""
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path))
    manager = ProjectManager()
    manager.save(
        ProjectConfig(
            project_id="p1",
            metadata={"data_class": "sensitive", "allowed_sources": ["x"]},
        )
    )
    manager.set_current("p1")
    source = type(
        "Source",
        (),
        {"name": "other-public-source", "kind": "public", "url": "https://other.example.com/v1"},
    )()
    store = type("Store", (), {"get": lambda _self, _name: source})()
    monkeypatch.setattr("r4.source.get_source_store", lambda: store)

    route = model_routing.resolve_model_route(object(), "model@other-public-source")

    assert route.kind == "public"
    assert route.source_name == "other-public-source"
    assert route.base_url == "https://other.example.com"
    assert manager.get("p1").metadata["allowed_sources"] == ["x"]
    assert not hasattr(ProjectConfig, "allowed_sources")
    assert not hasattr(ProjectConfig, "allow_source")
