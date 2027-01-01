"""A person's approval of a plan an agent made (ADR-139 D-1, D-4).

UMRS signs who asked for a plan (``origin_actor``). A plan an agent asked for
starts only with a person's approval of that exact plan: the commit carries
``approval`` (the plan's digest, its expiry and its signed scope) and goes out
as the person's request, without the agent mark and without a work level's
scope token. UMRS takes the approver from the verified identity of that
request, never from the body, and it refuses an ``auto`` commit of such a plan.

Client-honest (K-12), like the agent mark: R4 sends an approval only where a
person answered for this plan (a yes on its card, or their own ``commit`` in
their terminal). In the assistant's shell there is no person: nothing is sent.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from .actor import AGENT_ACTOR, acting_as_person, is_agent
from .scopes import acting_in_scope


def is_agent_plan(signed: Any) -> bool:
    """Whether UMRS signed this plan as an agent's."""
    return isinstance(signed, dict) and signed.get("origin_actor") == AGENT_ACTOR


def person_approval(signed: dict[str, Any], digest: str) -> dict[str, Any]:
    """``{"approval": …}`` for a person's commit of an agent's plan, else {}
    (a person's own plan needs none; an agent can give none)."""
    if is_agent() or not is_agent_plan(signed):
        return {}
    approval: dict[str, Any] = {"digest": digest, "expires_at": str(signed.get("expires_at") or "")}
    scope = signed.get("scope")
    if isinstance(scope, dict) and scope:
        approval["scope"] = scope
    return {"approval": approval}


@contextmanager
def approving_person() -> Iterator[None]:
    """The requests in the ``with`` body are the person's own answer, sent
    from inside an agent's turn: no agent mark, no work-level scope token."""
    with acting_as_person(), acting_in_scope(None):
        yield


def commit(send: Callable[..., Any], signed: dict[str, Any], digest: str, *, human: bool) -> Any:
    """Commit a signed plan through ``send`` (a client's ``commit``).

    ``human``: a person said yes to this plan. Their yes to an agent's plan is
    sent as their approval; any other commit is sent as before, flagged
    ``auto`` when no person approved it.
    """
    if human and is_agent_plan(signed):
        with approving_person():
            return send(signed=signed, digest=digest, auto=False, **person_approval(signed, digest))
    return send(signed=signed, digest=digest, auto=not human)


__all__ = ["approving_person", "commit", "is_agent_plan", "person_approval"]
