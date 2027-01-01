"""Reasoning effort against a model's catalog entry (ADR-129 D-3).

The value is passed through as the model's catalog names it (D-1). :func:`check`
says whether a value may be sent to a model, from its UMRS ``/v1/models`` entry
(``supports_reasoning_effort``, ``reasoning_effort_levels``); :func:`settle`
asks the route and the catalog for it, for ``r4 worker run``, ``r4 -p`` and
``r4 chat`` (E2). The per-model defaults (E3, ``r4 model effort``) are in
``<config>/model_efforts.json``, keyed like ``model_scales.json``.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Callable, Mapping

from .errors import R4Error
from .model_routing import parse_model_ref
from .model_scale import (
    _config_dir,
    _locked,
    _read_json,
    _write_json,
    scale_key,
    source_label,
)

logger = logging.getLogger(__name__)

EFFORTS_FILE = "model_efforts.json"
EFFORT_ENV = "R4_COMPANION_REASONING_EFFORT"

VOCABULARY: tuple[str, ...] = ("minimal", "low", "medium", "high", "xhigh", "max")

# ``default`` (or nothing) resets to unset: no key in any request (D-2).
_UNSET_WORDS = ("", "default")


def is_unset(value: str | None) -> bool:
    """True for a value that means "send nothing" (None, empty, ``default``)."""
    return (value or "").strip().lower() in _UNSET_WORDS


def levels_for(entry: Mapping[str, Any] | None) -> tuple[str, ...] | None:
    """The levels the catalog lists for a model, or None when it lists none."""
    raw = (entry or {}).get("reasoning_effort_levels")
    if not isinstance(raw, (list, tuple)):
        return None
    levels = tuple(str(level).strip() for level in raw if str(level).strip())
    return levels or None


def _model_name(entry: Mapping[str, Any] | None) -> str:
    """The model's name for a message."""
    return str((entry or {}).get("id") or (entry or {}).get("name") or "this model")


def _check_listed(levels: tuple[str, ...], value: str, model: str) -> tuple[bool, str]:
    """A value against the levels the catalog lists."""
    if value in levels:
        return True, ""
    return False, f"{model} accepts reasoning effort {', '.join(levels)}; not {value!r}."


def _check_unknown(value: str, model: str) -> tuple[bool, str]:
    """A value for a model whose entry says nothing about effort."""
    if value in VOCABULARY:
        return True, f"Reasoning effort {value!r} is not known to be honoured by {model}."
    return False, f"Reasoning effort must be one of {', '.join(VOCABULARY)}; not {value!r}."


def check(entry: Mapping[str, Any] | None, value: str | None) -> tuple[bool, str]:
    """Whether ``value`` may be sent to the model of ``entry``, and a notice.

    ``(True, "")`` for an unset value or a listed level; ``(True, notice)`` for
    a vocabulary word on a model the catalog says nothing about; ``(False,
    reason)`` for a value outside the listed levels, any value on a model whose
    entry says ``supports_reasoning_effort: false``, or an unknown word.
    """
    if is_unset(value):
        return True, ""
    word = str(value).strip()
    model = _model_name(entry)
    if (entry or {}).get("supports_reasoning_effort") is False:
        return False, f"{model} does not support a reasoning effort setting."
    levels = levels_for(entry)
    if levels is not None:
        return _check_listed(levels, word, model)
    return _check_unknown(word, model)


def rejected_by_server(exc: Exception) -> bool:
    """An HTTP 400 whose body names ``reasoning_effort`` (ADR-129 D-6)."""
    if getattr(exc, "status_code", None) != 400:
        return False
    body = str(getattr(exc, "response_body", None) or "") + str(exc)
    return "reasoning_effort" in body.lower()


class EffortRefused(ValueError):
    """A reasoning effort that may not be sent; the text is the reason."""


class Catalog:
    """Model entries by ``lookup``, the ``recorded`` ones first; ``failed`` once
    a list did not answer, which is not the same as a model it does not list."""

    def __init__(
        self,
        lookup: Callable[[str], Mapping[str, Any] | None],
        recorded: Mapping[str, Any] | None = None,
    ) -> None:
        self._lookup = lookup
        self._entries: dict[str, Mapping[str, Any] | None] = dict(recorded or {})
        self.failed = False

    def entry(self, model: str) -> Mapping[str, Any] | None:
        """``model``'s entry, asked once; None when it is not listed or not known."""
        if model not in self._entries:
            try:
                self._entries[model] = self._lookup(model)
            except R4Error as exc:
                logger.debug("no model list for %s: %s", model, type(exc).__name__)
                self.failed = True
                return None
        return self._entries[model]


