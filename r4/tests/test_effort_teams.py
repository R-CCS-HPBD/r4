"""ADR-129 wave E5: a reasoning effort per team-plan profile, and what a team
inherits from its lead.

A value the user asked for is inherited; a stored default belongs to its own
model. A profile's value the model does not take is refused before any spend.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
from types import SimpleNamespace
from typing import Any

import pytest
from r4_contracts.team_engine.services import AgentTurnRequest
from r4_contracts.team_engine.spec import BudgetSpec
from r4_teamengine_spi.testing import MemoryAgentBroker, make_engine_context, make_services

from r4 import model_effort
from r4._cli import team_plan
from r4.companion.agent import ResearchCompanion
from r4.companion.team_plan_tools import _PlanTools, agent_lines
from r4.errors import APIError
from r4.teams.agent_broker import RoleTurnAgentBroker, plan_efforts
from r4.teams.brokers import TokenBudgetMeter
from r4.teams.plan import PlanEngine, spec_from_plan
from r4.teams.plan.summary import effective_agents
from r4.teams.service import TeamService, _rebuild_plan_spec
from r4.teamup.role_agent import run_role_turn

KIMI = {"id": "kimi", "supports_reasoning_effort": True, "reasoning_effort_levels": ["low", "high"]}
NONE_HIGH = {**KIMI, "reasoning_effort_levels": ["none", "high"]}
PLAIN = {"id": "plain", "supports_reasoning_effort": False}
SCHEMA = {"type": "object", "properties": {"n": {"type": "integer"}}, "required": ["n"]}


class FakeClient:
    """The catalog questions ``settle`` asks, and the broker's repair call."""

    def __init__(self, *, rejects: bool = False, kimi: dict[str, Any] = KIMI) -> None:
        self.config = SimpleNamespace(model="kimi", project_id="")
        self.asked: list[str] = []
        self.sent: list[dict[str, Any]] = []
        self.rejects = rejects
        self.kimi = kimi
        self.down = False

    def list_models(self) -> list[str]:
        return []

    def preflight_model_route(self, _model: Any) -> None:
        return None

    def honours_reasoning_effort(self, _model: str) -> bool:
        return True

    def model_entry(self, model: str) -> dict[str, Any] | None:
        self.asked.append(model)
        if self.down:
            raise APIError("down", status_code=503)
        # The site's own list has no effort field, as UMRS serves it.
        return {"kimi": self.kimi, "plain": PLAIN, "kimi@site": {"id": "kimi"}}.get(model)

    def platform_model_entry(self, model: str) -> dict[str, Any] | None:
        self.asked.append(f"platform:{model}")
        return self.kimi if model == "kimi@site" else None

    def chat(self, **kwargs: Any) -> Any:
        self.sent.append(kwargs)
        if self.rejects and "reasoning_effort" in kwargs:
            raise APIError("unknown field reasoning_effort", status_code=400)
        return SimpleNamespace(content='{"n": 1}', model="kimi", usage=None)


class Factory:
    """A companion factory that records its keywords and answers ``reply``."""

    def __init__(self, reply: str = "done") -> None:
        self.reply = reply
        self.built: list[dict[str, Any]] = []

    def __call__(self, _client: Any, **kwargs: Any) -> Any:
        self.built.append(kwargs)
        return SimpleNamespace(on_event=lambda _cb: None, send=lambda *_a, **_k: self.reply)


