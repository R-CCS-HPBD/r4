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
class WorkflowChunk:
    """One child run of a chunked workflow parent (UMRS ``WorkflowChunk``)."""

    index: int = 0
    execution_id: str = ""
    durable_job_id: str = ""
    status: str = ""
    items: int = 0
    input_manifest_digest: Optional[str] = absent(None)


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
class WorkflowServingWait:
    """A serving step's open wait for its endpoint (server-computed times)."""

    status: str = absent("")
    since: Optional[float] = absent(None)
    gives_up_in_sec: Optional[int] = absent(None)


@dataclass(frozen=True)
class WorkflowStepServe:
    """One ``serving.steps`` entry: the step's endpoint key and phase."""

    # phase: routed | routing_error | gave_up | waiting | not_run | deferred | planned
    endpoint: Optional[str] = absent(None)
    phase: str = absent("")
    model: Optional[str] = absent(None)
    requires: List[str] = absent(factory=list)
    wait: WorkflowServingWait = absent(factory=WorkflowServingWait)
    start: Optional[str] = absent(None)
    waits_for: List[str] = absent(factory=list)


@dataclass(frozen=True)
class WorkflowServingEndpoint:
    """One ``serving.endpoints`` row (UMRS ``workflow_serving_view``); any key may be missing."""

    # An allowlist cut by visibility (full | shared | hidden).
    key: str = absent("")
    model: Optional[str] = absent(None)
    variant: Optional[str] = absent(None)
    origin: str = absent("")
    visibility: str = absent("")
    status: str = absent("")
    steps: List[str] = absent(factory=list)
    job_id: str = absent("")
    hard_deadline: bool = absent(False)
    serve_remaining_sec: Optional[int] = absent(None)
    serve_ceiling_at: Optional[str] = absent(None)
    expires_in_sec: Optional[int] = absent(None)
    error: str = absent("")
    keep: Optional[str] = absent(None)
    keep_source: Optional[str] = absent(None)
    release: str = absent("")
    start: Optional[str] = absent(None)
    lead_sec: int = absent(0)


@dataclass(frozen=True)
class WorkflowServing:
    """``execution.serving`` v1 (status GET only), or ``{"v": 1, "unavailable": <reason>}``."""

    v: int = absent(1)
    run_terminal: bool = absent(False)
    endpoints: List[WorkflowServingEndpoint] = absent(factory=list)
    steps: Dict[str, WorkflowStepServe] = absent(factory=dict)
    unavailable: str = absent("")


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
    # Slice 5b: the status GET's serving block (absent: an older server).
    serving: Optional[WorkflowServing] = absent(None)
    # ADR-115 S8: child runs of a chunked parent (absent: an older server).
    chunks: List[WorkflowChunk] = absent(factory=list)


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
