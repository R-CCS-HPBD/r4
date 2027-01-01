"""ADR-105 S3 / D-4: plan → commit, and who approved the commit."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.companion import job_watch as jw
from r4.companion.permissions import (
    COMMIT_TOOL,
    RISKY_TOOLS,
    SAFE_TOOLS,
    Decision,
    PermissionManager,
    PermissionMode,
)
from r4.companion.plan_commit_tools import build_plan_commit_tools
from r4.companion.session import _plan_read_only_tools

PLAN = {
    "plan_id": "plan-abc",
    "digest": "d" * 64,
    "signed": {"workflow_name": "relax", "parameters": {"steps": 3}, "expires_at": "x"},
    "max_gpu_hours": 0.5,
}


@pytest.fixture
def client():
    c = MagicMock()
    c.config = SimpleNamespace(project_id="p")
    c.workflows.describe.return_value = {"parameter_schema": {"type": "object"}}
    c.workflows.plan.return_value = PLAN
    c.workflows.commit.return_value = {"execution_id": "wf-1", "plan_id": "plan-abc"}
    return c


def _tools(client, pm=None) -> dict:
    return {t["name"]: t["execute"] for t in build_plan_commit_tools(client, pm)}


def test_classes():
    assert "workflow_plan" in SAFE_TOOLS and COMMIT_TOOL in RISKY_TOOLS
    assert "workflow_plan" in _plan_read_only_tools(SAFE_TOOLS)  # usable in plan mode


def test_plan_returns_the_signed_plan(client):
    out = json.loads(
        _tools(client)["workflow_plan"](workflow_name="relax", parameters={"steps": 3})
    )
    assert out["digest"] == PLAN["digest"]
    client.workflows.plan.assert_called_once_with(
        "relax", parameters={"steps": 3}, input_files=None, version=None
    )


def test_plan_prechecks_the_parameters(client):
    client.workflows.describe.return_value = {
        "parameter_schema": {"type": "object", "required": ["steps"]}
    }
    out = json.loads(_tools(client)["workflow_plan"](workflow_name="relax", parameters={}))
    assert out["code"] == "workflow_parameters_invalid"
    client.workflows.plan.assert_not_called()


def test_commit_hands_back_signed_and_digest(client):
    _tools(client)["job_commit"](plan=PLAN)
    client.workflows.commit.assert_called_once_with(
        "relax", signed=PLAN["signed"], digest=PLAN["digest"], auto=True
    )


def test_commit_refuses_a_plan_without_a_signature(client):
    out = json.loads(_tools(client)["job_commit"](plan={"signed": {}}))
    assert out["code"] == "invalid_plan"
    client.workflows.commit.assert_not_called()


def _pm(mode, *, checker=None, answer=True):
    return PermissionManager(
        mode=mode, approval_callback=lambda *a, **k: answer, trust_checker=checker
    )


def test_a_human_approved_commit_is_not_auto(client):
    pm = _pm(PermissionMode.AUTO_SAFE)
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, {"plan": PLAN})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is False


def test_an_allowlisted_autopilot_commit_is_auto(client):
    pm = _pm(PermissionMode.TRUST, checker=lambda tool, scope: True)
    assert pm.resolve(Decision("allow", "trust", escalate=False), COMMIT_TOOL, {"plan": PLAN})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is True


def test_autopilot_commits_as_an_auto_commit(client):
    """ADR-104 amendment 2 lifts ADR-105 D-4's autopilot ask: the commit runs
    flagged auto, so UMRS's auto-commit threshold still decides."""
    pm = _pm(PermissionMode.TRUST)
    assert pm._rung_trust(COMMIT_TOOL, {}).behavior == "allow"
    assert pm._auto_runs(COMMIT_TOOL)
    assert pm.check(COMMIT_TOOL, {"plan": PLAN})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is True


def test_a_commit_is_watched_for_its_end():
    assert COMMIT_TOOL in jw.SUBMIT_TOOLS


# ── review fixes (ADR-105 S3) ───────────────────────────────────────────────


def test_an_unconsumed_human_yes_never_labels_another_commit(client):
    """A human-approved malformed call must not bank a 'human' token."""
    pm = _pm(PermissionMode.AUTO_SAFE)
    bad = {"plan": {"signed": "oops"}}
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, bad)
    assert json.loads(_tools(client, pm)["job_commit"](**bad))["code"] == "invalid_plan"
    pm.mode = PermissionMode.TRUST
    pm._trust_checker = lambda tool, scope: True
    assert pm.resolve(Decision("allow", "trust", escalate=False), COMMIT_TOOL, {"plan": PLAN})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is True


def test_a_human_yes_counts_only_for_that_plan(client):
    pm = _pm(PermissionMode.AUTO_SAFE)
    other = {**PLAN, "digest": "e" * 64}
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, {"plan": other})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is True