@pytest.fixture(autouse=True)
def _config(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("R4_COMPANION_REASONING_EFFORT", raising=False)


def _plan(**profile: Any) -> dict[str, Any]:
    step = {"id": "scan", "kind": "agent", "use": "rev", "prompt": "find it"}
    return {
        "plan_version": 1,
        "name": "t",
        "description": "a test plan",
        "budget": {"max_tokens": 1000},
        "agents": {"rev": {"instructions": "review", "tools": ["file_read"], **profile}},
        "phases": [{"id": "p1", "title": "One", "steps": [step]}],
    }


def _spec(lead: str | None = None, **profile: Any) -> Any:
    spec, problems = spec_from_plan(_plan(**profile), {}, project="p", default_model="kimi")
    assert problems == []
    if lead:
        spec.context["lead_effort"] = lead
    return spec


def _requests(tmp_path, spec: Any, broker: Any = None) -> list[AgentTurnRequest]:
    """The requests a run of ``spec`` makes of its broker."""
    broker = broker or MemoryAgentBroker()
    services = make_services(agents=broker)
    services.run = SimpleNamespace(**{**vars(services.run), "working_dir": str(tmp_path)})

    async def _drive() -> None:
        run = await PlanEngine().start(PlanEngine().compile(spec, make_engine_context()), services)
        async for _event in run.events():
            pass

    asyncio.run(_drive())
    return broker.calls


def _turn(broker: RoleTurnAgentBroker, **over: Any) -> Any:
    fields = {"call_key": "k", "label": "scan", "prompt": "p", "model": "kimi", **over}
    return asyncio.run(broker.run_turn(AgentTurnRequest(**fields)))


def _broker(client: Any, factory: Factory, **kw: Any) -> RoleTurnAgentBroker:
    meter = TokenBudgetMeter(BudgetSpec(max_tokens=1000))
    return RoleTurnAgentBroker(client, meter=meter, run_id="r", factory=factory, **kw)


# ── the plan and its keys ──────────────────────────────────────────────────


@pytest.mark.parametrize("value", ["high", "default", None])
def test_a_profile_takes_one_level(value) -> None:
    assert _spec(reasoning_effort=value).plan["agents"]["rev"]["reasoning_effort"] == value


@pytest.mark.parametrize("value", ["", "very high", "high\nmodel x", 3, ["high"]])
def test_a_value_that_is_no_level_is_a_named_problem(value) -> None:
    _none, problems = spec_from_plan(_plan(reasoning_effort=value), {}, project="p")
    assert [p.path for p in problems] == ["agents.rev.reasoning_effort"]


def test_a_plan_without_an_effort_keeps_its_call_key(tmp_path) -> None:
    """The key is the one the code before E5 made, so older runs replay."""
    (request,) = _requests(tmp_path, _spec())
    assert request.call_key == "fc66a3fef54e14df5c841c4a7eee5af9734e863b095af294f58fe65a48a49330"
    assert request.reasoning_effort is None


def test_an_effort_changes_the_call_key(tmp_path) -> None:
    specs = [_spec(), _spec(reasoning_effort="low"), _spec(reasoning_effort="high"), _spec("low")]
    made = [_requests(tmp_path / str(i), spec)[0] for i, spec in enumerate(specs)]
    assert [r.reasoning_effort for r in made] == [None, "low", "high", None]
    keys = [r.call_key for r in made]
    assert len({*keys[:3]}) == 3 and keys[3] == keys[1]  # the same level, asked by the lead


# ── the broker ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("own", "lead", "model", "sent"),
    [
        ("high", "low", "kimi", "high"),
        (None, "low", "kimi", "low"),
        ("default", "low", "kimi", ""),
        (None, "default", "kimi", ""),
        (None, "low", "plain", None),  # D-9: left out, the model's default applies
        (None, None, "kimi", None),
    ],
)
def test_the_profile_wins_then_the_lead_then_the_models_default(own, lead, model, sent) -> None:
    factory = Factory()
    result = _turn(
        _broker(FakeClient(), factory, lead_effort=lead), model=model, reasoning_effort=own
    )
    assert result.ok, result.reason
    assert factory.built[0].get("reasoning_effort") == sent


def test_an_unset_turn_asks_the_catalog_nothing_and_a_set_one_once() -> None:
    client = FakeClient()
    _turn(_broker(client, Factory()))
    assert client.asked == []
    broker = _broker(client, Factory())
    for _ in range(3):
        _turn(broker, reasoning_effort="high")
    assert client.asked == ["kimi"]


def test_a_stored_default_stays_with_its_own_model() -> None:
    """The lead was asked for nothing: each agent follows its model's default."""
    client = FakeClient()
    model_effort.set_effort(client, "kimi", "high")
    sent = {}
    for model in ("kimi", "other"):
        factory = Factory()
        _turn(_broker(client, factory), model=model)
        kwargs = {k: v for k, v in factory.built[0].items() if k == "reasoning_effort"}
        sent[model] = ResearchCompanion(client, model=model, **kwargs).sent_reasoning_effort()
    assert sent == {"kimi": "high", "other": None}


