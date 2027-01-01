"""ADR-139 D-1, D-4: a plan the assistant makes starts with a person's approval.

Every request goes through the real HTTP core; the network is a small stand-in
for the two UMRS rules R4 depends on: a plan signs who asked for it and from
which session, and a commit must come from the same asker, or carry a person's
approval of an agent's plan (the request then being a person's).
"""

from __future__ import annotations

import json
import os
import sys
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, Mock

import httpx
import pytest

from r4 import plan_approval
from r4._http import HTTPCore
from r4.actor import acting_as_agent
from r4.companion.agent import ResearchCompanion
from r4.companion.context import ContextManager
from r4.companion.permissions import COMMIT_TOOL, Decision, PermissionManager, PermissionMode
from r4.companion.plan_commit_tools import NEEDS_A_PERSON, build_plan_commit_tools
from r4.companion.skills import SkillRegistry
from r4.jobs import JobClient
from r4.scopes import acting_in_scope
from r4.teams.plan.run import _service_workflow_runner
from r4.teams.service import TeamService
from r4.workflows import WorkflowClient

DIGEST = "d" * 64
EXPIRES = "2099-01-01T00:00:00Z"
SCOPE = {"path": "s-1/loop-7"}
SESSION = "sess-1"


def _refusal(code: str) -> httpx.Response:
    headers = {"x-platform-error-code": code}  # as UMRS names a typed refusal
    return httpx.Response(403, json={"status": "error", "message": code}, headers=headers)


def _seen(request: httpx.Request) -> dict[str, Any]:
    body = json.loads(request.content or b"{}")
    return {
        "path": request.url.path,
        "actor": request.headers.get("x-r4-actor"),
        "scope": request.headers.get("x-r4-scope"),
        "session": request.headers.get("x-r4-session-id"),
        "body": body if isinstance(body, dict) else {},
    }


def _asker(call: dict[str, Any]) -> str:
    return "agent" if call["actor"] == "agent" or call["scope"] else "user"


def _plan_answer(call: dict[str, Any]) -> httpx.Response:
    signed: dict[str, Any] = {
        "origin_actor": _asker(call),
        "origin_session_id": call["session"],
        "expires_at": EXPIRES,
    }
    if call["path"].startswith("/gw/jobs"):
        signed["job_type"] = "hpc_script"
    else:
        signed["workflow_name"] = "relax"
    if call["scope"]:
        signed["scope"] = SCOPE
    return httpx.Response(200, json={"signed": signed, "digest": DIGEST, "plan_id": "plan-1"})


def _approval_refusal(call: dict[str, Any], signed: dict[str, Any]) -> str:
    """UMRS ``verify_plan_approval``: the code it refuses with ('' = approved)."""
    body = call["body"]
    approval = body.get("approval")
    wanted = {"digest": body.get("digest"), "expires_at": signed["expires_at"]}
    if "scope" in signed:
        wanted["scope"] = signed["scope"]
    checks = [
        (bool(body.get("auto")), "workflows.auto_commit_refused"),
        (approval is None, "workflows.plan_required"),
        (_asker(call) == "agent", "workflows.forbidden"),
        (approval != wanted, "workflows.plan_mismatch"),
    ]
    return next((code for refused, code in checks if refused), "")


def _commit_answer(call: dict[str, Any]) -> httpx.Response:
    signed = call["body"].get("signed") or {}
    if signed.get("origin_actor") == "agent":
        code = _approval_refusal(call, signed)
    else:
        same = (signed.get("origin_actor"), signed.get("origin_session_id")) == (
            _asker(call),
            call["session"],
        )
        code = "" if same else "workflows.plan_mismatch"
    if code:
        return _refusal(code)
    return httpx.Response(200, json={"job_id": "job-1", "status": "queued"})


