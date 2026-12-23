"""Shared project data-class values and normalization (D-37/PS-2).

Registration and the client source gate must agree on the spelling of a
class.  Empty values are defaulted by the caller: new projects default to
``sensitive``, while a lookup with no class must remain empty so the source
gate does not invent a class for a local-only or unreachable project.
"""

from __future__ import annotations

from typing import Any

VALID_CLASSES = ("sensitive", "non_sensitive")
DEFAULT_DATA_CLASS = "sensitive"


def normalize_data_class(value: Any = None, default: str = DEFAULT_DATA_CLASS) -> str:
    """Return a canonical class spelling, or *default* for an empty value.

    Unknown non-empty values are returned unchanged.  The data-class command
    validates them against :data:`VALID_CLASSES`; the source gate retains its
    existing behavior of not treating an unknown class as sensitive.
    """
    normalized = str(value or "").strip().lower()
    return normalized or default


__all__ = ["DEFAULT_DATA_CLASS", "VALID_CLASSES", "normalize_data_class"]
