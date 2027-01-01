"""ADR-118 D-7: a job or a workflow run that an agent starts says so.

Every request goes through the real HTTP core; only the network is faked.
"""

from __future__ import annotations

import contextlib
import contextvars
import os
import sys
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, Mock

import httpx
import pytest

from r4._http import HTTPCore
from r4.actor import acting_as_agent, run_actor_headers, with_run_actor
from r4.agent.core import AgentConfig, WorkflowExecutor
from r4.agent.egress import EgressDecision, EgressGuard
from r4.agent.experiment import ExperimentRunner, SlurmExperimentSpec
from r4.agent.models import StepType, WorkflowStep
from r4.agent.research_orchestrator import ResearchOrchestrator
from r4.client import Client
from r4.companion import tools as companion_tools
from r4.companion.agent import ResearchCompanion
from r4.companion.cancellation import TurnCancellation
from r4.companion.context import ContextManager
from r4.companion.permissions import COMMIT_TOOL, Decision, PermissionManager, PermissionMode
from r4.companion.plan_commit_tools import build_plan_commit_tools
from r4.companion.skills import SkillRegistry
from r4.errors import R4Error
from r4.jobs import JobClient
from r4.research.workflow_executor import R4ClientWorkflowExecutor
from r4.runtime.local import LocalRuntime
from r4.teams.plan.run import _service_workflow_runner
from r4.teams.service import TeamService
from r4.workflows import WorkflowClient

HEADER = "x-r4-actor"
DIGEST = "d" * 64
WORKFLOW_PLAN = {"digest": DIGEST, "signed": {"workflow_name": "relax"}}
SCRIPT_PLAN = {"digest": DIGEST, "signed": {"job_type": "hpc_script"}}
STARTED = {
    "job_id": "job-1",
    "job_type": "hpc_script",
    "status": "queued",
    "execution_id": "wf-1",
    "durable_job_id": "job-1",
    "digest": DIGEST,
    "signed": {"workflow_name": "relax"},
}


class Platform:
    """An r4 client whose requests are recorded: ``(method, path, actor)``."""

    _api_prefix = "/gw"
    companion_session_id = ""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("r4._http.auth_headers", lambda _cfg: {})
        self.config = self._config = SimpleNamespace(
            gateway_url="http://gw", project_id="p", timeout=5, verify_ssl=True
        )
        self.seen: list[tuple[str, str, str | None]] = []
        self.http = HTTPCore(self.config)
        transport = httpx.MockTransport(self._answer)
        monkeypatch.setattr(self.http, "_client", lambda _t=None: httpx.Client(transport=transport))
        self.router = SimpleNamespace(execute=lambda _op, http_fn, zmq_fn=None: http_fn())
        self.jobs = JobClient(self)  # type: ignore[arg-type]
        self.workflows = WorkflowClient(self)  # type: ignore[arg-type]

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.seen.append((request.method, request.url.path, request.headers.get(HEADER)))
        return httpx.Response(200, json=STARTED)

    def post(self, path: str, json: Any = None) -> Any:
        return self.http.post(f"http://gw{path}", json_body=json)

    def starts(self) -> list[tuple[str, str | None]]:
        """The requests that start a run, with the actor each named."""
        return [
            (path, actor)
            for method, path, actor in self.seen
            if method == "POST" and not path.endswith("/plan")
        ]


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch) -> Platform:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join(sys.path))  # a child imports this r4
    return Platform(monkeypatch)


STARTS = {
    "/gw/jobs": lambda c: c.jobs.create("hpc_script", {"script_path": "/run.sh"}),
    "/gw/jobs/commit": lambda c: c.jobs.commit(signed=SCRIPT_PLAN["signed"], digest=DIGEST),
    "/gw/jobs/job-1/reproduce": lambda c: c.jobs.reproduce("job-1"),
    "/gw/workflows/relax/trigger": lambda c: c.workflows.trigger("relax"),
    "/gw/workflows/relax/commit": lambda c: c.workflows.commit("relax", signed={}, digest=DIGEST),
    "/gw/workflows/run-definitions/nightly/trigger": lambda c: c.workflows._post_definition_trigger(
        "nightly"
    ),
}


def _agent(client: Any, pm: PermissionManager | None = None) -> ResearchCompanion:
    client.chat = MagicMock()
    return ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=pm or PermissionManager(mode=PermissionMode.TRUST),
    )


def _run_tool(agent: ResearchCompanion, execute: Any, **args: Any) -> str:
    tool = {"name": "t", "description": "", "parameters": {"type": "object"}, "execute": execute}
    return agent._invoke_tool_executor_cancellable("t", tool, args)