class Platform:
    """An r4 client bound to a companion session; its requests are recorded."""

    _api_prefix = "/gw"
    companion_session_id = SESSION

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("r4._http.auth_headers", lambda _cfg: {})
        self.config = self._config = SimpleNamespace(
            gateway_url="http://gw", project_id="p", timeout=5, verify_ssl=True
        )
        self.seen: list[dict[str, Any]] = []
        self.http = HTTPCore(self.config)
        transport = httpx.MockTransport(self._answer)
        monkeypatch.setattr(self.http, "_client", lambda _t=None: httpx.Client(transport=transport))
        self.router = SimpleNamespace(execute=lambda _op, http_fn, zmq_fn=None: http_fn())
        self.jobs = JobClient(self)  # type: ignore[arg-type]
        self.workflows = WorkflowClient(self)  # type: ignore[arg-type]

    def _companion_headers(self) -> dict[str, str]:
        return {"x-r4-session-id": self.companion_session_id}

    def _answer(self, request: httpx.Request) -> httpx.Response:
        call = _seen(request)
        if request.method != "POST":
            return httpx.Response(404, json={"message": "not here"})
        self.seen.append(call)
        if call["path"].endswith("/plan"):
            return _plan_answer(call)
        return _commit_answer(call)

    def commits(self) -> list[dict[str, Any]]:
        return [call for call in self.seen if call["path"].endswith("/commit")]


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch) -> Platform:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join(sys.path))
    return Platform(monkeypatch)


def _companion(client: Any, pm: PermissionManager) -> ResearchCompanion:
    client.chat = MagicMock()
    return ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=pm,
    )


def _asking(answer: bool = True) -> PermissionManager:
    return PermissionManager(
        mode=PermissionMode.AUTO_SAFE, approval_callback=lambda *a, **k: answer
    )


def _tool_run(platform: Platform, pm: PermissionManager, name: str, **args: Any) -> dict[str, Any]:
    """One tool call of the assistant, as its turn runs it."""
    tools = {t["name"]: t for t in build_plan_commit_tools(platform, pm)}
    out = _companion(platform, pm)._invoke_tool_executor_cancellable(name, tools[name], args)
    result: dict[str, Any] = json.loads(out)
    return result


PLANS = {
    "workflow": ("workflow_plan", {"workflow_name": "relax"}, "/gw/workflows/relax/commit"),
    "script": ("job_plan", {"script_path": "/run.sh"}, "/gw/jobs/commit"),
}


def _assistant_plan(platform: Platform, pm: PermissionManager, kind: str) -> dict[str, Any]:
    tool, args, _path = PLANS[kind]
    plan = _tool_run(platform, pm, tool, **args)
    return {"signed": plan["signed"], "digest": plan["digest"]}


@pytest.mark.parametrize("kind", PLANS)
def test_the_assistants_plan_is_signed_as_an_agents_with_its_session(
    platform: Platform, kind: str
) -> None:
    plan = _assistant_plan(platform, _asking(), kind)
    assert plan["signed"]["origin_actor"] == "agent"
    assert plan["signed"]["origin_session_id"] == SESSION


@pytest.mark.parametrize("kind", PLANS)
def test_a_persons_yes_commits_the_assistants_plan_as_their_approval(
    platform: Platform, kind: str
) -> None:
    """Fails on the old code: the plan went out unmarked and without the
    session, the commit marked and with it, and UMRS refused the pair."""
    pm = _asking()
    plan = _assistant_plan(platform, pm, kind)
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, {"plan": plan})
    started = _tool_run(platform, pm, "job_commit", plan=plan)
    [commit] = platform.commits()
    assert (started.get("job_id"), commit["path"]) == ("job-1", PLANS[kind][2])
    assert (commit["actor"], commit["scope"]) == (None, None)
    assert commit["body"]["auto"] is False
    assert commit["body"]["approval"] == {"digest": DIGEST, "expires_at": EXPIRES}


