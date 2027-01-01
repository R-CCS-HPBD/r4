"""Route workflow reads and cancellation through one named site (D-37)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from r4_contracts.workflows import WorkflowResult, WorkflowStatus

from r4._cli import workflow as cli
from r4.source import Source

HOME_URL = "https://home.example"
REMOTE_URL = "https://remote.example"


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", *argv])


def _remote_source() -> Source:
    return Source(
        name="remote",
        kind="platform",
        url=REMOTE_URL,
        api_key="remote-test-key",
        default_model="remote-model",
    )


def _base_config() -> SimpleNamespace:
    return SimpleNamespace(
        gateway_url=HOME_URL,
        api_key="home-test-key",
        model="home-model",
        bound_source=None,
    )


def _workflow(command: str) -> MagicMock:
    wf = MagicMock()
    if command == "status":
        status = WorkflowStatus(execution_id="run-1", workflow_name="demo", status="running")
        wf.status_with_detail.return_value = (status, {"execution_id": "run-1"})
    elif command == "results":
        wf.get_results.return_value = WorkflowResult(
            execution_id="run-1", workflow_name="demo", status="succeeded"
        )
        wf.get_result_manifest.return_value = {"execution_id": "run-1", "outputs": []}
    elif command == "manifest":
        wf.get_result_manifest.return_value = {"execution_id": "run-1", "outputs": []}
    elif command == "outputs":
        wf.get_outputs.return_value = {"execution_id": "run-1", "outputs": []}
    else:
        wf.cancel.return_value = True
    return wf


def _install_routing_fakes(monkeypatch: pytest.MonkeyPatch) -> tuple[MagicMock, MagicMock]:
    base = _base_config()
    source = _remote_source()
    routed = SimpleNamespace(
        gateway_url=REMOTE_URL,
        api_key="remote-test-key",
        model="remote-model",
        bound_source="remote",
    )
    get_config = MagicMock(return_value=base)
    site_sources = MagicMock(return_value=[(source, False)])
    config_for_source = MagicMock(return_value=routed)
    clients: list[SimpleNamespace] = []

    def make_client(*, config):
        client = SimpleNamespace(config=config, workflows=MagicMock())
        clients.append(client)
        return client

    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.config.get_config", get_config)
    monkeypatch.setattr("r4.sites.site_sources", site_sources)
    monkeypatch.setattr("r4.source_context.config_for_source", config_for_source)
    monkeypatch.setattr("r4.client.Client", make_client)
    return get_config, config_for_source


def _run_explicit_site(
    monkeypatch: pytest.MonkeyPatch, command: str, capsys: pytest.CaptureFixture[str]
) -> tuple[MagicMock, MagicMock, MagicMock, str]:
    get_config, config_for_source = _install_routing_fakes(monkeypatch)
    wf = _workflow(command)
    client = SimpleNamespace(workflows=wf)
    monkeypatch.setattr("r4.client.Client", MagicMock(return_value=client))

    argv = [command, "run-1", "--site", "remote"]
    if command != "cancel":
        argv.append("--json")
    assert cli.WorkflowCommand().handle(_parse(*argv)) == 0

    get_config.assert_called_once_with()
    config_for_source.assert_called_once()
    source, base = config_for_source.call_args.args
    assert (source.name, source.url, source.api_key) == ("remote", REMOTE_URL, "remote-test-key")
    assert base.gateway_url == HOME_URL
    return get_config, config_for_source, wf, capsys.readouterr().out


@pytest.mark.parametrize("command", ["status", "results", "cancel"])
def test_explicit_site_uses_registered_url_and_credentials(
    monkeypatch: pytest.MonkeyPatch, command: str, capsys: pytest.CaptureFixture[str]
) -> None:
    get_config, config_for_source, wf, output = _run_explicit_site(monkeypatch, command, capsys)

    if command == "status":
        wf.status_with_detail.assert_called_once_with("run-1")
        assert json.loads(output)["execution_id"] == "run-1"
    elif command == "results":
        wf.get_results.assert_called_once_with("run-1")
        wf.get_result_manifest.assert_called_once_with("run-1")
        assert json.loads(output)["execution_id"] == "run-1"
    else:
        wf.cancel.assert_called_once_with("run-1")
        assert output == "run-1: Cancel requested.\n"  # ADR-139 D-5: no state, no claim


@pytest.mark.parametrize("command", ["manifest", "outputs"])
def test_result_commands_explicit_site_use_registered_url_and_credentials(
    monkeypatch: pytest.MonkeyPatch, command: str, capsys: pytest.CaptureFixture[str]
) -> None:
    _get_config, _config_for_source, wf, output = _run_explicit_site(monkeypatch, command, capsys)

    request = wf.get_result_manifest if command == "manifest" else wf.get_outputs
    request.assert_called_once_with("run-1")
    assert json.loads(output)["execution_id"] == "run-1"

    make_client = MagicMock()
    monkeypatch.setattr("r4.client.Client", make_client)
    with pytest.raises(SystemExit) as exc_info:
        cli.WorkflowCommand().handle(_parse(command, "run-1", "--site", "missing"))

    assert exc_info.value.code == 1
    make_client.assert_not_called()
    assert "unknown site 'missing'" in capsys.readouterr().err


@pytest.mark.parametrize("command", ["status", "results", "manifest", "outputs", "cancel"])
def test_default_site_keeps_existing_client_construction(
    monkeypatch: pytest.MonkeyPatch, command: str, capsys: pytest.CaptureFixture[str]
) -> None:
    wf = _workflow(command)
    client = SimpleNamespace(workflows=wf)
    make_client = MagicMock(return_value=client)
    site_sources = MagicMock()
    config_for_source = MagicMock()
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", make_client)
    monkeypatch.setattr("r4.config.get_config", MagicMock(return_value=_base_config()))
    monkeypatch.setattr("r4.sites.site_sources", site_sources)
    monkeypatch.setattr("r4.source_context.config_for_source", config_for_source)

    argv = [command, "run-1"] + (["--json"] if command != "cancel" else [])
    assert cli.WorkflowCommand().handle(_parse(*argv)) == 0

    make_client.assert_called_once_with()
    site_sources.assert_not_called()
    config_for_source.assert_not_called()
    if command == "status":
        wf.status_with_detail.assert_called_once_with("run-1")

    elif command == "results":
        wf.get_results.assert_called_once_with("run-1")
    elif command == "manifest":
        wf.get_result_manifest.assert_called_once_with("run-1")
    elif command == "outputs":
        wf.get_outputs.assert_called_once_with("run-1")
    else:
        wf.cancel.assert_called_once_with("run-1")


@pytest.mark.parametrize("venue", [None, "frontend"])
def test_non_cluster_session_venue_keeps_existing_client_construction(
    monkeypatch: pytest.MonkeyPatch, venue: str | None
) -> None:
    wf = _workflow("status")
    make_client = MagicMock(return_value=SimpleNamespace(workflows=wf))
    base = _base_config()
    base.profile = "login-profile"
    profile_store = MagicMock()
    profile_store.load.return_value = {"session_default_venue": venue} if venue else {}
    site_sources = MagicMock()
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", make_client)
    monkeypatch.setattr("r4.config.get_config", MagicMock(return_value=base))
    monkeypatch.setattr("r4.config.ProfileConfigStore", MagicMock(return_value=profile_store))
    monkeypatch.setattr("r4.sites.site_sources", site_sources)

    assert cli.WorkflowCommand().handle(_parse("status", "run-1", "--json")) == 0

    make_client.assert_called_once_with()
    profile_store.load.assert_called_once_with("login-profile")
    site_sources.assert_not_called()


@pytest.mark.parametrize("command", ["status", "results", "manifest", "outputs", "cancel"])
def test_default_site_uses_login_session_venue(
    monkeypatch: pytest.MonkeyPatch, command: str, capsys: pytest.CaptureFixture[str]
) -> None:
    get_config, config_for_source = _install_routing_fakes(monkeypatch)
    get_config.return_value.profile = "login-profile"
    profile_store = MagicMock()
    profile_store.load.return_value = {"session_default_venue": "cluster:remote"}
    monkeypatch.setattr("r4.config.ProfileConfigStore", MagicMock(return_value=profile_store))
    wf = _workflow(command)
    make_client = MagicMock(return_value=SimpleNamespace(workflows=wf))
    monkeypatch.setattr("r4.client.Client", make_client)

    argv = [command, "run-1"] + (["--json"] if command != "cancel" else [])
    assert cli.WorkflowCommand().handle(_parse(*argv)) == 0

    profile_store.load.assert_called_once_with("login-profile")
    get_config.assert_called_once_with()
    config_for_source.assert_called_once()
    source, base = config_for_source.call_args.args
    assert source.name == "remote"
    assert base is get_config.return_value
    make_client.assert_called_once_with(config=config_for_source.return_value)
    capsys.readouterr()


def test_explicit_site_overrides_login_session_venue(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    get_config, config_for_source = _install_routing_fakes(monkeypatch)
    get_config.return_value.profile = "login-profile"
    profile_store = MagicMock()
    profile_store.load.return_value = {"session_default_venue": "cluster:remote"}
    other = Source(
        name="other",
        kind="platform",
        url="https://other.example",
        api_key="other-test-key",
        default_model="other-model",
    )
    monkeypatch.setattr("r4.config.ProfileConfigStore", MagicMock(return_value=profile_store))
    monkeypatch.setattr(
        "r4.sites.site_sources", MagicMock(return_value=[(other, False), (_remote_source(), False)])
    )
    wf = _workflow("status")
    make_client = MagicMock(return_value=SimpleNamespace(workflows=wf))
    monkeypatch.setattr("r4.client.Client", make_client)

    assert cli.WorkflowCommand().handle(_parse("status", "run-1", "--site", "other", "--json")) == 0

    profile_store.load.assert_not_called()
    assert config_for_source.call_args.args[0].name == "other"
    make_client.assert_called_once_with(config=config_for_source.return_value)
    capsys.readouterr()


def test_manifest_download_uses_the_selected_site_client(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _get_config, _config_for_source, wf, _output = _run_explicit_site(
        monkeypatch, "manifest", capsys
    )

    assert (
        cli.WorkflowCommand().handle(
            _parse("manifest", "run-1", "--site", "remote", "--download", "results")
        )
        == 0
    )

    wf.download_result_outputs.assert_called_once()
    assert wf.download_result_outputs.call_args.args[:2] == ("run-1", cli.Path("results"))


def test_explicit_site_preserves_default_platform_and_model_source(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    get_config, _config_for_source, _wf, _output = _run_explicit_site(monkeypatch, "cancel", capsys)
    base = get_config.return_value
    before = (base.gateway_url, base.api_key, base.model, base.bound_source)

    assert cli.WorkflowCommand().handle(_parse("cancel", "run-2", "--site", "remote")) == 0

    assert (base.gateway_url, base.api_key, base.model, base.bound_source) == before
    assert get_config.call_count == 2


def test_execution_id_is_not_parsed_again_at_the_client_boundary(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _get_config, _config_for_source, wf, _output = _run_explicit_site(monkeypatch, "cancel", capsys)
    wf.cancel.reset_mock()

    assert cli.WorkflowCommand().handle(_parse("cancel", "run-1@remote", "--site", "remote")) == 0

    wf.cancel.assert_called_once_with("run-1@remote")


def test_trigger_site_keeps_its_existing_gated_client_flow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The read-routing factory must not intercept trigger's existing --site."""
    wf = MagicMock()
    make_client = MagicMock(return_value=SimpleNamespace(workflows=wf))
    site_sources = MagicMock(return_value=[(_remote_source(), False)])
    config_for_source = MagicMock()
    gated = MagicMock(return_value=0)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", make_client)
    monkeypatch.setattr("r4.config.get_config", MagicMock(return_value=_base_config()))
    monkeypatch.setattr("r4.sites.site_sources", site_sources)
    monkeypatch.setattr("r4.source_context.config_for_source", config_for_source)
    monkeypatch.setattr(cli, "_run_setup", lambda *_args: None)
    monkeypatch.setattr(cli, "_cmd_trigger_gated", gated)

    assert cli.WorkflowCommand().handle(_parse("trigger", "demo", "--site", "remote")) == 0

    make_client.assert_called_once_with()
    site_sources.assert_not_called()
    config_for_source.assert_not_called()
    gated.assert_called_once()
    assert gated.call_args.args[0] is wf
    assert gated.call_args.args[3] == "remote"


def test_unknown_site_is_refused_without_constructing_a_client(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _install_routing_fakes(monkeypatch)
    make_client = MagicMock()
    monkeypatch.setattr("r4.client.Client", make_client)

    with pytest.raises(SystemExit) as exc_info:
        cli.WorkflowCommand().handle(_parse("status", "run-1", "--site", "missing"))

    assert exc_info.value.code == 1
    make_client.assert_not_called()
    assert "unknown site 'missing'" in capsys.readouterr().err
