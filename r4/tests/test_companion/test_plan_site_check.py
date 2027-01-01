"""``job_plan``, ``workflow_plan`` and ``r4 job plan`` beside the site's
measured record (ADR-141 D-1, D-5): warnings only, the plan unchanged.

Every record is invented (the site ``examplehpc``, partitions ``gpu-a`` and
``cpu``). No test reaches a network: ``site_record.for_client`` is replaced.
"""

from __future__ import annotations

import json
from argparse import ArgumentParser
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4 import site_limits as sl
from r4 import site_record as sr
from r4._cli.job import JobCommand, cmd_job
from r4.companion.plan_commit_tools import build_plan_commit_tools
from r4.errors import APIError, R4ConnectionError

SITE = "examplehpc"
ARGS = ["--partition=cpu", "--gpus=2", "--time=01:00:00"]
SIGNED = {
    "job_type": "hpc_script",
    "spec": {"script_path": "/work/run.sh", "sbatch_args": ARGS},
    "partition": "cpu",
    "cpus": None,
    "gpus": 2,
    "attempt_seconds": 3600,
    "max_gpu_hours": 2.0,
    "estimate_complete": True,
}
#: UMRS's answer to a script-job plan: GPUs on a partition that lists none.
ANSWER = {**SIGNED, "signed": SIGNED, "digest": "d" * 64, "plan_id": "plan-1", "status": "ok"}
CLEAN = {**ANSWER, "gpus": 0}
WORKFLOW = {
    "workflow_name": "relax",
    "version": "1.2.0",
    "plan_id": "plan-abc",
    "digest": "e" * 64,
    "signed": {"workflow_name": "relax", "parameters": {}, "expires_at": "x"},
    "partition": "gpu-a",
}
GPU_WARNING = "partition cpu lists no GPU in the scheduler's listing (2026-12-29)."


def _group(cpus: int, gres: list[str]) -> dict[str, Any]:
    return {"nodes": 4, "cpus": cpus, "memory_mb": 257_000, "gres": gres, "features": []}


def _record(status: str = "measured", **flags: bool) -> sr.SiteRecord:
    names = (("gpu-a", [_group(64, ["gpu:x100:4"])]), ("cpu", [_group(48, [])]))
    partitions = [
        {"name": name, "available": True, "max_time": "12:00:00", "node_groups": groups}
        for name, groups in names
    ]
    login = {"partitions": partitions, "dropped_rows": 0, "errors": []}
    record = {"format": 2, "measured_at": "2026-12-29T01:02:03Z", "login": login}
    return sr.parse(SITE, {"status": status, "flags": flags, "record": record})


@pytest.fixture
def site(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The record ``site_record.for_client`` answers; a test replaces it."""
    state: dict[str, Any] = {"record": _record()}
    monkeypatch.setattr(sr, "for_client", lambda client, **kwargs: state["record"])
    return state


@pytest.fixture(autouse=True)
def _no_kept_package() -> Any:
    sl.clear_cache()
    yield
    sl.clear_cache()


@pytest.fixture
def client() -> MagicMock:
    fake = MagicMock()
    fake.config = SimpleNamespace(project_id="p")
    fake.jobs.plan.return_value = ANSWER
    fake.jobs.commit.return_value = {"job_id": "job-1", "plan_id": "plan-1"}
    fake.workflows.describe.return_value = {"parameter_schema": {"type": "object"}}
    fake.workflows.plan.return_value = WORKFLOW
    return fake


def _tools(client: Any) -> dict[str, Any]:
    return {tool["name"]: tool["execute"] for tool in build_plan_commit_tools(client)}


def _job_plan(client: Any) -> dict[str, Any]:
    out = _tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args=ARGS, max_attempts=2)
    return json.loads(out)


def _refusal(code: str) -> APIError:
    refused = APIError("API error: 403: the site's words", 403, error_code=code)
    refused.details["hint"] = "Ask the site operator."
    return refused


# ── job_plan ─────────────────────────────────────────────────────────────────


def test_a_plan_the_record_disagrees_with_carries_site_check(site, client) -> None:
    out = _job_plan(client)
    check = out.pop("site_check")
    assert out == ANSWER  # nothing else in the result changes
    assert check["code"] == "measured_mismatch" and check["note"] == sl.NOTE_CHECK
    assert [row["message"] for row in check["warnings"]] == [GPU_WARNING]
    assert (check["status"], check["measured_at"]) == ("measured", "2026-12-29T01:02:03Z")


def test_a_clean_plan_has_no_site_check(site, client) -> None:
    client.jobs.plan.return_value = CLEAN
    assert _job_plan(client) == CLEAN


@pytest.mark.parametrize("answer", [ANSWER, CLEAN], ids=["warned", "clean"])
def test_the_plan_call_is_made_once_with_the_same_arguments(site, client, answer) -> None:
    client.jobs.plan.return_value = answer
    _job_plan(client)
    client.jobs.plan.assert_called_once_with("/work/run.sh", sbatch_args=ARGS, max_attempts=2)


def test_without_a_record_the_result_is_what_it_was(client) -> None:
    """The suite's default (``unsupported``): the old result, to the byte."""
    out = _tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args=ARGS)
    assert out == json.dumps(ANSWER, indent=2, default=str)


