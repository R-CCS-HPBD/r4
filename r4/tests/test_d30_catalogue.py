"""D-30: catalogue lifecycle text matches the shared session CLI."""

import json
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CATALOGUE = _REPO_ROOT / "website" / "catalogue.json"
_LIFECYCLE_COMMANDS = ("archive", "remove", "prune", "conclude")


def _english_function(function_id: str) -> dict:
    catalogue = json.loads(_CATALOGUE.read_text(encoding="utf-8"))
    return next(
        function
        for section in catalogue["sections"]
        for function in section["functions"]
        if function["id"] == function_id
    )


def _assert_lifecycle_commands(entry: dict, now: str) -> None:
    for command in _LIFECYCLE_COMMANDS:
        assert command in now
        assert f"r4 session {command}" in entry["surface"]


def test_catalogue_matches_session_cli() -> None:
    entry = _english_function("D-30")
    now = " ".join(entry["now"])
    next_work = " ".join(entry["next"])

    assert entry["status"] == "Partial"
    assert "shared CLI" in now
    assert "local/remote" in now
    _assert_lifecycle_commands(entry, now)

    assert "remote lifecycle" in next_work
    assert "reconciliation" in next_work
    assert "archive" not in next_work
