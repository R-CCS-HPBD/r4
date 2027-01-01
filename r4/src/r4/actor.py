"""Who starts a run: the person, or an agent acting for them (ADR-118 D-7).

UMRS records what an agent writes as proposed. It learns who asked for a job
or a workflow run from ``x-r4-actor``, which :class:`r4._http.HTTPCore` sends
on every request that starts or plans one (:func:`run_actor_headers`): UMRS
signs the asker into a plan and refuses a commit by another (ADR-139 D-1), so
the plan is marked as its commit is. The call is an
agent's inside :func:`acting_as_agent` (every tool of the assistant, a loop,
a step of a team plan or of an ``r4 agent run`` plan) and in the assistant's
shell. It stays the agent's when a person approved it: the yes allows the run,
the agent still wrote it (ADR-084 D-2). Client-honest (K-12). Only the
person's approval of an agent's plan goes out as the person's own request
(:func:`acting_as_person`, used by :mod:`r4.plan_approval`).

The site check-up (ADR-141 D-4), the read of the site's drift report
(ADR-141 slice 6) and the answer to a workflow gate (ADR-139 D-1) are marked
too: each is a person's own act, and the mark is what lets UMRS refuse it from
an agent. A gate answer the person gave on the tool's approval card goes out
as theirs (:func:`acting_as_person`). Other requests are not marked here:
some tools send the person's own decision (``knowledge_graph_decide``), which
UMRS refuses from an agent.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Dict

ACTOR_HEADER = "x-r4-actor"
AGENT_ACTOR = "agent"

#: Set (to ``1``) in the environment of every Companion tool subprocess. An
#: ``r4`` CLI started there is the agent's hands, not the person's: its
#: knowledge calls and the runs it starts go out marked ``x-r4-actor: agent``,
#: and the review decisions it would send as the person's act go out marked
#: too, so UMRS refuses them (review of K1 part A, 2026-10-24: ``r4 knowledge
#: review establish`` through ``shell_exec`` read as a human). Client-honest.
COMPANION_SHELL_ENV = "R4_COMPANION_SESSION"

_ACTING: ContextVar[bool] = ContextVar("r4_acting_as_agent", default=False)

#: The routes that start a run: job submit, commit and replay; workflow
#: trigger and commit; run-definition trigger. And the two that plan one
#: (``jobs/plan``, ``workflows/<name>/plan``): the plan signs who asked.
_STARTS_A_RUN = re.compile(
    r"/(?:gw|umrs)/(?:"
    r"jobs(?:/plan|/commit|/[^/]+/reproduce)?"
    r"|workflows/[^/]+/plan"
    r"|workflows/(?:run-definitions/)?[^/]+/(?:trigger|commit)"
    r"|workflows/[^/]+/build/(?:plan|proposal|commit|sweep/plan|sweep/commit)"
    r")/?$"
)

#: A person's own act that UMRS refuses from an agent (ADR-141 D-4): the site
#: check-up (a POST) and the site's drift report (a GET, slice 6: it puts a
#: declared value beside a measured one). An agent's request for either says
#: so, and the server refuses it. The answer to a workflow gate (approve or
#: reject, one route) is such an act too (ADR-139 D-1): unmarked, UMRS would
#: record the assistant's answer as the person's.
_PERSON_ONLY_ACT = {
    "POST": re.compile(
        r"/(?:gw|umrs)/(?:sites/me/checkup|workflows/executions/[^/]+/steps/[^/]+/approve)/?$"
    ),
    "GET": re.compile(r"/(?:gw|umrs)/sites/me/capabilities/drift/?$"),
}

#: Job types whose rows or outputs become knowledge, as UMRS lists them
#: (``KNOWLEDGE_WRITING_JOB_TYPES``). The ZeroMQ submit has no headers.
_KNOWLEDGE_JOB_TYPES = frozenset(
    {
        "knowledge_ingest",
        "knowledge_understand",
        "workflow_run",
        "pipeline_run",
        "data_ingestion",
    }
)


def companion_shell() -> bool:
    """True inside a Companion tool subprocess (:data:`COMPANION_SHELL_ENV`)."""
    return os.environ.get(COMPANION_SHELL_ENV, "").strip() not in ("", "0")


@contextmanager
def acting_as_agent() -> Iterator[None]:
    """The runs started in the ``with`` body, in this thread or task, are an
    agent's. A thread started without a copy of the context is not covered."""
    token = _ACTING.set(True)
    try:
        yield
    finally:
        _ACTING.reset(token)


@contextmanager
def acting_as_person() -> Iterator[None]:
    """The requests in the ``with`` body are the person's own, inside an
    agent's turn: their approval of one plan or their answer to one workflow
    gate (:mod:`r4.plan_approval`). The assistant's shell stays an agent's:
    no person answers there."""
    token = _ACTING.set(False)
    try:
        yield
    finally:
        _ACTING.reset(token)


@contextmanager
def agent_environment() -> Iterator[None]:
    """:data:`COMPANION_SHELL_ENV` is set in this process for the ``with`` body:
    an ``r4`` that agent code run in-process spawns is the agent's too."""
    before = os.environ.get(COMPANION_SHELL_ENV)
    os.environ[COMPANION_SHELL_ENV] = "1"
    try:
        yield
    finally:
        if before is None:
            os.environ.pop(COMPANION_SHELL_ENV, None)
        else:
            os.environ[COMPANION_SHELL_ENV] = before


def is_agent() -> bool:
    """An agent acts here: :func:`acting_as_agent`, or the assistant's shell."""
    return _ACTING.get() or companion_shell()


def run_actor_headers(method: str, url: str) -> Dict[str, str]:
    """``x-r4-actor: agent`` for an agent's request that starts or plans a run or asks
    for a person's own act (the site check-up, the drift report, a workflow
    gate's answer), else {}."""
    if not is_agent():
        return {}
    verb, path = method.upper(), url.split("?", 1)[0]
    person_only = _PERSON_ONLY_ACT.get(verb)
    marked = (verb == "POST" and _STARTS_A_RUN.search(path)) or (
        person_only is not None and person_only.search(path)
    )
    return {ACTOR_HEADER: AGENT_ACTOR} if marked else {}


def with_run_actor(payload: Dict[str, Any]) -> Dict[str, Any]:
    """A job submit for the ZeroMQ lane: an agent's knowledge-writing job says
    so in ``spec.origin_actor``."""
    if not is_agent() or payload.get("job_type") not in _KNOWLEDGE_JOB_TYPES:
        return payload
    spec = {**(payload.get("spec") or {}), "origin_actor": AGENT_ACTOR}
    return {**payload, "spec": spec}