def test_a_plan_with_site_check_still_commits(site, client) -> None:
    plan = _job_plan(client)
    assert "site_check" in plan
    out = json.loads(_tools(client)["job_commit"](plan=plan))
    assert out["job_id"] == "job-1"
    client.jobs.commit.assert_called_once_with(signed=SIGNED, digest="d" * 64, auto=True)


def test_a_check_that_raises_changes_nothing(site, client, monkeypatch) -> None:
    monkeypatch.setattr(sl, "check_job_plan", lambda rec, plan: 1 / 0)
    out = _tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args=ARGS)
    assert out == json.dumps(ANSWER, indent=2, default=str)
    client.jobs.plan.assert_called_once()


def test_a_refused_plan_names_where_the_measured_values_are(site, client) -> None:
    client.jobs.plan.side_effect = _refusal("hpcaccess.project_not_allowed")
    out = _job_plan(client)
    assert out["hint_site"] == sl.HINT_REFUSED
    assert out["code"] == "hpcaccess.project_not_allowed"
    assert out["details"] == {"next_step": "Ask the site operator."}
    # No measured value goes with a refusal: the old keys and the fixed hint.
    assert sorted(out) == ["code", "details", "error", "hint_site", "message"]
    client.jobs.plan.assert_called_once()


@pytest.mark.parametrize(
    "record",
    [_record("never"), sr.blank(SITE, "unsupported"), sr.blank(SITE, "unreadable")],
    ids=["never", "unsupported", "unreadable"],
)
def test_a_refusal_has_no_site_hint_without_a_measured_record(site, client, record) -> None:
    site["record"] = record
    client.jobs.plan.side_effect = _refusal("hpcaccess.project_not_allowed")
    assert "hint_site" not in _job_plan(client)


def test_a_request_that_never_arrived_is_no_refusal(site, client) -> None:
    client.jobs.plan.side_effect = R4ConnectionError("no route to the gateway")
    out = _job_plan(client)
    assert out["code"] == "job_plan_failed"
    assert "hint_site" not in out


def test_arguments_r4_itself_refuses_ask_no_site(site, client) -> None:
    out = json.loads(_tools(client)["job_plan"](script_path="/work/run.sh", sbatch_args="x"))
    assert out["code"] == "invalid_sbatch_args"
    assert "hint_site" not in out


# ── workflow_plan ────────────────────────────────────────────────────────────


def _workflow_plan(client: Any, version: str | None = None) -> dict[str, Any]:
    return json.loads(_tools(client)["workflow_plan"](workflow_name="relax", version=version))


def test_a_refused_workflow_plan_keeps_the_typed_code_and_next_step(client) -> None:
    client.workflows.plan.side_effect = _refusal("workflows.multi_node_not_offered")
    out = _workflow_plan(client)
    assert out["code"] == "workflows.multi_node_not_offered"
    assert out["details"] == {"next_step": "Ask the site operator."}
    assert "hint_site" not in out  # no measured record in the suite's default


def test_a_workflow_plan_failure_without_a_code_keeps_its_fallback(client) -> None:
    client.workflows.plan.side_effect = RuntimeError("boom")
    out = _workflow_plan(client)
    assert (out["code"], out["message"]) == ("workflow_plan_failed", "boom")


def test_a_refused_workflow_plan_names_where_the_measured_values_are(site, client) -> None:
    client.workflows.plan.side_effect = _refusal("workflows.multi_node_not_offered")
    out = _workflow_plan(client)
    assert out["hint_site"] == sl.HINT_REFUSED
    assert sorted(out) == ["code", "details", "error", "hint_site", "message"]


def test_a_workflow_the_sites_flags_disagree_with_carries_site_check(site, client) -> None:
    site["record"] = _record(multi_node=False)
    client.http.get.return_value = {
        "resources": {},
        "steps": [{"id": "s0", "resources": {"node_count": 2, "gpus_per_node": 1}}],
    }
    out = _workflow_plan(client, version="1.2.0")
    check = out.pop("site_check")
    assert out == WORKFLOW
    assert [row["message"] for row in check["warnings"]] == [
        "this workflow asks for 2 nodes; the site does not offer multi-node step runs."
    ]
    client.workflows.plan.assert_called_once_with(
        "relax", parameters={}, input_files=None, version="1.2.0"
    )


