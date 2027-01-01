"""Every ``r4 workflow`` and ``r4 job`` command goes to one site: the flag's,
the environment's, the profile's default venue, or the platform in use."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from typing import Any, Callable

import pytest

from r4 import config as r4_config
from r4._cli import _default_venue as dv
from r4._cli import job as job_cli
from r4._cli import workflow as workflow_cli
from r4.config import ProfileConfigStore, get_config
from r4.errors import APIError, R4Error
from r4.sites import SiteRow, clear_cache
from r4.source import Source, get_source_store

A, B, C = "https://a.example", "https://b.example", "https://c.example"
_IGNORE = "R4_IGNORE_DEFAULT_VENUE"
_ID_ARGV = {"approve": ["gate"], "reject": ["gate"]}
_EXECUTION_COMMANDS = [
    "status",
    "results",
    "manifest",
    "outputs",
    "cancel",
    "watch",
    "logs",
    "errors",
    "approve",
    "reject",
]


@pytest.fixture(autouse=True)
def sites(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sites a, b and c; the login was made at a, which is in use; the default venue is b."""
    for name in ("R4_GATEWAY_URL", "R4_SOURCE", "R4_PROFILE", "R4_API_KEY", _IGNORE):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(r4_config, "_config", None)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    for name, url in (("a", A), ("b", B), ("c", C)):
        get_source_store().add(Source(name=name, kind="platform", url=url, api_key=f"key-{name}"))
    get_source_store().set_active_platform("a")
    ProfileConfigStore().save("default", login_gateway_url=A, session_default_venue="cluster:b")


def _venue(value: str | None) -> None:
    ProfileConfigStore().save("default", session_default_venue=value)


def _asked(args: Namespace) -> str | None:
    with dv.default_venue(args):
        return get_config().gateway_url


def _raise_not_found(*_args: Any, **_kwargs: Any) -> Any:
    raise APIError("API error: 404: Execution not found", status_code=404)


def _handle(command: Any, name: str, *argv: str) -> Any:
    parser = ArgumentParser()
    command.register(parser.add_subparsers(dest="command"))
    return command.handle(parser.parse_args([name, *argv]))


def _record_all(monkeypatch: pytest.MonkeyPatch, module: Any, table: str) -> list[tuple[str, str]]:
    """Replace every subcommand by one that notes the site of two clients: the
    command's own, and one built from the global config (uploads use that)."""
    seen: list[tuple[str, str]] = []

    def note(*args: Any) -> int:
        client = next(arg for arg in args if not isinstance(arg, Namespace))
        config = getattr(client, "config", None) or client._parent.config
        seen.append((config.gateway_url, get_config().gateway_url))
        return 0

    real: Callable[[], dict] = getattr(module, table)
    monkeypatch.setattr(module, table, lambda: dict.fromkeys(real(), note))
    return seen


@pytest.mark.parametrize("sub", sorted(set(workflow_cli._subcommands()) - {"lint"}))
def test_every_workflow_command_goes_to_the_default_venue(sub, monkeypatch) -> None:
    seen = _record_all(monkeypatch, workflow_cli, "_subcommands")
    args = Namespace(workflow_command=sub, execution_id="run-1")

    assert workflow_cli.WorkflowCommand().handle(args) == 0

    assert seen == [(B, B)]
    assert get_config().gateway_url == A


@pytest.mark.parametrize("sub", sorted(job_cli._job_command_handlers()))
def test_every_job_command_goes_to_the_default_venue(sub, monkeypatch) -> None:
    seen = _record_all(monkeypatch, job_cli, "_job_command_handlers")

    assert job_cli.JobCommand().handle(Namespace(job_command=sub, job_id="job-1")) == 0

    assert seen == [(B, B)]
    assert get_config().gateway_url == A


def test_the_default_venue_brings_that_sites_own_key() -> None:
    with dv.default_venue(Namespace()) as config:
        assert config is not None
        assert (config.api_key, config.bound_source) == ("key-b", "b")


@pytest.mark.parametrize("flag", ["site", "source"])
def test_a_flag_wins_over_the_default_venue(flag) -> None:
    assert _asked(Namespace(**{flag: "c"})) == A


@pytest.mark.parametrize("name,value,url", [("R4_SOURCE", "c", C), ("R4_GATEWAY_URL", C, C)])
def test_the_environment_wins_over_the_default_venue(name, value, url, monkeypatch) -> None:
    monkeypatch.setenv(name, value)
    assert _asked(Namespace()) == url


@pytest.mark.parametrize("venue", [None, "local", "frontend", "cluster:a"])
def test_a_venue_without_another_site_changes_nothing(venue) -> None:
    _venue(venue)
    with dv.default_venue(Namespace()) as config:
        assert config is None


