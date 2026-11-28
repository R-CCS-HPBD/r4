"""Chat core — shared primitives for all R4 chat surfaces.

This package contains the building blocks used by:
- ``r4.tui`` (the unified TUI)
- ``r4._chat`` (legacy REPL, now a thin adapter)
- ``r4.companion`` (research companion session)

Importing from here is the canonical way to access session and tool
infrastructure. Durable session persistence is ``r4.companion.session_store``
alone: the second ``chat_core.session_store`` schema (``sessions.db`` under the
config home, ``$R4_SESSION_DB``) was retired on 2026-11-24 (SH-D2). (Tool
approval lives in ``r4.companion.permissions``, ADR-104; the ``ToolApprover``
that was here had no caller.)
"""

from __future__ import annotations

from .fs_tools import build_local_fs_tools
from .scan import scan_content
from .session import Attachment, ChatSession, Turn

__all__ = [
    "Attachment",
    "ChatSession",
    "Turn",
    "build_local_fs_tools",
    "scan_content",
]
