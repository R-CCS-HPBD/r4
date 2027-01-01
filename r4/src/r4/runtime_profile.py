"""Which profile r4 runs under when nobody names one.

A login that names no ``--profile`` is saved under its server's site name
(ADR-135, OL-8). Until 2026-12-23 r4 still ran under ``default`` afterwards,
so the login's model, user and project were not used (r4 0.3.3). Such a login
is now marked as r4's own choice, and :func:`runtime_profile_name` picks the
marked profile of the platform in use. A profile the user named with
``--profile`` or ``R4_PROFILE`` is never marked: it is used only when named.
"""

from __future__ import annotations

import os
import time
from typing import Any, Optional

#: When r4 selected this profile by a login (seconds since the epoch).
SELECTED_AT = "login_selected_at"

#: What a login owns; everything else in a profile is the user's settings.
_LOGIN_KEYS = frozenset(
    {
        "api_key",
        "gateway_url",
        "init_gateway_url",
        "login_credential_sha256",
        "login_gateway_url",
        "umrs_username",
        SELECTED_AT,
    }
)


def runtime_profile_name(profile: Optional[str] = None) -> str:
    """``profile``, else ``R4_PROFILE``, else the selected login's, else ``default``."""
    from .config import DEFAULT_PROFILE

    named = profile or os.environ.get("R4_PROFILE")
    if named:
        return named
    try:
        return _selected_profile() or DEFAULT_PROFILE
    except Exception:  # noqa: BLE001 — an unreadable store must not stop r4
        return DEFAULT_PROFILE


def _selected_at(stored: dict[str, object]) -> float:
    value = stored.get(SELECTED_AT)
    return float(value) if isinstance(value, (int, float)) else 0.0


def _target_url() -> Optional[str]:
    """The deployment this process talks to, when a source or the env names one."""
    from .source import resolve_active_platform_source

    env_url = os.environ.get("R4_GATEWAY_URL")
    if env_url and not os.environ.get("R4_SOURCE"):
        return env_url
    source = resolve_active_platform_source()
    return source.url if source is not None else None


def _selected_profile() -> Optional[str]:
    """The profile last selected for the deployment in use (any, when none is)."""
    from .config import ProfileConfigStore

    marked = {
        name: stored
        for name, stored in ProfileConfigStore().list_profiles().items()
        if _selected_at(stored)
    }
    if not marked:
        return None
    target = _target_url()
    if target is not None:
        marked = {name: row for name, row in marked.items() if _is_home(row, target)}
    return max(marked, key=lambda name: _selected_at(marked[name]), default=None)


def _is_home(stored: dict[str, object], url: object) -> bool:
    from .source_context import same_deployment

    home = stored.get("login_gateway_url")
    return bool(home) and same_deployment(home, url)


def select_login_profile(profile: str, *, named_by_user: bool) -> None:
    """Mark ``profile`` as the one r4 runs under for its deployment.

    A profile the user named keeps being used only when named, except
    ``default``, which is what r4 runs under unnamed anyway.
    """
    from .config import DEFAULT_PROFILE, ProfileConfigStore

    if named_by_user and profile != DEFAULT_PROFILE:
        return
    ProfileConfigStore().save(profile, **{SELECTED_AT: time.time()})


def carry_settings(before: dict[str, dict[str, object]], profile: str) -> None:
    """Give a new site-named profile the settings ``default`` held (its model…).

    Only for the first login under that name, and only when ``default``
    belonged to the same deployment. Credentials and identity never move.
    """
    from .config import DEFAULT_PROFILE, ProfileConfigStore

    store = ProfileConfigStore()
    stored = store.load(profile)
    default = before.get(DEFAULT_PROFILE, {})
    if profile == DEFAULT_PROFILE or before.get(profile):
        return
    if not _is_home(default, stored.get("login_gateway_url")):
        return
    kept: dict[str, Any] = {
        key: value for key, value in default.items() if key not in _LOGIN_KEYS and key not in stored
    }
    if kept:
        store.save(profile, **kept)