def test_another_selected_platform_wins_over_the_logins_own_site() -> None:
    _venue("cluster:a")
    get_source_store().set_active_platform("c")
    assert _asked(Namespace()) == C


def test_a_chosen_venue_wins_over_another_selected_platform() -> None:
    get_source_store().set_active_platform("c")
    assert _asked(Namespace()) == B


def _site_names(monkeypatch: pytest.MonkeyPatch, **names: str | None) -> list[str]:
    """The name each site's server says (None: it does not answer). Returns
    the sources that were asked, in order."""
    asked: list[str] = []

    def probe(source: Any, _base: Any, **_kwargs: Any) -> SiteRow:
        asked.append(source.name)
        name = names[source.name]
        error = None if name else "HTTP 503"
        return SiteRow(site=name or source.name, source=source.name, error=error)

    clear_cache()
    monkeypatch.setattr("r4.sites.probe_site", probe)
    return asked


def _saved_by(who: str | None, venue: str = "cluster:big-a") -> None:
    ProfileConfigStore().save("default", session_default_venue=venue, session_default_venue_by=who)


def test_a_venue_may_name_the_servers_site_name(monkeypatch) -> None:
    _venue("cluster:big-machine")
    _site_names(monkeypatch, a="a", b="big-machine", c="c")
    assert _asked(Namespace()) == B


def test_a_venue_the_user_set_that_is_unknown_is_refused(monkeypatch) -> None:
    _saved_by("user", "cluster:gone")
    _site_names(monkeypatch, a="a", b="b", c="c")
    said = "cluster:gone.*profile 'default' is not one of your sites.*--default-venue"
    with pytest.raises(R4Error, match=said):
        _asked(Namespace())


def test_a_refusal_says_which_site_did_not_answer(monkeypatch) -> None:
    _saved_by("user")
    _site_names(monkeypatch, a="big-x", b=None, c="c")
    with pytest.raises(R4Error, match="not every site answered .b: HTTP 503.") as caught:
        _asked(Namespace())
    assert "not one of your sites" not in str(caught.value)


def test_a_name_two_other_sites_report_is_refused(monkeypatch) -> None:
    _saved_by("user", "cluster:twin")
    _site_names(monkeypatch, a="a", b="twin", c="twin")
    with pytest.raises(R4Error, match="several of your sites: b, c"):
        _asked(Namespace())


def test_the_only_site_is_used_when_it_does_not_tell_its_name(monkeypatch) -> None:
    _saved_by("user")
    for name in ("b", "c"):
        get_source_store().remove(name)
    _site_names(monkeypatch, a=None)
    assert _asked(Namespace()) == A


@pytest.mark.parametrize("saved_by", ["login", None])
def test_a_login_site_that_is_down_does_not_block_the_platform_in_use(
    saved_by, monkeypatch, capsys
) -> None:
    _saved_by(saved_by)
    get_source_store().set_active_platform("b")
    _site_names(monkeypatch, a=None, b="big-b", c="c")

    assert _asked(Namespace()) == B

    said = capsys.readouterr().err
    assert ("a: HTTP 503" in said and "using the platform in use" in said) is (saved_by is None)


@pytest.mark.parametrize("saved_by", ["login", None])
def test_a_login_at_an_unregistered_gateway_does_not_block(saved_by, monkeypatch) -> None:
    _saved_by(saved_by)
    ProfileConfigStore().save("default", login_gateway_url="https://elsewhere.example")
    get_source_store().set_active_platform("b")
    _site_names(monkeypatch, a="a", b="big-b", c="c")
    assert _asked(Namespace()) == B


@pytest.mark.parametrize("saved_by", ["login", "user", None])
@pytest.mark.parametrize("active,url", [("a", A), ("b", B), ("c", C)])
def test_two_addresses_of_the_login_site_do_not_block(saved_by, active, url, monkeypatch) -> None:
    """a and b report one name; c is another site, and left the login's own."""
    _saved_by(saved_by)
    get_source_store().set_active_platform(active)
    _site_names(monkeypatch, a="big-a", b="big-a", c="c")
    assert _asked(Namespace()) == url


@pytest.mark.parametrize("saved_by,probed", [("login", []), ("user", ["a"]), (None, ["a"])])
def test_no_other_site_is_asked_when_the_one_in_use_is_meant(saved_by, probed, monkeypatch) -> None:
    """An unrelated site that never answers costs no time."""
    _saved_by(saved_by)
    asked = _site_names(monkeypatch, a="big-a", b="b", c=None)
    assert _asked(Namespace()) == A
    assert asked == probed


