"""ADR-129 wave E2: ``--effort`` on ``r4 worker run``, ``r4 -p`` and ``r4 chat``.

A level is checked against the route and the model's catalog entry before
anything is sent; ``default`` sends no key; a value is never dropped silently.
"""

from __future__ import annotations

import json
from argparse import Namespace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import jsonschema
import pytest
from worker_fakes import Harness, make_repo, worker_cli

from r4 import cli, model_effort, workers
from r4._cli import chat as chat_cli
from r4._http import HTTPCore
from r4.client import Client
from r4.companion import ui
from r4.companion.agent import ResearchCompanion
from r4.config import Config
from r4.errors import APIError, R4Error
from r4.source import Source, get_source_store

_SCHEMAS = Path(__file__).parents[2] / "contracts" / "worker" / "v1"
KIMI = {"id": "kimi", "supports_reasoning_effort": True, "reasoning_effort_levels": ["low", "high"]}
PLAIN = {"id": "plain", "supports_reasoning_effort": False}


class FakeClient:
    """The two questions ``settle`` asks, and what ``r4 chat`` sends."""

    def __init__(self, *entries: dict[str, Any], honours: bool = True) -> None:
        self.config = SimpleNamespace(model="kimi")
        self.entries = {entry["id"]: entry for entry in entries}
        self.honours = honours
        self.sent: list[dict[str, Any]] = []

    def honours_reasoning_effort(self, _model: str) -> bool:
        return self.honours

    def model_entry(self, model: str) -> dict[str, Any] | None:
        return self.entries.get(model)

    def chat(self, _message: str, **kwargs: Any) -> Any:
        self.sent.append(kwargs)
        return ["ok"] if kwargs.get("stream") else SimpleNamespace(content="ok")


