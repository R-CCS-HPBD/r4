"""`r4 workflow lint` offline and `r4 workflow logs` (tutorial readiness, 2026-11-23).

F1: client-side lint needs no credentials (the conftest gives every test a
scratch HOME and XDG_CONFIG_HOME, so none are configured here).
F4: `logs` shows each step's status, timing and error tail from the
execution record.
"""

from __future__ import annotations

import json
from argparse import Namespace
from unittest.mock import MagicMock

import pytest

from r4._cli.workflow import WorkflowCommand, _subcommands

_GOOD = {
    "name": "seg",
    "version": "1.0.0",
    "description": "Segments an image, then measures each region.",
    "source": {"type": "local_path", "path": "."},
    "steps": [
        {"name": "segment", "entrypoint": "steps:Segment", "depends_on": []},
    ],
}


@pytest.fixture
def no_credentials(monkeypatch):
    for name in ("R4_API_KEY", "R4_TOKEN", "R4_GATEWAY_TOKEN", "R4_GATEWAY_URL", "R4_SOURCE"):
        monkeypatch.delenv(name, raising=False)

    def _no_client(*_a, **_k):
        raise AssertionError("client-side lint must not build a Client")

    monkeypatch.setattr("r4.client.Client", _no_client)


def _lint_args(path, **extra) -> Namespace:
    return Namespace(workflow_command="lint", file=str(path), server=False, as_json=False, **extra)


def _bundle(tmp_path, manifest):
    (tmp_path / "workflow.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return tmp_path


def test_lint_runs_without_credentials(tmp_path, no_credentials, capsys):
    rc = WorkflowCommand().handle(_lint_args(_bundle(tmp_path, _GOOD)))
    assert rc == 0
    assert "No credentials" not in capsys.readouterr().err


def test_lint_without_credentials_still_reports_errors(tmp_path, no_credentials, capsys):
    bad = dict(_GOOD, version="1.0")
    rc = WorkflowCommand().handle(_lint_args(_bundle(tmp_path, bad)))
    assert rc == 1
    assert "[invalid_version]" in capsys.readouterr().out


# ── r4 workflow logs ─────────────────────────────────────────────────────────

_TRACEBACK = "\n".join(
    ["Traceback (most recent call last):"]
    + [f'  File "steps.py", line {n}, in run' for n in range(1, 60)]
    + ["AttributeError: module 'steps' has no attribute 'ModelSearchSteps'"]
)

_DETAIL = {
    "execution_id": "wf-1",
    "status": "failed",
    "error": "step search_low failed",
    "steps": [
        {
            "name": "search_low",
            "status": "failed",
            "started_at": 10.0,
            "finished_at": 12.5,
            "error": _TRACEBACK,
        },
        {"name": "rank", "status": "skipped", "error": None},
    ],
}


def _logs(capsys, **kw):
    wf = MagicMock()
    wf.get_execution_detail.return_value = kw.pop("detail", _DETAIL)
    args = Namespace(execution_id="wf-1", step=None, tail=40, as_json=False)
    for key, value in kw.items():
        setattr(args, key, value)
    rc = _subcommands()["logs"](wf, args)
    return rc, capsys.readouterr()


def test_logs_shows_the_failed_step_error_tail(capsys):
    rc, out = _logs(capsys)
    assert rc == 0
    assert "── search_low  failed  2.5s" in out.out
    assert "AttributeError: module 'steps' has no attribute 'ModelSearchSteps'" in out.out
    assert "line 1, in run" not in out.out  # tail of 40, not the whole trace
    assert "── rank  skipped" in out.out
    assert "── run error" in out.out and "step search_low failed" in out.out


def test_logs_step_filter_and_unknown_step(capsys):
    rc, out = _logs(capsys, step="rank")
    assert rc == 0 and "search_low" not in out.out and "── rank" in out.out
    rc, out = _logs(capsys, step="nope")
    assert rc == 1 and "steps: search_low, rank" in out.err


def test_logs_tail_zero_prints_all_and_json_mode(capsys):
    _rc, out = _logs(capsys, tail=0)
    assert "line 1, in run" in out.out
    rc, out = _logs(capsys, as_json=True, step="search_low")
    payload = json.loads(out.out)
    assert rc == 0 and [s["name"] for s in payload["steps"]] == ["search_low"]
    assert payload["steps"][0]["error"].endswith("ModelSearchSteps'")


def test_logs_reads_an_older_results_steps_map(capsys):
    detail = {"status": "failed", "results": {"steps": {"a": {"status": "failed", "error": "E"}}}}
    _rc, out = _logs(capsys, detail=detail)
    assert "── a  failed" in out.out and "   E" in out.out


def test_logs_is_a_registered_subcommand():
    import argparse

    parser = argparse.ArgumentParser()
    WorkflowCommand().register(parser.add_subparsers())
    args = parser.parse_args(["workflow", "logs", "wf-1", "--step", "rank", "--tail", "5"])
    assert (args.workflow_command, args.step, args.tail) == ("logs", "rank", 5)
