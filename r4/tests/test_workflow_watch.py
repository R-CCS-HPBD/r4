"""Tests for r4 workflow watch helpers (U2)."""

from __future__ import annotations

import json
import time
from argparse import Namespace

from r4._cli.workflow import (
    _cmd_watch,
    _step_status_map,
    _watch_exit_code,
    _watch_frame,
)


class _FakeWf:
    def __init__(self, desc=None, raise_desc=False):
        self._desc = desc or {}
        self._raise = raise_desc

    def describe(self, name, version=None):
        if self._raise:
            raise RuntimeError("no such workflow")
        return self._desc


_STEPS = [
    {"id": "a", "name": "ingest", "step_type": "umrs_job"},
    {"id": "b", "name": "verify", "step_type": "manual_gate", "depends_on": ["a"]},
]


def test_watch_frame_renders_dag_with_statuses():
    detail = {
        "status": "running",
        "workflow_name": "demo",
        "results": {"steps": {"a": {"status": "completed"}, "b": {"status": "running"}}},
    }
    frame = _watch_frame(_FakeWf({"steps": _STEPS}), detail, "exec-1")
    assert "watch exec-1" in frame
    assert "status: running" in frame
    assert "● [JOB] ingest" in frame
    assert "◐ [GATE] verify ← a" in frame


def test_watch_frame_progress_fallback_without_describe():
    detail = {"status": "running", "workflow_name": "", "progress": 0.42}
    frame = _watch_frame(_FakeWf(raise_desc=True), detail, "e2")
    assert "progress: 42.0%" in frame


def test_step_status_map_ignores_bad_rows():
    detail = {"results": {"steps": {"a": {"status": "failed"}, "b": "junk"}}}
    assert _step_status_map(detail) == {"a": "failed"}


def test_watch_exit_code_terminal_states():
    assert _watch_exit_code({"status": "completed"}) == 0
    assert _watch_exit_code({"status": "succeeded"}) == 0
    assert _watch_exit_code({"status": "failed"}) == 1
    assert _watch_exit_code({"status": "cancelled"}) == 1


# ── slice 5c: describe once, --json NDJSON, the final serving table ────────


class _SeqWf(_FakeWf):
    """Answers the records of successive polls; counts the describes."""

    def __init__(self, details, desc=None):
        super().__init__(desc)
        self._details = list(details)
        self.describes = 0

    def describe(self, name, version=None):
        self.describes += 1
        return super().describe(name, version)

    def get_execution_detail(self, execution_id):
        return self._details.pop(0)


def _kept_serving(run_terminal):
    row = {
        "key": "e1",
        "model": "sam3.1",
        "origin": "started",
        "visibility": "full",
        "status": "ready",
        "job_id": "ep-7f3a",
        "hard_deadline": False,
        "expires_in_sec": 600,
        "keep": "window",
        "keep_source": "kept",
        "steps": ["ingest"],
    }
    steps = {"ingest": {"endpoint": "e1", "phase": "routed"}}
    return {"v": 1, "run_terminal": run_terminal, "endpoints": [row], "steps": steps}


def _polls():
    running = {
        "execution_id": "e1",
        "status": "running",
        "workflow_name": "demo",
        "steps": [{"name": "ingest", "status": "running"}],
        "serving": _kept_serving(False),
    }
    done = {**running, "status": "completed", "serving": _kept_serving(True)}
    return [running, dict(running), done]


def _watch(wf, monkeypatch, **extra):
    monkeypatch.setattr(time, "sleep", lambda _s: None)
    monkeypatch.setenv("COLUMNS", "120")
    args = {"execution_id": "e1", "interval": 0.5, "as_json": False, **extra}
    return _cmd_watch(wf, Namespace(**args))


def test_watch_json_emits_ndjson(capsys, monkeypatch):
    wf = _SeqWf(_polls(), {"steps": _STEPS})
    _watch(wf, monkeypatch, as_json=True)
    rows = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [row["status"] for row in rows] == ["running", "running", "completed"]
    assert rows[-1]["serving"] == _kept_serving(True)
    assert rows[0]["workflow_name"] == "demo"
    assert rows[0]["steps"][0] == {
        "name": "ingest",
        "status": "running",
        "depends_on": [],
        "layer": 0,
        "serving": {"endpoint": "e1", "phase": "routed"},
    }


def test_watch_describes_once(capsys, monkeypatch):
    wf = _SeqWf(_polls(), {"steps": _STEPS})
    _watch(wf, monkeypatch)
    assert wf.describes == 1
    assert capsys.readouterr().out.count("watch e1") == 3


def test_watch_final_frame_as_of_run_end(capsys, monkeypatch):
    wf = _SeqWf(_polls(), {"steps": _STEPS})
    _watch(wf, monkeypatch)
    frames = capsys.readouterr().out.split("watch e1\n")[1:]
    assert "     └ serve: ● READY sam3.1 idle 10m" in frames[0]
    assert "serving 1/1 ready" in frames[0]
    assert "serving (" not in frames[0] + frames[1]
    assert "serving (1 endpoint · 1/1 ready) (as of run end)" in frames[2]
    assert "  now: r4 endpoint list" in frames[2]


def test_watch_frame_old_server_adds_nothing():
    detail = {
        "status": "completed",
        "workflow_name": "demo",
        "results": {"steps": {"a": {"status": "completed"}}},
    }
    frame = _watch_frame(_FakeWf({"steps": _STEPS}), detail, "exec-1")
    assert "serv" not in frame


def test_watch_no_graph_skips_the_describe_and_lists_serving_steps(capsys, monkeypatch):
    wf = _SeqWf(_polls(), {"steps": _STEPS})
    _watch(wf, monkeypatch, no_graph=True)
    assert wf.describes == 0
    frames = capsys.readouterr().out.split("watch e1\n")[1:]
    assert "[JOB]" not in "".join(frames)
    assert "serving steps\n  ingest  ● READY sam3.1 idle 10m" in frames[0]


def test_watch_json_no_graph_still_reports_the_steps(capsys, monkeypatch):
    wf = _SeqWf(_polls(), {"steps": _STEPS})
    _watch(wf, monkeypatch, no_graph=True, as_json=True)
    assert wf.describes == 1
    rows = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [step["name"] for step in rows[0]["steps"]] == ["ingest", "verify"]


def test_watch_head_strips_control_characters():
    detail = {
        "status": "run\x1b]0;x\x07ning",
        "workflow_name": "de\x9bmo",
        "workflow_version": "1.0\x1b[2J",
        "source_sha256": "ab\x1bcd",
    }
    frame = _watch_frame(_FakeWf(raise_desc=True), detail, "e\x1b1")
    assert "\x1b" not in frame and "\x9b" not in frame and "\x07" not in frame
    assert "watch e1" in frame
    assert "status: run]0;xning" in frame
    assert "digest: abcd" in frame
