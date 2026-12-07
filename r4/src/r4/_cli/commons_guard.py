"""The shared ``default`` project is no sharing audience (2026-12-04).

Every account starts with the project claim ``default``, so an access list
naming ``project:default`` would share with everyone. UMRS refuses such an
entry (``umrs.shared.access_scopes.COMMONS_PROJECTS``); the commands here
say so before a request is sent, in the server's words, and ``r4 workflow
upload`` reminds a caller working in ``default`` that the workflow is
private. The server stays the authority: this is the early, clear message.
"""

from __future__ import annotations

import sys
from typing import Any, Iterable

#: Mirrors ``umrs.shared.access_scopes.COMMONS_PROJECTS``.
COMMONS_PROJECTS = frozenset({"default"})
#: Mirrors ``umrs.shared.access_scopes.COMMONS_SHARE_REFUSAL``.
COMMONS_SHARE_REFUSAL = (
    "project:default is the shared starting project of every account, so "
    "sharing with it shares with everyone; share with user:<id> or "
    "circle:<project>/<id>, or register your own project "
    "(r4 project register <id>)"
)
UPLOAD_NOTE = (
    'note: you are in the shared project "default": this workflow stays private '
    "to you; share it with user:<id> or circle:<project>/<id> "
    "(r4 workflow access NAME --set ...), or register a project "
    "(r4 project register <id>)"
)


def _is_commons_share(scope: Any) -> bool:
    kind, _, project = str(scope).strip().partition(":")
    return kind == "project" and project.strip() in COMMONS_PROJECTS


def commons_share_refused(scopes: Iterable[Any] | None) -> bool:
    """True (after printing the refusal to stderr) when *scopes* names a
    commons project; the caller then sends nothing."""
    if not any(_is_commons_share(scope) for scope in scopes or ()):
        return False
    print(f"✗ {COMMONS_SHARE_REFUSAL}", file=sys.stderr)
    return True


def requested_access(args: Any) -> list[Any] | None:
    """The list an ``access`` command asks to store: ``[]`` for
    ``--private``, the ``--set`` scopes, or None to only show the list."""
    if getattr(args, "private", False):
        return []
    return list(getattr(args, "access_set", None) or ()) or None


def in_commons_project(project_id: Any) -> bool:
    """The caller's current project is ``default`` (or none is set, which
    the platform treats as ``default``)."""
    if project_id is None:
        return True
    if not isinstance(project_id, str):
        return False
    value = project_id.strip()
    return not value or value in COMMONS_PROJECTS


def print_commons_upload_note(project_id: Any, accepted: bool) -> None:
    """One line on stderr after an accepted upload from ``default``."""
    if accepted and in_commons_project(project_id):
        print(UPLOAD_NOTE, file=sys.stderr)
