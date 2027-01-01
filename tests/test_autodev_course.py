"""The planner stays on the alpha (ADR-126 D-32): what a turn may propose."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from test_autodev import _git, attempt, lab, make_config  # noqa: F401 (lab is a fixture)

from tools.autodev import agents, course, pipeline, progress

ROOT = Path(__file__).resolve().parents[1]
LIST = {
    "rows": {
        "D-60": {
            "state": "code",
            "slices": [
                {"id": "D-60.1", "repo": "umrs", "title": "Write claims", "done": "history shows"}
            ],
        },
        "D-71": {"state": "live", "waits": "a ranged request through the edge"},
        "D-15": {"state": "decision", "waits": "may the policy close the row?"},
    }
}
COURSE = course.parse(json.dumps(LIST))


def _kept(*items: dict) -> tuple[list[str], dict[str, str]]:
    refused: dict[str, str] = {}
    plan = course.keep({"tasks": list(items)}, COURSE, refused)
    return [item["title"] for item in plan["tasks"]], refused


def test_tasks_of_a_listed_slice_are_all_kept():
    steps = [{"title": f"D-60: step {n}", "slice": "D-60.1"} for n in range(4)]
    assert _kept(*steps) == ([step["title"] for step in steps], {})


@pytest.mark.parametrize(
    ("title", "why"),
    [
        ("D-39: Encode identifiers", "D-39 is done"),
        ("D-71: Reject a bad range", "waits for no code (live): a ranged request"),
        ("D-15: Scope a cache key", "waits for no code (decision): may the policy"),
        ("D-60: Reject a blank endpoint", "needs its listed slices"),
    ],
)
def test_a_row_id_does_not_carry_work_the_row_does_not_need(title, why):
    kept, refused = _kept({"title": title}, {"title": title + " 2", "slice": "D-60.9"})
    assert kept == [] and why in refused[title], "an unknown slice id is no slice"


def test_one_task_beside_the_slices_is_kept_and_a_defect_may_name_any_row():
    defect = {"title": "D-39: Fix a lost edit", "defect": "a user who edits a page between runs"}
    feature = {"title": "F-16: Add a button"}
    assert _kept(defect, feature) == (
        ["D-39: Fix a lost edit"],
        {"F-16: Add a button": "only 1 task of a turn may advance no alpha slice"},
    )


def test_a_task_written_again_is_never_refused_here():
    again = [{"title": f"D-39: part {n}", "replaces": 7} for n in range(3)]
    assert len(_kept(*again)[0]) == 3


@pytest.mark.parametrize(
    "text", ["", "{", "[]", '{"rows": []}', '{"rows": {"D-1": {"slices": [{}]}}}']
)
def test_an_unreadable_list_switches_the_rule_off(text):
    plan = {"tasks": [{"title": "F-16: a"}, {"title": "F-16: b"}]}
    assert course.keep(plan, course.parse(text), {}) is plan


def test_planner_is_shown_the_slices_of_its_own_repository(tmp_path):
    assert "`D-60.1` (umrs" in course.text(COURSE, "umrs")
    assert course.text(COURSE, "parent") == ""
    said = agents.plan_text(make_config(tmp_path), [], 4, slices=course.text(COURSE))
    assert "## Alpha slices still to build" in said and "Done when: history shows" in said


def test_progress_report_says_what_the_open_rows_wait_for():
    found = progress.rows("## 2. Transport\n\n| D-01 | one | x | **Partial** | y |\n")
    body = progress.render(found, {}, "", progress.Activity(), "abc", course.told(COURSE))
    assert "1 still need code (1 listed slices), 1 a decision (D-15), and 1 only live steps" in body


REAL = course.read(ROOT)


def test_the_real_list_has_one_entry_for_each_row_that_is_not_implemented():
    gaps = progress.rows((ROOT / progress.GAP_DOC).read_text(encoding="utf-8"))
    assert set(REAL.rows) == {row.id for row in gaps if row.status != "Implemented"}


@pytest.mark.parametrize("name", sorted(REAL.rows))
def test_a_listed_row_has_slices_exactly_when_it_needs_code(name):
    row = REAL.rows[name]
    assert row["state"] in ("code", "decision", "live") and row["waits"]
    assert bool(row.get("slices")) == (row["state"] == "code")


@pytest.mark.parametrize("name", sorted(REAL.slices()))
def test_a_listed_slice_can_be_planned(name):
    piece = REAL.slices()[name]
    assert piece["repo"] in ("parent", "umrs") and piece["title"] and piece["done"]
    assert set(piece.get("after", [])) <= set(REAL.slices())


# ── the complexity check runs before the reviewer is started (D-32c)


def _with_ratchet(runner, code: int) -> None:
    script = runner.repo / pipeline.RATCHETS[0]
    script.parent.mkdir(parents=True)
    script.write_text(f"import sys\nprint('new.py: f [new] complexity=10')\nsys.exit({code})\n")
    _git(runner.repo, "add", "-A", "tools")
    _git(runner.repo, "commit", "-q", "-m", "ratchet")
    _git(runner.repo, "push", "-q", "origin", "HEAD:main")
    runner.work = {**runner.work, "files": {"new.py": "x = 1\n"}}


def test_a_too_complex_change_stops_before_the_reviewer(lab):  # noqa: F811
    cfg, runner, _remote = lab
    _with_ratchet(runner, 1)
    run, _job = attempt(cfg, runner)
    outcome = run.run()
    assert (outcome.code, run.stopped_at) == ("gate_failed", "_gate")
    assert "complexity=10" in outcome.detail
    assert runner.reviewed == [], "no reviewing turn was spent"


def test_a_check_that_could_not_run_is_left_to_the_gate(lab):  # noqa: F811
    cfg, runner, _remote = lab
    _with_ratchet(runner, 2)
    run, _job = attempt(cfg, runner)
    assert run.run().kind == "pr" and len(runner.reviewed) == 1
