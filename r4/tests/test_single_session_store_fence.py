"""Fence: exactly one r4 module owns the local session database (SH-D2).

Decision record 2026-11-24 §2 SH-D2 retired ``r4/chat_core/session_store.py``,
a second SQLite store with its own ``sessions`` schema at
``<config home>/sessions.db`` (``$R4_SESSION_DB``). Only tests imported it,
but a second schema invites a second writer beside the companion store that
owns the CAS / conflict / journal-sync machinery (ADR-057, D-30). This test
fails if any other r4 module defines a ``sessions`` table, names a
``sessions.db`` file, or reads ``R4_SESSION_DB`` again.
"""

from __future__ import annotations

import ast
import importlib
import re
from functools import lru_cache
from pathlib import Path

import pytest

_SRC = Path(__file__).resolve().parents[1] / "src"
_PKG = _SRC / "r4"

#: The one module that creates the session schema and opens the database.
_SESSION_STORE = "r4/companion/session_store.py"
#: The one module that resolves the database path (``R4_COMPANION_DB``).
_SESSION_PATH = "r4/companion/config_paths.py"

_SESSIONS_TABLE = re.compile(
    r"create\s+table\s+(if\s+not\s+exists\s+)?[\"'`\[]?sessions\b", re.IGNORECASE
)
_SESSIONS_FILE = re.compile(r"(^|[/\\])sessions\.db$")


@lru_cache(maxsize=1)
def _string_constants() -> dict[str, tuple[str, ...]]:
    """Every string literal in every r4 source module, keyed by module path."""
    found: dict[str, tuple[str, ...]] = {}
    for path in sorted(_PKG.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        strings = tuple(
            node.value
            for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str)
        )
        found[path.relative_to(_SRC).as_posix()] = strings
    return found


def _modules_where(predicate) -> set[str]:
    return {
        module
        for module, strings in _string_constants().items()
        if any(predicate(value) for value in strings)
    }


def test_exactly_one_module_defines_the_sessions_schema() -> None:
    owners = _modules_where(lambda value: bool(_SESSIONS_TABLE.search(value)))
    assert owners == {_SESSION_STORE}


def test_exactly_one_module_names_the_session_database_file() -> None:
    owners = _modules_where(lambda value: bool(_SESSIONS_FILE.search(value)))
    assert owners == {_SESSION_PATH}


def test_r4_session_db_is_no_longer_read() -> None:
    assert _modules_where(lambda value: value == "R4_SESSION_DB") == set()


def test_the_retired_chat_core_store_cannot_be_imported() -> None:
    with pytest.raises(ModuleNotFoundError):
        importlib.import_module("r4.chat_core.session_store")
    chat_core = importlib.import_module("r4.chat_core")
    assert not hasattr(chat_core, "SessionStore")
    assert "SessionStore" not in chat_core.__all__
