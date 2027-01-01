"""ADR-139 D-5: a cancel answer means requested, not ended.

UMRS says how far a cancel got in ``cancel_state``. The clients keep it, and
the commands say what the server knows and no more. An older server sends no
state: the answer still works, and the words claim nothing about the scheduler.
"""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4._cli import job as job_cli
from r4._cli import workflow as workflow_cli
from r4.cancel_state import cancel_sentence, cancel_unconfirmed
from r4.jobs import JobClient
from r4.workflows import WorkflowClient

REQUESTED = "Cancel requested; the work may still be running."
ACKNOWLEDGED = (
    "The scheduler accepted the cancel; the end of the work is not confirmed yet, "
    "so it may still be running."
)
CANCELLED = "Cancelled."
NO_STATE = "Cancel requested."

# What the server sends, and the sentence a person reads for it.
STATES = [
    ("cancel_requested", REQUESTED),
    ("cancel_acknowledged", ACKNOWLEDGED),
    ("cancelled", CANCELLED),
    (None, NO_STATE),
]
SLURM_NOTE = "Job cancelled: user_cancelled. Slurm job 4242 may still run"


def _with_state(body: dict[str, Any], state: Any) -> dict[str, Any]:
    """*body* as a newer server sends it; "absent" is the older server."""
    return body if state == "absent" else {**body, "cancel_state": state}


# ── the shared sentence ──────────────────────────────────────────────────────


@pytest.mark.parametrize(("state", "sentence"), [*STATES, ("a_later_state", NO_STATE)])
def test_each_state_has_its_sentence(state: Any, sentence: str) -> None:
    assert cancel_sentence(state) == sentence


def test_only_a_named_state_other_than_cancelled_is_unconfirmed() -> None:
    states = ["cancel_requested", "cancel_acknowledged", "cancelled", None, ""]
    assert [cancel_unconfirmed(s) for s in states] == [True, True, False, False, False]


# ── the clients keep the answer ──────────────────────────────────────────────


def _job_client(state: Any) -> JobClient:
    """A job client whose server answers the cancel, then the job read."""
    answer = {"job_id": "job-1", "action": "cancel", "success": True, "message": SLURM_NOTE}
    job = {"job_id": "job-1", "status": "cancelled", "job_type": "script"}
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client._api_prefix = "/gw"
    client.http.request.side_effect = [_with_state(answer, state), job]
    return JobClient(client)


@pytest.mark.parametrize(
    ("sent", "kept"),
    [
        ("cancel_requested", "cancel_requested"),
        ("cancel_acknowledged", "cancel_acknowledged"),
        ("cancelled", "cancelled"),
        (None, None),
        ("absent", None),
    ],
)
def test_job_cancel_keeps_the_servers_answer(sent: Any, kept: Any) -> None:
    job = _job_client(sent).cancel("job-1")
    assert (job.job_id, job.status, job.cancel_state, job.cancel_message) == (
        "job-1",
        "cancelled",
        kept,
        SLURM_NOTE,
    )


def _workflow_client(state: Any) -> WorkflowClient:
    execution = {"execution_id": "exec-1", "workflow_name": "relax", "status": "cancelled"}
    answer = {"status": "ok", "execution": _with_state(execution, state)}
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=MagicMock(post=MagicMock(return_value=answer)),
    )
    return WorkflowClient(parent)


@pytest.mark.parametrize(
    ("sent", "kept"),
    [
        ("cancel_requested", "cancel_requested"),
        ("cancel_acknowledged", "cancel_acknowledged"),
        ("cancelled", "cancelled"),
        (None, None),
        ("absent", None),
    ],
)
def test_workflow_cancel_keeps_the_servers_answer(sent: Any, kept: Any) -> None:
    from r4_contracts.workflows import WorkflowStatus

    status = _workflow_client(sent).cancel("exec-1")
    assert (
        isinstance(status, WorkflowStatus),
        status.execution_id,
        status.workflow_name,
        status.workflow_id,
        status.status,
        status.cancel_state,
    ) == (True, "exec-1", "relax", "relax", "cancelled", kept)


