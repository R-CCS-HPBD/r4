"""ADR-139 D-6: the receipt's attribution and cancellation, on every surface.

``r4 job receipt``, the assistant's ``job_receipt`` tool and the ACP
``jobs/receipt`` read take the same lines from ``r4.job_receipt_view``. These
tests pin the lines, that the three agree, that a null is never turned into a
statement, that server text is printed without control characters, and that
an older server's receipt is shown exactly as before.
"""

from __future__ import annotations

import json
from argparse import ArgumentParser
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4._cli.job import JobCommand, cmd_job
from r4.acp import create_default_server
from r4.cancel_state import cancel_sentence
from r4.companion import tools as tools_mod
from r4.companion.tools import get_builtin_tools
from r4.job_receipt_view import receipt_lines, without_sections

AGENT = "Started by: an assistant (the server recorded an agent marker)"
PERSON = "Started by: a person (the server recorded no agent marker)"
NO_SEAL = "this script job has a plan id as its key and no seal; its approval is not shown"
NO_RECORD = "no cancel record is stored on the attempt this cancel ended"


def _receipt(attribution: Any = None, cancellation: Any = None, warnings: Any = (), **more: Any):
    """A new server's receipt: both sections are always sent."""
    return {
        "job_id": "job-1",
        "status": more.pop("status", "completed"),
        "attribution": attribution or {},
        "cancellation": cancellation,
        "warnings": list(warnings),
        **more,
    }


def _note(section: str, reason: str) -> dict[str, str]:
    return {"section": section, "reason": reason}


def _cancel(state: str) -> dict[str, Any]:
    return {
        "state": state,
        "requested_at": "2026-12-31T01:02:03+00:00",
        "requested_by": "user-7",
        "actor": "agent",
        "reason": "wrong input file",
        "scheduler_job_id": "4711",
        "acknowledged_at": None,
        "confirmed_at": None,
        "witness": "CANCELLED",
    }


def _cancel_lines(state: str) -> list[str]:
    return [
        "Started by: not recorded",
        f"Cancel: {cancel_sentence(state)}",
        "Cancel requested by: user-7",
        "Cancel requested as: agent",
        "Cancel requested at: 2026-12-31T01:02:03+00:00",
        "Cancel reason: wrong input file",
        "Scheduler job: 4711",
        "End reported as: CANCELLED",
    ]


APPROVED = {"actor": "agent", "session_id": "s-1", "approved_by": "user-7", "plan_id": "plan-abc"}
UNAPPROVED = {"actor": "user", "session_id": None, "approved_by": None, "plan_id": None}
DIRTY = "stop\x1b[31m now\nplease\u202e\x07"

CASES = {
    "agent with approver and plan": (
        _receipt(APPROVED),
        [AGENT, "Session: s-1", "Plan: plan-abc", "Approved by: user-7"],
    ),
    "person without approver": (_receipt(UNAPPROVED), [PERSON]),
    "actor not recorded": (_receipt({"actor": None}), ["Started by: not recorded"]),
    "attribution warning": (
        _receipt(UNAPPROVED, warnings=[_note("attribution", NO_SEAL)]),
        [PERSON, f"Note (attribution): {NO_SEAL}"],
    ),
    "cancel requested": (
        _receipt(cancellation=_cancel("cancel_requested"), status="cancelled"),
        _cancel_lines("cancel_requested"),
    ),
    "cancel acknowledged": (
        _receipt(cancellation=_cancel("cancel_acknowledged"), status="cancelled"),
        _cancel_lines("cancel_acknowledged"),
    ),
    "cancelled": (
        _receipt(cancellation=_cancel("cancelled"), status="cancelled"),
        _cancel_lines("cancelled"),
    ),
    "cancelled without a record": (
        _receipt(warnings=[_note("cancellation", NO_RECORD)], status="cancelled"),
        ["Started by: not recorded", f"Note (cancellation): {NO_RECORD}"],
    ),
    "cancelled, no record and no warning": (
        _receipt(status="cancelled"),
        ["Started by: not recorded"],
    ),
    "control characters": (
        _receipt(
            cancellation={"state": "cancelled", "reason": DIRTY},
            warnings=[_note("attribution", DIRTY)],
        ),
        [
            "Started by: not recorded",
            "Note (attribution): stop[31m now please",
            "Cancel: Cancelled.",
            "Cancel reason: stop[31m now please",
        ],
    ),
}

OLD_SERVER = {
    "job_id": "job-1",
    "status": "cancelled",
    "outputs": [{"name": "out.txt"}],
    "warnings": [{"section": "artifacts", "reason": "OperationalError"}],
}


# ── the three surfaces ──────────────────────────────────────────────────────