def test_a_refused_effort_is_a_named_null() -> None:
    result = _turn(_broker(FakeClient(), Factory()), reasoning_effort="max")
    assert (result.ok, result.output) == (False, None)
    assert result.reason.startswith("effort_refused:kimi accepts reasoning effort low, high")


@pytest.mark.parametrize("rejects", [False, True])
def test_the_repair_call_carries_the_effort_until_a_server_rejects_it(rejects) -> None:
    client = FakeClient(rejects=rejects)
    result = _turn(_broker(client, Factory("no json")), reasoning_effort="high", schema=SCHEMA)
    assert (result.ok, result.output) == (True, {"n": 1})
    expected = ["high", None] if rejects else ["high"]
    assert [call.get("reasoning_effort") for call in client.sent] == expected


@pytest.mark.parametrize("rejects", [False, True])
def test_the_repair_call_sends_what_the_turn_sent(rejects, monkeypatch) -> None:
    """The model's default, or nothing once the turn met the server's refusal."""
    client = FakeClient()
    model_effort.set_effort(client, "kimi", "high")

    def _send(agent: ResearchCompanion, *_args: Any, **_kwargs: Any) -> str:
        agent._reasoning_effort_refused = rejects
        return "no json"

    monkeypatch.setattr(ResearchCompanion, "send", _send)
    result = _turn(_broker(client, None), schema=SCHEMA)
    assert (result.ok, result.output) == (True, {"n": 1})
    expected = None if rejects else "high"
    assert [call.get("reasoning_effort") for call in client.sent] == [expected]


# ── the service ────────────────────────────────────────────────────────────


def test_submit_refuses_an_effort_the_model_does_not_take(tmp_path) -> None:
    spec = _spec(reasoning_effort="max")
    assert plan_efforts(spec.plan, "kimi") == [("kimi", "max")]
    service = TeamService(FakeClient(), run_root=tmp_path, records=None)
    with pytest.raises(model_effort.EffortRefused, match="low, high"):
        asyncio.run(service.submit(spec, run_id="r1"))
    assert not list((tmp_path / "r1").glob("*.json*"))  # nothing started


def test_a_resume_keeps_the_effort_the_lead_was_asked_for(tmp_path) -> None:
    service = TeamService(FakeClient(), run_root=tmp_path, records=None)
    kept = []
    for lead in ("high", None):
        _run_id, definition = service.hosted_definition(_spec(lead))
        (tmp_path / "plan.json").write_text(json.dumps(definition["plan"]))
        rebuilt = _rebuild_plan_spec(tmp_path, definition["manifest"])
        kept.append(rebuilt.context.get("lead_effort"))
        assert service._agent_broker(rebuilt, "r", None)._lead_effort == lead
    assert kept == ["high", None]


def _hosted(tmp_path, client: Any, spec: Any) -> tuple[Any, RoleTurnAgentBroker]:
    """The spec and the broker a server-venue worker builds from the record."""
    service = TeamService(client, run_root=tmp_path, records=None)
    _run_id, definition = service.hosted_definition(spec)
    (tmp_path / "plan.json").write_text(json.dumps(definition["plan"]))
    rebuilt = _rebuild_plan_spec(tmp_path, json.loads(json.dumps(definition["manifest"])))
    return rebuilt, service._agent_broker(rebuilt, "r", None)


@pytest.mark.parametrize(
    ("own", "lead", "sent"),
    [("none", None, "none"), (None, "none", "none"), (None, "max", None), ("high", "none", "high")],
)
def test_a_site_model_is_judged_by_the_platforms_catalog(own, lead, sent, tmp_path) -> None:
    """What a native run of the same plan does; the site's bare row said otherwise."""
    client = FakeClient(kimi=NONE_HIGH)
    spec = _spec(lead, model="kimi@site", reasoning_effort=own)
    rebuilt, broker = _hosted(tmp_path, client, spec)
    assert broker._effort_for("kimi@site", own) == (sent, True)
    assert broker._effort_for("kimi", own) == (sent, True)  # the native run
    assert client.asked == ["platform:kimi@site", "kimi"]
    # and the next attempt keeps the entries
    again = TeamService(client, records=None).hosted_definition(rebuilt)[1]["manifest"]
    assert again["effort_entries"] == {"kimi@site": NONE_HIGH}


