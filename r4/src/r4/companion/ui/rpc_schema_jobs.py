"""Durable-job owner-list shapes for the companion JSONL bridge.

These types describe UMRS ``JobResponse`` rows. They intentionally differ
from ``get_job``'s small local/durable union: the bridge relays this raw owner
page and does not reshape it into that detail projection. Pure schema only.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .rpc_schema_base import ResultSchemaRoot, absent


@dataclass(frozen=True)
class DurableJobAttemptRecord:
    """One raw UMRS ``AttemptResponse`` row, when an owner row includes it."""

    attempt_id: str = ""
    job_id: str = ""
    attempt_no: int = 0
    backend: str = ""
    backend_ref: Optional[str] = None
    status: str = ""
    started_at: Optional[str] = None
    ended_at: Optional[str] = None
    exit_reason: Optional[str] = None
    log_uri: Optional[str] = None
    status_detail: Optional[str] = None
    metrics: Dict[str, Any] = field(default_factory=dict)
    created_at: str = ""


@dataclass(frozen=True)
class DurableJobListRow:
    """One raw UMRS ``JobResponse`` durable-job owner-list row."""

    job_id: str = ""
    project_id: str = ""
    user_id: str = ""
    job_type: str = ""
    spec: Dict[str, Any] = field(default_factory=dict)
    status: str = ""
    priority: int = 0
    desired_max_attempts: int = 0
    restart_policy: str = ""
    ttl_seconds: Optional[int] = None
    remaining_alive_seconds: Optional[int] = None
    fan_out_child_job_ids: List[str] = field(default_factory=list)
    venue: str = ""
    next_run_at: Optional[str] = None
    active_attempt_id: Optional[str] = None
    commit_attempt_id: Optional[str] = None
    created_at: str = ""
    updated_at: str = ""
    last_state_change_at: Optional[str] = None
    attempts: Optional[List[DurableJobAttemptRecord]] = absent(None)
    # Some workflow-job owners expose this linkage beside the normal job id.
    execution_id: Optional[str] = absent(None)


@dataclass(frozen=True)
class DurableJobListResult:
    """jobs.durable.list: one raw UMRS durable-job owner-list page."""

    jobs: List[DurableJobListRow] = field(default_factory=list)
    total: int = 0
    limit: int = 0
    offset: int = 0
    next_cursor: Optional[str] = None


JOBS_RESULT_TYPES: Dict[str, ResultSchemaRoot] = {
    "jobs.durable.list": DurableJobListResult,
}
