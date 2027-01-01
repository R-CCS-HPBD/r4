"""ADR-129 wave E4: ``/effort``, the session's own reasoning effort.

What the user set for the session wins over the model's default, that over the
environment; it is stored with the session, follows it to a remote worker and
to the teams it starts, and never reaches a model that does not take it.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest
from test_effort_entry_points import KIMI, PLAIN
from test_venue_parity_bridge import _PutClient, _settings_puts, _store
from test_venue_parity_worker import QuestionRail, RealPermsSession, _worker

from r4 import model_effort
from r4.companion import session_effort
from r4.companion.acp_session import load_companion_acp_session
from r4.companion.agent_settings import apply_agent_settings
from r4.companion.ui.bridge_server import CompanionBridgeServer, _thread_host_usage_hooks
from r4.companion.ui.repl import open_cli_session
from r4.errors import APIError, ConfigurationError

DEEP = {"id": "deep", "supports_reasoning_effort": True, "reasoning_effort_levels": ["high", "max"]}


class EffortClient(_PutClient):
    """The bridge's fake client, with a model catalog."""

    def __init__(self) -> None:
        super().__init__()
        self.entries = {entry["id"]: entry for entry in (KIMI, PLAIN, DEEP)}
        self.entries["deep@site"] = DEEP
        self.asked: list[str] = []

    def honours_reasoning_effort(self, model: str) -> bool:
        if model.endswith("@gone"):
            raise ConfigurationError("source 'gone' is not registered")
        return not model.endswith("@ollama")

    def drops_reasoning_effort(self, model: str) -> bool:
        return not self.honours_reasoning_effort(model)

    def model_entry(self, model: str) -> dict[str, Any] | None:
        self.asked.append(model)
        return self.entries.get(model)

    def platform_model_entry(self, model: str) -> dict[str, Any] | None:
        return self.entries.get(model.partition("@")[0])


@pytest.fixture(autouse=True)
def _clean(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("R4_COMPANION_DB", str(tmp_path / "sessions.db"))
    monkeypatch.delenv("R4_COMPANION_REASONING_EFFORT", raising=False)


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    """``bridge(venue=, model=)``: a server on a session with a model catalog."""

    def make(venue: str = "local", model: str = "kimi") -> Any:
        client = EffortClient()
        server = CompanionBridgeServer(client=client, store=_store(tmp_path, monkeypatch))
        server._session = server._open_session(
            session_id=None, explicit_model=model, skill=None, system_prompt=None, venue=venue
        )
        server._configure_session(server._session)
        return server

    return make


def _requests(server: Any) -> Any:
    """The effort field of the session's next request."""
    return server.session.agent._sampling().get("reasoning_effort")


def _journal_answers(server: Any, **payload: Any) -> None:
    """The journal has this session: as the local copy, or as ``payload``."""
    session = server.session
    row = {"id": session.session_id, "updated_at": session.updated_at, **payload}
    server.client.get_answers[f"/companion/sessions/{session.session_id}"] = {
        "session_id": session.session_id,
        "updated_at": row["updated_at"],
        "payload": json.dumps(row),
    }


# ── the bridge verb ────────────────────────────────────────────────────────


def test_a_level_is_sent_shown_and_kept_on_resume(bridge) -> None:
    server = bridge()
    reply = server.set_reasoning_effort({"effort": "high"})
    assert (reply["effort"], reply["asked"], reply["model"]) == ("high", "high", "kimi")
    assert reply["message"] == "effort: high to kimi (this session)"
    assert reply["state"]["session"]["reasoning_effort"] == "high" == _requests(server)

    server.client.asked.clear()
    resumed = server.load_session({"session_id": server.session.session_id})
    assert resumed["session"]["reasoning_effort"] == "high" == _requests(server)
    assert server.client.asked == []  # the same model: nothing to look up


def test_the_session_wins_then_the_models_default_then_the_environment(bridge, monkeypatch):
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "low")
    server = bridge()
    assert _requests(server) == "low"
    model_effort.efforts_path().parent.mkdir(parents=True, exist_ok=True)
    model_effort.efforts_path().write_text('{"*/kimi": "max"}')
    read = server.set_reasoning_effort({})
    assert (read["effort"], read["asked"]) == ("max", None) and _requests(server) == "max"
    server.set_reasoning_effort({"effort": "high"})
    assert _requests(server) == "high"
    none = server.set_reasoning_effort({"effort": "default"})
    assert (none["effort"], none["asked"]) == ("", "") and _requests(server) is None
    server.load_session({"session_id": server.session.session_id})
    assert _requests(server) is None  # "none" is a choice too: kept on resume
    server.set_reasoning_effort({"effort": "unset"})
    assert _requests(server) == "max"


