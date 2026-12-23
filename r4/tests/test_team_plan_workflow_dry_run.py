"""Dry-run disclosure for deterministic workflow steps (ADR-105 D-9)."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from types import SimpleNamespace
from typing import Any

from r4_contracts.team_engine.plan import prepare_plan, validate_plan, workflow_rows

from r4._cli import teamup as teamup_cli
from r4.teams.service import TeamService


def _plan() -> dict[str, Any]:
    return {
        "plan_version": 1,
        "name": "workflow-dry-run",
        "description": "show a workflow call without running it",
        "budget": {"max_tokens": 1000},
        "phases": [
            {
                "id": "compute",
                "title": "Compute",
                "steps": [
                    {
                        "id": "relax_structure",
                        "kind": "workflow",
                        "workflow": "relax@2",
                        "parameters": {
                            "structure": "Si",
                            "input_files": ["data/si.cif"],
                        },
                    }
                ],
            }
        ],
    }


class _OfflineClient:
    """A client that makes any workflow or unexpected network call fail the test."""

    def __init__(self) -> None:
        self.config = SimpleNamespace(project_id="")
        self.calls: list[str] = []

    @property
    def workflows(self) -> Any:
        self.calls.append("workflow")
        raise AssertionError("dry run accessed client.workflows")


def _assert_summary_rows(plan: dict[str, Any]) -> None:
    prepared, problems = prepare_plan(plan)
    assert problems == []
    assert workflow_rows(prepared) == [
        {
            "step": "relax_structure",
            "workflow": "relax@2",
            "version": "2",
            "parameters": {"structure": "Si", "input_files": ["data/si.cif"]},
            "input_files": ["data/si.cif"],
        }
    ]

    minimal = _plan()
    step = minimal["phases"][0]["steps"][0]
    step["workflow"] = "relax"
    step["parameters"] = {}
    prepared, problems = prepare_plan(minimal)
    assert problems == []
    assert workflow_rows(prepared) == [
        {
            "step": "relax_structure",
            "workflow": "relax",
            "version": None,
            "parameters": {},
            "input_files": [],
        }
    ]

    for key, value in (("version", "2"), ("input_files", ["data/si.cif"])):
        invalid = _plan()
        invalid["phases"][0]["steps"][0][key] = value
        problems = validate_plan(invalid)
        assert [(problem.code, problem.path) for problem in problems] == [
            ("unknown_key", f"phases[0].steps[0].{key}")
        ]


def _assert_workflow_output(code: int, out: str, err: str, client: Any) -> None:
    assert code == 0, err
    assert client.calls == []
    assert "(dry-run: nothing executed)" in out
    lines = [line for line in out.splitlines() if line.startswith("workflow:")]
    assert len(lines) == 1
    _assert_workflow_line(lines[0])


def _assert_workflow_line(line: str) -> None:
    for expected in (
        "step=relax_structure",
        "workflow=relax@2",
        "version=2",
        'parameters={"structure": "Si", "input_files": ["data/si.cif"]}',
        'input_files=["data/si.cif"]',
    ):
        assert expected in line
    assert len(line) <= 400


def test_dry_run_lists_workflow_calls_and_parameters(monkeypatch, tmp_path, capsys) -> None:
    plan = _plan()
    _assert_summary_rows(plan)

    import r4.client
    import r4.project
    from r4.teams import service as team_service

    client = _OfflineClient()
    monkeypatch.setattr(r4.client, "Client", lambda *args, **kwargs: client)
    monkeypatch.setattr(
        r4.project,
        "get_project_manager",
        lambda: SimpleNamespace(get_current=lambda: "proj-test"),
    )
    monkeypatch.setattr(team_service, "TEAM_RUNS_DIR", tmp_path / "runs")

    def no_agent_broker(*args: Any, **kwargs: Any) -> None:
        client.calls.append("agent")
        raise AssertionError("dry run created an agent broker")

    monkeypatch.setattr(TeamService, "_agent_broker", no_agent_broker)
    plan_path = tmp_path / "workflow-plan.json"
    plan_path.write_text(json.dumps(plan), encoding="utf-8")
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command")
    teamup_cli.build_teamup_parser(subparsers, name="team")
    args = parser.parse_args(["team", "plan", "run", str(plan_path), "--dry-run"])

    code = teamup_cli.cmd_teamup(args)
    out, err = capsys.readouterr()
    _assert_workflow_output(code, out, err, client)