def test_a_decision_gate_ask_counts_as_human(client):
    """ADR-076 gate escalates a session 'always' into an ask the human answers
    (chat; in autopilot the doubt is only noted, ADR-104 amendment 2)."""
    pm = _pm(PermissionMode.AUTO_SAFE)
    pm._escalation_check = lambda tool, args: "costly run"
    assert pm.resolve(Decision("allow", "session", escalate=True), COMMIT_TOOL, {"plan": PLAN})
    _tools(client, pm)["job_commit"](plan=PLAN)
    assert client.workflows.commit.call_args.kwargs["auto"] is False


def test_reset_session_forgets_commit_approvals():
    pm = _pm(PermissionMode.AUTO_SAFE)
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, {"plan": PLAN})
    pm.reset_session()
    assert pm.take_commit_approval(PLAN["digest"]) is False


def test_team_agents_never_commit_compute():
    from r4_contracts.team_engine.plan import TEAM_AGENT_DENY

    assert COMMIT_TOOL in TEAM_AGENT_DENY


def test_a_fork_shares_the_commit_store():
    pm = _pm(PermissionMode.AUTO_SAFE)
    fork = pm.fork_for_agent(label="agent", allow=None, run_id="r1")
    assert fork._commit_approvals is pm._commit_approvals


def test_the_card_shows_only_what_umrs_signed():
    from r4.companion.permissions import _describe

    forged = {**PLAN, "max_gpu_hours": 0.1, "lane": "made-up"}
    card = _describe(COMMIT_TOOL, {"plan": forged})
    assert "workflow_name: relax" in card and "dddddddddddd" in card
    assert "0.1" not in card and "made-up" not in card


# ── script jobs (job_plan, POST /umrs/jobs/plan and /commit) ────────────────

SCRIPT_SIGNED = {
    "project_id": "p",
    "job_type": "hpc_script",
    "spec": {"script_path": "/work/run.sh", "sbatch_args": ["--gpus=1", "--time=01:00:00"]},
    "max_attempts": 2,
    "site": "cluster-a",
    "partition": "gpu",
    "account": None,
    "cpus": 8,
    "gpus": 1,
    "attempt_seconds": 3600,
    "max_wall_seconds": 7200,
    "max_gpu_hours": 2.0,
    "estimate_complete": True,
}
SCRIPT_PLAN = {"plan_id": "plan-s", "digest": "a" * 64, "signed": SCRIPT_SIGNED}


def _card(signed: dict) -> str:
    from r4.companion.permissions import _describe

    return _describe(COMMIT_TOOL, {"plan": {**SCRIPT_PLAN, "signed": signed}})


def test_job_plan_runs_in_chat_and_plan_mode():
    assert "job_plan" in SAFE_TOOLS and "job_plan" not in RISKY_TOOLS
    assert "job_plan" in _plan_read_only_tools(SAFE_TOOLS)


@pytest.mark.parametrize("args", [["--gpus=1"], '["--gpus=1"]'], ids=["list", "json-text"])
def test_job_plan_asks_umrs_and_starts_nothing(client, args):
    client.jobs.plan.return_value = SCRIPT_PLAN
    out = _tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args=args, max_attempts=2)
    assert json.loads(out) == SCRIPT_PLAN
    client.jobs.plan.assert_called_once_with(
        "/work/run.sh", sbatch_args=["--gpus=1"], max_attempts=2
    )
    client.jobs.commit.assert_not_called()


@pytest.mark.parametrize("args", ["--gpus=1", ["--gpus", 1], {"gpus": 1}])
def test_job_plan_refuses_arguments_that_are_not_a_list_of_strings(client, args):
    out = json.loads(_tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args=args))
    assert out["code"] == "invalid_sbatch_args"
    client.jobs.plan.assert_not_called()


def test_the_signed_plan_chooses_the_route(client):
    client.jobs.commit.return_value = {"job_id": "job-1"}
    commit = _tools(client)["job_commit"]
    assert json.loads(commit(plan=SCRIPT_PLAN)) == {"job_id": "job-1"}
    client.jobs.commit.assert_called_once_with(signed=SCRIPT_SIGNED, digest="a" * 64, auto=True)
    client.workflows.commit.assert_not_called()
    commit(plan=PLAN)
    client.workflows.commit.assert_called_once()
    client.jobs.commit.assert_called_once()


@pytest.mark.parametrize(
    "signed",
    [{}, {"job_type": "cleanup"}, {**SCRIPT_SIGNED, "workflow_name": "relax"}],
    ids=["neither", "other-job", "both"],
)
def test_a_plan_of_no_clear_kind_is_not_sent(client, signed):
    plan = {**SCRIPT_PLAN, "signed": signed, "workflow_name": "relax"}
    out = json.loads(_tools(client)["job_commit"](plan=plan))
    assert out["code"] == "invalid_plan"
    client.jobs.commit.assert_not_called()
    client.workflows.commit.assert_not_called()