def test_a_server_run_refuses_a_site_effort_before_it_is_posted(tmp_path) -> None:
    service = TeamService(FakeClient(), run_root=tmp_path, records=None)
    with pytest.raises(model_effort.EffortRefused, match="low, high"):
        service.hosted_definition(_spec(model="kimi@site", reasoning_effort="max"))
    # a venue source's model is the worker's to check, and no effort asks nothing
    client = FakeClient()
    service = TeamService(client, run_root=tmp_path, records=None)
    for spec in (_spec(reasoning_effort="max"), _spec(model="kimi@site")):
        assert "effort_entries" not in service.hosted_definition(spec)[1]["manifest"]
    assert client.asked == []


# ── a catalog that does not answer ─────────────────────────────────────────


def test_an_effort_left_out_for_an_unread_catalog_is_asked_again(tmp_path) -> None:
    client, factory = FakeClient(kimi=NONE_HIGH), Factory()
    broker = _broker(client, factory, lead_effort="none")
    client.down = True
    first = _turn(broker)
    client.down = False
    second = _turn(broker)
    assert [kw.get("reasoning_effort") for kw in factory.built] == [None, "none"]
    assert (first.ok, first.replay, second.replay) == (True, False, True)


def test_a_profile_effort_on_an_unread_catalog_blames_the_catalog() -> None:
    client = FakeClient(kimi=NONE_HIGH)
    client.down = True
    with pytest.raises(model_effort.EffortRefused, match="catalog could not be read"):
        _broker(client, Factory()).preflight_efforts([("kimi", "none")])


@pytest.mark.parametrize(("replay", "live_calls"), [(True, 0), (False, 1)])
def test_a_resume_reruns_a_call_whose_effort_was_not_settled(replay, live_calls, tmp_path) -> None:
    class _Broker(MemoryAgentBroker):
        async def run_turn(self, request: AgentTurnRequest) -> Any:
            return dataclasses.replace(await super().run_turn(request), replay=replay)

    _requests(tmp_path, _spec("none"), _Broker({"scan": "found"}))
    assert len(_requests(tmp_path, _spec("none"))) == live_calls


# ── the card ───────────────────────────────────────────────────────────────


def test_the_card_shows_the_effort_beside_the_model() -> None:
    own, plain = _spec(reasoning_effort="high").plan, _spec().plan
    assert effective_agents(own)[0]["reasoning_effort"] == "high"
    assert "model kimi, effort high; tools" in agent_lines(own, "kimi", lead_effort="low")[1]
    assert (
        "model kimi, effort low (the session's" in agent_lines(plain, "kimi", lead_effort="low")[1]
    )
    assert "effort" not in agent_lines(plain, "kimi")[1]


def test_the_card_shows_the_default_an_agent_will_send() -> None:
    client = FakeClient()
    model_effort.set_effort(client, "kimi", "high")
    plain, own = _spec().plan, _spec(reasoning_effort="low").plan

    def line(plan: Any, lead: str | None = None, venue: str | None = None) -> str:
        text = agent_lines(plan, "kimi", lead_effort=lead, client=client, venue=venue)[1]
        return text.partition("; tools")[0].partition("model ")[2]

    assert line(plain) == "kimi, effort high (this model's default)"
    lead = "kimi, effort low (the session's; its default high if the model does not take it)"
    assert line(plain, "low") == lead
    assert line(plain, "default") == "kimi, effort default (the session's)"
    # this machine's defaults do not reach the server venue's worker
    assert line(plain, venue="server") == "kimi"
    assert line(own, venue="server") == "kimi, effort low (checked by the worker when it starts)"


@pytest.mark.parametrize(
    ("venue", "model", "refused"),
    [(None, "kimi", True), ("server", "kimi@site", True), ("server", "kimi", False)],
)
def test_the_card_and_the_dry_run_refuse_what_the_run_would(
    venue, model, refused, tmp_path, capsys
) -> None:
    client = FakeClient()
    plan = _plan(model=model, reasoning_effort="max")
    tools = _PlanTools(client, "kimi", None, None, tmp_path)
    call = {"plan": plan, **({"venue": venue} if venue else {})}
    assert ("accepts reasoning effort low, high" in tools.describe_run(call)) is refused
    assert bool(tools.prepare(call).problems) is refused
    service = TeamService(client, run_root=tmp_path, records=None)
    spec = _spec(model=model, reasoning_effort="max")
    assert team_plan._dry_run(service, spec, client, venue) == (2 if refused else 0)
    assert ("accepts reasoning effort low, high" in capsys.readouterr().err) is refused