def test_leaving_the_platform_in_use_is_said_on_stderr(capsys) -> None:
    assert _asked(Namespace()) == B
    out, err = capsys.readouterr()
    assert (out, err.count("\n")) == ("", 1)
    assert f"site: 'b' ({B}), your default venue" in err and "--source NAME" in err


def test_staying_on_the_platform_in_use_says_nothing(capsys) -> None:
    _venue("cluster:a")
    assert _asked(Namespace()) == A
    assert capsys.readouterr() == ("", "")


def test_the_consoles_own_commands_stay_at_its_sessions_site(monkeypatch) -> None:
    monkeypatch.setenv(_IGNORE, "1")
    assert _asked(Namespace()) == A


def test_config_context_and_login_record_who_saved_the_venue() -> None:
    from r4._cli.config import _venue_context_updates
    from r4._cli.login import _save_login_default_venue

    def saved() -> tuple[object, object]:
        stored = ProfileConfigStore().load("default")
        return stored.get("session_default_venue"), stored.get("session_default_venue_by")

    updates, _error = _venue_context_updates(Namespace(default_venue="cluster:c"))
    ProfileConfigStore().save("default", **updates)
    assert saved() == ("cluster:c", "user")
    _save_login_default_venue(Namespace(profile="default", login_site="big-a"))
    assert saved() == ("cluster:big-a", "login")
    updates, _error = _venue_context_updates(Namespace(clear_default_venue=True))
    ProfileConfigStore().save("default", **updates)
    assert saved() == (None, None)


@pytest.mark.parametrize("command", _EXECUTION_COMMANDS)
@pytest.mark.parametrize("flags,site", [([], f"'b' ({B})"), (["--site", "c"], f"'c' ({C})")])
def test_a_run_that_is_not_found_names_the_site_asked(
    command, flags, site, monkeypatch, capsys
) -> None:
    monkeypatch.setattr("r4._http.HTTPCore.get", _raise_not_found)
    monkeypatch.setattr("r4._http.HTTPCore.post", _raise_not_found)
    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _config: "/gw")
    monkeypatch.setattr("r4.workflows.probe_api_prefix", lambda _config: "/gw", raising=False)
    argv = [command, "run-1", *_ID_ARGV.get(command, []), *flags]
    try:
        assert _handle(workflow_cli.WorkflowCommand(), "workflow", *argv) == 1
        said = capsys.readouterr().err
    except APIError as exc:
        said = str(exc)
    assert said.count(f"asked site {site}") == 1


@pytest.mark.parametrize("status,named", [(404, True), (500, False)])
def test_a_job_that_is_not_found_names_the_site_asked(status, named, monkeypatch) -> None:
    def refuse(*_args: Any, **_kwargs: Any) -> Any:
        raise APIError("API error", status_code=status)

    client = SimpleNamespace(jobs=SimpleNamespace(get=refuse))
    monkeypatch.setattr("r4.client.Client", lambda: client)
    with pytest.raises(APIError) as caught:
        _handle(job_cli.JobCommand(), "job", "describe", "job-1")
    assert (f"asked site 'b' ({B})" in str(caught.value)) is named


def test_trigger_uploads_and_runs_at_the_default_venue(monkeypatch, tmp_path, capsys) -> None:
    """``--data`` puts the files where the run reads them."""
    sent: list[str] = []

    class Files:
        def __init__(self) -> None:
            sent.append(f"files {get_config().gateway_url}")

    def prepare(*_args: Any, **_kwargs: Any) -> Any:
        workflow_cli.workflow_setup.FilesClient()
        return object()

    def trigger(wf: Any, **_kwargs: Any) -> Any:
        sent.append(f"run {wf._parent.config.gateway_url}")
        return SimpleNamespace(execution_id="run-1", status="queued", error=None)

    monkeypatch.setattr(workflow_cli.workflow_setup, "FilesClient", Files)
    monkeypatch.setattr(workflow_cli.workflow_setup, "prepare", prepare)
    monkeypatch.setattr(workflow_cli.workflow_setup, "registered_manifest", lambda *_args: {})
    monkeypatch.setattr("r4.workflows.WorkflowClient.trigger", trigger)
    monkeypatch.setattr(workflow_cli, "_status_to_dict", vars)

    argv = ["trigger", "demo", "--data", str(tmp_path), "--json"]
    assert _handle(workflow_cli.WorkflowCommand(), "workflow", *argv) == 0

    assert sent == [f"files {B}", f"run {B}"]
    assert json.loads(capsys.readouterr().out)["execution_id"] == "run-1"
