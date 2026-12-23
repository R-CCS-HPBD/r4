"""Start-time scope grants on ``r4 project loop start`` (ADR-108)."""

from __future__ import annotations

from argparse import ArgumentParser
from unittest.mock import MagicMock

import pytest

from r4._cli.project import ProjectCommand
from r4._cli.project_knowledge import _loop_spec_from_args, _loop_start
from r4.scopes import LevelScopeError


def _loop_start_args(*options: str):
    parser = ArgumentParser(prog="r4")
    ProjectCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(
        ["project", "loop", "start", "proj-a", "Investigate the question", *options]
    )


def test_loop_start_forwards_scope_grants() -> None:
    args = _loop_start_args(
        "--grant",
        "ingest",
        "--grant",
        "workflow:demo",
        "--grant",
        "web",
        "--grant",
        "upload",
    )

    spec = _loop_spec_from_args(args, "proj-a", args.goal)

    assert spec.grants == ("ingest", "workflow:demo", "web", "upload")


def test_loop_start_omitted_grants_stay_none() -> None:
    args = _loop_start_args()

    spec = _loop_spec_from_args(args, "proj-a", args.goal)

    assert spec.grants is None


def test_loop_start_rejects_invalid_scope_grant_before_start() -> None:
    args = _loop_start_args("--grant", "not-a-grant")
    runtime = MagicMock()

    with pytest.raises(LevelScopeError, match="not-a-grant"):
        _loop_start(args, MagicMock(), runtime, "proj-a", False)

    runtime.start_loop.assert_not_called()


@pytest.mark.parametrize("action", ["status", "list", "stop"])
def test_loop_grant_is_start_only(action: str) -> None:
    parser = ArgumentParser(prog="r4")
    ProjectCommand().register(parser.add_subparsers(dest="command"))

    with pytest.raises(SystemExit):
        parser.parse_args(["project", "loop", action, "--grant", "ingest"])
