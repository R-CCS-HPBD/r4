"""Reasoning effort against a model's catalog entry (ADR-129 D-3).

The value is passed through as the model's catalog names it (D-1); these pure
helpers only say whether a value may be sent to a model, from its UMRS
``/v1/models`` entry (``supports_reasoning_effort``, ``reasoning_effort_levels``).
Used by the entry points of later waves (E2-E6).
"""

from __future__ import annotations

from typing import Any, Mapping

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