@pytest.mark.parametrize(
    ("model", "levels", "listed"),
    [
        ("kimi", ["low", "high"], True),
        ("plain", [], True),
        ("x@ollama", [], True),
        ("house", list(model_effort.VOCABULARY), False),
        ("deep@site", ["high", "max"], True),
    ],
)
def test_a_read_has_the_levels_the_model_takes(bridge, model, levels, listed) -> None:
    read = bridge(model=model).set_reasoning_effort({})
    assert (read["levels"], read["levels_listed"]) == (levels, listed)


def test_site_model_effort_uses_the_rail_routed_model_entry() -> None:
    """Site metadata, not the platform's same-named entry, decides effort."""

    class MetadataClient:
        def __init__(
            self, site_entry: dict[str, Any] | None, platform_entry: dict[str, Any]
        ) -> None:
            self.site_entry = site_entry
            self.platform_entry = platform_entry
            self.calls: list[tuple[str, str]] = []

        def model_entry(self, model: str) -> dict[str, Any] | None:
            self.calls.append(("model_entry", model))
            return self.site_entry

        def platform_model_entry(self, model: str) -> dict[str, Any] | None:
            self.calls.append(("platform_model_entry", model))
            return self.platform_entry

    site = {
        "id": "model@site",
        "supports_reasoning_effort": True,
        "reasoning_effort_levels": ["high"],
    }
    platform = {
        "id": "model",
        "supports_reasoning_effort": True,
        "reasoning_effort_levels": ["low"],
    }
    client = MetadataClient(site, platform)
    session = SimpleNamespace(client=client, agent=SimpleNamespace(model="model@site"))
    assert session_effort._check(session, "high") == ("high", "")
    assert client.calls == [("model_entry", "model@site")]

    platform_only = MetadataClient(None, site)
    session = SimpleNamespace(client=platform_only, agent=SimpleNamespace(model="model@site"))
    value, notice = session_effort._check(session, "high")
    assert value == "high" and "not known to be honoured" in notice
    assert platform_only.calls == [("model_entry", "model@site")]


@pytest.mark.parametrize(
    ("model", "word"),
    [
        ("kimi", "max"),
        ("plain", "low"),
        ("x@ollama", "low"),
        ("house", "loud"),
        ("deep@site", "low"),
    ],
)
def test_a_level_that_cannot_be_sent_changes_nothing(bridge, model, word) -> None:
    server = bridge(model=model)
    server.set_reasoning_effort({"effort": "default"})
    answer = server.handle_request(
        {"id": 1, "method": "set_reasoning_effort", "params": {"effort": word}}
    )
    assert answer["ok"] is False
    assert session_effort.asked(server.session) == ""


def test_a_model_the_catalog_does_not_know_gets_the_notice(bridge) -> None:
    message = bridge(model="house").set_reasoning_effort({"effort": "max"})["message"]
    assert "max to house" in message and "not known to be honoured by house" in message


def test_setting_it_again_tries_again_after_a_servers_refusal(bridge) -> None:
    server = bridge()
    server.set_reasoning_effort({"effort": "high"})
    server.session.agent._reasoning_effort_refused = True
    assert "rejected 'high'" in server.set_reasoning_effort({})["message"]
    server.set_interaction_mode({"mode": "plan"})  # another setting is not a second try
    assert _requests(server) is None
    server.set_reasoning_effort({"effort": "high"})
    assert _requests(server) == "high"


def test_a_default_the_route_drops_is_not_shown_as_sent(bridge, monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "low")
    server = bridge(model="x@ollama")
    read = server.set_reasoning_effort({})
    assert read["effort"] == "" == read["state"]["session"]["reasoning_effort"]
    assert read["message"] == "effort: none sent to x@ollama; its route does not send 'low'"


def test_what_was_asked_can_be_written_back(bridge) -> None:
    server = bridge()
    for word in ("unset", "default", "high"):
        asked = server.set_reasoning_effort({"effort": word})["asked"]
        assert server.set_reasoning_effort({"effort": asked})["asked"] == asked