@pytest.fixture(autouse=True)
def _clean(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("R4_COMPANION_REASONING_EFFORT", raising=False)


# ── the check ──────────────────────────────────────────────────────────────


def test_a_listed_level_is_sent_and_default_sends_nothing() -> None:
    client = FakeClient(KIMI)
    assert model_effort.settle(client, "kimi", " high ") == ("high", "")
    assert model_effort.settle(client, "kimi", "default") == ("", "")


def test_an_unknown_model_gets_the_notice() -> None:
    value, notice = model_effort.settle(FakeClient(), "house", "max")
    assert value == "max"
    assert "not known to be honoured by house" in notice


@pytest.mark.parametrize(
    ("model", "honours", "reason"),
    [
        ("kimi", True, "accepts reasoning effort low, high"),
        ("plain", True, "does not support"),
        ("kimi", False, "route of kimi does not send"),
    ],
)
def test_a_value_that_cannot_be_sent_is_refused(model: str, honours: bool, reason: str) -> None:
    client = FakeClient(KIMI, PLAIN, honours=honours)
    with pytest.raises(model_effort.EffortRefused, match=reason):
        model_effort.settle(client, model, "max")


def test_a_default_the_model_cannot_take_is_left_out_with_a_notice(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "max")
    value, notice = model_effort.effective(FakeClient(KIMI), "kimi", None)
    assert value == ""
    assert "not sent" in notice and "low, high" in notice


def test_an_agent_told_default_ignores_the_environment(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "high")
    client = SimpleNamespace(_config=SimpleNamespace(model="kimi"))
    assert ResearchCompanion(client, model="kimi").sent_reasoning_effort() == "high"
    told = ResearchCompanion(client, model="kimi", reasoning_effort="default")
    assert "reasoning_effort" not in told._sampling()


# ── the catalog entry ──────────────────────────────────────────────────────


@pytest.fixture
def catalog(monkeypatch) -> list[str]:
    """Every model list answers with ``KIMI``; the URLs asked."""

    class _Asked(list):
        listed = [PLAIN, KIMI]

    asked = _Asked()

    def get(_self, url, **_kwargs):
        asked.append(url)
        if "down.test" in url:
            raise APIError("down", status_code=503)
        return {"data": asked.listed}

    monkeypatch.setattr(HTTPCore, "get", get)
    for name in ("far", "down"):
        get_source_store().add(Source(name=name, kind="public", url=f"https://{name}.test/v1"))
    return asked


def test_the_entry_comes_from_the_source_the_model_names(catalog: list[str]) -> None:
    client = Client(config=Config(model="other"))
    assert client.model_entry("kimi@far") == KIMI
    assert catalog == ["https://far.test/v1/models"]
    assert client.model_entry("absent@far") is None
    with pytest.raises(APIError):  # not the same as "not listed"
        client.model_entry("kimi@down")


def test_the_platforms_entry_of_a_site_model(catalog: list[str]) -> None:
    client = Client(config=Config(model="other", gateway_url="https://gw.test"))
    client._is_umrs_direct = False
    with_variant = {"id": "kimi-h200", "catalog_model": "kimi"}
    assert client.platform_model_entry("kimi@site") == KIMI
    assert client.platform_model_entry("absent@site") is None
    catalog.listed = [with_variant]
    assert client.platform_model_entry("kimi@site") == with_variant
    with pytest.raises(R4Error, match="no platform Gateway"):
        Client(config=Config(model="other", gateway_url="")).platform_model_entry("kimi@site")


def test_an_unread_catalog_is_not_an_unlisted_model(catalog: list[str]) -> None:
    client = Client(config=Config(model="other"))
    with pytest.raises(model_effort.EffortRefused, match="could not be read"):
        model_effort.settle(client, "kimi@down", "none")
    with pytest.raises(model_effort.EffortRefused, match="must be one of"):
        model_effort.settle(client, "absent@far", "none")
    assert model_effort.settle(client, "kimi@down", "high")[0] == "high"


# ── r4 worker run ──────────────────────────────────────────────────────────


@pytest.fixture
def repo(tmp_path: Path, monkeypatch) -> Path:
    root = make_repo(tmp_path / "repo")
    monkeypatch.chdir(root)
    return root


@pytest.fixture
def harness(monkeypatch):
    made = Harness().install(monkeypatch)
    monkeypatch.setattr("r4._cli.worker._client", lambda source: FakeClient(KIMI, PLAIN))

    def opened(client: Any, *_args: Any, **kwargs: Any) -> Any:
        session = made.open()
        session.agent = ResearchCompanion(client, model=kwargs["model"])
        return session

    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", opened)
    yield made
    made.release()


@pytest.fixture
def run(tmp_path: Path, repo: Path, harness: Harness):
    task = tmp_path / "task.md"
    task.write_text("Look at a.txt.\n")

    def looked(session: Any, prompt: str) -> str:
        session.agent.round_messages = [{"role": "user", "content": prompt}]
        return "looked"

    harness.script = looked

    def go(task_id: str, *argv: str, model: str = "kimi") -> int:
        harness_argv = ("--task-file", str(task), "--id", task_id, "--model", model)
        return worker_cli("run", *harness_argv, *argv)

    return go


def _recorded(repo: Path, task_id: str) -> tuple[Any, Any]:
    """``effort`` of the task and of the report, both valid documents."""
    found = []
    for name in ("task", "report"):
        document = json.loads((workers.record_dir(repo, task_id) / f"{name}.json").read_text())
        jsonschema.validate(document, json.loads((_SCHEMAS / f"{name}.schema.json").read_text()))
        found.append(document["effort"])
    return found[0], found[1]


def test_the_worker_sends_and_records_the_effort(repo: Path, harness: Harness, run) -> None:
    assert run("t1", "--effort", "high") == 0
    assert harness.session.agent.reasoning_effort == "high"
    assert _recorded(repo, "t1") == ("high", "high")


def test_the_worker_records_the_environments_default(repo: Path, run, monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "low")
    run("t1")
    run("t2", "--effort", "default")
    assert _recorded(repo, "t1") == ("low", "low")
    assert _recorded(repo, "t2") == (None, None)


def test_the_report_says_when_the_server_refused_the_field(
    repo: Path, harness: Harness, run
) -> None:
    def refused(session: Any, _prompt: str) -> str:
        session.agent.sent_reasoning_effort = lambda: None
        return "done"

    harness.script = refused
    run("t1", "--effort", "high")
    assert _recorded(repo, "t1") == ("high", None)


def test_a_refused_level_starts_nothing(repo: Path, harness: Harness, run, capsys) -> None:
    assert run("t1", "--effort", "max") == 2
    assert "low, high" in capsys.readouterr().err
    assert harness.sessions == []
    assert not workers.record_dir(repo, "t1").exists()


def test_continue_keeps_the_recorded_effort_unless_one_is_given(repo: Path, run, monkeypatch):
    run("t1", "--effort", "high")
    run("t2", "--continue", "t1")
    run("t3", "--continue", "t2", "--effort", "default")
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "low")
    run("t4", "--continue", "t3")
    assert [_recorded(repo, name)[0] for name in ("t2", "t3", "t4")] == ["high", None, None]


def test_a_kept_effort_the_new_model_refuses_names_its_task(run, capsys) -> None:
    run("t1", "--effort", "high")
    assert run("t2", "--continue", "t1", model="plain") == 2
    assert "kept from task t1; give --effort" in capsys.readouterr().err


