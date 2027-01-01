"""Plan → commit for compute runs (ADR-105 D-4, slice S3).

``workflow_plan`` asks UMRS what a run would use — lane, partition, account,
GPU steps, an upper-bound wall time, quota — and gets back a signed plan;
nothing runs and nothing is stored (SAFE: it works in chat and plan mode).
``job_plan`` does the same for one job script at the site.
A plan that the site's measured record disagrees with carries ``site_check``
(:mod:`r4.site_limits`, ADR-141): warnings only; the plan is unchanged.
``job_commit`` hands either signed plan back; UMRS verifies the digest,
re-resolves, and runs it once (the plan id is the idempotency key). What UMRS
signed chooses the route: a workflow name, or the job type of a script.

Who approved the commit matters: when no human approved this call (autopilot
on a server allowlist, or an "always" grant), the tool says ``auto``. What
UMRS does with an ``auto`` commit is its own deterministic check, not a
model's judgement (ADR-076 stays extra caution only). The ADR-104 rung-10
amendment lives in ``permissions.py``.

A plan made here is the assistant's: UMRS signs it as an agent's (ADR-139
D-1). A yes on the plan's card is sent as the person's approval of that exact
plan (:mod:`r4.plan_approval`), and UMRS starts it. Without a yes the commit
goes out as ``auto``, and UMRS starts it only when the project has an
auto-commit threshold and the plan's signed GPU-hours are within it (ADR-139
D-4, decided 2026-12-30). A project without a threshold, or a plan over it,
is refused, and the refusal names the next step: the person approves on the
card, or with ``r4 job commit`` / ``r4 workflow commit`` in their terminal.
What is sent does not depend on the threshold: UMRS alone reads it.

A run under the person's own HPC account starts from their signature, not
from a commit (``requires_intent`` on the plan answer). The answer is not
signed, so it only chooses a message: ``workflow_plan`` adds the next step,
and ``job_commit`` refuses such a plan before it asks UMRS, which would refuse.
"""

from __future__ import annotations

import functools
import json
from typing import Any

from .. import plan_approval, site_limits
from ..script_plan import signed_plan_kind
from .permissions import commit_plan_digest
from .workflow_tools import (
    VERSION_PARAM,
    _decode_json_input,
    _parse_workflow_run_inputs,
    _policy_guard,
    _precheck_params,
    _structured_error,
)

COMMIT_HELP = (
    "Run a plan that workflow_plan or job_plan returned: pass the plan object as-is "
    "(it carries `signed` and `digest`). UMRS checks the signature and that "
    "nothing changed, then starts the run once; its end is announced as a "
    "<job-notification>. A stale or expired plan is refused: plan again. A commit "
    "nobody approved on its card (autopilot, an 'always' rule) starts only when the "
    "project has an auto-commit threshold and the plan's GPU-hours are within it; "
    "otherwise UMRS refuses it and the person approves the plan."
)
PLAN_HELP = (
    "Plan a registered workflow run WITHOUT running it: UMRS validates the "
    "parameters and answers where and how it would run (lane, partition, "
    "account, GPU steps, an upper-bound wall time, quota) plus a signed plan. "
    "Show the user the plan, then call job_commit with it to run."
)
JOB_PLAN_HELP = (
    "Plan a job script WITHOUT running it: UMRS answers which site it would run at, "
    "the partition and account the sbatch arguments name, its GPUs, wall time and "
    "GPU-hours over all attempts, plus a signed plan. The plan covers the script's path "
    "and arguments, not its content. estimate_complete=false means the arguments do not "
    "bound the GPU-hours. Show the user the plan, then call job_commit with it to run."
)
_NOT_A_PLAN = "plan must be the object workflow_plan or job_plan returned"


def _plan_payload(plan: Any) -> tuple[dict[str, Any], str] | str:
    """(signed, digest) from a plan object, or an error."""
    if isinstance(plan, str):
        try:
            plan = json.loads(plan)
        except ValueError:
            return _structured_error("invalid_plan", _NOT_A_PLAN)
    if not isinstance(plan, dict):
        return _structured_error("invalid_plan", _NOT_A_PLAN)
    signed, digest = plan.get("signed"), plan.get("digest")
    if not isinstance(signed, dict) or not isinstance(digest, str) or not digest:
        return _structured_error("invalid_plan", "the plan has no signed/digest: plan again")
    if not signed_plan_kind(signed):
        return _structured_error("invalid_plan", _NOT_A_PLAN)
    return signed, digest


NEEDS_A_PERSON = (
    "Nothing was started. Unattended, UMRS starts a plan the assistant made only when "
    "the project has an auto-commit threshold and the plan's GPU-hours are within it. "
    "This plan needs the person's own yes: show the plan and call job_commit where the "
    "person is asked (not in autopilot, not under an 'always' rule), or write the plan "
    "to a file and the person runs `r4 job commit --plan FILE` (a script) or "
    "`r4 workflow commit NAME --plan FILE` (a workflow) in their own terminal. Plan "
    "again if it has expired."
)


