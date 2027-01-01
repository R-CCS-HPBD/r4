"""``r4 workflow trigger``: the graph of a run, and the wait for a file check."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

from r4._cli import _input_check
from r4._cli import workflow as workflow_cli
from r4._cli.workflow import _cmd_commit, _cmd_plan, _cmd_run, _cmd_trigger
from r4._http import raise_for_status
from r4.errors import APIError, R4Error
from r4.workflows import WorkflowClient

GRAPH = "g-example-notes"
DONE = {"execution_id": "exec-1", "status": "accepted"}


class _Clock:
    """Time that passes only while the command sleeps."""

    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    clock = _Clock()
    monkeypatch.setattr(_input_check, "time", clock)
    return clock


def _refusal(
    status: int, code: str, message: str, details: dict[str, Any] | None = None
) -> R4Error:
    """The client's error for UMRS's answer, through the real mapping."""
    body = {"code": code, "message": message, **({"details": details} if details else {})}
    response = httpx.Response(status, json=body, headers={"x-platform-error-code": code})
    with pytest.raises(R4Error) as caught:
        raise_for_status(response)
    return caught.value


def _verifying(left: int = 2) -> R4Error:
    details = {"retryable": True, "retry_after_seconds": 30, "unverified": left}
    return _refusal(409, "selection.input_verifying", "not server-verified yet", details)


def _workflow(*answers: Any) -> tuple[WorkflowClient, MagicMock]:
    http = MagicMock()
    http.post.side_effect = list(answers)
    config = SimpleNamespace(gateway_url="https://gw.example", timeout=30, project_id="p1")
    return WorkflowClient(SimpleNamespace(config=config, http=http, _api_prefix="/gw")), http


def _args(command: str, *argv: str) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", command, *argv])


def _bodies(http: MagicMock) -> list[dict[str, Any]]:
    return [call.kwargs["json_body"] for call in http.post.call_args_list]


# ── the graph of a run ──────────────────────────────────────────────────────


#: How a server that knows graphs answers the question about a made-up one.
KNOWS_GRAPHS = _refusal(400, "workflows.unknown_graph", "unknown graph 'r4-check-…'")


def test_trigger_names_the_graph() -> None:
    wf, http = _workflow(KNOWS_GRAPHS, DONE)
    args = _args("trigger", "seg", "--graph", GRAPH, "--project", "p2", "--param", "a=1")
    assert _cmd_trigger(wf, args) == 0
    asked, sent = _bodies(http)
    assert [call.args[0].rsplit("/", 1)[1] for call in http.post.call_args_list] == [
        "plan",
        "trigger",
    ]
    assert sent["graph_id"] == GRAPH
    assert asked["graph_id"].startswith("r4-check-")
    assert {**asked, "graph_id": GRAPH} == sent


@pytest.mark.parametrize(
    "answer",
    [
        {"signed": {"plan_id": "plan-1"}, "digest": "d1"},
        _refusal(409, "selection.input_unverified", "not server-verified yet"),
    ],
    ids=["planned-without-it", "stopped-at-the-files"],
)
def test_a_server_without_graphs_starts_nothing(
    answer: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    wf, http = _workflow(answer, DONE)
    assert _cmd_trigger(wf, _args("trigger", "seg", "--graph", GRAPH)) == 1
    assert http.post.call_count == 1
    shown = capsys.readouterr().err
    assert "does not support a named graph" in shown
    assert "nothing was started" in shown


def test_a_failed_graph_question_is_shown_as_it_is(capsys: pytest.CaptureFixture[str]) -> None:
    wf, http = _workflow(_refusal(404, "workflows.not_found", "no workflow 'seg'"), DONE)
    assert _cmd_trigger(wf, _args("trigger", "seg", "--graph", GRAPH)) == 1
    assert http.post.call_count == 1
    assert "no workflow 'seg'" in capsys.readouterr().err


def test_a_trigger_without_a_graph_sends_none() -> None:
    wf, http = _workflow(DONE)
    assert _cmd_trigger(wf, _args("trigger", "seg")) == 0
    assert "graph_id" not in _bodies(http)[0]


def test_an_unknown_graph_is_refused_in_plain_words(capsys: pytest.CaptureFixture[str]) -> None:
    refused = _refusal(
        400, "workflows.unknown_graph", "unknown graph 'x', or one you may not write"
    )
    wf, http = _workflow(KNOWS_GRAPHS, refused)
    assert _cmd_trigger(wf, _args("trigger", "seg", "--graph", "x")) == 1
    shown = capsys.readouterr().err
    assert "unknown graph 'x', or one you may not write" in shown
    assert "r4 knowledge graphs" in shown
    assert http.post.call_count == 2


def test_the_plan_signs_the_graph_and_the_commit_carries_it(
    tmp_path: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    plan = {"signed": {"plan_id": "plan-1", "graph_id": GRAPH}, "digest": "d1"}
    wf, http = _workflow(plan, DONE)
    saved = tmp_path / "plan.json"
    assert _cmd_plan(wf, _args("plan", "seg", "--graph", "notes", "-o", str(saved))) == 0
    assert _cmd_commit(wf, _args("commit", "seg", "--plan", str(saved))) == 0
    planned, committed = _bodies(http)
    assert planned["graph_id"] == "notes"
    assert committed["signed"] == plan["signed"]
    assert f"graph        : {GRAPH}" in capsys.readouterr().out


def test_a_plan_that_left_the_graph_out_is_not_kept(
    tmp_path: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    wf, _http = _workflow({"signed": {"plan_id": "plan-1"}, "digest": "d1"})
    saved = tmp_path / "plan.json"
    assert _cmd_plan(wf, _args("plan", "seg", "--graph", GRAPH, "-o", str(saved))) == 1
    assert not saved.exists()
    assert "cannot plan a run with --graph" in capsys.readouterr().err


# ── the check of the selected files ─────────────────────────────────────────


def test_trigger_waits_for_the_check_and_starts_one_run(
    clock: _Clock, capsys: pytest.CaptureFixture[str]
) -> None:
    wf, http = _workflow(_verifying(2), _verifying(1), DONE)
    assert _cmd_trigger(wf, _args("trigger", "seg", "--json")) == 0
    shown = capsys.readouterr()
    assert json.loads(shown.out)["execution_id"] == "exec-1"
    assert "checking 2 selected file(s)" in shown.err
    assert "no run was started" in shown.err
    assert "Still checking 1 selected file(s)" in shown.err
    assert clock.slept == [30, 30]
    assert http.post.call_count == 3


def test_the_wait_is_bounded(clock: _Clock, capsys: pytest.CaptureFixture[str]) -> None:
    wf, http = _workflow(*[_verifying()] * 100)
    assert _cmd_trigger(wf, _args("trigger", "seg")) == 1
    assert sum(clock.slept) == _input_check.MAX_WAIT_SECONDS
    assert http.post.call_count == len(clock.slept) + 1
    shown = capsys.readouterr().err
    assert "Run the same command again later" in shown
    assert "selection.input_verifying" in shown


def test_ctrl_c_ends_the_wait_and_says_no_run_was_started(
    clock: _Clock, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(clock, "sleep", MagicMock(side_effect=KeyboardInterrupt))
    wf, http = _workflow(_verifying(), DONE)
    with pytest.raises(KeyboardInterrupt):
        _cmd_trigger(wf, _args("trigger", "seg"))
    assert http.post.call_count == 1
    assert "No run was started" in capsys.readouterr().err


@pytest.mark.parametrize(
    "failure",
    [
        R4Error("connection lost"),
        APIError("API error: 502", status_code=502),
        _refusal(409, "selection.input_unverified", "failed 3 times"),
    ],
    ids=["transport", "gateway", "final-refusal"],
)
def test_nothing_else_is_sent_twice(clock: _Clock, failure: R4Error) -> None:
    """A lost answer may hide a started run: after a wait too, no resend."""
    wf, http = _workflow(_verifying(), failure, DONE)
    assert _cmd_trigger(wf, _args("trigger", "seg")) == 1
    assert http.post.call_count == 2


def test_run_waits_for_the_check_too(clock: _Clock, monkeypatch: pytest.MonkeyPatch) -> None:
    wf, http = _workflow(_verifying(), DONE)
    monkeypatch.setattr(workflow_cli.workflow_setup, "local_manifest", lambda _path: {})
    monkeypatch.setattr(workflow_cli, "_run_upload", lambda _wf, _args: (("seg", "1.0.0"), None))
    assert _cmd_run(wf, _args("run", "./seg")) == 0
    assert http.post.call_count == 2
