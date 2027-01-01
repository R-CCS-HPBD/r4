"""
Job management client for R4 SDK.

Provides access to the UMRS job tracking API for monitoring
long-running operations like index building, RAG pipeline runs,
and endpoint provisioning.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Any, Dict, Iterator, List, Optional
from urllib.parse import quote

from .actor import with_run_actor
from .errors import APIError, R4ConnectionError, R4Error, R4TimeoutError

if TYPE_CHECKING:
    from .client import Client


#: What to do after a refused plan or commit of a script job, by typed code.
_PLAN_NEXT_STEP = {
    "jobs.plan_invalid": (
        "Nothing was started. The plan was changed after the server signed it, or the "
        "server's key changed. Plan again and pass the plan on unchanged."
    ),
    "jobs.plan_expired": "Nothing was started. Plan again and commit within 15 minutes.",
    "jobs.plan_mismatch": (
        "Nothing was started. The plan does not fit this commit: it was made by another "
        "user or for another project, by another asker or in another session, or the "
        "approval is for another plan. Plan again where you will commit it."
    ),
    "jobs.plan_stale": (
        "Nothing was started. What the job would use changed since the plan. Plan again "
        "and review the new plan."
    ),
    "jobs.auto_commit_refused": (
        "Nothing was started. An unattended commit starts only when the project has an "
        "auto-commit threshold and the plan's GPU-hours are within it. A person must "
        "approve this plan: commit it in chat mode, where the approval card is shown, "
        "or the person runs `r4 job commit --plan FILE` in their own terminal."
    ),
    "jobs.conflict": "Nothing was started. Plan again.",
    "jobs.bad_request": "Nothing was started. Correct the script path or the sbatch arguments.",
    "jobs.unavailable": "Send the same call again: a plan starts at most one job.",
    "jobs.policy_unavailable": (
        "Nothing was started. The project's plan rules cannot be read right now; try again later."
    ),
    "hpcaccess.budget_exceeded": (
        "Nothing was started. Ask for less time or fewer GPUs, or ask the project's owner "
        "to raise its GPU-hour budget."
    ),
    "hpcaccess.ledger_unavailable": "Nothing was started. Try again later.",
}
_PLAN_ACCESS_NEXT_STEP = (
    "Nothing was started. Ask the site operator or an administrator about the "
    "project's access to this site."
)
#: After a request whose outcome UMRS did not state, by verb.
_PLAN_ANSWER_LOST = {
    "plan": (
        "Nothing was started: a plan runs nothing. Try again; if it keeps failing, tell "
        "the operator."
    ),
    "commit": (
        "UMRS did not confirm the commit, so the job may have started. Commit the same "
        "plan again: a plan starts at most one job. If the plan has expired, look for "
        "the job in `r4 job list` before you plan again."
    ),
}


def _answer_lost(error: R4Error, code: str) -> bool:
    """Whether ``error`` leaves open what UMRS did: a gateway's untyped 5xx, a
    broken connection, or a database that failed at an unknown point."""
    if code:
        return code == "database.unavailable"
    status = error.details.get("status_code")
    if status is not None:
        return bool(status >= 500)
    # A plain R4Error is a transport failure (_http.map_httpx_error).
    return type(error) in (R4Error, R4ConnectionError, R4TimeoutError)


def _plan_next_step(error: R4Error, code: str, verb: str) -> Optional[str]:
    if _answer_lost(error, code):
        return _PLAN_ANSWER_LOST[verb]
    access = _PLAN_ACCESS_NEXT_STEP if code.startswith("hpcaccess.") else None
    return _PLAN_NEXT_STEP.get(code, access)


def _plan_error(error: R4Error, verb: str) -> R4Error:
    """``error`` of a job ``plan`` or ``commit``, its ``hint`` naming the next step."""
    code = str(error.details.get("code") or "")
    status = error.details.get("status_code")
    if status in (404, 405) and not code:
        return R4Error(
            "This UMRS server cannot plan script jobs: it is older than this r4",
            {
                "code": "jobs.plan_unsupported",
                "status_code": status,
                "hint": "Nothing was started. Ask the operator to update UMRS.",
            },
        )
    hint = _plan_next_step(error, code, verb)
    if hint:
        error.details["hint"] = hint
    return error


@contextmanager
def _plan_errors(verb: str) -> Iterator[None]:
    """Explain what a refused job ``plan`` or ``commit`` leaves to do."""
    try:
        yield
    except R4Error as exc:
        explained = _plan_error(exc, verb)
        if explained is exc:
            raise
        raise explained from exc


@dataclass
class JobAttempt:
    """Information about a job attempt."""

    attempt_id: str
    job_id: str
    attempt_no: int
    backend: str
    backend_ref: Optional[str]
    status: str
    started_at: Optional[datetime]
    ended_at: Optional[datetime]
    exit_reason: Optional[str]
    log_uri: Optional[str]
    status_detail: Optional[str]
    metrics: Dict[str, Any] = field(default_factory=dict)
    created_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "JobAttempt":
        """Create from API response dict."""
        return cls(
            attempt_id=data.get("attempt_id", ""),
            job_id=data.get("job_id", ""),
            attempt_no=data.get("attempt_no", 0),
            backend=data.get("backend", ""),
            backend_ref=data.get("backend_ref"),
            status=data.get("status", ""),
            started_at=_parse_datetime(data.get("started_at")),
            ended_at=_parse_datetime(data.get("ended_at")),
            exit_reason=data.get("exit_reason"),
            log_uri=data.get("log_uri"),
            status_detail=data.get("status_detail"),
            metrics=data.get("metrics", {}),
            created_at=_parse_datetime(data.get("created_at")),
        )


@dataclass
class Job:
    """Information about a job."""

    job_id: str
    project_id: str
    user_id: str
    job_type: str
    spec: Dict[str, Any]
    status: str
    priority: int
    max_attempts: int
    restart_policy: str
    created_at: Optional[datetime]
    updated_at: Optional[datetime]
    active_attempt_id: Optional[str] = None
    commit_attempt_id: Optional[str] = None
    attempts: List[JobAttempt] = field(default_factory=list)
    # The site that claims the row (multi-HPC plan S3; "" = shared row,
    # None = a server that does not report it yet).
    venue: Optional[str] = None
    request_id: Optional[str] = None
    parent_job_id: Optional[str] = None
    fan_out_child_job_ids: List[str] = field(default_factory=list)
    # How far a cancel got (ADR-139 D-5). A cancel sets it from its answer,
    # with the server's own message; a job read carries the state of a
    # cancelled job (2026-12-31). None from an older server.
    cancel_state: Optional[str] = None
    cancel_message: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Job":
        """Create from API response dict."""
        # F-004: UMRS may return ``"attempts": null`` for jobs without a
        # materialised attempt list; ``data.get("attempts", [])`` does NOT
        # fall back to ``[]`` when the key is present with a None value, so
        # we coalesce explicitly.
        raw_attempts = data.get("attempts") or []
        attempts = [JobAttempt.from_dict(a) for a in raw_attempts]
        return cls(
            job_id=data.get("job_id", ""),
            project_id=data.get("project_id", ""),
            user_id=data.get("user_id", ""),
            job_type=data.get("job_type", ""),
            spec=data.get("spec", {}),
            status=data.get("status", ""),
            priority=data.get("priority", 0),
            max_attempts=data.get("desired_max_attempts", data.get("max_attempts", 3)),
            restart_policy=data.get("restart_policy", "on_crash"),
            created_at=_parse_datetime(data.get("created_at")),
            updated_at=_parse_datetime(data.get("updated_at")),
            active_attempt_id=data.get("active_attempt_id"),
            commit_attempt_id=data.get("commit_attempt_id"),
            attempts=attempts,
            venue=data.get("venue"),
            request_id=data.get("request_id"),
            parent_job_id=data.get("parent_job_id"),
            fan_out_child_job_ids=data.get("fan_out_child_job_ids") or [],
            cancel_state=data.get("cancel_state") or None,
        )


def _parse_datetime(value: Optional[str]) -> Optional[datetime]:
    """Parse ISO datetime string."""
    if not value:
        return None
    try:
        # Handle ISO format with Z suffix
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        return datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None


class JobClient:
    """
    Client for job management operations.

    Access via `client.jobs`:
        client = Client()
        jobs = client.jobs.list(project_id="my-project")

    Transport:
    - Uses HTTP Gateway by default (cloud/hybrid modes).
    - Uses direct ZMQ to UMRS in HPC-local mode.
    """

    def __init__(self, client: "Client"):
        """Initialize with parent client."""
        self._client = client

    def _route(self, path: str) -> str:
        """Translate a ``/gw/…`` path for direct-UMRS mode (WP-08).

        Job routes register on the UMRS sidecar under ``/umrs/jobs*``; in
        direct mode the ``/gw`` prefix 404s. Gateway mode is unchanged.
        """
        if path.startswith("/gw/"):
            # Duck-typed clients (test stubs without the probe) default to /gw.
            prefix = getattr(self._client, "_api_prefix", "/gw")
            return f"{prefix}{path[3:]}"
        return path

    def reproduce(self, job_id: str) -> Dict[str, Any]:
        """Executor-backed replay of one job with drift honesty (P7b).

        The job's spec is requeued so the durable runtime executes it again
        with the SAME inputs; the response carries the drift window between
        the recorded and current code versions.
        """
        return self._request("POST", f"/gw/jobs/{job_id}/reproduce")

    def _request(
        self,
        method: str,
        path: str,
        json: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, Any]] = None,
        turn_cancel: Any = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Make an HTTP request to the Gateway UMRS adapter."""
        url = f"{self._client.config.gateway_url}{self._route(path)}"
        extra: Dict[str, Any] = {"headers": headers} if headers else {}
        return self._client.http.request(
            method,
            url,
            json_body=json,
            params=params,
            cancel_check=turn_cancel.check if turn_cancel is not None else None,
            register_abort=turn_cancel.register_close if turn_cancel is not None else None,
            **extra,
        )

    def list(
        self,
        project_id: Optional[str] = None,
        status: Optional[str] = None,
        job_type: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> List[Job]:
        """
        List jobs with optional filters.

        Args:
            project_id: Filter by project (uses default if not specified).
            status: Filter by status (planned, queued, running, completed, failed, cancelled).
            job_type: Filter by type (index_build, endpoint_provision, etc.).
            limit: Maximum results.
            offset: Pagination offset.

        Returns:
            List of Job objects.
        """
        project_id = project_id or self._client.config.project_id

        filters = {"limit": limit, "offset": offset}
        if project_id:
            filters["project_id"] = project_id
        if status:
            filters["status"] = status
        if job_type:
            filters["job_type"] = job_type

        return self._list_via_http(filters)

    def _list_via_http(self, filters: Dict[str, Any]) -> List[Job]:
        data = self._request("GET", "/gw/jobs", params=filters)
        return [Job.from_dict(j) for j in data.get("jobs", [])]

    def list_shaped(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """One shaped ``GET /gw/jobs`` read (ADR-105 D-6, S6a), raw.

        ``params`` carries ``status``/``limit`` and the read-shaping inputs
        ``cursor``, ``fields``, ``summary``; the configured project is added
        as ``list`` does, so every page of a cursor walk sends the same
        filters. HTTP only: the ZMQ job list has no read shaping. Answers
        ``jobs`` (or ``items`` with ``fields``), ``next_cursor`` and
        ``summary``.
        """
        query = dict(params)
        project_id = self._client.config.project_id
        if project_id:
            query.setdefault("project_id", project_id)
        return self._request("GET", "/gw/jobs", params=query)

    def events(
        self,
        *,
        after: int = 0,
        limit: int = 50,
        tail: bool = False,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """The caller's terminal job events after ``after`` (ADR-105 D-5).

        ``{"events": [{id, kind, title, detail, created_at, project_id}],
        "cursor": <last id>}``, oldest first; ``tail=True`` returns no
        events and the current cursor (a new watcher starts at "now").
        """
        params: Dict[str, Any] = {"after": after, "limit": limit}
        if tail:
            params["tail"] = "true"
        if session_id:
            params["session_id"] = session_id
        return self._request("GET", "/gw/jobs/events", params=params)

    def get(self, job_id: str, *, _turn_cancel: Any = None) -> Job:
        """
        Get detailed information about a specific job.

        Args:
            job_id: The job ID.

        Returns:
            Job with all attempts.
        """
        data = self._request("GET", f"/gw/jobs/{job_id}", turn_cancel=_turn_cancel)
        return Job.from_dict(data)

    def receipt(self, job_id: str) -> Dict[str, Any]:
        """A job's results as references (ADR-105 D-10): its commit attempt's
        stored outputs (and whether each is ingested), artifact-registry and
        a2l rows, and the knowledge ingest it chained. Never content."""
        return self._request("GET", f"/gw/jobs/{quote(job_id, safe='')}/receipt")

    def plan(
        self,
        script_path: str,
        *,
        sbatch_args: Optional[List[str]] = None,
        max_attempts: int = 1,
    ) -> Dict[str, Any]:
        """What a job script would use, signed by UMRS (ADR-105 D-4); nothing
        runs. ``script_path`` is the path at the site. The answer carries
        ``signed`` and ``digest`` for :meth:`commit`. A refusal's ``hint``
        names the next step."""
        spec = {"script_path": script_path, "sbatch_args": list(sbatch_args or [])}
        body = {"spec": spec, "max_attempts": max_attempts}
        with _plan_errors("plan"):
            # The plan signs the asking session; the commit sends the same one.
            return self._request(
                "POST", "/gw/jobs/plan", json=body, headers=self._session_headers()
            )

    def commit(
        self,
        *,
        signed: Dict[str, Any],
        digest: str,
        auto: bool = False,
        approval: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Start the job of a plan UMRS signed (ADR-105 D-4), at most once.
        ``auto`` = no person approved this call; UMRS then applies the
        project's auto-commit threshold. ``approval``: a person's approval of
        an agent's plan (:func:`r4.plan_approval.person_approval`, ADR-139 D-4)."""
        body: Dict[str, Any] = {"signed": signed, "digest": digest, "auto": bool(auto)}
        if approval:
            body["approval"] = approval
        with _plan_errors("commit"):
            return self._request(
                "POST", "/gw/jobs/commit", json=body, headers=self._session_headers()
            )

    def _session_headers(self) -> Optional[Dict[str, str]]:
        """The bound session's header: UMRS then reports the job's end to it."""
        headers = getattr(self._client, "_companion_headers", None)
        return headers() if callable(headers) else None

    def manifest(self, job_id: str, *, all_attempts: bool = False) -> Dict[str, Any]:
        """Read recorded execution provenance and model pins for one job.

        The complete server envelope is returned unchanged. By default this
        reads the latest attempt; ``all_attempts`` selects the per-attempt
        history route. These are durable-job execution manifests, not native
        workflow result-file manifests, and contain no output bytes.
        """
        route = "manifests" if all_attempts else "manifest"
        return self._request("GET", f"/gw/jobs/{quote(job_id, safe='')}/{route}")

    def cancel(self, job_id: str) -> Job:
        """
        Cancel a job.

        Args:
            job_id: The job ID to cancel.

        Returns:
            Updated job. Its ``cancel_state`` says how far the cancel got
            (ADR-139 D-5: the answer means requested, not ended) and its
            ``cancel_message`` is the server's own message; both are None
            when the server sent none.
        """
        return self._cancel_via_http(job_id)

    def _cancel_via_http(self, job_id: str) -> Job:
        from .cancel_state import cancel_message_of, cancel_state_of

        answer = self._request("POST", f"/gw/jobs/{job_id}/cancel")
        job = self.get(job_id)
        # The answer says how far this cancel got: it replaces the state the
        # read carried.
        job.cancel_state = cancel_state_of(answer)
        job.cancel_message = cancel_message_of(answer)
        return job

    def retry(self, job_id: str) -> Job:
        """
        Force retry a failed job.

        Args:
            job_id: The job ID to retry.

        Returns:
            Updated job.
        """
        self._request("POST", f"/gw/jobs/{job_id}/retry")
        return self.get(job_id)

    def create(
        self,
        job_type: str,
        spec: Dict[str, Any],
        project_id: Optional[str] = None,
        user_id: Optional[str] = None,
        priority: int = 0,
        max_attempts: int = 3,
        restart_policy: str = "on_crash",
        idempotency_key: Optional[str] = None,
        enqueue_immediately: bool = True,
        _turn_cancel: Any = None,
    ) -> Job:
        """
        Create a new job.

        Args:
            job_type: Type of job (index_build, endpoint_provision, etc.).
            spec: Job specification.
            project_id: Project ID (uses default if not specified).
            user_id: User ID (uses authenticated user if not specified).
            priority: Job priority (-100 to 100).
            max_attempts: Maximum retry attempts.
            restart_policy: Restart policy (on_crash, on_failure, never).
            idempotency_key: Idempotency key for deduplication.
            enqueue_immediately: Whether to immediately queue for scheduling.

        Returns:
            Created job.
        """
        project_id = project_id or self._client.config.project_id
        if not project_id:
            raise ValueError("project_id is required")

        payload = {
            "project_id": project_id,
            "user_id": user_id or "cli-user",
            "job_type": job_type,
            "spec": spec,
            "priority": priority,
            "max_attempts": max_attempts,
            "restart_policy": restart_policy,
            "enqueue_immediately": enqueue_immediately,
        }

        if idempotency_key:
            payload["idempotency_key"] = idempotency_key

        return self._client.router.execute(
            "job_submit",
            http_fn=lambda: self._create_via_http(payload, _turn_cancel),
            zmq_fn=lambda: self._create_via_zmq(payload),
        )

    def _create_via_http(self, payload: Dict[str, Any], turn_cancel: Any = None) -> Job:
        try:
            # UMRS stamps the job with this session and reports its end to it.
            data = self._request(
                "POST",
                "/gw/jobs",
                json=payload,
                turn_cancel=turn_cancel,
                headers=self._session_headers(),
            )
        except APIError as exc:
            job_id = _idempotency_conflict_job_id(exc)
            if job_id is None:
                raise
            return self.get(job_id, _turn_cancel=turn_cancel)
        return self.get(data["job_id"], _turn_cancel=turn_cancel)

    def _create_via_zmq(self, payload: Dict[str, Any]) -> Job:
        """Create a job via ZMQ transport."""
        if not self._client._ensure_transport_connected():
            raise R4ConnectionError("UMRS transport not available")

        transport = self._client.transport
        username = self._client._get_username()
        data = transport.request_job_submit(username, with_run_actor(payload))

        if data.get("status") == "error":
            raise R4Error(data.get("message", "Job submit failed via ZMQ"))

        job = data.get("job")
        if isinstance(job, dict) and job.get("job_id"):
            return Job.from_dict(job)
        if data.get("job_id"):
            return Job.from_dict(data)
        return self.get(data.get("job_id", ""))


def _idempotency_conflict_job_id(exc: APIError) -> Optional[str]:
    """The existing id only for UMRS's documented duplicate-job conflict."""
    if exc.status_code != 409:
        return None
    try:
        body = json.loads(exc.response_body or "")
    except (TypeError, ValueError):
        return None
    if not isinstance(body, dict):
        return None
    detail = body.get("details")
    if not isinstance(detail, dict):
        return None
    if detail.get("message") != "Job with this idempotency key already exists":
        return None
    job_id = detail.get("existing_job_id")
    return job_id if isinstance(job_id, str) and job_id else None
