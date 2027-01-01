"""ADR-139 D-1: a workflow gate is the person's to answer.

Every request goes through the real HTTP core; the network is a small stand-in
for the one UMRS rule R4 depends on (``require_person``): a gate answer that
carries the agent mark or a work level's scope token is refused, any other is
recorded as the caller's.
"""

from __future__ import annotations

import json
from argparse import Namespace
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

from r4 import jobs
from r4._cli import workflow as workflow_cli
from r4._http import HTTPCore
from r4.actor import acting_as_agent, run_actor_headers
from r4.companion import plan_commit_tools, workflow_tools
from r4.companion.agent import ResearchCompanion
from r4.companion.client_extra_tools import build_client_extra_tools
from r4.companion.context import ContextManager
from r4.companion.permissions import Decision, PermissionManager, PermissionMode
from r4.companion.skills import SkillRegistry
from r4.errors import R4Error
from r4.scopes import acting_in_scope
from r4.workflows import WorkflowClient

TOOL = "workflow_approve_gate"
GATE = "/gw/workflows/executions/wf-1/steps/review/approve"
CALL = {"execution_id": "wf-1", "step_name": "review"}
MARK = {"x-r4-actor": "agent"}


class Platform:
    """An r4 client whose gate answers are recorded: ``(actor, scope, approved)``."""

    _api_prefix = "/gw"
    companion_session_id = ""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("r4._http.auth_headers", lambda _cfg: {})
        self.config = self._config = SimpleNamespace(
            gateway_url="http://gw", project_id="p", timeout=5, verify_ssl=True
        )
        self.seen: list[tuple[str | None, str | None, bool]] = []
        self.decided: list[bool] = []
        self.http = HTTPCore(self.config)
        transport = httpx.MockTransport(self._answer)
        monkeypatch.setattr(self.http, "_client", lambda _t=None: httpx.Client(transport=transport))
        self.workflows = WorkflowClient(self)  # type: ignore[arg-type]

    def _answer(self, request: httpx.Request) -> httpx.Response:
        if (request.method, request.url.path) != ("POST", GATE):
            return httpx.Response(404, json={"message": "not here"})
        actor, scope = request.headers.get("x-r4-actor"), request.headers.get("x-r4-scope")
        approved = bool(json.loads(request.content)["approved"])
        self.seen.append((actor, scope, approved))
        if actor == "agent" or scope:
            code = {"x-platform-error-code": "workflows.forbidden"}
            return httpx.Response(403, json={"message": "a person's decision"}, headers=code)
        self.decided.append(approved)
        return httpx.Response(200, json={"execution_id": "wf-1", "status": "running"})


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch) -> Platform:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    return Platform(monkeypatch)


def _asking() -> PermissionManager:
    return PermissionManager(mode=PermissionMode.AUTO_SAFE, approval_callback=lambda *a, **k: True)


def _person_says_yes(pm: PermissionManager, **args: Any) -> None:
    """The approval card of one call, answered yes by the person."""
    assert pm.resolve(Decision("ask", "default", ""), TOOL, args)


def _tool_run(platform: Platform, pm: PermissionManager, **args: Any) -> Any:
    """One ``workflow_approve_gate`` call of the assistant, as its turn runs it."""
    client: Any = platform
    client.chat = MagicMock()
    tools = {t["name"]: t for t in build_client_extra_tools(client, pm)}
    companion = ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=pm,
    )
    return json.loads(companion._invoke_tool_executor_cancellable(TOOL, tools[TOOL], args))


@pytest.mark.parametrize("unattended", ["autopilot", "always rule"])
def test_a_gate_answer_nobody_gave_is_marked_and_refused(
    platform: Platform, unattended: str
) -> None:
    """Fails on the old code: the request went out unmarked and UMRS recorded
    the assistant's answer as the person's."""
    pm = PermissionManager(mode=PermissionMode.TRUST)
    if unattended == "always rule":
        pm = _asking()
        pm.approve_for_session(TOOL)
    refused = _tool_run(platform, pm, **CALL)
    assert (platform.seen, platform.decided) == ([("agent", None, True)], [])
    assert refused["details"]["next_step"] == workflow_tools.GATE_NEEDS_A_PERSON


