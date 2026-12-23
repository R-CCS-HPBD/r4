"""Resume replays committed workflow steps without committing them again."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from r4_contracts.taint import TaintedSegment
from r4_contracts.team_engine.services import AgentTurnRequest, AgentTurnResult
from r4_teamengine_spi.testing import MemoryAgentBroker, make_engine_context, make_services

from r4.teams.plan import PlanEngine, spec_from_plan
from r4.teams.plan.journal import JOURNAL_LABEL


class _ScriptedWorkflows:
    def __init__(self, signed: dict[str, Any], digest: str, committed: dict[str, Any]) -> None:
        self.signed = signed
        self.digest = digest
        self.committed = committed
        self.plan_calls: list[dict[str, Any]] = []
        self.commit_calls: list[dict[str, Any]] = []
        self.fail_commit = False

    def plan(self, **kwargs: Any) -> dict[str, Any]:
        self.plan_calls.append(kwargs)
        return {"signed": self.signed, "digest": self.digest}

    def commit(self, **kwargs: Any) -> dict[str, Any]:
        if self.fail_commit:
            raise RuntimeError("scripted commit failure")
        self.commit_calls.append(kwargs)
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


class _TaintedBroker(MemoryAgentBroker):
    async def run_turn(self, request: AgentTurnRequest) -> AgentTurnResult:
        result = await super().run_turn(request)
        if not request.label.startswith("source"):
            return result
        return replace(
            result,
            taint_out=(
                TaintedSegment(
                    text_excerpt="Si",
                    taint_class="structure",
                    source_tool="source",
                    registered_at=1.0,
                ),
            ),
        )


def _plan() -> dict[str, Any]:
    return {
        "plan_version": 1,
        "name": "workflow-resume",
        "description": "resume a committed workflow",
        "budget": {"max_tokens": 100_000},
        "phases": [
            {
                "id": "main",
                "steps": [
                    {"id": "source", "kind": "agent", "prompt": "return a structure"},
                    {
                        "id": "compute",
                        "kind": "workflow",
                        "workflow": "relax@2.1.0",
                        "parameters": {
                            "structure": "{{steps.source.output}}",
                            "input_files": ["POSCAR"],
                        },
                    },
                    {
                        "id": "consume",
                        "kind": "agent",
                        "prompt": "use {{steps.compute.output.execution_id}}",
                    },
                ],
            }
        ],
        "output": {
            "run": "steps.compute.output",
            "answer": "steps.consume.output",
        },
    }


def _services(tmp_path: Path, broker: MemoryAgentBroker, attempt: int):
    services = make_services(agents=broker, run_id="run-1", attempt_id=f"attempt-{attempt}")
    services.run = replace(services.run, working_dir=str(tmp_path))
    return services


def _compiled(engine: PlanEngine):
    spec, problems = spec_from_plan(_plan(), {}, project="test-project")
    assert not problems, problems
    return engine.compile(spec, make_engine_context())


async def _attempt(
    tmp_path: Path,
    workflows: _ScriptedWorkflows,
    approval: _Approval,
    broker: MemoryAgentBroker,
    attempt: int,
    ref=None,
):
    engine = PlanEngine(client=_ScriptedClient(workflows), permission_manager=approval)
    run = await engine.start(_compiled(engine), _services(tmp_path, broker, attempt))
    if ref is not None:
        await run.resume(ref)
    events = [event async for event in run.events()]
    return run, events


def _workflow_records(tmp_path: Path) -> list[dict[str, Any]]:
    return [
        record
        for record in (
            json.loads(line)
            for line in (tmp_path / "journal.jsonl").read_text(encoding="utf-8").splitlines()
        )
        if record.get("kind") == "workflow"
    ]


@pytest.mark.asyncio
async def test_completed_workflow_step_replays_without_recommit(tmp_path: Path) -> None:
    committed = {"execution_id": "execution-1", "run_id": "workflow-run-1", "value": 7}
    workflows = _ScriptedWorkflows({"plan_id": "plan-1"}, "digest-1", committed)
    approval = _Approval()
    first_broker = _TaintedBroker({"source": "Si", "consume": "done"})
    first, first_events = await _attempt(tmp_path, workflows, approval, first_broker, 1)
    assert first_events[-1].kind.value == "run_completed"
    first_result = json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))
    first_records = _workflow_records(tmp_path)
    ref = await first.checkpoint()

    second_broker = _TaintedBroker({"source": "changed", "consume": "changed"})
    second, second_events = await _attempt(tmp_path, workflows, approval, second_broker, 2, ref)
    second_result = json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))

    assert {
        "plan_calls": len(workflows.plan_calls),
        "commit_calls": len(workflows.commit_calls),
        "approvals": approval.digests,
        "output": second_result["output"],
        "taint": second_result["taint"],
        "replayed": second_result["budget"]["replayed"],
        "agents_started": second_result["budget"]["agents_started"],
        "broker_calls": len(second_broker.calls),
        "records": _workflow_records(tmp_path),
        "journal": second_events[0].payload["journal"],
        "resumed_from": second_events[0].payload["resumed_from"],
        "status": (await second.result()).status,
    } == {
        "plan_calls": 1,
        "commit_calls": 1,
        "approvals": ["digest-1"],
        "output": first_result["output"],
        "taint": first_result["taint"],
        "replayed": 3,
        "agents_started": 0,
        "broker_calls": 0,
        "records": first_records,
        "journal": JOURNAL_LABEL,
        "resumed_from": "attempt-1",
        "status": "success",
    }
    assert second_result["output"]["run"] == {
        "execution_id": "execution-1",
        "run_id": "workflow-run-1",
        "value": 7,
    }


@pytest.mark.asyncio
async def test_failed_workflow_step_runs_live_on_resume(tmp_path: Path) -> None:
    workflows = _ScriptedWorkflows(
        {"plan_id": "plan-1"}, "digest-1", {"execution_id": "execution-1"}
    )
    workflows.fail_commit = True
    approval = _Approval()
    broker = MemoryAgentBroker({"source": "Si", "consume": "done"})
    first, first_events = await _attempt(tmp_path, workflows, approval, broker, 1)
    assert (
        first_events[-1].kind.value,
        json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))["status"],
        _workflow_records(tmp_path),
    ) == ("run_completed", "partial", [])
    ref = await first.checkpoint()

    workflows.fail_commit = False
    second, second_events = await _attempt(tmp_path, workflows, approval, broker, 2, ref)

    records = _workflow_records(tmp_path)
    assert {
        "plan_calls": len(workflows.plan_calls),
        "commit_calls": len(workflows.commit_calls),
        "event": second_events[-1].kind.value,
        "status": (await second.result()).status,
        "records": [(record["attempt"], record["ok"]) for record in records],
    } == {
        "plan_calls": 2,
        "commit_calls": 1,
        "event": "run_completed",
        "status": "success",
        "records": [("attempt-2", True)],
    }
