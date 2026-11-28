"""Where the companion keeps its files under r4's config home.

Every path is resolved when it is asked for, not at import: an explicit
environment override wins, else the path sits under r4's config home
(``$R4_CONFIG_HOME``, else ``$XDG_CONFIG_HOME/r4``, falling back to
``~/.config/r4``, as ``r4.config`` resolves it; the console and the VS Code
extension resolve the same rule since 2026-11-23).

Before 2026-11-23 the session database, the progress file, the memory
store, the session bus, the job logs and the user skill dirs were built from
``~/.config/r4`` whatever ``XDG_CONFIG_HOME`` said, so a scratch-config
headless run (the tutorial re-verification) wrote the real
``~/.config/r4/companion/sessions.db`` and ``progress/current.json``.
"""

from __future__ import annotations

import os
from pathlib import Path


def config_home() -> Path:
    """r4's config home, read now (``$R4_CONFIG_HOME``, else
    ``$XDG_CONFIG_HOME/r4``, else ``~/.config/r4``)."""
    from ..config import _resolve_config_dir

    return _resolve_config_dir()


def config_path(env_var: str | None, *parts: str) -> Path:
    """``$<env_var>`` when it is set and non-empty, else ``parts`` under the
    config home."""
    explicit = os.environ.get(env_var, "").strip() if env_var else ""
    if explicit:
        return Path(explicit).expanduser()
    return config_home().joinpath(*parts)


def companion_db_path() -> Path:
    """The companion session database (``R4_COMPANION_DB`` keeps precedence)."""
    return config_path("R4_COMPANION_DB", "companion", "sessions.db")