@pytest.mark.parametrize(("asked", "carried"), [("high", "high"), ("", "default"), (None, None)])
def test_a_plan_started_in_a_session_carries_what_the_session_was_asked(
    asked, carried, tmp_path
) -> None:
    now = [None]  # read per call: the worker sets the effort after the tools are built
    tools = _PlanTools(FakeClient(), "kimi", None, None, tmp_path, session_effort=lambda: now[0])
    now[0] = asked
    call = tools.prepare({"plan": _plan()})
    assert call.spec.context.get("lead_effort") == carried
    assert (f"effort {carried}" in tools.describe_run({"plan": _plan()})) is bool(carried)


# ── team roles ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("lead", "model", "sent"),
    [
        ("high", "kimi", "high"),
        ("high", "plain", None),
        ("default", "kimi", ""),
        (None, "kimi", None),
    ],
)
def test_a_role_inherits_what_the_lead_was_asked_for(lead, model, sent) -> None:
    factory = Factory()
    session = SimpleNamespace(
        client=FakeClient(), agent_states={}, _subcompanion_factory=factory, _lead_effort=lead
    )
    run_role_turn(session, SimpleNamespace(value="pm"), "go", system_prompt="s", model=model)
    assert factory.built[0].get("reasoning_effort") == sent


def test_an_opened_team_session_gets_the_leads_effort() -> None:
    session = SimpleNamespace()
    engine = SimpleNamespace(open_session=lambda *_a, **_k: session)
    registry = SimpleNamespace(get=lambda _name: engine)
    TeamService(FakeClient(), registry=registry, lead_effort="high").open_team_session(None)
    assert session._lead_effort == "high"


def test_the_console_hands_a_team_its_sessions_effort() -> None:
    from r4.companion.ui.bridge_server import _thread_host_usage_hooks

    team = SimpleNamespace()
    host = SimpleNamespace(agent=SimpleNamespace(reasoning_effort="low"))
    _thread_host_usage_hooks(host, team)
    assert team._lead_effort == "low"


def test_a_sessions_tools_read_the_effort_its_agent_was_asked_for(tmp_path, monkeypatch) -> None:
    from r4.companion import session as session_module

    seen: dict[str, Any] = {}
    real = session_module.get_builtin_tools

    def _spy(client: Any, **kwargs: Any) -> Any:
        seen.update(kwargs)
        return real(client, **kwargs)

    monkeypatch.setattr(session_module, "get_builtin_tools", _spy)
    session = session_module.CompanionSession("s", "s", FakeClient())
    assert seen["session_effort"]() is None
    session.agent.reasoning_effort = "high"
    assert seen["session_effort"]() == "high"


@pytest.mark.parametrize("name", ["teamup_run", "teamup_start"])
def test_the_teamup_tools_hand_a_team_the_sessions_effort(name, monkeypatch) -> None:
    from r4 import teamup
    from r4.companion import tools as companion_tools
    from r4.teamup import bootstrap

    team = SimpleNamespace(session_id="t1", run_in_background=lambda _target: None)
    opened: list[Any] = []

    def _bootstrap(_client: Any, *, service: Any, **_kw: Any) -> Any:
        opened.append(service._lead_effort)
        raise RuntimeError("opened")

    monkeypatch.setattr(teamup.TeamupSession, "load", lambda *_a: team)
    monkeypatch.setattr(bootstrap, "bootstrap_team", _bootstrap)
    tools = companion_tools._project_and_teamup_tools(FakeClient(), session_effort=lambda: "high")
    (tool,) = [t for t in tools if t["name"] == name]
    arguments = {"session_id": "t1"} if name == "teamup_run" else {"goal": "g", "crew": "hpc"}
    tool["execute"](**arguments)
    assert (opened or [team._lead_effort]) == ["high"]
