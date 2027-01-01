"""A run told to change files and check them carries the tools for it.

Family selection reads the task's words, and a task seldom says "shell": until
2026-12-25 a worker's requests had no ``shell_exec`` although its rules ask for
checks. The session, its catalog and the selection are real here; the model
call is replaced by a probe that keeps the request.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from bridge_rpc_harness import FakeClient
from worker_fakes import Harness, make_repo, worker_cli

from r4 import workers
from r4.companion.agent import ResearchCompanion
from r4.companion.tool_selection import CODING_TOOLS

TASKS = {
    "fix": 'parse_limit in src/limits.py returns None for "0". Make it return 0.',
    "test": "Add a test for parse_limit that covers an empty string.",
    "document": "docs/setup.md still names the old option --fast. Replace it with --quick.",
    "refactor": "Split build_report into smaller functions. Behaviour stays the same.",
}


class Requests:
    """The tool names of each request an agent would have sent."""

    def __init__(self) -> None:
        self.tools: list[set[str]] = []

    def watch(self, agent: Any) -> Any:
        agent._run_agentic_turn = self._turn
        return agent

    def _turn(self, *, tool_schemas: list[dict[str, Any]], **_kwargs: Any) -> str:
        self.tools.append({schema["function"]["name"] for schema in tool_schemas})
        return "done"


@pytest.fixture
def requests() -> Requests:
    return Requests()


@pytest.fixture
def real(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, requests: Requests):
    """Every headless turn opens a real session in a scratch repository."""
    from r4.companion import session_worktree, user_hooks
    from r4.companion.sandbox import installed_sandbox, set_current_sandbox
    from r4.companion.session import CompanionSession

    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    monkeypatch.chdir(make_repo(tmp_path / "repo"))
    before = (installed_sandbox(), user_hooks._current_user_hooks)
    harness = Harness().install(monkeypatch)

    def open_real(*_args: Any, **_kwargs: Any) -> CompanionSession:
        session = CompanionSession(session_id="s-real-0002", name="Headless", client=FakeClient())
        session.agent.model = "stub-model"
        session._await_model_ready = lambda *a, **k: None  # type: ignore[method-assign]
        requests.watch(session.agent)
        harness.sessions.append(session)  # type: ignore[arg-type]
        return session

    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", open_real)
    yield harness
    harness.release()
    session_worktree.set_current_controller(None)
    set_current_sandbox(before[0])
    user_hooks.set_current_user_hooks(before[1])


@pytest.mark.parametrize("task", TASKS.values(), ids=TASKS)
def test_a_workers_request_carries_what_its_rules_rely_on(
    real: Harness, requests: Requests, tmp_path: Path, task: str
) -> None:
    path = tmp_path / "task.md"
    path.write_text(task)

    assert worker_cli("run", "--task-file", str(path), "--id", "t1", "--sandbox", "off") == 0

    assert workers.RULES_TOOLS <= requests.tools[0]
    # Selection still runs: what neither the task nor the rules need stays out.
    assert not {"workflow_run", "endpoint_provision"} & requests.tools[0]


def _print_run(prompt: str, *, allow_all_tools: bool = False, mode: str | None = None) -> None:
    from r4.companion.ui import _launch_headless

    client = SimpleNamespace(config=SimpleNamespace())
    _launch_headless(
        client=client,
        prompt=prompt,
        session_id=None,
        model=None,
        skill=None,
        system=None,
        allow_all_tools=allow_all_tools,
        mode=mode,
    )


@pytest.mark.parametrize(
    "flags", [{"allow_all_tools": True}, {"mode": "autopilot"}], ids=["yolo", "mode"]
)
def test_an_autopilot_print_run_carries_the_coding_tools(
    real: Harness, requests: Requests, flags: dict[str, Any]
) -> None:
    _print_run(TASKS["fix"], **flags)

    assert CODING_TOOLS <= requests.tools[0]


@pytest.mark.parametrize("mode", [None, "chat", "plan"])
def test_a_print_run_that_asks_declares_no_tools(
    real: Harness, requests: Requests, mode: str | None
) -> None:
    _print_run(TASKS["fix"], mode=mode)

    assert "shell_exec" not in requests.tools[0]  # it would be refused: nobody can approve


def _tool(name: str) -> dict[str, Any]:
    return {"name": name, "description": name, "parameters": {"type": "object"}}


CATALOG = [_tool(name) for name in ("python_exec", "final_output", *sorted(CODING_TOOLS))]


def _agent(requests: Requests, monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    agent = requests.watch(ResearchCompanion(MagicMock()))
    agent.needed_tools = CODING_TOOLS
    return agent


def test_a_needed_tool_the_policy_denies_is_not_sent(
    requests: Requests, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = _agent(requests, monkeypatch)
    agent._session_denied_tools = {"shell_exec"}
    monkeypatch.setattr(agent, "_denies_whole_tool", lambda name: True)

    agent.send("do it", tools=CATALOG)

    assert requests.tools[0] >= CODING_TOOLS - {"shell_exec"}
    assert "shell_exec" not in requests.tools[0]


@pytest.mark.parametrize(
    "limit",
    [
        {"offer_only_names": frozenset({"file_read"})},
        {"tool_refusals": {"shell_exec": "the skill does not allow it"}},
    ],
    ids=["read-only", "skill"],
)
def test_a_needed_tool_the_turn_refuses_stays_refused(
    requests: Requests, monkeypatch: pytest.MonkeyPatch, limit: dict[str, Any]
) -> None:
    agent = _agent(requests, monkeypatch)

    agent.send("do it", tools=CATALOG, **limit)

    assert "shell_exec" in agent._turn_refusals


def test_a_needed_tool_the_caller_did_not_give_is_not_added(
    requests: Requests, monkeypatch: pytest.MonkeyPatch
) -> None:
    _agent(requests, monkeypatch).send("do it", tools=[_tool("file_read")])

    assert not {"shell_exec", "file_edit"} & requests.tools[0]


def test_a_tight_budget_drops_the_other_tools_first(
    requests: Requests, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The trim keeps the earliest tools (``fit_payload``)."""
    counted = _agent(requests, monkeypatch).wire_tools_for_budget(CATALOG, "use python")

    names = [tool["name"] for tool in counted]
    assert max(map(names.index, CODING_TOOLS)) < names.index("python_exec")


def test_a_team_roles_request_carries_the_coding_tools(
    requests: Requests, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4.teamup.role_agent import _default_factory, run_agent_turn

    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    run_agent_turn(
        MagicMock(),
        label="pg",
        prompt="What is your next action as PG?",
        system="You are the Programmer.",
        tools=CATALOG,
        model="stub-model",
        permission_manager=None,
        factory=lambda client, **kw: requests.watch(_default_factory(client, **kw)),
    )

    assert CODING_TOOLS <= requests.tools[0]
    assert "python_exec" not in requests.tools[0]