# ── another model (D-9) ────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("model", "kept", "notice"),
    [
        ("deep", "high", None),
        ("house", "high", "not known to be honoured by house"),
        ("plain", None, "does not support"),
        ("x@ollama", None, "does not send"),
        ("x@gone", None, "not registered"),
    ],
)
def test_a_model_switch_keeps_only_what_the_new_model_takes(bridge, model, kept, notice) -> None:
    server = bridge()
    server.set_reasoning_effort({"effort": "high"})
    server.session.agent._reasoning_effort_refused = True  # by kimi's server, not the next one
    snapshot = server.set_model({"model": model})
    assert session_effort.asked(server.session) == kept == _requests(server)
    assert notice in snapshot["notice"] if notice else "notice" not in snapshot


def test_the_same_model_again_asks_nothing_and_keeps_a_refusal(bridge) -> None:
    server = bridge()  # the console sets the model before each turn
    server.set_reasoning_effort({"effort": "high"})
    server.session.agent._reasoning_effort_refused = True
    server.client.asked.clear()
    server.set_model({"model": "kimi"})
    assert server.client.asked == [] and _requests(server) is None


@pytest.mark.parametrize("venue", ["local", "frontend"])
def test_a_resume_on_another_model_checks_again(bridge, venue) -> None:
    server = bridge(venue=venue)
    server.set_reasoning_effort({"effort": "high"})
    sid = server.session.session_id
    _journal_answers(server)
    snapshot = server.initialize({"session_id": sid, "model": "plain"})
    assert "not kept for plain" in snapshot["notice"]
    assert snapshot["session"]["reasoning_effort"] == ""
    sent = _settings_puts(server.client, sid)
    assert [doc["reasoning_effort"] for doc in sent] == (["high", None] if venue != "local" else [])


def test_a_remote_resume_checks_the_journals_copy(bridge) -> None:
    server = bridge(venue="frontend")
    sid = server.session.session_id
    meta = {"venue": "frontend", "reasoning_effort": "high", "reasoning_effort_model": "kimi"}
    _journal_answers(
        server, updated_at="2099-01-01T00:00:00+00:00", messages=[], metadata=meta, model="plain"
    )
    snapshot = server.load_session({"session_id": sid})
    assert "not kept for plain" in snapshot["notice"] and "refreshed" in snapshot["notice"]
    assert _settings_puts(server.client, sid)[-1]["reasoning_effort"] is None


# ── remote sessions ────────────────────────────────────────────────────────


def test_a_remote_session_is_sent_what_the_user_set(bridge, monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "low")
    server = bridge(venue="frontend")
    assert server.snapshot()["session"]["reasoning_effort"] == ""  # this machine's default
    for word in ("high", "default", "unset"):
        server.set_reasoning_effort({"effort": word})
    server.set_reasoning_effort({"effort": "high"})
    server.set_model({"model": "plain"})
    sent = _settings_puts(server.client, server.session.session_id)
    assert [doc["reasoning_effort"] for doc in sent] == ["high", "", None, "high", None]


def test_a_push_that_failed_is_said(bridge, monkeypatch) -> None:
    server = bridge(venue="frontend")
    asked = "effort: high asked of the remote session for kimi (an older worker ignores it)"
    lost = "did not get the reasoning effort (APIError: API error: 404)"
    assert server.set_reasoning_effort({"effort": "high"})["message"] == asked
    server.client.put_error = APIError("API error: 404", status_code=404)
    message = server.set_reasoning_effort({"effort": "high"})["message"]
    assert message.startswith(asked) and lost in message
    assert lost in _slash(server, "/effort high")  # the same level again is another try
    assert lost not in _slash(server, "/effort")
    assert lost in server.set_model({"model": "plain"})["notice"]
    _journal_answers(server)
    server.set_reasoning_effort({"effort": "default"})
    assert lost in server.load_session({"session_id": server.session.session_id})["notice"]


def test_another_setting_leaves_a_second_clients_effort_alone(bridge) -> None:
    """The document replaces the stored one; this client's copy has no effort."""
    server = bridge(venue="frontend")
    server.set_write_requires_plan({"enabled": True})
    server.set_reasoning_effort({"effort": "high"})
    server.set_write_requires_plan({"enabled": False})
    server.set_reasoning_effort({"effort": "unset"})
    server.set_write_requires_plan({"enabled": True})  # the worker may not have read it yet
    sent = _settings_puts(server.client, server.session.session_id)
    efforts = [doc.get("reasoning_effort", "absent") for doc in sent]
    assert efforts == ["absent", "high", "high", None, None]


