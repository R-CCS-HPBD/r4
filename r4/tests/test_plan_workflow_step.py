"""ADR-105 S8: deterministic workflow steps in a local plan run."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from r4_teamengine_spi.testing import MemoryAgentBroker, make_engine_context, make_services

from r4.teams.plan import PlanEngine, spec_from_plan
from r4.teams.plan.journal import JOURNAL_LABEL


class _ScriptedWorkflows:
    def __init__(
        self,
        signed: dict[str, Any],
        digest: str,
        committed: dict[str, Any],
        fail_at: str = "",
    ) -> None:
        self.signed = signed
        self.digest = digest
        self.committed = committed
        self.fail_at = fail_at
        self.plan_calls: list[dict[str, Any]] = []
        self.commit_calls: list[dict[str, Any]] = []

    def plan(self, **kwargs: Any) -> dict[str, Any]:
        self.plan_calls.append(kwargs)
        if self.fail_at == "plan":
            raise RuntimeError("scripted plan failure")
        return {
            "workflow_name": kwargs["workflow_name"],
            "signed": self.signed,
            "digest": self.digest,
        }

    def commit(self, **kwargs: Any) -> dict[str, Any]:
        self.commit_calls.append(kwargs)
        if self.fail_at == "commit":
            raise RuntimeError("scripted commit failure")
        return self.committed


class _ScriptedClient:
    def __init__(self, workflows: _ScriptedWorkflows) -> None:
        self.workflows = workflows


class _Approval:
    def __init__(self) -> None:
        self.digests: list[str] = []

    def take_commit_approval(self, digest: str) -> bool:
        self.digests.append(digest)
        return True


def _plan() -> dict[str, Any]:
    return {
        "plan_version": 1,
        "name": "workflow-only",
        "description": "Run one registered workflow without an agent turn.",
        "budget": {"max_tokens": 1000},
        "phases": [
            {
                "id": "main",
                "steps": [
                    {
                        "id": "compute",
                        "kind": "workflow",
                        "workflow": "relax@2.1.0",
                        "parameters": {
                            "structure": "Si",
                            "input_files": ["POSCAR", "INCAR"],
                        },
                    }
                ],
            }
        ],
        "output": {"run": "steps.compute.output"},
    }


def _services(tmp_path: Path, broker: MemoryAgentBroker):
    services = make_services(agents=broker)
    services.run = replace(services.run, working_dir=str(tmp_path))
    return services


def _compiled(engine: PlanEngine):
    spec, problems = spec_from_plan(_plan(), {}, project="test-project")
    assert not problems, problems
    return engine.compile(spec, make_engine_context())


async def _execute(engine: PlanEngine, services):
    run = await engine.start(_compiled(engine), services)
    events = [event async for event in run.events()]
    return run, events


@pytest.mark.asyncio
async def test_workflow_step_commits_signed_plan_without_agent_turn(tmp_path: Path) -> None:
    signed = {"plan_id": "plan-test", "parameters": {"structure": "Si"}}
    digest = "signed-plan-digest"
    committed = {
        "status": "ok",
        "execution_id": "wf-test-1",
        "plan_id": "plan-test",
        "workflow_name": "relax",
        "workflow_version": "2.1.0",
    }
    workflows = _ScriptedWorkflows(signed, digest, committed)
    approval = _Approval()
    broker = MemoryAgentBroker()
    engine = PlanEngine(client=_ScriptedClient(workflows), permission_manager=approval)

    run, events = await _execute(engine, _services(tmp_path, broker))

    _assert_success_result(run, events, broker, tmp_path, committed)
    _assert_workflow_calls(workflows, approval, signed, digest)


def _assert_success_result(
    run: Any,
    events: list[Any],
    broker: MemoryAgentBroker,
    tmp_path: Path,
    committed: dict[str, Any],
) -> None:
    assert run.state() == "done"
    assert broker.calls == []
    assert not [event for event in events if event.kind.value == "agent_started"]
    _assert_success_document(tmp_path, committed)


def _assert_success_document(tmp_path: Path, committed: dict[str, Any]) -> None:
    document = json.loads((tmp_path / "result.json").read_text())
    assert document["status"] == "success"
    assert document["output"] == {"run": committed}
    assert document["output"]["run"]["execution_id"] == "wf-test-1"
    assert document["steps"]["compute"]["ok"] == 1
    assert document["steps"]["compute"]["null"] == 0
    assert document["budget"]["agents_started"] == 0
    assert document["journal"] == JOURNAL_LABEL
    plan = json.loads((tmp_path / "plan.json").read_text())
    assert plan["phases"][0]["steps"][0]["kind"] == "workflow"


def _assert_workflow_calls(
    workflows: _ScriptedWorkflows, approval: _Approval, signed: dict[str, Any], digest: str
) -> None:
    assert workflows.plan_calls == [
        {
            "workflow_name": "relax",
            "version": "2.1.0",
            "parameters": {"structure": "Si"},
            "input_files": ["POSCAR", "INCAR"],
        }
    ]
    assert len(workflows.commit_calls) == 1
    assert workflows.commit_calls[0]["signed"] is signed
    assert workflows.commit_calls[0]["digest"] == digest
    assert workflows.commit_calls[0]["auto"] is False
    assert approval.digests == [digest]


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_at", ["plan", "commit"])
async def test_workflow_step_client_failure_is_a_bounded_step_failure(
    tmp_path: Path, fail_at: str
) -> None:
    signed = {"plan_id": "plan-test"}
    workflows = _ScriptedWorkflows(
        signed, "digest", {"execution_id": "must-not-be-recorded"}, fail_at
    )
    approval = _Approval()
    broker = MemoryAgentBroker()
    engine = PlanEngine(client=_ScriptedClient(workflows), permission_manager=approval)

    run, _events = await _execute(engine, _services(tmp_path, broker))

    assert run.state() == "failed"
    assert broker.calls == []
    assert len(workflows.plan_calls) == 1
    assert len(workflows.commit_calls) == int(fail_at == "commit")
    document = json.loads((tmp_path / "result.json").read_text())
    _assert_failure_result(document)


def _assert_failure_result(document: dict[str, Any]) -> None:
    assert document["status"] == "failed"
    assert document["output"] == {"run": None}
    assert document["steps"]["compute"]["ok"] == 0
    assert document["steps"]["compute"]["null"] == 1
    assert document["steps"]["compute"]["null_reasons"][0].startswith("workflow_failed:")
    assert "must-not-be-recorded" not in json.dumps(document)