@pytest.mark.parametrize("path", STARTS)
def test_a_person_starts_a_run_as_a_person(platform: Platform, path: str) -> None:
    STARTS[path](platform)
    assert platform.starts() == [(path, None)]


@pytest.mark.parametrize("path", STARTS)
@pytest.mark.parametrize("cancellable", [False, True])
def test_a_tool_of_the_assistant_starts_a_run_as_an_agent(
    platform: Platform, path: str, cancellable: bool
) -> None:
    agent = _agent(platform)
    if cancellable:  # the tool then runs in a worker thread
        agent._turn_cancel = TurnCancellation()
    _run_tool(agent, lambda: str(STARTS[path](platform)))
    assert platform.starts() == [(path, "agent")]
    STARTS[path](platform)  # a button or a slash command after the turn
    assert platform.starts()[-1] == (path, None)


@pytest.mark.parametrize("path", STARTS)
def test_r4_in_the_assistants_shell_is_the_assistant(
    platform: Platform, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    STARTS[path](platform)
    assert platform.starts() == [(path, "agent")]


def test_the_shell_of_a_tool_carries_the_mark() -> None:
    env = companion_tools._tool_spawn_env()
    assert env["R4_COMPANION_SESSION"] == "1"


def test_hpc_submit_marks_its_job(platform: Platform, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("r4.client.Client", lambda: platform)
    _run_tool(_agent(platform), companion_tools._hpc_submit_via_umrs, script_path="/run.sh")
    assert platform.starts() == [("/gw/jobs", "agent")]


@pytest.mark.parametrize(
    ("plan", "path"),
    [(WORKFLOW_PLAN, "/gw/workflows/relax/commit"), (SCRIPT_PLAN, "/gw/jobs/commit")],
)
def test_a_commit_a_person_approved_stays_the_agents(
    platform: Platform, plan: dict[str, Any], path: str
) -> None:
    """The yes allows the run (``auto`` false); the agent is still its author."""
    pm = PermissionManager(mode=PermissionMode.AUTO_SAFE, approval_callback=lambda *a, **k: True)
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, {"plan": plan})
    tools = {t["name"]: t["execute"] for t in build_plan_commit_tools(platform, pm)}
    _run_tool(_agent(platform, pm), tools["job_commit"], plan=plan)
    assert platform.starts() == [(path, "agent")]


def test_a_team_plan_and_a_research_loop_are_agents(platform: Platform, tmp_path: Any) -> None:
    spec = SimpleNamespace(budgets=None, project=None, context={})
    service = TeamService(platform, run_root=tmp_path)
    broker = service._agent_broker(spec, "run-1", Mock())  # type: ignore[arg-type]
    runner = _service_workflow_runner(SimpleNamespace(agents=broker))  # type: ignore[arg-type]
    assert runner is not None
    runner("relax", parameters={}, input_files=[], version=None)
    R4ClientWorkflowExecutor(platform).trigger("relax", {})
    assert platform.starts() == [
        ("/gw/workflows/relax/commit", "agent"),
        ("/gw/workflows/relax/trigger", "agent"),
    ]


def _run_step(
    platform: Platform, step_type: StepType, config: dict[str, Any], **inputs: Any
) -> Any:
    """One approved step of an ``r4 agent run`` plan, in a person's shell."""
    guard = Mock(spec=EgressGuard)
    guard.check.return_value = EgressDecision.APPROVED
    step = WorkflowStep(id="s", description="d", step_type=step_type, config=config)
    return WorkflowExecutor(platform, AgentConfig(), guard)._execute_step(step, inputs).output


def test_a_job_step_of_a_planned_workflow_is_an_agents(platform: Platform) -> None:
    config = {"job_spec": {}, "poll_interval": 0, "poll_timeout": 0}
    _run_step(platform, StepType.UMRS_JOB, config)
    assert platform.starts() == [("/gw/jobs", "agent")]


#: What an ``r4`` spawned by a step would send when it triggers a workflow.
CHILD = "from r4.actor import run_actor_headers as h; print(h('POST', 'http://gw/gw/workflows/a/trigger'))"


def test_a_shell_step_of_a_planned_workflow_is_an_agents(platform: Platform) -> None:
    output = _run_step(platform, StepType.SHELL_EXEC, {"command": [sys.executable, "-c", CHILD]})
    assert output["stdout"].strip() == str({HEADER: "agent"}), output["stderr"]


def test_a_python_step_of_a_planned_workflow_is_an_agents(platform: Platform) -> None:
    code = "inputs['client'].workflows.trigger('relax')"
    _run_step(platform, StepType.PYTHON_EXEC, {"code": code}, client=platform)
    assert platform.starts() == [("/gw/workflows/relax/trigger", "agent")]
    platform.workflows.trigger("relax")  # the person, after the step
    assert platform.starts()[-1] == ("/gw/workflows/relax/trigger", None)


@pytest.mark.parametrize("before", [None, "0"])
def test_r4_spawned_by_a_python_step_is_an_agents(
    platform: Platform, monkeypatch: pytest.MonkeyPatch, before: str | None
) -> None:
    if before is not None:
        monkeypatch.setenv("R4_COMPANION_SESSION", before)
    code = (
        "import subprocess, sys\n"
        "result = subprocess.check_output([sys.executable, '-c', inputs['child']], text=True)"
    )
    output = _run_step(platform, StepType.PYTHON_EXEC, {"code": code}, child=CHILD)
    assert output.strip() == str({HEADER: "agent"})
    assert os.environ.get("R4_COMPANION_SESSION") == before  # the process is the person's again


def test_an_experiment_of_the_research_agent_is_an_agents(platform: Platform) -> None:
    platform.chat = MagicMock()  # type: ignore[attr-defined]
    research = ResearchOrchestrator(platform)  # type: ignore[arg-type]
    research._experiment_runner = ExperimentRunner(platform)  # type: ignore[arg-type]
    research._hypothesis_manager = Mock(
        list_all=lambda: [SimpleNamespace(id="h-1", statement="it melts")]
    )
    research._design_experiment_spec = (  # type: ignore[method-assign]
        lambda *_a: SlurmExperimentSpec(script_path="/run.sh")
    )
    list(research._run_experiments(1))
    assert platform.starts() == [("/gw/jobs", "agent")]


def test_a_local_loop_is_an_agent(
    platform: Platform, tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = LocalRuntime(db_path=tmp_path / "loops.db")
    monkeypatch.setattr(
        runtime, "_advance_iterations", lambda *_a: platform.workflows.trigger("relax")
    )
    control = SimpleNamespace(scope=None)
    contextvars.copy_context().run(runtime._run_loop, "loop-1", None, control)
    assert platform.starts() == [("/gw/workflows/relax/trigger", "agent")]


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("GET", "http://gw/gw/jobs"),
        ("POST", "http://gw/gw/jobs/job-1/cancel"),
        ("POST", "http://gw/gw/workflows/executions/wf-1/cancel"),
        ("POST", "http://gw/gw/knowledge/proposals/gp-1/decision"),
        ("POST", "https://models.example/v1/chat/completions"),
    ],
)
def test_other_requests_are_not_marked(method: str, url: str) -> None:
    """A tool may send the person's own decision: UMRS refuses it from an agent."""
    with acting_as_agent():
        assert run_actor_headers(method, url) == {}


