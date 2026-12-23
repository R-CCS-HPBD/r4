"""An HPC refusal tells the person the next step for its code (ADR-137 plan, ST-4)."""

from __future__ import annotations

import json
import shlex
from argparse import ArgumentParser
from pathlib import Path
from types import SimpleNamespace

import pytest

from r4._cli.hpc import HpcCommand
from r4._http import raise_for_status
from r4.companion import tools as tools_mod

ASK_OPERATOR = "Ask the site operator or an administrator"
MANUAL = Path(__file__).resolve().parents[2] / "docs/user-manual/31-own-hpc-accounts.md"


def _submit(monkeypatch, code: str) -> str:
    """``hpc_submit``'s answer when UMRS refuses with the typed *code*."""

    def post(*_args, **_kwargs):
        response = SimpleNamespace(
            status_code=403,
            text=json.dumps({"detail": f"Site cluster-a refuses. ({code})"}),
            headers={"x-platform-error-code": code},
        )
        raise_for_status(response)

    client = SimpleNamespace(_api_prefix="/gw", post=post)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    out = tools_mod._hpc_submit_via_umrs("/tmp/job.sh")
    assert out is not None and code in out and "Nothing was submitted" in out
    return out


@pytest.mark.parametrize(
    ("code", "command"),
    [
        ("hpcaccess.not_enrolled", "`r4 hpc add <site>`"),
        ("hpcaccess.allocation_not_linked", "`r4 hpc link --project "),
        ("hpcaccess.lane_not_gated", "`r4 workflow trigger <name> --site <site>`"),
    ],
)
def test_the_refusal_names_the_persons_next_step(monkeypatch, code, command):
    out = _submit(monkeypatch, code)

    assert command in out
    assert "in their own terminal" in out
    assert ASK_OPERATOR not in out


def test_lane_not_gated_points_to_a_workflow(monkeypatch):
    assert "as a workflow" in _submit(monkeypatch, "hpcaccess.lane_not_gated")


def test_the_manual_names_the_same_command_for_lane_not_gated(monkeypatch):
    command = _submit(monkeypatch, "hpcaccess.lane_not_gated").split("`")[1]
    lines = MANUAL.read_text(encoding="utf-8").splitlines()
    rows = [line for line in lines if line.startswith("| `hpcaccess.lane_not_gated` |")]

    assert len(rows) == 1
    assert f"`{command}`" in rows[0].split(" | ")[-1]


@pytest.mark.parametrize(
    "code",
    [
        "hpcaccess.project_not_allowed",
        "hpcaccess.mode_undeclared",
        "hpcaccess.allocation_not_at_site",
        "hpcaccess.a_later_code",
    ],
)
def test_other_codes_keep_the_operator_text(monkeypatch, code):
    out = _submit(monkeypatch, code)

    assert ASK_OPERATOR in out
    assert "r4 hpc add" not in out and "r4 hpc link" not in out


@pytest.mark.parametrize("code", ["hpcaccess.not_enrolled", "hpcaccess.allocation_not_linked"])
def test_the_named_hpc_command_parses(monkeypatch, code):
    command = _submit(monkeypatch, code).split("`")[1]
    parser = ArgumentParser()
    HpcCommand().register(parser.add_subparsers())

    parser.parse_args(shlex.split(command.replace("<", "").replace(">", ""))[1:])
