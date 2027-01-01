"""What a work level proposed moves with its branch (ADR-108 D-5, S-W3c).

A person merges or discards a level (a worktree, a loop, a team run). UMRS
then moves what the level proposed to the level above, or archives it. The
rules on this side:

- **Git first on a merge.** This step runs after the branch is merged; its
  failure is told with the command that repeats it, and undoes nothing.
- **Knowledge first on a discard**, then the worktree. The worktree goes even
  when the server does not answer: the person asked for the disk back, what is
  left is proposed and shows in no answer outside its level, and the command
  that repeats the step needs only the level's path.
- **A person decides.** Where an agent acts nothing is sent (UMRS would refuse
  it too); the lines name the command for the person.
- **The server that has the proposals.** The worktree remembers it. While r4 uses
  another one nothing is sent, and the lines say which to switch to.
- A worktree in which no level was started (``Worktree.projects`` is empty)
  has no such knowledge: nothing is sent and nothing is said.
"""

from __future__ import annotations

import json
import logging
import os
import shlex
from dataclasses import dataclass, field, replace
from typing import Any, Callable, Dict, List

from . import worktrees
from .actor import is_agent
from .scopes import ScopeClient, acting_in_scope, server_url

logger = logging.getLogger(__name__)

_REASON_MIN, _REASON_MAX = 3, 500  # the server's limits


@dataclass(frozen=True)
class Decision:
    """A person's decision about one level's proposals in one project."""

    action: str  # merge | discard
    path: str
    project: str = ""
    reason: str = ""
    include_beneath: bool = False
    #: The server the proposals are on; "" for the one r4 uses now.
    server: str = ""

    def command(self) -> str:
        """The command that makes (or repeats) this decision."""
        words = ["r4", "knowledge", self.action, self.path]
        words += ["-p", self.project] if self.project else []
        words += ["--include-beneath"] if self.include_beneath else []
        words += ["--reason", self.reason] if self.reason else []
        return shlex.join(words)


@dataclass(frozen=True)
class Outcome:
    """What came of it, in lines for the person. ``beneath``: the levels
    beneath that kept a merge from happening."""

    ok: bool
    lines: List[str]
    beneath: List[str] = field(default_factory=list)


Decide = Callable[[Decision], Outcome]


def decide(decision: Decision) -> Outcome:
    """Send the decision as the person; never raises."""
    if is_agent():
        return _not_done(decision, "a person decides about it", "to do so")
    try:
        from .client import Client

        client = Client(project_id=decision.project or None)
        active = server_url(client)
        if decision.server not in ("", active):
            return _elsewhere(decision, active)
        reply = _send(client, decision)
    except Exception as exc:  # noqa: BLE001 — told, with the way to repeat it
        return _failed(decision, exc)
    return _done(replace(decision, server=active), reply)


def _elsewhere(decision: Decision, active: str) -> Outcome:
    """The proposals are on a server that r4 does not use now."""
    from .source import get_platform_sources

    names = [s.name for s in get_platform_sources() if s.url.rstrip("/") == decision.server]
    switch = f" (r4 source use {shlex.quote(names[0])})" if names else ""
    why = f"it is on {decision.server}, and r4 uses {active} now"
    return _not_done(decision, why, f"after a switch to that server{switch}")


def _send(client: Any, decision: Decision) -> Dict[str, Any]:
    """A fresh token for the level's path, then the decision."""
    scopes = ScopeClient(client)
    with acting_in_scope(None):
        token = str(scopes.issue(decision.path, []).get("token") or "")
        if decision.action == "merge":
            return scopes.merge(token, include_beneath=decision.include_beneath)
        return scopes.discard(token, decision.reason)


def _done(decision: Decision, reply: Dict[str, Any]) -> Outcome:
    changed = sum(int(n) for n in (reply.get("changed") or {}).values())
    lines = [_changed_line(decision, changed, reply.get("to"))]
    pending = int(reply.get("pending_jobs") or 0)
    if pending:
        lines += [
            f"  {pending} job(s) of this level may still add to it. "
            "Repeat this in about a minute, until none is left:",
            f"    {decision.command()}",
        ]
    else:
        _settle(decision)
    return Outcome(True, lines)


def _settle(decision: Decision) -> None:
    """The level's worktree, if there is one here, holds nothing any more."""
    try:
        worktrees.settle(os.getcwd(), decision.path, decision.project, decision.server)
    except (worktrees.WorkspaceError, OSError) as exc:
        logger.debug("worktree of %s not updated: %s", decision.path, exc)


def _changed_line(decision: Decision, changed: int, to: Any) -> str:
    if not changed:
        return f"  knowledge: no proposal found in {decision.path} on {decision.server}"
    items = f"{changed} proposed item(s) of {decision.path}"
    if decision.action == "discard":
        return f"✓ knowledge: archived {items} (reason: {decision.reason})"
    where = f"to {to}" if to else "to the project, to be reviewed (r4 knowledge review)"
    return f"✓ knowledge: moved {items} {where}"