def test_the_run_routes_behind_any_base() -> None:
    with acting_as_agent():
        for url in ("http://umrs/umrs/jobs?x=1", "http://h/rail/gw/workflows/a/trigger"):
            assert run_actor_headers("post", url) == {HEADER: "agent"}


# ── the site check-up is a person's own act (ADR-141 D-4) ────────────────────

CHECKUP = "/gw/sites/me/checkup"
GUARD = (
    'site checkup is a person\'s act: a site admin runs "r4 hpc checkup" in their own '
    "terminal. The assistant cannot start it."
)


def test_a_checkup_an_agent_asks_for_is_marked(platform: Platform) -> None:
    """The mark is what lets UMRS refuse it; a person's request has none."""
    platform.post(CHECKUP, json={})
    with acting_as_agent():
        platform.post(CHECKUP, json={})
        direct = run_actor_headers("POST", "http://umrs/umrs/sites/me/checkup/?x=1")
        read = run_actor_headers("POST", "http://gw/gw/sites/me/capabilities")
    assert platform.starts() == [(CHECKUP, None), (CHECKUP, "agent")]
    assert (direct, read) == ({HEADER: "agent"}, {})


DRIFT = "/gw/sites/me/capabilities/drift"
DRIFT_GUARD = (
    'site drift is a person\'s act: a site admin runs "r4 hpc drift" in their own '
    "terminal. The assistant cannot start it."
)


def test_a_drift_report_an_agent_asks_for_is_marked_on_the_get(platform: Platform) -> None:
    """ADR-141 slice 6: the report is a GET, and the mark is what lets UMRS
    refuse it. A person's read has none; the record's own GET is not marked."""
    platform.http.get(f"http://gw{DRIFT}")
    with acting_as_agent():
        platform.http.get(f"http://gw{DRIFT}")
        platform.http.get("http://gw/gw/sites/me/capabilities")
        direct = run_actor_headers("get", "http://umrs/umrs/sites/me/capabilities/drift/?x=1")
        posted = run_actor_headers("POST", f"http://gw{DRIFT}")
        checkup = run_actor_headers("GET", f"http://gw{CHECKUP}")
    record = "/gw/sites/me/capabilities"
    assert platform.seen == [("GET", DRIFT, None), ("GET", DRIFT, "agent"), ("GET", record, None)]
    assert (direct, posted, checkup) == ({HEADER: "agent"}, {}, {})


