"""Workflow execution shapes for the companion JSONL bridge.

The execution record is shared by ``workflow.detail`` and the owner-list page:
both relay UMRS fields directly rather than introducing a second UI DTO.
Pure schema: nothing here is imported by the bridge at runtime.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .rpc_schema_base import ResultSchemaRoot, absent


@dataclass(frozen=True)
class WorkflowStepProgress:
    """One step row of an execution record (UMRS ``StepProgress.to_dict``)."""

    name: str = ""
    status: str = ""
    started_at: Optional[float] = absent(None)
    finished_at: Optional[float] = absent(None)
    error: Optional[str] = absent(None)
    progress: float = absent(0.0)
    extra: Dict[str, Any] = absent(factory=dict)


@dataclass(frozen=True)
class WorkflowExecutionRecord:
    """The raw UMRS execution record (``ExecutionRecord.to_dict`` or its
    durable-job projection); relayed, so every key may be missing ({} when
    UMRS answers without one). ``progress`` is a 0..1 fraction."""

    execution_id: str = absent("")
    workflow_name: Optional[str] = absent(None)
    workflow_version: str = absent("")  # ADR-113 D-4
    source_sha256: str = absent("")
    user_id: str = absent("")
    status: str = absent("")
    submitted_at: Optional[float] = absent(None)
    started_at: Optional[float] = absent(None)
    finished_at: Optional[float] = absent(None)
    error: Optional[str] = absent(None)
    progress: Optional[float] = absent(None)
    params: Dict[str, Any] = absent(factory=dict)
    steps: List[WorkflowStepProgress] = absent(factory=list)
    # The A105 owner list carries step counters; detail carries full steps.
    steps_done: int = absent(0)
    steps_total: int = absent(0)
    artifacts: List[Any] = absent(factory=list)
    durable_job_id: Optional[str] = absent(None)
    durable_job: Dict[str, Any] = absent(factory=dict)
    cancel_requested: bool = absent(False)
    gates: Dict[str, Any] = absent(factory=dict)
    # Not in today's record; the TUI also reads the older ``results.steps`` map.
    results: Dict[str, Any] = absent(factory=dict)


@dataclass(frozen=True)
class WorkflowExecutionListResult:
    """workflow.executions.list: one raw UMRS owner-list page."""

    status: str = ""
    count: int = 0
    executions: List[WorkflowExecutionRecord] = field(default_factory=list)
    next_cursor: Optional[str] = None


WORKFLOWS_RESULT_TYPES: Dict[str, ResultSchemaRoot] = {
    "workflow.executions.list": WorkflowExecutionListResult,
}