@pytest.mark.parametrize("kind", PLANS)
def test_without_a_persons_yes_the_assistants_plan_is_refused_with_the_next_step(
    platform: Platform, kind: str
) -> None:
    pm = PermissionManager(mode=PermissionMode.TRUST)
    plan = _assistant_plan(platform, pm, kind)
    refused = _tool_run(platform, pm, "job_commit", plan=plan)
    [commit] = platform.commits()
    assert (commit["actor"], commit["body"]["auto"]) == ("agent", True)
    assert "approval" not in commit["body"]
    assert refused["next_step"] == NEEDS_A_PERSON
    assert "job_id" not in refused


def test_an_approval_inside_a_work_level_goes_without_its_token(platform: Platform) -> None:
    """UMRS refuses an approver who presents the agent's scope token; the
    approval names the plan's signed scope instead."""
    with acting_as_agent(), acting_in_scope("tok-1", path=SCOPE["path"]):
        plan = platform.workflows.plan("relax")
        send = lambda **kw: platform.workflows.commit("relax", **kw)  # noqa: E731
        started = plan_approval.commit(send, plan["signed"], plan["digest"], human=True)
        after = platform.workflows.plan("relax")
    [commit] = platform.commits()
    assert started["job_id"] == "job-1"
    assert (commit["actor"], commit["scope"]) == (None, None)
    assert commit["body"]["approval"]["scope"] == SCOPE
    assert after["signed"]["origin_actor"] == "agent"  # the level goes on as before


def test_a_persons_own_plan_commits_without_an_approval(platform: Platform) -> None:
    plan = platform.jobs.plan("/run.sh")
    assert plan["signed"]["origin_actor"] == "user"
    extra = plan_approval.person_approval(plan["signed"], plan["digest"])
    started = platform.jobs.commit(signed=plan["signed"], digest=plan["digest"], **extra)
    assert (extra, started["job_id"]) == ({}, "job-1")
    assert "approval" not in platform.commits()[0]["body"]


def test_a_person_commits_the_assistants_saved_plan_in_their_terminal(platform: Platform) -> None:
    """``r4 job plan`` in the assistant's shell, ``r4 job commit`` by the person."""
    with acting_as_agent():
        plan = platform.jobs.plan("/run.sh")
    extra = plan_approval.person_approval(plan["signed"], plan["digest"])
    started = platform.jobs.commit(signed=plan["signed"], digest=plan["digest"], **extra)
    assert started["job_id"] == "job-1"
    assert platform.commits()[0]["body"]["approval"]["digest"] == DIGEST


def test_the_assistants_shell_gives_no_approval(
    platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    plan = platform.jobs.plan("/run.sh")
    assert plan["signed"]["origin_actor"] == "agent"
    assert plan_approval.person_approval(plan["signed"], plan["digest"]) == {}
    with plan_approval.approving_person():  # no person answers in that shell
        assert plan_approval.person_approval(plan["signed"], plan["digest"]) == {}


@pytest.mark.parametrize("approved", [True, False])
def test_a_team_plans_workflow_step_is_planned_and_committed_as_the_agents(
    platform: Platform, tmp_path: Any, approved: bool
) -> None:
    spec = SimpleNamespace(budgets=None, project=None, context={})
    broker = TeamService(platform, run_root=tmp_path)._agent_broker(spec, "run-1", Mock())  # type: ignore[arg-type]
    pm = Mock()
    pm.take_commit_approval.return_value = approved
    runner = _service_workflow_runner(
        SimpleNamespace(agents=broker),  # type: ignore[arg-type]
        client=platform,
        permission_manager=pm,
    )
    assert runner is not None
    if approved:
        assert runner("relax", parameters={}, input_files=[], version=None)["job_id"] == "job-1"
    else:
        with pytest.raises(Exception, match="auto_commit_refused"):
            runner("relax", parameters={}, input_files=[], version=None)
    plan, commit = platform.seen
    assert plan["actor"] == "agent"
    assert ("approval" in commit["body"], commit["actor"]) == (
        approved,
        None if approved else "agent",
    )