def test_a_person_reads_the_drift_report(platform: Platform) -> None:
    platform._site_person_only = Client._site_person_only  # type: ignore[attr-defined]
    assert Client.site_capability_drift(platform) == STARTED  # type: ignore[arg-type]
    assert platform.seen == [("GET", DRIFT, None)]


class _RefusesDrift:
    """A client whose transport fails the test when a request reaches it."""

    _api_prefix = "/gw"
    _config = SimpleNamespace(gateway_url="http://gw")
    _site_person_only = staticmethod(Client._site_person_only)

    class http:  # noqa: N801 - stands in for the client's attribute
        @staticmethod
        def get(*_args: Any, **_kwargs: Any) -> Any:
            raise AssertionError("the drift report reached the network")


@pytest.mark.parametrize("shell", [False, True], ids=["acting_as_agent", "companion_shell"])
def test_an_agent_cannot_read_the_drift_report(
    monkeypatch: pytest.MonkeyPatch, shell: bool
) -> None:
    """Refused before any request, in a tool of the assistant and in its shell."""
    monkeypatch.setenv("R4_COMPANION_SESSION", "1" if shell else "0")
    scope = contextlib.nullcontext() if shell else acting_as_agent()
    with scope, pytest.raises(R4Error) as refused:
        Client.site_capability_drift(_RefusesDrift())  # type: ignore[arg-type]
    assert refused.value.message == DRIFT_GUARD


def test_a_person_starts_a_checkup(platform: Platform) -> None:
    platform._site_person_only = Client._site_person_only  # type: ignore[attr-defined]
    assert Client.site_checkup(platform) == STARTED  # type: ignore[arg-type]
    assert platform.seen == [("POST", CHECKUP, None)]


class _Refuses:
    """A client whose transport fails the test when a request reaches it."""

    _api_prefix = "/gw"
    _config = SimpleNamespace(gateway_url="http://gw")
    _site_person_only = staticmethod(Client._site_person_only)

    class http:  # noqa: N801 - stands in for the client's attribute
        @staticmethod
        def post(*_args: Any, **_kwargs: Any) -> Any:
            raise AssertionError("the check-up reached the network")


@pytest.mark.parametrize("shell", [False, True], ids=["acting_as_agent", "companion_shell"])
def test_an_agent_cannot_start_a_checkup(monkeypatch: pytest.MonkeyPatch, shell: bool) -> None:
    """Refused before any request, in a tool of the assistant and in its shell."""
    monkeypatch.setenv("R4_COMPANION_SESSION", "1" if shell else "0")
    scope = contextlib.nullcontext() if shell else acting_as_agent()
    with scope, pytest.raises(R4Error) as refused:
        Client.site_checkup(_Refuses())  # type: ignore[arg-type]
    assert refused.value.message == GUARD


def _zmq_submit(platform: Platform, job_type: str) -> dict[str, Any]:
    transport = MagicMock()
    transport.request_job_submit.return_value = STARTED
    platform.router = SimpleNamespace(execute=lambda _op, http_fn, zmq_fn: zmq_fn())
    platform._ensure_transport_connected = lambda: True  # type: ignore[attr-defined]
    platform._get_username = lambda: "mika"  # type: ignore[attr-defined]
    platform.transport = transport  # type: ignore[attr-defined]
    platform.jobs.create(job_type, {"a": 1})
    spec: dict[str, Any] = transport.request_job_submit.call_args.args[1]["spec"]
    return spec


def test_a_zeromq_submit_names_the_agent_in_the_spec(platform: Platform) -> None:
    """That lane has no headers. Other job types keep their spec."""
    assert _zmq_submit(platform, "knowledge_ingest") == {"a": 1}
    with acting_as_agent():
        assert _zmq_submit(platform, "knowledge_ingest") == {"a": 1, "origin_actor": "agent"}
        assert _zmq_submit(platform, "hpc_script") == {"a": 1}


def test_the_callers_payload_is_not_changed() -> None:
    payload = {"job_type": "pipeline_run", "spec": {"a": 1}}
    with acting_as_agent():
        with_run_actor(payload)
    assert payload == {"job_type": "pipeline_run", "spec": {"a": 1}}
