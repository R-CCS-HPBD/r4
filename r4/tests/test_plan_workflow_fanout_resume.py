"""Mapped workflow calls retain their own committed identity on resume."""

from __future__ import annotations

import json
import threading
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from r4_teamengine_spi.testing import MemoryAgentBroker, make_engine_context, make_services

from r4.teams.plan import PlanEngine, spec_from_plan
from r4.teams.plan.engine import PlanProgram


class _ScriptedWorkflows:
    """Return a different committed run for every call, failing one first attempt."""

    def __init__(self) -> None:
        self.plan_calls: list[dict[str, Any]] = []
        self.commit_calls: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._failed = False

    def plan(self, **kwargs: Any) -> dict[str, Any]:
        with self._lock:
            self.plan_calls.append(kwargs)
            number = len(self.plan_calls)
        return {
            "signed": {"workflow": kwargs["workflow_name"], "parameters": kwargs["parameters"]},
            "digest": f"digest-{number}",
        }

    def commit(self, **kwargs: Any) -> dict[str, Any]:
        with self._lock:
            self.commit_calls.append(kwargs)
            number = len(self.commit_calls)
            fail = not self._failed
            self._failed = True
        if fail:
            raise RuntimeError("scripted item commit failure")
        return {"ok": True, "status": "committed", "execution_id": f"execution-{number}"}


class _ScriptedClient:
    def __init__(self, workflows: _ScriptedWorkflows) -> None:
        self.workflows = workflows


class _Approval:
    def take_commit_approval(self, digest: str) -> bool:
        return bool(digest)


def _mapped_program() -> PlanProgram:
    raw = {
        "plan_version": 1,
        "name": "mapped-workflow-resume",
        "description": "replay each mapped workflow item",
        "budget": {"max_tokens": 100_000},
        "params": {
            "items": {
                "type": "array",
                "default": [{"name": "same"}, {"name": "same"}, {"name": "same"}],
            }
        },
        "phases": [
            {
                "id": "main",
                "steps": [
                    {
                        "id": "mapped",
                        "kind": "map",
                        "over": "params.items",
                        "max_items": 3,
                        "stages": [{"kind": "agent", "prompt": "placeholder"}],
                    }
                ],
            }
        ],
        "output": {"items": "steps.mapped.output"},
    }
    spec, problems = spec_from_plan(raw, {}, project="test-project")
    assert not problems, problems
    assert spec is not None and spec.plan is not None
    # The public grammar currently admits agent/reduce stages only.  Exercise
    # the executor's internal workflow-call seam without widening that grammar.
    spec.plan["phases"][0]["steps"][0]["stages"] = [
        {
            "kind": "workflow",
            "workflow": "relax@2",
            "parameters": {"structure": "same-for-every-item"},
        }
    ]
    return PlanProgram(spec, make_engine_context())


def _fanned_program() -> PlanProgram:
    program = _mapped_program()
    program.spec.plan["phases"][0]["steps"][0] = {
        "id": "mapped",
        "kind": "workflow",
        "workflow": "relax@2",
        "parameters": {"structure": "same-for-every-item"},
        "fanout": {"count": 3},
    }
    return PlanProgram(program.spec, make_engine_context())


def _services(tmp_path: Path, broker: MemoryAgentBroker, attempt: int):
    services = make_services(agents=broker, run_id="run-1", attempt_id=f"attempt-{attempt}")
    services.run = replace(services.run, working_dir=str(tmp_path))
    return services


async def _attempt(
    tmp_path: Path,
    program: PlanProgram,
    workflows: _ScriptedWorkflows,
    approval: _Approval,
    attempt: int,
    ref=None,
) -> dict[str, Any]:
    engine = PlanEngine(client=_ScriptedClient(workflows), permission_manager=approval)
    run = await engine.start(program, _services(tmp_path, MemoryAgentBroker(), attempt))
    if ref is not None:
        await run.resume(ref)
    return await _drain(run, tmp_path)