#: ``grant_id`` is empty when no grant covered the run, when several did, or
#: when UMRS could not read the grants, and it is a snapshot of plan time. The
#: text says only that much, and names planning again as the way back.
SIGNATURE_STEP = (
    "This plan cannot be committed: the run is under the person's own HPC account, and "
    "when the plan was made UMRS found no single standing grant of theirs that covers "
    "it, so it needs their signature. Do not call job_commit with this plan. Tell the "
    "person to run `r4 workflow trigger {name}` with the same parameters and input files "
    "in their own terminal, where they sign it. If a standing grant of theirs covers the "
    "run now, call workflow_plan again: a plan that names the grant can be committed."
)


def _needs_signature(plan: Any) -> bool:
    """Whether UMRS answered that only the person's signature starts this run:
    ``requires_intent`` without the one covering grant (``grant_id``). Neither
    field is signed: they choose a message, never what is sent or allowed."""
    if isinstance(plan, str):
        try:
            plan = json.loads(plan)
        except ValueError:
            return False
    if not isinstance(plan, dict):
        return False
    return plan.get("requires_intent") is True and not plan.get("grant_id")


def _signature_step(signed: Any) -> str:
    """:data:`SIGNATURE_STEP` naming the planned workflow and version."""
    found = signed if isinstance(signed, dict) else {}
    name, version = str(found.get("workflow_name") or ""), str(found.get("version") or "")
    return SIGNATURE_STEP.format(name=f"{name}@{version}" if name and version else name or "NAME")


def _with_signature_step(data: Any) -> Any:
    """The plan answer, plus ``next_step`` when a commit cannot start it."""
    if not _needs_signature(data):
        return data
    return {**data, "next_step": _signature_step(data.get("signed"))}


def _commit(client: Any, signed: dict[str, Any], digest: str, human: bool) -> Any:
    """Send the plan to the route of its kind; a person's yes to an agent's
    plan goes as their approval (ADR-139 D-4)."""
    if signed_plan_kind(signed) == "script":
        return plan_approval.commit(client.jobs.commit, signed, digest, human=human)
    send = functools.partial(client.workflows.commit, str(signed["workflow_name"]))
    return plan_approval.commit(send, signed, digest, human=human)


def _commit_refused(signed: dict[str, Any], human: bool, exc: Exception) -> str:
    """A refused commit as the tool result. An agent's plan that no person
    approved names the next step: outside the project's auto-commit
    threshold, only a person's yes starts it."""
    if signed_plan_kind(signed) == "script":
        result = _refused("job_commit_failed", exc)
    else:
        result = _structured_error("job_commit_failed", str(exc))
    if human or not plan_approval.is_agent_plan(signed) or not _needs_a_person(exc):
        return result
    return json.dumps({**json.loads(result), "next_step": NEEDS_A_PERSON}, indent=2)


def _needs_a_person(exc: Exception) -> bool:
    """Whether UMRS refused the commit for want of a person's approval."""
    details = getattr(exc, "details", None)
    code = str(details.get("code") or "") if isinstance(details, dict) else ""
    return code.rpartition(".")[2] in ("auto_commit_refused", "plan_required")


def _refused(fallback: str, exc: Exception) -> str:
    """A refusal as the tool result: its typed code, text and next step."""
    raw = getattr(exc, "details", None)
    details = raw if isinstance(raw, dict) else {}
    hint = details.get("hint")
    extra = {"next_step": hint} if hint else {}
    return _structured_error(str(details.get("code") or fallback), str(exc), **extra)


def _is_refusal(exc: Exception) -> bool:
    """Whether the site answered and said no: a typed code or a 4xx status
    (a request that never arrived is no refusal)."""
    details = getattr(exc, "details", None)
    if isinstance(details, dict) and details.get("code"):
        return True
    status = getattr(exc, "status_code", None)
    return isinstance(status, int) and 400 <= status < 500


def _refused_plan(client: Any, fallback: str, exc: Exception) -> str:
    """:func:`_refused`, plus ``hint_site`` when the site holds a measured
    record (ADR-141 D-5): where to read what was measured, and that a
    measured value is not the limit. No measured value goes with it."""
    result = _refused(fallback, exc)
    hint = site_limits.refusal_hint(client) if _is_refusal(exc) else None
    if hint is None:
        return result
    return json.dumps({**json.loads(result), "hint_site": hint}, indent=2)


def _plan_result(data: Any, check: dict[str, Any] | None) -> str:
    """The plan as UMRS answered it; ``site_check`` is added when the
    measured record disagrees with it (warnings only, ADR-141 D-1)."""
    if check is not None and isinstance(data, dict):
        data = {**data, "site_check": check}
    return json.dumps(data, indent=2, default=str)


