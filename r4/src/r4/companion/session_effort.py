"""A session's own reasoning effort: ``/effort`` (ADR-129 D-4, D-9).

``session.metadata["reasoning_effort"]`` holds what the user set: a level, ""
for none (``default``, also over the model's own default), or no key when the
model's default is followed. ``reasoning_effort_model`` names the model it was
checked for. The agent's ``reasoning_effort`` is the same value; requests,
sub-agents and teams read it there. A remote session gets it through the
``agent_settings`` document, not from this machine's defaults.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from ..errors import R4Error
from ..model_effort import (
    VOCABULARY,
    Catalog,
    EffortRefused,
    is_unset,
    judge,
    levels_for,
    settle,
)

logger = logging.getLogger(__name__)

EFFORT_KEY = "reasoning_effort"
MODEL_KEY = "reasoning_effort_model"
UNSET = "unset"


def asked(session: Any) -> str | None:
    """What the user set for this session: a level, "" for none, None for nothing."""
    metadata = getattr(session, "metadata", None)
    value = metadata.get(EFFORT_KEY) if isinstance(metadata, Mapping) else None
    return value if isinstance(value, str) else None


def session_model(session: Any) -> str:
    """The model this session's requests go to; "" when none is chosen."""
    agent = getattr(session, "agent", None)
    probe = getattr(agent, "_effective_model", None)
    value = probe() if callable(probe) else getattr(agent, "model", None)
    return value if isinstance(value, str) else ""


def sent(session: Any) -> str:
    """The effort the session's next request carries; "" for none. Of a remote
    session: what it was asked to send, which an older worker ignores."""
    if _remote(session):
        return asked(session) or ""  # this machine's defaults stay here
    value = _wanted(session)
    return value if value and _route_sends(session) else ""


def _wanted(session: Any) -> str:
    """The agent's effort before its route is looked at; "" for none."""
    probe = getattr(getattr(session, "agent", None), "sent_reasoning_effort", None)
    try:
        value = probe() if callable(probe) else None
    except R4Error as exc:  # the model's source is not registered any more
        logger.debug("no reasoning effort known: %s", exc)
        return ""
    return value if isinstance(value, str) else ""


def _route_sends(session: Any) -> bool:
    """Whether the route of the session's model passes an effort on (D-5).
    Every snapshot asks, so it costs no request."""
    model = session_model(session)
    try:
        return _on_site(model) or not session.client.drops_reasoning_effort(model)
    except R4Error as exc:
        logger.debug("no route known: %s", exc)
        return False


def chosen(session: Any) -> bool:
    """Whether this client's copy has an effort, or this client cleared it."""
    return asked(session) is not None or getattr(session, "_effort_cleared", False)


def set_effort(session: Any, word: str) -> str:
    """``/effort WORD``: a level, ``default`` (send none) or ``unset`` (follow the
    model's default); the reply. ``EffortRefused`` or ``R4Error`` changes nothing."""
    if word.strip().lower() == UNSET:
        _store(session, None)
        return describe(session)
    value, notice = _check(session, word)
    _store(session, value)
    return " ".join(filter(None, (describe(session), notice)))


def describe(session: Any) -> str:
    """One line: what is sent to which model, and who decided it."""
    model = session_model(session)
    value, now, wanted = asked(session), sent(session), _wanted(session)
    if _remote(session):
        return _describe_remote(model, value)
    if wanted and not now:
        return f"effort: none sent to {model}; its route does not send {wanted!r}"
    if value is None:
        return f"effort: {now or 'none sent'} to {model} (nothing set for this session)"
    if value and not now:
        return f"effort: none sent to {model}; its server rejected {value!r}"
    return f"effort: {value or 'none sent'} to {model} (this session)"


def _describe_remote(model: str, value: str | None) -> str:
    """The worker does not report what it sends, so this says what it was asked."""
    if value is None:
        return f"effort: nothing asked of the remote session for {model}"
    return (
        f"effort: {value or 'none'} asked of the remote session for {model} "
        "(an older worker ignores it)"
    )


def levels(session: Any) -> tuple[list[str], bool]:
    """The levels the session's model takes, and whether its catalog lists them.
    None for a model or a route that takes no effort."""
    client, model = session.client, _need_model(session)
    if not _on_site(model) and not client.honours_reasoning_effort(model):
        return [], True
    entry = _catalog(client, model).entry(model)
    if (entry or {}).get("supports_reasoning_effort") is False:
        return [], True
    listed = levels_for(entry)
    return list(listed or VOCABULARY), listed is not None


def switch_model(session: Any, model: str | None) -> str:
    """Put the session on ``model``. A set effort the new model does not take is
    cleared (D-9); the notice about it, "" for none."""
    agent = session.agent
    if getattr(agent, "model", None) == model:
        return ""
    agent.model = model
    notice = _recheck(session)
    _give(agent, asked(session))  # an earlier model's refusal does not hold here
    return notice


def restore(session: Any) -> str:
    """Give a loaded session's agent its stored effort; the notice when the
    session now runs on a model that does not take it. For a remote session
    call it after the journal's copy was read."""
    notice = _recheck(session)
    adopt(session, asked(session))
    return notice


def adopt(session: Any, value: Any) -> None:
    """Run ``session`` with ``value``, checked elsewhere (the settings document).
    An agent that has it already keeps its state, a server's refusal too."""
    value = value if isinstance(value, str) else None
    if value != asked(session):
        _write(session, value)
    agent = getattr(session, "agent", None)
    if agent is not None and getattr(agent, "reasoning_effort", None) != value:
        _give(agent, value)


def _recheck(session: Any) -> str:
    """Check the set effort for the session's model, when that changed."""
    value, model = asked(session), session_model(session)
    if value is None or is_unset(value) or not model or session.metadata.get(MODEL_KEY) == model:
        return ""
    try:
        value, notice = _check(session, value)
    except (EffortRefused, R4Error) as exc:
        _write(session, None)
        return f"Reasoning effort {value!r} is not kept for {model}: {exc}"
    _write(session, value)
    return notice


def _check(session: Any, word: str) -> tuple[str, str]:
    """``(value to send, notice)`` of ``word`` for the session's model."""
    if is_unset(word):
        return "", ""
    client, model = session.client, _need_model(session)
    if _on_site(model):  # served where the session runs: use its routed metadata
        return word.strip(), judge(model, word.strip(), _catalog(client, model))
    return settle(client, model, word, _catalog(client, model))


def _catalog(client: Any, model: str) -> Catalog:
    return Catalog(client.model_entry)


def _need_model(session: Any) -> str:
    model = session_model(session)
    if not model:
        raise EffortRefused("No model is selected; choose one with /models first.")
    return model


def _store(session: Any, value: str | None) -> None:
    """The user's own choice: stored, and tried again after a server's refusal."""
    _write(session, value)
    _give(session.agent, value)


def _write(session: Any, value: str | None) -> None:
    session.metadata.pop(EFFORT_KEY, None)
    session.metadata.pop(MODEL_KEY, None)
    if value is not None:
        session.metadata[EFFORT_KEY] = value
        session.metadata[MODEL_KEY] = session_model(session)
    session._effort_cleared = value is None


def _give(agent: Any, value: str | None) -> None:
    agent.reasoning_effort = value
    agent._reasoning_effort_refused = False


def _remote(session: Any) -> bool:
    metadata = getattr(session, "metadata", None)
    return isinstance(metadata, Mapping) and metadata.get("venue") == "frontend"


def _on_site(model: str) -> bool:
    from ..venue_rail import SITE_SOURCE

    return model.endswith(f"@{SITE_SOURCE}")