def test_a_persons_yes_on_the_card_is_sent_as_theirs_once(platform: Platform) -> None:
    """Inside a work level too: the person's answer goes without its token.
    The yes is for one call: the next one is the assistant's again."""
    pm = _asking()
    _person_says_yes(pm, **CALL)
    with acting_in_scope("tok-1", path="s-1/loop-7"):
        answered = _tool_run(platform, pm, **CALL)
        again = _tool_run(platform, pm, **CALL)
    assert platform.seen == [(None, None, True), ("agent", "tok-1", True)]
    assert (platform.decided, "running" in str(answered)) == ([True], True)
    assert again["details"]["next_step"] == workflow_tools.GATE_NEEDS_A_PERSON


@pytest.mark.parametrize("other", [{"approved": False}, {"step_name": "other"}])
def test_a_yes_to_approve_is_no_yes_to_reject_or_another_step(
    platform: Platform, other: dict[str, Any]
) -> None:
    pm = _asking()
    _person_says_yes(pm, **{**CALL, **other})
    _tool_run(platform, pm, **CALL)
    assert (platform.seen, platform.decided) == ([("agent", None, True)], [])


def test_a_refused_call_does_not_keep_its_yes(platform: Platform) -> None:
    """The yes is taken before the request: a call that fails for another
    reason (here an unknown execution) leaves none for a later call."""
    pm = _asking()
    args = {**CALL, "execution_id": "gone"}
    _person_says_yes(pm, **args)
    kept = dict(pm._commit_approvals)
    tools = {t["name"]: t["execute"] for t in build_client_extra_tools(platform, pm)}  # type: ignore[arg-type]
    with pytest.raises(R4Error):
        tools[TOOL](**args)
    assert (len(kept), pm._commit_approvals, platform.seen) == (1, {}, [])


def test_the_persons_own_answer_is_not_marked(
    platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The TUI's bridge and ``r4 workflow approve`` call the client outside an
    agent's turn. In the assistant's turn or shell the same call is marked."""
    platform.workflows.approve_gate("wf-1", "review", approved=False)
    with acting_as_agent():
        in_turn = run_actor_headers("POST", f"http://gw{GATE}")
        other = run_actor_headers("POST", "http://gw/gw/workflows/executions/wf-1/cancel")
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    in_shell = run_actor_headers("post", "http://umrs/umrs/workflows/executions/a/steps/b/approve/")
    assert (platform.seen, platform.decided) == ([(None, None, False)], [False])
    assert (in_turn, other, in_shell) == (MARK, {}, MARK)


class _NoRequest:
    """A workflow client that fails the test when a gate answer reaches it."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, bool]] = []

    def approve_gate(self, execution_id: str, step_name: str, **kw: Any) -> Any:
        self.calls.append((execution_id, step_name, kw["approved"]))
        return SimpleNamespace(status="running")


@pytest.mark.parametrize("command", ["_cmd_approve", "_cmd_reject"])
def test_the_cli_in_the_assistants_shell_sends_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], command: str
) -> None:
    args = Namespace(execution_id="wf-1", step_name="review", approver=None, comment=None)
    wf = _NoRequest()
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    refused = getattr(workflow_cli, command)(wf, args)
    error = capsys.readouterr().err
    monkeypatch.delenv("R4_COMPANION_SESSION")
    by_the_person = getattr(workflow_cli, command)(wf, args)
    assert (refused, by_the_person) == (1, 0)
    assert wf.calls == [("wf-1", "review", command == "_cmd_approve")]
    assert "the person's act" in error and "workflow_approve_gate" in error


def test_the_texts_name_the_auto_commit_threshold() -> None:
    """ADR-139 D-4: an unattended commit starts only within the project's
    threshold; the model and the person read that, not "always refused"."""
    texts = [
        plan_commit_tools.COMMIT_HELP,
        plan_commit_tools.NEEDS_A_PERSON,
        jobs._PLAN_NEXT_STEP["jobs.auto_commit_refused"],
        str(plan_commit_tools.__doc__),
    ]
    assert [("auto-commit threshold" in " ".join(text.split())) for text in texts] == [True] * 4
    assert "every ``auto`` commit from this tool is refused" not in texts[3]