def judge(model: str, value: str, catalog: Catalog) -> str:
    """The notice of a ``value`` that may be sent to ``model``; raises
    :class:`EffortRefused` for one its catalog entry does not accept (D-3)."""
    entry = catalog.entry(model)
    ok, notice = check(entry or {"id": model}, value)
    if ok:
        return notice
    if entry is None and catalog.failed:
        raise EffortRefused(
            f"The model catalog could not be read, so reasoning effort {value!r} "
            f"cannot be checked for {model}; try again."
        )
    raise EffortRefused(notice)


def efforts_path() -> Path:
    """``<config>/model_efforts.json`` (``$XDG_CONFIG_HOME/r4`` or ``~/.config/r4``)."""
    return _config_dir() / EFFORTS_FILE


def load_efforts() -> dict[str, str]:
    """Every per-model default, by ``"<source>/<model>"`` or ``"*/<model>"``."""
    return {k: v for k, v in _read_json(efforts_path()).items() if isinstance(v, str)}


def set_effort(client: Any, model: str, value: str, source: str | None = None) -> tuple[str, str]:
    """Store ``value`` as the default of ``model`` (on ``source``, else every
    source): ``(key, notice)``. Checked like ``--effort``; a refusal raises and
    stores nothing. ``default`` stores "send none", also over the environment."""
    sent, notice = settle(client, f"{model}@{source}" if source else model, value)
    key = scale_key(model, source)
    with _locked(efforts_path()):
        _write_json(efforts_path(), {**load_efforts(), key: sent or "default"})
    return key, notice


def unset_effort(model: str, source: str | None = None) -> bool:
    """Remove the default of ``model`` (on ``source``); whether one existed."""
    with _locked(efforts_path()):
        efforts = load_efforts()
        if efforts.pop(scale_key(model, source), None) is None:
            return False
        _write_json(efforts_path(), efforts)
    return True


def _model_default(client: Any, model: str) -> str | None:
    """The stored default of ``model`` on the source its chat calls take, else
    on every source; None when there is none."""
    name = parse_model_ref(model).model
    efforts = load_efforts()
    if not any(key.endswith(f"/{name}") for key in efforts):
        return None  # the usual case: no route to resolve
    return efforts.get(scale_key(name, source_label(model, client)), efforts.get(scale_key(name)))


def configured(client: Any = None, model: str | None = None) -> str:
    """The default when no ``--effort`` is given (D-4): ``model``'s own, else
    the environment's; "" sends nothing."""
    value = _model_default(client, model) if model else None
    if value is None:
        value = os.environ.get(EFFORT_ENV, "")
    return "" if is_unset(value) else value.strip()


def sends_nothing(asked: str | None) -> bool:
    """True when no model would be sent an effort: ``asked`` says none, or
    nothing is asked and no default is configured."""
    if asked is not None:
        return is_unset(asked)
    return not (load_efforts() or configured())


def settle(
    client: Any, model: str, value: str | None, catalog: Catalog | None = None
) -> tuple[str, str]:
    """``(value to send, notice)`` for ``model``; "" sends nothing. ``catalog``
    answers for the client's own.

    Raises :class:`EffortRefused` when the route does not send the field (D-5)
    or the model's catalog entry does not accept the value (D-3)."""
    if value is None or is_unset(value):
        return "", ""
    if not client.honours_reasoning_effort(model):
        raise EffortRefused(
            f"The route of {model} does not send a reasoning effort (Ollama and Bedrock do not)."
        )
    notice = judge(model, value, catalog or Catalog(client.model_entry))
    return value.strip(), notice


def lead_effort(asked: Callable[[], str | None] | None) -> str | None:
    """What a lead session's agents inherit: the effort it was asked for,
    ``default`` when it was asked for none; None when nothing was asked."""
    value = asked() if asked is not None else None
    return "default" if value == "" else value


def for_agent(
    client: Any,
    model: str,
    own: str | None,
    inherited: str | None,
    catalog: Catalog | None = None,
) -> str | None:
    """The effort of a team agent on ``model`` (D-4): its ``own`` (refused when
    it cannot be sent), else the lead's; None follows the model's default. A
    lead's value the model cannot take is left out with a warning (D-9)."""
    try:
        effort, notice = settle(client, model, inherited if own is None else own, catalog)
    except (EffortRefused, R4Error) as exc:
        if own is not None:
            raise
        logger.warning("The lead's reasoning effort is not sent to a team agent: %s", exc)
        return None
    if notice:
        logger.warning("Team agent: %s", notice)
    return None if own is None and inherited is None else effort


def effective(
    client: Any, model: str, asked: str | None, default: str | None = None
) -> tuple[str, str]:
    """:func:`settle` for ``asked``, else for ``default`` (the configured one
    unless given). A default the model cannot take is left out, with the reason
    as the notice."""
    if asked is not None:
        return settle(client, model, asked)
    try:
        return settle(client, model, configured(client, model) if default is None else default)
    except (EffortRefused, R4Error) as exc:
        return "", f"Default reasoning effort not sent: {exc}"