def _store_defaults(efforts: dict[str, str]) -> None:
    path = model_effort.efforts_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(efforts))


@pytest.mark.parametrize(
    ("defaults", "model", "lead", "child"),
    [
        ({"*/kimi": "high"}, "kimi", "high", None),
        ({"*/svc-fast": "low"}, "kimi", None, "low"),
        ({"*/kimi": "high", "*/svc-fast": "low"}, "kimi", "high", "low"),
        ({"*/plain": "high", "*/svc-fast": "low"}, "plain", None, "low"),
    ],
)
def test_a_default_stays_with_its_model(
    harness: Harness, run, monkeypatch, defaults, model: str, lead: Any, child: Any
) -> None:
    monkeypatch.setattr("r4.companion.agent._fast_role_model", lambda _client: "svc-fast")
    _store_defaults(defaults)
    assert run("t1", model=model) == 0
    agent = harness.session.agent
    assert agent._sampling().get("reasoning_effort") == lead
    assert agent._new_subagent()._sampling().get("reasoning_effort") == child
    assert agent._new_subagent(model)._sampling().get("reasoning_effort") == lead


def test_an_asked_effort_reaches_the_sub_agents(harness: Harness, run) -> None:
    _store_defaults({"*/svc-fast": "low"})
    run("t1", "--effort", "high")
    assert harness.session.agent._new_subagent("svc-fast").sent_reasoning_effort() == "high"


def test_continue_keeps_a_default_only_for_its_model(repo: Path, run, capsys) -> None:
    _store_defaults({"*/kimi": "high", "*/plain": "low"})
    run("t1")
    _store_defaults({"*/kimi": "low"})
    assert run("t2", "--continue", "t1") == 0
    assert run("t3", "--continue", "t2", model="plain") == 0
    assert run("t4", "--continue", "t3", model="kimi") == 0
    assert [_recorded(repo, name)[0] for name in ("t2", "t3", "t4")] == ["high", None, "low"]


def test_a_kept_default_its_model_no_longer_takes_is_left_out(
    repo: Path, run, monkeypatch, capsys
) -> None:
    _store_defaults({"*/kimi": "high"})
    run("t1")
    only_low = {**KIMI, "reasoning_effort_levels": ["low"]}
    monkeypatch.setattr("r4._cli.worker._client", lambda _source: FakeClient(only_low))
    assert run("t2", "--continue", "t1") == 0
    assert "Default reasoning effort not sent" in capsys.readouterr().err
    assert _recorded(repo, "t2") == (None, None)


def test_the_task_says_where_the_effort_came_from(repo: Path, run) -> None:
    _store_defaults({"*/kimi": "high"})
    run("t1")
    run("t2", "--effort", "high")
    run("t3", "--continue", "t2")
    run("t4", "--continue", "t1")
    came_from = [workers.load_task(repo, name)["effort_from"] for name in ("t1", "t2", "t3", "t4")]
    assert came_from == ["default", "asked", "asked", "default"]


# ── r4 -p ──────────────────────────────────────────────────────────────────


@pytest.fixture
def one_shot(harness: Harness, monkeypatch):
    """``r4 -p hello --effort LEVEL`` on a stub session of ``FakeClient``."""
    client = FakeClient(KIMI)

    def opened(*_args: Any, **_kwargs: Any) -> Any:
        session = harness.open()
        session.client = client
        session.agent._effective_model = lambda: "kimi"
        return session

    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", opened)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(cli, "_discover_tui_route", lambda _args, _model: None)

    def go(*argv: str) -> int:
        parser = cli._build_parser()
        with pytest.raises(SystemExit) as ended:
            cli._run_parsed(parser.parse_args([*argv]), parser)
        return int(ended.value.code or 0)

    return go


def test_the_one_shot_prompt_sends_it(one_shot, harness: Harness) -> None:
    assert one_shot("-p", "hello", "--effort", "high") == 0
    assert harness.session.agent.reasoning_effort == "high"


def test_the_one_shot_prompt_is_not_sent_when_refused(one_shot, harness, capsys) -> None:
    assert one_shot("-p", "hello", "--effort", "max") == 1
    assert "low, high" in capsys.readouterr().err
    assert (harness.session.prompts, harness.saved) == ([], [])