def _not_done(decision: Decision, why: str, then: str, was: str = "was not") -> Outcome:
    done = "moved" if decision.action == "merge" else "archived"
    return Outcome(
        False,
        [
            f"! knowledge: what was proposed in {decision.path} {was} {done}: {why}",
            f"  {then}: {decision.command()}",
        ],
    )


def _failed(decision: Decision, exc: Exception) -> Outcome:
    details = getattr(exc, "details", None) or {}
    status = details.get("status_code")
    beneath = _beneath(details.get("response_body")) if status == 409 else []
    if beneath:
        why = f"levels beneath it hold proposals of their own: {', '.join(beneath)}"
        take_all = replace(decision, include_beneath=True)
        told = _not_done(take_all, why, "to move those too")
        last = "  or decide about each first: r4 knowledge merge|discard LEVEL"
        return Outcome(False, [*told.lines, last], beneath)
    if status in (404, 405):
        return _not_done(decision, "this server is too old for it", "after its update")
    # Without an answer the server may have done it; repeating is safe.
    was = "was not" if status else "may not have been"
    return _not_done(decision, " ".join(str(exc).split())[:300], "to repeat", was)


def _beneath(body: Any) -> List[str]:
    """The paths a 409 names (``detail.beneath``)."""
    try:
        return [str(path) for path in json.loads(body)["detail"]["beneath"]]
    except (KeyError, TypeError, ValueError):
        return []


def discard_reason(given: str, default: str) -> str:
    """The person's reason in the server's limits, else ``default``."""
    text = " ".join(given.split())
    if len(text) < _REASON_MIN:
        text = f"{default}: {text}" if text else default
    return text[:_REASON_MAX]


# ── worktrees ──────────────────────────────────────────────────────────────


def merge_worktree(
    start: "str | os.PathLike[str]",
    wt_id: str,
    send: Decide = decide,
    told: Callable[[str], None] = lambda line: None,
) -> tuple[str, List[Outcome]]:
    """Merge the branch, then its knowledge; ``(what git did, outcomes)``.
    ``told`` hears what git did before anything is sent or asked.
    When git does not merge, WorkspaceError and the knowledge stays."""
    wt, line = worktrees.merge_branch(start, wt_id)
    told(line)
    return line, [send(decision) for decision in _decisions(wt, "merge")]


def _decisions(wt: worktrees.Worktree, action: str, reason: str = "") -> List[Decision]:
    return [
        Decision(action, wt.scope, project, reason, server=server)
        for project, server in wt.projects
    ]


def remove_worktree(
    start: "str | os.PathLike[str]",
    wt_id: str,
    *,
    discard: bool = False,
    reason: str = "",
    send: Decide = decide,
) -> List[Outcome]:
    """Decide about the worktree's knowledge, then remove it.

    A branch that is merged already takes its knowledge along, unless the
    person gave a reason to discard it; any other is discarded with it."""
    wt = worktrees.check_removable(start, wt_id, discard=discard)
    outcomes = [_explained(wt, d, send(d)) for d in _on_removal(start, wt, reason)]
    try:
        worktrees.remove(start, wt_id, discard=discard)
    except worktrees.WorkspaceError as exc:
        raise worktrees.WorkspaceError(exc.code, _kept(exc.detail, outcomes)) from exc
    return outcomes


def _explained(wt: worktrees.Worktree, decision: Decision, outcome: Outcome) -> Outcome:
    if decision.action == "discard":
        return outcome
    why = f"  {wt.branch} is merged, so its knowledge moves on (a reason would archive it)"
    return replace(outcome, lines=[why, *outcome.lines])


def _kept(detail: str, outcomes: List[Outcome]) -> str:
    """git refused after the knowledge step: that step is not undone."""
    said = [line for outcome in outcomes for line in outcome.lines]
    if not said:
        return detail
    return "\n".join([f"{detail}; it is kept, but its knowledge was dealt with first:", *said])


def _on_removal(
    start: "str | os.PathLike[str]", wt: worktrees.Worktree, reason: str
) -> List[Decision]:
    if not wt.projects:
        return []
    if not reason.strip() and worktrees.is_merged(start, wt):
        return _decisions(wt, "merge")
    why = discard_reason(reason, f"worktree {wt.id} (branch {wt.branch}) was discarded")
    return _decisions(wt, "discard", why)


def wants_reason(start: "str | os.PathLike[str]", wt_id: str) -> bool:
    """Removing the worktree with ``discard`` would archive knowledge."""
    wt = worktrees.check_removable(start, wt_id, discard=True)
    return any(decision.action == "discard" for decision in _on_removal(start, wt, ""))