# ── r4 job cancel ────────────────────────────────────────────────────────────


def _job_args(*argv: str) -> Namespace:
    parser = ArgumentParser()
    job_cli.JobCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["job", "cancel", "job-1", *argv])


def _cancelled_job(state: Any, message: Any = SLURM_NOTE) -> SimpleNamespace:
    job = SimpleNamespace(job_id="job-1", status="cancelled", cancel_message=message)
    return job if state == "absent" else SimpleNamespace(**vars(job), cancel_state=state)


def _jobs(job: Any) -> SimpleNamespace:
    return SimpleNamespace(jobs=SimpleNamespace(cancel=lambda _job_id: job))


@pytest.mark.parametrize(("state", "sentence"), [*STATES, ("absent", NO_STATE)])
def test_job_cancel_says_how_far_the_cancel_got(state: Any, sentence: str, capsys) -> None:
    job_cli._cmd_job_cancel(_job_args(), _jobs(_cancelled_job(state)))
    assert capsys.readouterr().out.splitlines() == [
        f"Job job-1: {sentence}",
        "  Status: cancelled",
        f"  Server message: {SLURM_NOTE}",
    ]


def test_job_cancel_without_a_server_message_prints_none(capsys) -> None:
    job_cli._cmd_job_cancel(_job_args(), _jobs(_cancelled_job("cancel_requested", None)))
    assert capsys.readouterr().out.splitlines() == [
        f"Job job-1: {REQUESTED}",
        "  Status: cancelled",
    ]


@pytest.mark.parametrize(
    ("state", "shown"),
    [
        ("cancel_requested", "cancel_requested"),
        ("cancel_acknowledged", "cancel_acknowledged"),
        ("cancelled", "cancelled"),
        (None, None),
        ("absent", None),
    ],
)
def test_job_cancel_json_carries_the_state_unchanged(state: Any, shown: Any, capsys) -> None:
    job_cli._cmd_job_cancel(_job_args("--json"), _jobs(_cancelled_job(state)))
    assert json.loads(capsys.readouterr().out) == {
        "job_id": "job-1",
        "status": "cancelled",
        "cancel_state": shown,
        "message": SLURM_NOTE,
    }


# ── r4 workflow cancel ───────────────────────────────────────────────────────


def _workflow_args(*argv: str) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", "cancel", "exec-1", *argv])


def _run_cancel(state: Any, *argv: str) -> tuple[int, MagicMock]:
    status = SimpleNamespace(execution_id="exec-1", status="cancelled")
    if state != "absent":
        status.cancel_state = state
    wf = MagicMock(cancel=MagicMock(return_value=status))
    return workflow_cli._cmd_cancel(wf, _workflow_args(*argv)), wf


@pytest.mark.parametrize(("state", "sentence"), [*STATES, ("absent", NO_STATE)])
def test_workflow_cancel_says_how_far_the_cancel_got(state: Any, sentence: str, capsys) -> None:
    code, wf = _run_cancel(state)
    out = capsys.readouterr().out.splitlines()
    assert (code, out) == (0, [f"exec-1: {sentence}", "  Status: cancelled"])
    wf.cancel.assert_called_once_with("exec-1")


@pytest.mark.parametrize(
    ("state", "shown"),
    [
        ("cancel_requested", "cancel_requested"),
        ("cancel_acknowledged", "cancel_acknowledged"),
        ("cancelled", "cancelled"),
        (None, None),
        ("absent", None),
    ],
)
def test_workflow_cancel_json_carries_the_state_unchanged(state: Any, shown: Any, capsys) -> None:
    code, _wf = _run_cancel(state, "--json")
    assert (code, json.loads(capsys.readouterr().out)) == (
        0,
        {"execution_id": "exec-1", "status": "cancelled", "cancel_state": shown},
    )


def test_workflow_cancel_without_an_answer_still_fails(capsys) -> None:
    wf = MagicMock(cancel=MagicMock(return_value=None))
    code = workflow_cli._cmd_cancel(wf, _workflow_args())
    assert (code, capsys.readouterr().err) == (1, "Failed to cancel exec-1\n")
