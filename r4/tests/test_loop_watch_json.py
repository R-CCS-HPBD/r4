from __future__ import annotations

import json
from argparse import Namespace
from unittest.mock import MagicMock

from r4._cli import project_knowledge


class _FakeLoop:
    def __init__(self, payload):
        self._payload = payload

    def to_dict(self):
        return dict(self._payload)


class _FakeRuntime:
    def __init__(self, snapshots):
        self._snapshots = iter(snapshots)

    def get_loop(self, target):
        assert target == "loop-1"
        return _FakeLoop(next(self._snapshots))


def _snapshots():
    running = {
        "loop_id": "loop-1",
        "project_id": "project-1",
        "status": "running",
        "phase": "experiment",
        "current_iteration": 1,
        "max_iterations": 3,
        "total_hypotheses_tested": 2,
        "total_experiments_run": 2,
        "total_findings": 2,
        "success_rate": 0.5,
        "metadata": {"total_findings": 2},
    }
    terminal = {
        **running,
        "status": "completed",
        "phase": "synthesis",
        "current_iteration": 2,
        "total_hypotheses_tested": 4,
        "total_experiments_run": 5,
        "total_findings": 3,
        "metadata": {"total_findings": 3},
    }
    return [running, dict(running), terminal]


def _watch(runtime, monkeypatch, *, as_json):
    monkeypatch.setattr("time.sleep", lambda _seconds: None)
    monkeypatch.setattr(project_knowledge, "_resolve_loop_runtime", lambda _args: runtime)
    project_knowledge.project_loop(
        Namespace(loop_action="watch", target="loop-1", json=as_json, interval=0.01),
        MagicMock(),
    )


def _assert_snapshot_fields(rows):
    assert [
        {key: row[key] for key in ("loop_id", "status", "phase", "current_iteration")}
        for row in rows
    ] == [
        {"loop_id": "loop-1", "status": "running", "phase": "experiment", "current_iteration": 1},
        {"loop_id": "loop-1", "status": "completed", "phase": "synthesis", "current_iteration": 2},
    ]


def test_watch_json_emits_ndjson(capsys, monkeypatch):
    _watch(_FakeRuntime(_snapshots()), monkeypatch, as_json=True)

    out = capsys.readouterr().out
    lines = out.splitlines()
    rows = [json.loads(line) for line in lines]

    _assert_snapshot_fields(rows)
    assert all(line == json.dumps(row, separators=(",", ":")) for line, row in zip(lines, rows))
    assert "Loop loop-1" not in out
    assert "✓" not in out


def test_watch_human_output_is_unchanged(capsys, monkeypatch):
    _watch(_FakeRuntime([_snapshots()[-1]]), monkeypatch, as_json=False)

    assert capsys.readouterr().out == (
        "Loop loop-1 — project project-1\n"
        "  Status: completed  phase: synthesis  iteration 2/3\n"
        "  Hypotheses: 4  experiments: 5  findings: 3  success: 50%\n"
        "✓ Loop loop-1 finished (status: completed)\n"
    )
