"""Workflow-call disclosure on team plan approval cards (ADR-105 D-9)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from r4.companion.permissions import _describe
from r4.companion.team_plan_tools import _PlanTools
from r4.teams.plan.workspace import PROJECT_ROOT_KEY

_PLAN: dict[str, Any] = {
    "plan_version": 1,
    "name": "workflow-card",
    "description": "Show a deterministic workflow call",
    "budget": {"max_tokens": 1000},
    "agents": {},
    "phases": [
        {
            "id": "main",
            "steps": [
                {
                    "id": "relax",
                    "kind": "workflow",
                    "workflow": "relax@2.1.0",
                    "parameters": {
                        "structure": "Si",
                        "input_files": ["POSCAR", "INCAR"],
                    },
                }
            ],
        }
    ],
}
_WORKFLOW_ROW = (
    'relax: workflow relax@2.1.0 version=2.1.0 parameters={"input_files": '
    '["POSCAR", "INCAR"], "structure": "Si"} input_files=["POSCAR", "INCAR"]'
)
_COMMIT_NOTE = "Workflow calls (each still requires its signed-plan job_commit approval):"


def _card_tools(tmp_path: Path, monkeypatch: Any) -> _PlanTools:
    import r4.project
    from r4.teams import service

    monkeypatch.setattr(
        r4.project,
        "get_project_manager",
        lambda: type("Project", (), {"get_current": lambda self: "project"})(),
    )
    monkeypatch.setattr(service, "TEAM_RUNS_DIR", tmp_path)
    return _PlanTools(None, None, None, None, tmp_path)


def _record_run(tmp_path: Path) -> str:
    run_dir = tmp_path / "workflow-card-1a2b3c4d"
    run_dir.mkdir()
    (run_dir / "plan.json").write_text(json.dumps(_PLAN), encoding="utf-8")
    (run_dir / "params.json").write_text("{}", encoding="utf-8")
    (run_dir / "resolution.json").write_text(
        json.dumps(
            {
                "run_id": run_dir.name,
                "attempt": 1,
                "plan_hash": "recorded-plan",
                "run_name": "workflow-card",
                "max_tokens": 1000,
                "concurrency": 4,
                PROJECT_ROOT_KEY: str(tmp_path),
            }
        ),
        encoding="utf-8",
    )
    return run_dir.name


def _workflow_facts(card: str) -> list[str]:
    start = card.index(_COMMIT_NOTE)
    end = card.index("  approving grants", start)
    return card[start:end].splitlines()


def test_approval_card_lists_workflow_calls_and_parameters(
    tmp_path: Path, monkeypatch: Any
) -> None:
    _card_tools(tmp_path, monkeypatch)

    card = _describe("team_plan_run", {"plan": _PLAN})

    assert card.startswith("Run team plan: workflow-card, at most 0 agents, 4 at a time\n")
    assert _workflow_facts(card) == [
        _COMMIT_NOTE,
        _WORKFLOW_ROW,
        "  Approving this plan does not commit any workflow job.",
    ]


def test_resume_card_replays_the_same_recorded_workflow_facts(
    tmp_path: Path, monkeypatch: Any
) -> None:
    tools = _card_tools(tmp_path, monkeypatch)
    fresh = tools.describe_run({"plan": _PLAN})
    run_id = _record_run(tmp_path)

    resumed = _describe("team_plan_run", {"resume": run_id})

    assert resumed.startswith(f"Resume team plan run {run_id}: plan workflow-card, attempt 2;")
    assert _workflow_facts(resumed) == _workflow_facts(fresh)


def test_plan_without_workflows_keeps_its_existing_card(tmp_path: Path, monkeypatch: Any) -> None:
    _card_tools(tmp_path, monkeypatch)
    plan = {
        **_PLAN,
        "agents": {"worker": {"instructions": "Inspect the input"}},
        "phases": [
            {
                "id": "main",
                "steps": [{"id": "inspect", "kind": "agent", "use": "worker", "prompt": "Inspect"}],
            }
        ],
    }

    card = _describe("team_plan_run", {"plan": plan})

    assert card == (
        "Run team plan: workflow-card, at most 1 agents, 4 at a time\n"
        "  budget: max_tokens=1000\n"
        "  phase main: [inspect]\n"
        "  models: the session's model\n"
        "  agent inspect (step inspect): profile worker; model the session's model; "
        "tools file_read, grep_search, glob_search, list_dir; 1 agent(s); "
        "works in the project root\n"
        "  approving grants its agents, for this run only: file_read, glob_search, "
        "grep_search, list_dir (safe tools; every other tool follows your permission mode, "
        "per call)"
    )
