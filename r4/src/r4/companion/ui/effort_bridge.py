"""Bridge verb of ``/effort``: the session's reasoning effort (ADR-129)."""

from __future__ import annotations

from typing import Any

from .. import session_effort


class EffortBridgeMixin:
    """``set_reasoning_effort`` for :class:`CompanionBridgeServer`."""

    def set_reasoning_effort(self: Any, params: dict[str, Any]) -> dict[str, Any]:
        """``effort``: a level, ``default`` or "" (send none), ``unset`` or null
        (follow the model's default), so ``asked`` can be written back; absent
        reads, with the levels the model takes. A level that cannot be sent is
        an error and changes nothing."""
        session = self.session
        if "effort" not in params:
            found, listed = session_effort.levels(session)
            read = {"levels": found, "levels_listed": listed}
            return {**self._effort_answer(session_effort.describe(session)), **read}
        word = session_effort.UNSET if params["effort"] is None else str(params["effort"])
        message = session_effort.set_effort(session, word)
        self._store.save(session)
        unsent = unsent_notice(self._push_venue_settings(session))
        answer: dict[str, Any] = self._effort_answer(join_notices(message, unsent))
        return answer

    def _effort_answer(self: Any, message: str) -> dict[str, Any]:
        session = self.session
        return {
            "effort": session_effort.sent(session),
            "asked": session_effort.asked(session),
            "model": session_effort.session_model(session),
            "message": message,
            "state": self.snapshot(),
        }

    def _push_changed_effort(self: Any, before: str | None, *, again: bool = False) -> str:
        """Send a remote session the effort a model switch or a slash command
        changed (``again``: the same one too); the notice when it did not arrive."""
        if session_effort.asked(self.session) == before and not again:
            return ""
        return unsent_notice(self._push_venue_settings())

    def _settings_to_push(self: Any, session: Any, *, whole: bool) -> dict[str, Any]:
        """The settings document. Unless ``whole``, an effort this client knows
        nothing about is left out: another client may have set one."""
        settings: dict[str, Any] = self._agent_settings(session)
        if not whole and not session_effort.chosen(session):
            settings.pop(session_effort.EFFORT_KEY, None)
        return settings


def join_notices(*parts: str) -> str:
    """The notices there are, in one line."""
    return " ".join(filter(None, parts))


def unsent_notice(reason: str) -> str:
    """What to tell the user when the settings push failed; "" when it did not."""
    if not reason:
        return ""
    return (
        f"The remote session did not get the reasoning effort ({reason}); it is sent "
        "again when you set it again, or when the session is started or resumed."
    )
