"""A committed workflow identity survives interruption before step success."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from test_plan_workflow_resume import (
    _Approval,
    _attempt,
    _ScriptedWorkflows,
    _TaintedBroker,
    _workflow_records,
)

from r4.teams.plan import run as plan_run


@pytest.mark.asyncio
async def test_commit_identity_is_journalled_before_step_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    committed = {"execution_id": "execution-1", "run_id": "workflow-run-1", "value": 7}
    workflows = _ScriptedWorkflows({"plan_id": "plan-1"}, "digest-1", committed)
    approval = _Approval()
    broker = _TaintedBroker({"source": "Si", "consume": "done"})
    original_add = plan_run._Tally.add

    def interrupt_at_success(
        self: Any, ok: bool, reason: str = "", *, replayed: bool = False
    ) -> None:
        if ok and not replayed and workflows.commit_calls:
            raise asyncio.CancelledError
        original_add(self, ok, reason, replayed=replayed)

    with monkeypatch.context() as patch:
        patch.setattr(plan_run._Tally, "add", interrupt_at_success)
        first, events = await _attempt(tmp_path, workflows, approval, broker, 1)

    records = _workflow_records(tmp_path)
    assert (
        first.state(),
        events[-1].kind.value,
        len(workflows.plan_calls),
        len(workflows.commit_calls),
        [(record["ok"], record["output"]) for record in records],
    ) == ("cancelled", "run_cancelled", 1, 1, [(True, committed)])
    assert first._task is not None
    with pytest.raises(asyncio.CancelledError):
        await first._task

    ref = await first.checkpoint()
    second, second_events = await _attempt(tmp_path, workflows, approval, broker, 2, ref)

    assert (
        second_events[-1].kind.value,
        (await second.result()).status,
        len(workflows.plan_calls),
        len(workflows.commit_calls),
        [record["attempt"] for record in _workflow_records(tmp_path)],
    ) == ("run_completed", "success", 1, 1, ["attempt-1"])