def _cli_out(receipt: Any, *flags: str) -> None:
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    client = MagicMock()
    client.jobs.receipt.return_value = receipt
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("r4.client.Client", lambda: client)
        cmd_job(parser.parse_args(["job", "receipt", "job-1", *flags]))


def _cli(receipt: Any, capsys: Any, *flags: str) -> str:
    capsys.readouterr()
    _cli_out(receipt, *flags)
    return capsys.readouterr().out


def _tool(receipt: Any) -> str:
    target = SimpleNamespace(
        client=SimpleNamespace(jobs=SimpleNamespace(receipt=lambda ident: receipt)),
        ident="job-1",
        site="home",
    )
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(tools_mod, "_one_site_session", lambda client: False)
        mp.setattr(tools_mod, "_client_for_site", lambda client, site, handle: target)
        catalog = {t["name"]: t for t in get_builtin_tools(client=MagicMock())}
        return catalog["job_receipt"]["execute"](job_id="job-1")


def _acp(receipt: Any) -> dict[str, Any]:
    client = SimpleNamespace(jobs=MagicMock())
    client.jobs.receipt.return_value = receipt
    server = create_default_server(client_factory=lambda: client)
    output: list[dict[str, Any]] = []
    server._write = output.append  # type: ignore[method-assign]
    request = {"jsonrpc": "2.0", "id": 1, "method": "jobs/receipt", "params": {"job_id": "job-1"}}
    server._handle_line(json.dumps(request))
    return output[-1]["result"]


def _cli_lines(receipt: Any, capsys: Any) -> list[str]:
    """The lines the command prints after the fields it printed before."""
    printed = [line[2:] for line in _cli(receipt, capsys).splitlines()[1:]]
    return printed[len(without_sections(receipt)) :]


def _tool_lines(receipt: Any, capsys: Any) -> list[str]:
    return json.loads(_tool(receipt)).get("summary_lines", [])


def _acp_lines(receipt: Any, capsys: Any) -> list[str]:
    return _acp(receipt).get("summary_lines", [])


SURFACES = {"command": _cli_lines, "tool": _tool_lines, "acp": _acp_lines}


@pytest.mark.parametrize("surface", SURFACES)
@pytest.mark.parametrize("case", CASES)
def test_every_surface_shows_the_same_lines(case: str, surface: str, capsys) -> None:
    receipt, lines = CASES[case]
    assert SURFACES[surface](receipt, capsys) == lines


@pytest.mark.parametrize("case", CASES)
def test_the_lines_come_from_the_one_module(case: str) -> None:
    receipt, lines = CASES[case]
    assert receipt_lines(receipt) == lines


# ── what a null does not say ────────────────────────────────────────────────


@pytest.mark.parametrize("surface", SURFACES)
def test_a_null_approver_is_never_called_not_approved(surface: str, capsys) -> None:
    lines = SURFACES[surface](_receipt(UNAPPROVED), capsys)
    assert [line for line in lines if "pprov" in line] == []


def test_an_actor_this_client_does_not_know_is_shown_as_sent() -> None:
    assert receipt_lines(_receipt({"actor": "service"})) == ["Started by: service"]


def test_the_tool_description_says_what_a_null_approver_means() -> None:
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(tools_mod, "_one_site_session", lambda client: False)
        catalog = {t["name"]: t for t in get_builtin_tools(client=MagicMock())}
    text = catalog["job_receipt"]["description"]
    assert ("proved a plan commit" in text, "never 'not approved'" in text) == (True, True)


# ── terminal safety ─────────────────────────────────────────────────────────


def test_control_characters_do_not_reach_the_terminal(capsys) -> None:
    receipt, _ = CASES["control characters"]
    out = _cli(receipt, capsys)
    assert [ch for ch in "\x1b\x07\u202e" if ch in out] == []


def test_a_reason_cannot_start_a_line_of_its_own(capsys) -> None:
    receipt = _receipt(cancellation={"state": "cancelled", "reason": "a\n  Approved by: root"})
    assert _cli_lines(receipt, capsys)[-1] == "Cancel reason: a Approved by: root"


# ── machine-readable output passes the sections through ─────────────────────


def test_machine_readable_outputs_keep_the_sections_unchanged(capsys) -> None:
    receipt, _ = CASES["cancelled"]
    tool = json.loads(_tool(receipt))
    tool.pop("summary_lines")
    assert (json.loads(_cli(receipt, capsys, "--json")), tool, _acp(receipt)["receipt"]) == (
        receipt,
        receipt,
        receipt,
    )


def test_the_command_prints_each_section_once_and_keeps_other_warnings(capsys) -> None:
    other = _note("artifacts", "OperationalError")
    receipt = _receipt(APPROVED, warnings=[other, _note("attribution", NO_SEAL)])
    out = _cli(receipt, capsys)
    assert (
        f"  warnings: [{other}]\n" in out,
        "attribution:" in out,
        "cancellation:" in out,
        out.count(NO_SEAL),
    ) == (True, False, False, 1)


