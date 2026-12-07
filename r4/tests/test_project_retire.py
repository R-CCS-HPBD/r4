"""`r4 project retire` / `r4 project owned` (maintainer 2026-12-04).

"we need to provide a path to remove projects by owner": the server had the
owner-or-admin `retire` action, but no r4 command sent it; `r4 project delete`
only forgot the project on this machine, so an owner at the active-project
limit had no way to free a slot.
"""

from __future__ import annotations

import io
from argparse import Namespace
from typing import Any

import pytest

from r4._cli import project_retire as mod
from r4.errors import APIError, AuthenticationError
from r4.project_register import error_text as register_error_text


class _Config:
    gateway_url = "https://gw.example"


class _Client:
    def __init__(self, fail: Exception | None = None, rows: list[dict] | None = None) -> None:
        self.config = _Config()
        self.fail = fail
        self.rows = rows or []
        self.retired: list[str] = []
        self.listed: list[bool] = []

    def retire_platform_project(self, project_id: str) -> dict[str, Any]:
        if self.fail:
            raise self.fail
        self.retired.append(project_id)
        return {"status": "ok", "project": {"project_id": project_id, "status": "retired"}}

    def list_platform_projects(self, *, include_retired: bool = False) -> dict[str, Any]:
        if self.fail:
            raise self.fail
        self.listed.append(include_retired)
        return {"projects": self.rows}


class _Pm:
    def __init__(self, known: set[str]) -> None:
        self.known = set(known)

    def get(self, project_id: str) -> object | None:
        return object() if project_id in self.known else None

    def delete(self, project_id: str) -> bool:
        self.known.discard(project_id)
        return True


class _Tty(io.StringIO):
    def isatty(self) -> bool:
        return True


def _args(**over: Any) -> Namespace:
    base = {"project_id": "old-demo", "yes": True, "keep_local": False}
    return Namespace(**{**base, **over})


def _run(monkeypatch, client: _Client, args: Namespace, pm: _Pm) -> list[str]:
    import r4.client

    reloaded: list[str] = []
    monkeypatch.setattr(r4.client, "Client", lambda: client)
    mod.project_retire(args, pm, "default", lambda profile: reloaded.append(profile), None)
    return reloaded


def test_retire_sends_the_retire_action_for_that_project() -> None:
    client = _Client()
    row = mod.retire_project(client, " old-demo ")
    assert client.retired == ["old-demo"]
    assert row["status"] == "retired"


def test_the_client_method_patches_the_project_with_its_own_id_as_context() -> None:
    from r4.client import Client

    sent: dict[str, Any] = {}

    class _Fake(Client):
        def __init__(self) -> None:  # no config, no network
            self._is_umrs_direct = False

        def patch(self, path: str, json: Any = None, **kwargs: Any) -> Any:
            sent.update(path=path, json=json, **kwargs)
            return {"project": {"status": "retired"}}

    _Fake().retire_platform_project("old-demo")
    assert sent["path"] == "/gw/projects/old-demo"
    assert sent["json"] == {"action": "retire"}
    assert sent["headers"] == {"X-Project-ID": "old-demo"}


def test_retire_command_frees_the_slot_and_forgets_the_project_locally(monkeypatch, capsys) -> None:
    client, pm = _Client(), _Pm({"old-demo"})
    reloaded = _run(monkeypatch, client, _args(), pm)
    out = capsys.readouterr().out
    assert client.retired == ["old-demo"]
    assert "its slot is free" in out
    assert pm.known == set()
    assert reloaded == ["default"]


def test_keep_local_leaves_the_local_entry(monkeypatch) -> None:
    client, pm = _Client(), _Pm({"old-demo"})
    _run(monkeypatch, client, _args(keep_local=True), pm)
    assert pm.known == {"old-demo"}


def test_without_yes_a_terminal_must_type_the_project_id(monkeypatch) -> None:
    assert mod._confirmed(_args(yes=False), _Tty("old-demo\n")) is True
    assert mod._confirmed(_args(yes=False), _Tty("something-else\n")) is False


def test_without_yes_and_without_a_terminal_nothing_is_retired(monkeypatch, capsys) -> None:
    client = _Client()
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    with pytest.raises(SystemExit):
        _run(monkeypatch, client, _args(yes=False), _Pm(set()))
    assert client.retired == []
    assert "--yes" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("failure", "words"),
    [
        (APIError("forbidden", status_code=403), "only the owner or an admin"),
        (APIError("not found", status_code=404), "r4 project owned"),
        (AuthenticationError("no token"), "r4 auth login"),
    ],
)
def test_refusals_are_said_in_plain_words(failure: Exception, words: str) -> None:
    with pytest.raises(mod.RetireError, match=words):
        mod.retire_project(_Client(fail=failure), "old-demo")


def test_owned_lists_server_rows_and_retired_ones_only_with_all(monkeypatch, capsys) -> None:
    import r4.client

    rows = [
        {"project_id": "a", "name": "A", "status": "active", "owner_id": "me"},
        {"project_id": "b", "status": "retired", "owner_id": "me"},
    ]
    client = _Client(rows=rows)
    monkeypatch.setattr(r4.client, "Client", lambda: client)
    mod.project_owned(Namespace(all=True, as_json=False), None, "default", None, None)
    out = capsys.readouterr().out
    assert client.listed == [True]
    assert "(1 active" in out
    assert "a (A)  active  owner: me" in out
    assert "r4 project retire <id>" in out


def test_the_limit_refusal_at_register_names_the_way_out() -> None:
    exc = APIError(
        "active project budget exceeded for me: current=30 limit=30",
        status_code=429,
        error_code="quota.active_projects_exceeded",
    )
    text = register_error_text(exc, "new", "https://gw.example")
    assert "r4 project retire <id>" in text
    assert "r4 project owned" in text


def test_the_parser_offers_retire_and_owned() -> None:
    from argparse import ArgumentParser

    parser = ArgumentParser()
    mod.add_retire_parsers(parser.add_subparsers(dest="project_command"))
    args = parser.parse_args(["retire", "old-demo", "--yes"])
    assert (args.project_command, args.project_id, args.yes) == ("retire", "old-demo", True)
    assert parser.parse_args(["owned", "--all"]).all is True