def _workflow_site_check(client: Any, answer: Any) -> dict[str, Any] | None:
    """``site_check`` for a workflow plan. Its definition is read only where
    the policy allows a describe read, as :func:`_precheck_params` does."""
    return site_limits.workflow_check(
        client, answer, lambda: _policy_guard(client, "describe") is None
    )


def _sbatch_args(value: Any) -> list[str] | None:
    """The arguments as a list of strings, or None when they are not one."""
    try:
        args = _decode_json_input(value, [])
    except ValueError:
        return None
    if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
        return None
    return args


def _job_plan_tool(client: Any) -> dict[str, Any]:
    """``job_plan`` (SAFE): what a job script would use; nothing runs."""

    def _job_plan(script_path: str, sbatch_args: Any = None, max_attempts: int = 1) -> str:
        args = _sbatch_args(sbatch_args)
        if args is None:
            return _structured_error(
                "invalid_sbatch_args",
                'sbatch_args must be a list of strings, e.g. ["--time=01:00:00", "--gpus=1"]',
            )
        try:
            data = client.jobs.plan(script_path, sbatch_args=args, max_attempts=max_attempts)
        except Exception as exc:
            return _refused_plan(client, "job_plan_failed", exc)
        return _plan_result(data, site_limits.job_plan_check(client, data))

    return {
        "name": "job_plan",
        "description": JOB_PLAN_HELP,
        "parameters": {
            "type": "object",
            "properties": {
                "script_path": {
                    "type": "string",
                    "description": "Absolute path of the script at the site (nothing is copied)",
                },
                "sbatch_args": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "Arguments for sbatch. Name --time, --partition and one GPU request "
                        "(--gpus=0 for none); #SBATCH lines are not read"
                    ),
                },
                "max_attempts": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 10,
                    "default": 1,
                    "description": "How often the script may run; the plan counts every attempt",
                },
            },
            "required": ["script_path"],
        },
        "execute": _job_plan,
    }


def build_plan_commit_tools(client: Any, permission_manager: Any = None) -> list[dict[str, Any]]:
    """``workflow_plan``, ``job_plan`` (SAFE) and ``job_commit`` (RISKY, D-4)."""

    def _workflow_plan(
        workflow_name: str,
        parameters: Any = None,
        input_files: Any = None,
        version: str | None = None,
    ) -> str:
        params, files, error = _parse_workflow_run_inputs(parameters, input_files)
        if error is not None:
            return error
        invalid = _precheck_params(client, workflow_name, params, files, version)
        if invalid is not None:
            return invalid
        try:
            # ADR-113 D-3: the plan names the exact version (and UMRS signs
            # its digest), so job_commit runs what the user approved.
            data = client.workflows.plan(
                workflow_name, parameters=params, input_files=files, version=version
            )
        except Exception as exc:
            # UMRS's typed code and its next step survive (ADR-141 D-5).
            return _refused_plan(client, "workflow_plan_failed", exc)
        return _plan_result(_with_signature_step(data), _workflow_site_check(client, data))

    def _job_commit(plan: Any = None) -> str:
        # A human yes to THIS plan's card (keyed by its digest); anything
        # else — autopilot, an "always" grant, a rule — is an auto commit.
        # Taken before the checks: a refused call must not leave its yes behind.
        approved = commit_plan_digest({"plan": plan})
        human = bool(permission_manager and permission_manager.take_commit_approval(approved))
        parsed = _plan_payload(plan)
        if isinstance(parsed, str):
            return parsed
        signed, digest = parsed
        if _needs_signature(plan):
            return _structured_error(
                "plan_requires_intent",
                "not sent: when this plan was made UMRS answered that the run needs the "
                "person's signature",
                next_step=_signature_step(signed),
            )
        try:
            data = _commit(client, signed, digest, human)
        except Exception as exc:
            return _commit_refused(signed, human, exc)
        return json.dumps(data, indent=2, default=str)

    return [
        {
            "name": "workflow_plan",
            "description": PLAN_HELP,
            "parameters": {
                "type": "object",
                "properties": {
                    "workflow_name": {"type": "string"},
                    "version": VERSION_PARAM,
                    "parameters": {
                        "type": "object",
                        "description": "Parameters (workflow_describe parameter_schema)",
                        "additionalProperties": True,
                    },
                    "input_files": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["workflow_name"],
            },
            "execute": _workflow_plan,
        },
        _job_plan_tool(client),
        {
            "name": "job_commit",
            "description": COMMIT_HELP,
            "parameters": {
                "type": "object",
                "properties": {
                    "plan": {
                        "type": "object",
                        "description": "The plan workflow_plan or job_plan returned",
                    },
                },
                "required": ["plan"],
            },
            "execute": _job_commit,
        },
    ]