def test_the_definition_is_read_once_and_bounded(site, client) -> None:
    """Sites state ``mpi: false`` today, so every workflow plan there reads
    the definition: with the record's 3 s bound, never the client's own
    unbounded call, and once for a version while it is fresh."""
    site["record"] = _record(mpi=False)
    client.http.get.return_value = {"resources": {}, "steps": [{"name": "a"}]}
    assert _workflow_plan(client) == WORKFLOW
    assert _workflow_plan(client) == WORKFLOW
    client.workflows._wf_url.assert_called_once_with("/relax/package")
    client.http.get.assert_called_once_with(
        client.workflows._wf_url.return_value, params={"version": "1.2.0"}, timeout=3
    )
    client.workflows.definition_package.assert_not_called()
    assert client.workflows.plan.call_count == 2


def test_a_policy_that_denies_describe_reads_no_definition(site, client, monkeypatch) -> None:
    site["record"] = _record(multi_node=False, mpi=False)
    client.http.get.return_value = {"resources": {"node_count": 2, "parallelism": "mpi"}}
    asked: list[str] = []

    def denied(_client: Any, operation: str) -> str:
        asked.append(operation)
        return "denied"

    monkeypatch.setattr("r4.companion.plan_commit_tools._policy_guard", denied)
    assert _workflow_plan(client) == WORKFLOW
    assert asked == ["describe"]
    client.http.get.assert_not_called()
    client.workflows.plan.assert_called_once()


def test_a_policy_check_that_raises_changes_nothing(site, client, monkeypatch) -> None:
    site["record"] = _record(multi_node=False)
    monkeypatch.setattr("r4.companion.plan_commit_tools._policy_guard", lambda *_: 1 / 0)
    assert _workflow_plan(client) == WORKFLOW
    client.http.get.assert_not_called()


def test_a_workflow_plan_with_site_check_still_commits(site, client) -> None:
    site["record"] = _record(mpi=False)
    client.http.get.return_value = {"resources": {"parallelism": "mpi"}}
    plan = _workflow_plan(client)
    assert plan["site_check"]["warnings"][0]["field"] == "mpi"
    _tools(client)["job_commit"](plan=plan)
    client.workflows.commit.assert_called_once_with(
        "relax", signed=WORKFLOW["signed"], digest="e" * 64, auto=True
    )


def test_a_workflow_whose_package_cannot_be_read_plans_as_before(site, client) -> None:
    site["record"] = _record(multi_node=False)
    client.http.get.side_effect = RuntimeError("404")
    assert _workflow_plan(client) == WORKFLOW
    client.workflows.plan.assert_called_once()
    client.http.get.assert_called_once()


def test_a_workflow_plan_without_a_record_reads_no_package(client) -> None:
    assert _workflow_plan(client) == WORKFLOW
    client.http.get.assert_not_called()


# ── r4 job plan ──────────────────────────────────────────────────────────────


@pytest.fixture
def cli(client, monkeypatch) -> MagicMock:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    return client


def _run(*argv: str) -> int:
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return cmd_job(parser.parse_args(["job", "plan", "/work/run.sh", *argv]))


def test_the_terminal_prints_each_warning_and_the_note_on_stderr(site, cli, capsys) -> None:
    assert _run("--sbatch-args", " ".join(ARGS)) == 0
    assert capsys.readouterr().err.splitlines() == [
        f"! site record (measured, measured 2026-12-29): {GPU_WARNING}",
        f"! {sl.NOTE_CHECK}",
    ]
    cli.jobs.plan.assert_called_once_with("/work/run.sh", sbatch_args=ARGS, max_attempts=1)


@pytest.mark.parametrize("flags", [(), ("--json",)], ids=["text", "json"])
def test_warnings_change_neither_stdout_nor_the_plan_file(
    site, cli, capsys, tmp_path, flags
) -> None:
    saved = [tmp_path / "warned.json", tmp_path / "plain.json"]
    assert _run(*flags, "--output", str(saved[0])) == 0
    warned = capsys.readouterr()
    site["record"] = sr.blank(SITE, "unsupported")
    assert _run(*flags, "--output", str(saved[1])) == 0
    plain = capsys.readouterr()
    assert warned.err.startswith("! site record") and "! site record" not in plain.err
    assert warned.out.replace("warned.json", "plain.json") == plain.out
    assert saved[0].read_text() == saved[1].read_text()
    assert json.loads(saved[0].read_text()) == ANSWER


def test_a_record_that_cannot_be_read_prints_nothing(site, cli, capsys, monkeypatch) -> None:
    def broken(_client: Any, **_kwargs: Any) -> sr.SiteRecord:
        raise RuntimeError("the record read broke")

    monkeypatch.setattr(sr, "for_client", broken)
    assert _run() == 0
    assert "site record" not in capsys.readouterr().err