def test_without_a_prompt_the_flag_is_refused(one_shot, monkeypatch, capsys) -> None:
    monkeypatch.setattr(ui, "launch", lambda **_kw: pytest.fail("the console started"))
    assert one_shot("--effort", "high") == 2
    assert one_shot("--effort", "high", "chat", "hi") == 2
    err = capsys.readouterr().err
    assert "needs -p PROMPT" in err and "after the command" in err


# ── r4 chat ────────────────────────────────────────────────────────────────


@pytest.fixture
def chat(monkeypatch):
    client = FakeClient(KIMI)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(chat_cli, "_chat_discover_source", lambda _args: None)

    def go(*argv: str) -> list[dict[str, Any]]:
        chat_cli.cmd_chat(cli._build_parser().parse_args(["chat", *argv]))
        return client.sent

    return go


@pytest.mark.parametrize("stream", [(), ("--stream",)])
def test_chat_sends_it(chat, stream: tuple[str, ...]) -> None:
    assert chat("hi", "--effort", "low", *stream)[-1]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in chat("hi", "--effort", "default", *stream)[-1]


def test_chat_refuses_an_unlisted_level_and_the_console(chat, monkeypatch, capsys) -> None:
    monkeypatch.setattr(chat_cli, "_launch_companion", lambda *_a: pytest.fail("console started"))
    for argv in (
        ("hi", "--effort", "max"),
        ("--companion", "--effort", "low"),
        ("-i", "--effort", "low"),
    ):
        with pytest.raises(SystemExit):
            chat(*argv)
    err = capsys.readouterr().err
    assert "low, high" in err and err.count("in the console, use /effort LEVEL") == 2


class RejectingClient(FakeClient):
    """A server that answers HTTP 400 to any request naming ``field``."""

    def __init__(self, field: str) -> None:
        super().__init__()
        self.field = field

    def _reply(self, kwargs: dict[str, Any]) -> Any:
        """What a real stream does: the refusal comes on the first read."""
        if self.field in kwargs:
            raise APIError("Bad request", status_code=400, response_body=f"unknown: {self.field}")
        yield "ok"

    def chat(self, _message: Any, **kwargs: Any) -> Any:
        self.sent.append(kwargs)
        reply = self._reply(kwargs)
        return reply if kwargs.get("stream") else SimpleNamespace(content="".join(reply))

    chat_completion = chat


@pytest.fixture
def rejecting(monkeypatch):
    """``r4 chat`` with a configured default, on a server that rejects ``field``."""
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "high")
    monkeypatch.setattr(chat_cli, "_chat_discover_source", lambda _args: None)

    def go(field: str, *argv: str) -> list[Any]:
        client = RejectingClient(field)
        monkeypatch.setattr("r4.client.Client", lambda: client)
        try:
            chat_cli.cmd_chat(cli._build_parser().parse_args(["chat", *argv]))
        finally:
            sent = [body.get("reasoning_effort") for body in client.sent]
        return sent

    return go


@pytest.mark.parametrize("stream", [(), ("--stream",)])
def test_chat_drops_a_field_the_server_rejects(rejecting, capsys, stream) -> None:
    assert rejecting("reasoning_effort", "hi", *stream) == ["high", None]
    out, err = capsys.readouterr()
    assert out.strip() == "ok"
    assert err.count("rejected reasoning effort 'high'") == 1


@pytest.mark.parametrize("stream", [(), ("--stream",)])
def test_chat_does_not_retry_another_refusal(rejecting, stream) -> None:
    with pytest.raises(APIError):
        rejecting("temperature", "hi", *stream)


@pytest.mark.parametrize("stream", [(), ("--stream",)])
def test_the_legacy_loop_is_told_once(rejecting, monkeypatch, capsys, stream) -> None:
    monkeypatch.setenv("R4_CHAT_LEGACY", "1")
    lines = iter(["one", "two", "/quit"])
    monkeypatch.setattr("builtins.input", lambda _prompt: next(lines))
    assert rejecting("reasoning_effort", "-i", *stream) == ["high", None, None]
    assert capsys.readouterr().err.count("rejected reasoning effort") == 1


def test_the_client_puts_it_in_the_body_only_when_set(monkeypatch) -> None:
    client = Client(config=Config(model="kimi"))
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(client, "_request", lambda payload, **_kw: sent.append(payload))
    client.chat("hi")
    client.chat("hi", reasoning_effort="high")
    assert [body.get("reasoning_effort") for body in sent] == [None, "high"]
    assert "reasoning_effort" not in sent[0]


def test_a_legacy_chat_namespace_without_the_flag_sends_nothing() -> None:
    args = Namespace(model=None)
    chat_cli._settle_effort(FakeClient(KIMI), args)
    assert chat_cli._effort_field(args) == {}