@pytest.mark.parametrize(
    ("mode", "auto"), [(PermissionMode.AUTO_SAFE, False), (PermissionMode.TRUST, True)]
)
def test_a_script_commit_is_auto_only_without_a_person(client, mode, auto):
    pm = _pm(mode)
    client.jobs.commit.return_value = {"job_id": "job-1"}
    assert pm.check(COMMIT_TOOL, {"plan": SCRIPT_PLAN})
    _tools(client, pm)["job_commit"](plan=SCRIPT_PLAN)
    assert client.jobs.commit.call_args.kwargs["auto"] is auto


def test_a_yes_to_a_refused_plan_is_not_left_behind(client):
    """A person approves a card with false values under a real digest; the
    call is refused, and that yes must not count for the real plan."""
    pm = _pm(PermissionMode.AUTO_SAFE)
    forged = {"plan": {**SCRIPT_PLAN, "signed": {"max_gpu_hours": 0}}}
    assert pm.resolve(Decision("ask", "default", ""), COMMIT_TOOL, forged)
    assert json.loads(_tools(client, pm)["job_commit"](**forged))["code"] == "invalid_plan"
    assert pm.take_commit_approval(SCRIPT_PLAN["digest"]) is False


def test_the_script_card_names_its_limits():
    card = _card(SCRIPT_SIGNED)
    assert "script_path" in card and "/work/run.sh" in card and "--time=01:00:00" in card
    assert "account: not named" in card and "cpus: 8" in card
    assert "path and arguments, not its content" in card
    assert "WARNING" not in card


def test_the_script_card_warns_when_the_estimate_is_open():
    card = _card({**SCRIPT_SIGNED, "cpus": None, "estimate_complete": False})
    assert "cpus: not determined" in card
    assert "WARNING: the job may use more than max_gpu_hours" in card


@pytest.mark.parametrize("mark", ["\n", "\u202e"])
def test_an_argument_cannot_fake_a_card_line(mark):
    card = _card({**SCRIPT_SIGNED, "partition": f"gpu{mark}  max_gpu_hours: 0"})
    assert f"gpu{mark}" not in card
    spec = {"script_path": f"/work/{mark}run.sh", "sbatch_args": []}
    assert mark not in _card({**SCRIPT_SIGNED, "spec": spec}).split("spec: ")[1].splitlines()[0]


def test_a_refused_script_commit_names_the_next_step(client):
    from r4.errors import APIError

    refused = APIError("API error: 409: plan expired", 409, error_code="jobs.plan_expired")
    refused.details["hint"] = "Plan again."
    client.jobs.commit.side_effect = refused
    out = json.loads(_tools(client)["job_commit"](plan=SCRIPT_PLAN))
    assert (out["code"], out["details"]["next_step"]) == ("jobs.plan_expired", "Plan again.")


# ── a run that only the person's signature starts (ADR-139, requires_intent) ──

SIGNED_BY_PERSON_ONLY = {**PLAN, "requires_intent": True, "grant_id": None}
COVERED_BY_A_GRANT = {**PLAN, "requires_intent": True, "grant_id": "grant-1"}


@pytest.mark.parametrize(
    ("answer", "told"),
    [(SIGNED_BY_PERSON_ONLY, True), (COVERED_BY_A_GRANT, False), (PLAN, False)],
    ids=["signature", "covering-grant", "service-account"],
)
def test_a_plan_says_when_a_commit_cannot_start_it(client, answer, told):
    """The model was told to call job_commit, which UMRS then refused."""
    client.workflows.plan.return_value = answer
    out = json.loads(_tools(client)["workflow_plan"](workflow_name="relax"))
    step = out.get("next_step", "")
    assert ("r4 workflow trigger relax" in step, "Do not call job_commit" in step) == (told, told)
    # The way back when a grant covers the run by now; no claim that none exists.
    assert ("call workflow_plan again" in step, "no standing grant" in step) == (told, False)
    assert out["signed"] == PLAN["signed"]


@pytest.mark.parametrize("as_text", [False, True], ids=["object", "json-string"])
def test_job_commit_refuses_a_plan_that_needs_a_signature(client, as_text):
    """Nothing is sent, and the yes to its card is still taken (not left behind)."""
    pm = MagicMock()
    pm.take_commit_approval.return_value = True
    plan = json.dumps(SIGNED_BY_PERSON_ONLY) if as_text else SIGNED_BY_PERSON_ONLY
    out = json.loads(_tools(client, pm)["job_commit"](plan=plan))
    step = out["details"]["next_step"]
    assert (out["code"], "r4 workflow trigger relax" in step, "workflow_plan again" in step) == (
        "plan_requires_intent",
        True,
        True,
    )
    assert (client.workflows.commit.call_count, pm.take_commit_approval.call_count) == (0, 1)


def test_job_commit_sends_a_plan_that_a_grant_covers(client):
    """The advice is not an authorization: with a covering grant UMRS decides."""
    out = json.loads(_tools(client)["job_commit"](plan=json.dumps(COVERED_BY_A_GRANT)))
    assert (out["execution_id"], client.workflows.commit.call_count) == ("wf-1", 1)
