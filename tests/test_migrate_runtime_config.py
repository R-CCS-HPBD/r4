"""CLI boundaries for the operator-only runtime-config migration."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from tools import migrate_runtime_config as migration


def test_roster_is_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", [migration.__file__])
    with pytest.raises(SystemExit) as info:
        migration.main()
    assert info.value.code == 2


def test_explicit_roster_is_passed_to_the_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    roster = tmp_path / "pool-ai4s.yaml"
    seen = {}
    monkeypatch.setattr(sys, "argv", [migration.__file__, "--roster", str(roster)])
    monkeypatch.setattr(migration, "migrate", lambda **kwargs: seen.update(kwargs))
    migration.main()
    assert seen == {"roster": roster, "dry_run": False}