def test_the_worker_runs_with_the_pushed_effort() -> None:
    rail, session = QuestionRail(), RealPermsSession()
    rail.settings = {"rev": 1, "settings": {"reasoning_effort": "high"}}
    worker, _, _ = _worker(rail, session)
    worker.bootstrap()
    assert session.agent.reasoning_effort == "high" == session.metadata["reasoning_effort"]
    apply_agent_settings(session, {"interaction_mode": "chat"})  # an older client's document
    assert session.agent.reasoning_effort == "high"
    apply_agent_settings(session, {"reasoning_effort": None})
    assert session.agent.reasoning_effort is None and "reasoning_effort" not in session.metadata


# ── teams, the slash command, the other surfaces ───────────────────────────


def test_teams_started_from_the_console_inherit_it(bridge) -> None:
    server = bridge()
    team = SimpleNamespace(
        config=SimpleNamespace(
            roles=[SimpleNamespace(value="pm")], name="t", optimization_goal="g", role_prompts={}
        ),
        _session_model="kimi",
    )
    for word, lead in (("high", "high"), ("default", "default"), ("unset", None)):
        server.set_reasoning_effort({"effort": word})
        _thread_host_usage_hooks(server.session, team)
        assert team._lead_effort == lead
        (run,) = [t["execute"] for t in server.session.tools if t["name"] == "team_plan_run"]
        assert model_effort.lead_effort(run.__self__._session_effort) == lead


def test_a_role_opened_as_its_own_session_starts_with_the_leads(bridge, monkeypatch) -> None:
    server = bridge()
    server.set_reasoning_effort({"effort": "high"})
    monkeypatch.setattr(server, "_teamup_session", lambda _id: SimpleNamespace())
    monkeypatch.setattr(server, "_team_role_or_refusal", lambda *_a: SimpleNamespace(value="pm"))
    monkeypatch.setattr(server, "_spawn_seed", lambda *_a: ("team-pm", "seed"))
    spawned = server.teamup_spawn_agent_session({"session_id": "t", "role": "pm"})
    opened = server.load_session({"session_id": spawned["session_id"]})
    assert opened["session"]["reasoning_effort"] == "high"


def _slash(server: Any, line: str) -> str:
    reply = server.dispatch_slash_command({"command": line})
    return "\n".join(row["text"] for row in reply["output"])


def test_the_slash_command_serves_consoles_without_a_picker(bridge, monkeypatch) -> None:
    server = bridge(venue="frontend")
    asked = "effort: high asked of the remote session for kimi (an older worker ignores it)"
    assert _slash(server, "/effort high") == asked == _slash(server, "/effort")
    assert "accepts reasoning effort low, high" in _slash(server, "/effort max")
    assert "usage: /effort" in _slash(server, "/effort high low")
    monkeypatch.setattr(
        "r4.tui.commands._collect_model_options", lambda _app: [{"name": "plain", "source": "s"}]
    )
    assert "not kept for plain" in _slash(server, "/models plain")
    sent = _settings_puts(server.client, server.session.session_id)
    assert [doc["reasoning_effort"] for doc in sent][-2:] == ["high", None]


def test_headless_and_acp_resume_a_session_with_its_effort(bridge, tmp_path) -> None:
    server = bridge()
    server.set_reasoning_effort({"effort": "high"})
    client, sid = server.client, server.session.session_id
    assert open_cli_session(client, name="s", session_id=sid).agent.reasoning_effort == "high"
    other = open_cli_session(client, name="s", session_id=sid, model="plain")
    assert other.agent.reasoning_effort is None
    acp = load_companion_acp_session(client, sid, store=server._store)
    assert acp.companion.agent.reasoning_effort == "high"
    acp.set_model("plain")
    assert acp.companion.agent.reasoning_effort is None


def test_no_model_no_effort(bridge, monkeypatch) -> None:
    server = bridge()
    monkeypatch.setattr(server.session.agent, "_effective_model", lambda: None)
    with pytest.raises(model_effort.EffortRefused, match="No model is selected"):
        server.set_reasoning_effort({"effort": "high"})