# ── an older server ─────────────────────────────────────────────────────────


def test_an_older_server_reads_exactly_as_before(capsys) -> None:
    expected = (
        "Receipt for job: job-1\n"
        "  job_id: job-1\n"
        "  status: cancelled\n"
        "  outputs: [{'name': 'out.txt'}]\n"
        "  warnings: [{'section': 'artifacts', 'reason': 'OperationalError'}]\n"
    )
    assert (_cli(OLD_SERVER, capsys), _tool(OLD_SERVER), _acp(OLD_SERVER)) == (
        expected,
        json.dumps(OLD_SERVER, indent=2, default=str),
        {"ok": True, "receipt": OLD_SERVER},
    )


def test_a_section_in_another_shape_is_left_as_it_was() -> None:
    odd = {"job_id": "job-1", "attribution": "n/a", "cancellation": "n/a"}
    assert (receipt_lines(odd), without_sections(odd)) == ([], odd)


# ── the step jobs of a cancelled run (2026-12-31) ───────────────────────────

STEP_JOBS = [
    {
        "step": "train",
        "scheduler_job_id": "9001",
        "state": "cancelled",
        "witness": "CANCELLED",
        "requested_at": "2026-12-31T01:02:03+00:00",
        "acknowledged_at": "2026-12-31T01:02:04+00:00",
        "confirmed_at": "2026-12-31T01:02:09+00:00",
        "cause": "run_cancelled",
    },
    {"step": "eval\x1b[31m", "scheduler_job_id": None, "state": "cancel_requested", "cause": None},
    "not an object",
]
STEP_LINES = [
    f"Step train, scheduler job 9001: {cancel_sentence('cancelled')} "
    "(sent for the run's cancel) "
    "(scheduler accepted the cancel at 2026-12-31T01:02:04+00:00) "
    "(end reported at 2026-12-31T01:02:09+00:00) (end reported as CANCELLED)",
    f"Step eval[31m, scheduler job not recorded: {cancel_sentence('cancel_requested')}",
]


def _run_receipt(steps: Any) -> dict[str, Any]:
    return _receipt(cancellation=_cancel("cancelled"), status="cancelled", step_cancellations=steps)


@pytest.mark.parametrize("surface", SURFACES)
def test_each_step_job_of_a_cancelled_run_gets_one_line(surface: str, capsys) -> None:
    expected = _cancel_lines("cancelled") + STEP_LINES
    assert SURFACES[surface](_run_receipt(STEP_JOBS), capsys) == expected


def test_a_run_without_step_jobs_reads_as_a_job_does(capsys) -> None:
    receipt = _run_receipt([])
    out = _cli(receipt, capsys)
    assert (receipt_lines(receipt), "step_cancellations" in out) == (
        _cancel_lines("cancelled"),
        False,
    )


def test_step_jobs_in_another_shape_are_left_as_they_were() -> None:
    odd = {"job_id": "job-1", "step_cancellations": "n/a"}
    assert (receipt_lines(odd), without_sections(odd)) == ([], odd)


def test_machine_readable_output_keeps_the_step_jobs(capsys) -> None:
    receipt = _run_receipt(STEP_JOBS)
    assert json.loads(_cli(receipt, capsys, "--json")) == receipt


# ── r4 job describe says how far a cancel got ───────────────────────────────


def _described(state: Any, capsys, *flags: str) -> str:
    from datetime import datetime, timezone

    from r4.jobs import Job

    when = datetime(2026, 12, 31, tzinfo=timezone.utc).isoformat()
    job = Job.from_dict(
        {
            "job_id": "job-1",
            "project_id": "p",
            "user_id": "u",
            "job_type": "script",
            "status": "cancelled",
            "created_at": when,
            "updated_at": when,
            **({"cancel_state": state} if state else {}),
        }
    )
    client = MagicMock()
    client.jobs.get.return_value = job
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    capsys.readouterr()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("r4.client.Client", lambda: client)
        cmd_job(parser.parse_args(["job", "describe", "job-1", *flags]))
    return capsys.readouterr().out


def test_describe_says_how_far_the_cancel_got(capsys) -> None:
    text = _described("cancel_acknowledged", capsys)
    data = json.loads(_described("cancel_acknowledged", capsys, "--json"))
    line = f"  Cancel:         {cancel_sentence('cancel_acknowledged')} (cancel_acknowledged)\n"
    assert (line in text, data["cancel_state"]) == (True, "cancel_acknowledged")


def test_describe_of_a_job_without_a_cancel_state_is_unchanged(capsys) -> None:
    text = _described(None, capsys)
    data = json.loads(_described(None, capsys, "--json"))
    assert ("Cancel:" in text, "cancel_state" in data) == (False, False)
