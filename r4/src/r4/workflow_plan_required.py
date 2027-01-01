"""A workflow start refused for want of a plan, on the surfaces a person drives.

UMRS refuses a trigger in a project that starts workflows only from a plan
with the typed code ``workflows.plan_required`` (ADR-139). The assistant's
tools answer that in ``companion/workflow_tools.py`` (``_start_refused``). The
editor protocol (``acp.py``) and the console bridge (``workflow_run``) start a
run for a person, and passed the refusal on as a bare failure. This module
gives both the same error: the server's text, the typed code under ``data``
for clients that branch on it, and the commands of ``r4 workflow``'s own hint
as the next step.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Iterator, Optional

from .errors import R4Error


class WorkflowPlanRequired(R4Error):
    """The refused start. ``hint`` (from ``details``) is the next step."""

    @property
    def data(self) -> dict[str, Any]:
        """What a client branches on; prose stays in the message and hint."""
        return {"code": self.details["code"]}


def _refusal(exc: BaseException) -> Optional[WorkflowPlanRequired]:
    """*exc* as a WorkflowPlanRequired, or None for any other failure."""
    # Imported here: both modules are heavy, and only a refused start needs them.
    from ._cli.workflow import _VERSION_ERROR_HINTS
    from .companion.workflow_tools import PLAN_REQUIRED

    details = getattr(exc, "details", None)
    code = details.get("code") if isinstance(details, dict) else None
    if code != PLAN_REQUIRED:
        return None
    return WorkflowPlanRequired(
        str(exc), {"code": PLAN_REQUIRED, "hint": _VERSION_ERROR_HINTS[PLAN_REQUIRED]}
    )


@contextmanager
def plan_required_named() -> Iterator[None]:
    """Around a trigger: ``workflows.plan_required`` leaves as a
    WorkflowPlanRequired; every other failure leaves unchanged."""
    try:
        yield
    except Exception as exc:
        refusal = _refusal(exc)
        if refusal is None:
            raise
        raise refusal from exc
