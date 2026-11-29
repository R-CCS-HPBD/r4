"""Atomic, root-scoped admission accounting for synchronous and async subagents."""

from __future__ import annotations

import os
import threading

DEFAULT_MAX_DEPTH = 2
DEFAULT_MAX_TOTAL = 32


def _env_limit(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    try:
        return max(1, int(raw)) if raw else default
    except ValueError:
        return default


class SubagentAdmissionError(RuntimeError):
    """A spawn was refused before it acquired any child or recorder side effects."""


class SubagentBudget:
    """One lock-protected descendant count shared by every child of a root agent."""

    def __init__(self, *, max_depth: int, max_total: int) -> None:
        self.max_depth = max_depth
        self.max_total = max_total
        self._total = 0
        self._lock = threading.Lock()

    @classmethod
    def from_env(cls) -> SubagentBudget:
        """Read the root's limits once; descendants receive this instance instead."""
        return cls(
            max_depth=_env_limit("R4_COMPANION_SUBAGENT_MAX_DEPTH", DEFAULT_MAX_DEPTH),
            max_total=_env_limit("R4_COMPANION_SUBAGENT_MAX_TOTAL", DEFAULT_MAX_TOTAL),
        )

    def admit(self, parent_depth: int) -> None:
        """Reserve one new descendant, or refuse atomically without changing the count."""
        with self._lock:
            child_depth = parent_depth + 1
            if child_depth > self.max_depth:
                raise SubagentAdmissionError(
                    f"sub-agent depth limit reached (maximum depth {self.max_depth})"
                )
            if self._total >= self.max_total:
                raise SubagentAdmissionError(
                    f"sub-agent total limit reached ({self.max_total} unique descendants)"
                )
            self._total += 1

    def release(self) -> None:
        """Roll back a reservation whose child never started; real children never call this."""
        with self._lock:
            if self._total <= 0:
                raise RuntimeError("sub-agent admission reservation is not held")
            self._total -= 1
