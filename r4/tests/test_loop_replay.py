"""D-52 pins: ``r4 project loop replay`` renders one trace id through the
loop record, iterations and gate inbox (read-only)."""

from __future__ import annotations

import json

from r4._cli.project_knowledge import _loop_replay


class _Loop:
    def to_dict(self):
        return {
            "loop_id": "loop-9",
            "research_goal": "characterise defects",
            "status": "stopped",
            "metadata": {
                "trace_id": "loop-9",
                "driver": "engine",
                "venue": "frontend",
                "durable_job_id": "job-1",
            },
        }


class _Iter:
    def __init__(self, n, hypo="h", summary=None, started_at="", completed_at=""):
        self._d = {
            "iteration_id": f"it-{n}",
            "loop_id": "loop-9",
            "iteration_number": n,
            "phase": "experiment_execution",
            "status": "completed",
            "started_at": started_at,
            "completed_at": completed_at,
            "hypothesis": hypo,
            "summary": summary or {},
        }

    def to_dict(self):
        return dict(self._d)


class _Runtime:
    def get_loop(self, loop_id):
        return _Loop()

    def list_iterations(self, loop_id, limit=50):
        return [_Iter(1, "vacancy clusters"), _Iter(2, "grain boundaries", {"loss": 0.1})]

    def list_approvals(self, loop_id=None):
        return [
            {
                "id": "ap-1",
                "status": "approved",
                "action": {"kind": "workflow_trigger", "iteration": 2},
            }
        ]


def test_replay_text_covers_trace_iterations_and_gates(capsys):
    _loop_replay(_Runtime(), "loop-9", False)
    out = capsys.readouterr().out
    assert "Replay trace loop-9" in out
    assert "driver=engine" in out
    assert "hosting job: job-1" in out
    assert "vacancy clusters" in out
    assert "grain boundaries" in out
    assert "results: loss" in out
    assert "[gate] ap-1 approved" in out
    assert "kind=workflow_trigger" in out


def test_replay_text_interleaves_iterations_and_gates_chronologically(capsys):
    class _Chronological(_Runtime):
        def list_iterations(self, loop_id, limit=50):
            return [
                _Iter(1, "first iteration", completed_at="2026-01-02T00:00:02Z"),
                _Iter(2, "second iteration", completed_at="2026-01-02T00:00:04Z"),
            ]

        def list_approvals(self, loop_id=None):
            return [
                {
                    "id": "ap-middle",
                    "status": "approved",
                    "created_at": "2026-01-02T00:00:01Z",
                    "resolved_at": "2026-01-02T00:00:03Z",
                    "action": {"kind": "workflow_trigger", "iteration": 2},
                }
            ]

    _loop_replay(_Chronological(), "loop-9", False)
    lines = capsys.readouterr().out.splitlines()
    first = next(i for i, line in enumerate(lines) if "first iteration" in line)
    gate = next(i for i, line in enumerate(lines) if "[gate] ap-middle" in line)
    second = next(i for i, line in enumerate(lines) if "second iteration" in line)
    assert first < gate < second


def test_replay_text_missing_and_malformed_timestamps_are_deterministic(capsys):
    class _Fallback(_Runtime):
        def list_iterations(self, loop_id, limit=50):
            return [
                _Iter(2, "later iteration", completed_at="not-a-timestamp"),
                _Iter(1, "earlier iteration"),
            ]

        def list_approvals(self, loop_id=None):
            return [
                {
                    "id": "ap-malformed",
                    "status": "pending",
                    "created_at": "not-a-timestamp",
                    "action": {"kind": "workflow_trigger", "iteration": 2},
                },
                {
                    "id": "ap-missing",
                    "status": "pending",
                    "action": {"kind": "workflow_trigger", "iteration": 1},
                },
            ]

    _loop_replay(_Fallback(), "loop-9", False)
    first = capsys.readouterr().out
    _loop_replay(_Fallback(), "loop-9", False)
    second = capsys.readouterr().out
    assert first == second
    assert first.index("#1") < first.index("#2")
    for marker in ("earlier iteration", "later iteration", "ap-malformed", "ap-missing"):
        assert marker in first


def test_replay_json_carries_all_sections(capsys):
    _loop_replay(_Runtime(), "loop-9", True)
    payload = json.loads(capsys.readouterr().out)
    assert payload["trace_id"] == "loop-9"
    assert len(payload["iterations"]) == 2
    assert payload["approvals"][0]["id"] == "ap-1"


def test_replay_empty_iterations_is_honest(capsys):
    class _Empty(_Runtime):
        def list_iterations(self, loop_id, limit=50):
            return []

        def list_approvals(self, loop_id=None):
            return []

    _loop_replay(_Empty(), "loop-9", False)
    assert "(no iterations)" in capsys.readouterr().out