async def _drain(run: Any, tmp_path: Path) -> dict[str, Any]:
    async for _event in run.events():
        pass
    assert run._task is not None
    await run._task
    return json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))


def _workflow_records(tmp_path: Path) -> list[dict[str, Any]]:
    return [
        json.loads(line)
        for line in (tmp_path / "journal.jsonl").read_text(encoding="utf-8").splitlines()
        if json.loads(line).get("kind") == "workflow"
    ]


def _assert_item_records(
    records: list[dict[str, Any]],
    expected_indices: set[int],
    expected_count: int,
    *,
    fanout: bool = False,
) -> None:
    assert len(records) == expected_count
    assert len({record["call_key"] for record in records}) == expected_count
    identity = "replica" if fanout else "item_index"
    assert {record[identity] for record in records} == expected_indices


def _assert_first_attempt(
    workflows: _ScriptedWorkflows,
    first: dict[str, Any],
    records: list[dict[str, Any]],
    *,
    fanout: bool = False,
) -> tuple[list[Any], int, list[dict[str, Any]]]:
    items = first["output"]["items"]
    successes = [item for item in items if item is not None]
    failed_index = items.index(None)
    assert first["status"] == "partial"
    assert len(successes) == 2
    assert len({item["execution_id"] for item in successes}) == 2
    assert (len(workflows.plan_calls), len(workflows.commit_calls)) == (3, 3)
    _assert_item_records(records, {0, 1, 2} - {failed_index}, 2, fanout=fanout)
    return items, failed_index, successes


def _assert_replayed_items(
    first_items: list[Any],
    second_items: list[Any],
    failed_index: int,
    first_successes: list[dict[str, Any]],
) -> None:
    previous_ids = {item["execution_id"] for item in first_successes}
    for index, (before, after) in enumerate(zip(first_items, second_items, strict=True)):
        if index == failed_index:
            assert before is None
            assert after["execution_id"] not in previous_ids
        else:
            assert after == before


def _assert_second_attempt(
    workflows: _ScriptedWorkflows,
    second: dict[str, Any],
    records: list[dict[str, Any]],
    first_items: list[Any],
    failed_index: int,
    first_successes: list[dict[str, Any]],
    *,
    fanout: bool = False,
) -> None:
    second_items = second["output"]["items"]
    assert second["status"] == "success"
    assert (len(workflows.plan_calls), len(workflows.commit_calls)) == (4, 4)
    mapped = second["steps"]["mapped"]
    assert (mapped["replayed"], mapped["ok"], mapped["null"]) == (2, 3, 0)
    _assert_replayed_items(first_items, second_items, failed_index, first_successes)

    _assert_item_records(records, {0, 1, 2}, 3, fanout=fanout)
    assert [record["attempt"] for record in records].count("attempt-2") == 1
    parameter_sets = {
        json.dumps(call["parameters"], sort_keys=True) for call in workflows.plan_calls
    }
    assert len(parameter_sets) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("fanout", [False, True], ids=["map", "fanout"])
async def test_mapped_workflow_resume_replays_each_item_without_recommit(
    tmp_path: Path, fanout: bool
) -> None:
    workflows = _ScriptedWorkflows()
    approval = _Approval()
    program = _fanned_program() if fanout else _mapped_program()

    first_run = await PlanEngine(
        client=_ScriptedClient(workflows), permission_manager=approval
    ).start(program, _services(tmp_path, MemoryAgentBroker(), 1))
    first = await _drain(first_run, tmp_path)
    first_items, failed_index, first_successes = _assert_first_attempt(
        workflows, first, _workflow_records(tmp_path), fanout=fanout
    )

    second = await _attempt(tmp_path, program, workflows, approval, 2, await first_run.checkpoint())
    _assert_second_attempt(
        workflows,
        second,
        _workflow_records(tmp_path),
        first_items,
        failed_index,
        first_successes,
        fanout=fanout,
    )
