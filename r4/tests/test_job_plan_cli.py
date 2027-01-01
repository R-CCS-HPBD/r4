"""``r4 job plan`` / ``r4 job commit`` and the client calls (ADR-105 D-4)."""

from __future__ import annotations

import io
import json
import sys
from argparse import ArgumentParser
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest

from r4._cli.job import JobCommand, cmd_job
from r4._http import HTTPCore, raise_for_status
from r4.errors import R4Error, R4TimeoutError
from r4.jobs import JobClient

SIGNED = {
    "job_type": "hpc_script",
    "spec": {"script_path": "/work/run.sh", "sbatch_args": ["--gpus=1"]},
    "cpus": None,
    "partition": None,
    "attempt_seconds": 0,
    "max_gpu_hours": 0.0,
    "estimate_complete": False,
}
PLAN = {"signed": SIGNED, "digest": "d" * 64, "plan_id": "plan-1", "max_gpu_hours": 99.5}


def _jobs(request) -> JobClient:
    return JobClient(
        SimpleNamespace(
            config=SimpleNamespace(gateway_url="http://gw"),
            http=SimpleNamespace(request=request),
            _companion_headers=lambda: {"x-r4-session-id": "s-1"},
        )
    )


def _refusing(status: int, code: str | None):
    def request(*_args, **_kwargs):
        headers = {"x-platform-error-code": code} if code else {}
        text = json.dumps({"detail": "the server's words"})
        raise_for_status(SimpleNamespace(status_code=status, text=text, headers=headers))

    return request


def test_plan_and_commit_call_their_routes():
    request = MagicMock(return_value=PLAN)
    jobs = _jobs(request)
    jobs.plan("/work/run.sh", sbatch_args=["--gpus=1"], max_attempts=2)
    jobs.commit(signed=SIGNED, digest="d" * 64, auto=True)
    plan, commit = request.call_args_list
    spec = {"script_path": "/work/run.sh", "sbatch_args": ["--gpus=1"]}
    assert plan.args == ("POST", "http://gw/gw/jobs/plan")
    assert plan.kwargs["json_body"] == {"spec": spec, "max_attempts": 2}
    assert commit.args == ("POST", "http://gw/gw/jobs/commit")
    assert commit.kwargs["json_body"] == {"signed": SIGNED, "digest": "d" * 64, "auto": True}
    assert commit.kwargs["headers"] == {"x-r4-session-id": "s-1"}


@pytest.mark.parametrize(
    ("status", "code", "next_step"),
    [
        (403, "jobs.plan_invalid", "Plan again"),
        (409, "jobs.plan_expired", "within 15 minutes"),
        (403, "jobs.plan_mismatch", "Plan again where you will commit it"),
        (409, "jobs.plan_stale", "changed since the plan"),
        (403, "jobs.auto_commit_refused", "A person must approve this plan"),
        (409, "jobs.conflict", "Plan again"),
        (400, "jobs.bad_request", "Correct the script path"),
        (503, "jobs.unavailable", "at most one job"),
        (503, "jobs.policy_unavailable", "plan rules cannot be read"),
        (403, "hpcaccess.budget_exceeded", "GPU-hour budget"),
        (503, "hpcaccess.ledger_unavailable", "Try again later"),
        (403, "hpcaccess.project_not_allowed", "Ask the site operator"),
    ],
)
def test_a_refusal_keeps_its_code_and_names_the_next_step(status, code, next_step):
    with pytest.raises(R4Error) as caught:
        _jobs(_refusing(status, code)).commit(signed=SIGNED, digest="d" * 64)
    assert "the server's words" in str(caught.value)
    assert caught.value.details["code"] == code
    assert next_step in (caught.value.hint or "")


def test_a_mismatch_names_every_cause_and_one_next_step():
    """UMRS gives one code for several causes (ADR-139 D-4), so the hint claims none."""
    with pytest.raises(R4Error) as caught:
        _jobs(_refusing(403, "jobs.plan_mismatch")).commit(signed=SIGNED, digest="d" * 64)
    hint = caught.value.hint or ""
    causes = ("another user", "another project", "another asker", "another session", "approval")
    assert [cause in hint for cause in causes] == [True] * 5
    assert hint.endswith("Plan again where you will commit it.")


def test_a_job_created_over_http_names_its_session():
    """UMRS stamps the job with the session and reports its end to it (ADR-105 D-5)."""
    request = MagicMock(return_value={"job_id": "job-1", "job_type": "hpc_script"})
    jobs = _jobs(request)
    jobs._client.config.project_id = "p"
    jobs._client.router = SimpleNamespace(execute=lambda _op, http_fn, zmq_fn=None: http_fn())
    jobs.create("hpc_script", {"script_path": "/work/run.sh"})
    create = request.call_args_list[0]
    assert create.args == ("POST", "http://gw/gw/jobs")
    assert create.kwargs["headers"] == {"x-r4-session-id": "s-1"}


@pytest.mark.parametrize("status", [404, 405])
def test_an_older_server_is_named(status):
    with pytest.raises(R4Error, match="cannot plan script jobs") as caught:
        _jobs(_refusing(status, None)).plan("/work/run.sh")
    assert caught.value.details["code"] == "jobs.plan_unsupported"
    assert "update UMRS" in (caught.value.hint or "")


def test_only_a_lost_commit_answer_says_that_the_job_may_have_started():
    with pytest.raises(R4TimeoutError) as commit:
        _jobs(MagicMock(side_effect=R4TimeoutError())).commit(signed=SIGNED, digest="d" * 64)
    assert "may have started" in (commit.value.hint or "")
    with pytest.raises(R4TimeoutError) as plan:
        _jobs(MagicMock(side_effect=R4TimeoutError())).plan("/work/run.sh")
    assert "Nothing was started" in (plan.value.hint or "")


def _http_jobs(monkeypatch, answer) -> JobClient:
    """The real HTTP core over a transport that gives *answer*."""
    monkeypatch.setattr("r4._http.auth_headers", lambda _cfg: {})
    core = HTTPCore(SimpleNamespace(gateway_url="http://gw"))

    def handler(_request):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(
        core, "_client", lambda _t: httpx.Client(transport=httpx.MockTransport(handler))
    )
    return _jobs(core.request)


_DB_DOWN = {"x-platform-error-code": "database.unavailable"}


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(500, json={"message": "Internal server error"}),
        httpx.Response(502, text="<html>Bad Gateway</html>"),
        httpx.Response(503, text="<html>down</html>"),
        httpx.Response(503, json={"message": "Database unavailable"}, headers=_DB_DOWN),
        httpx.Response(504, text="<html>Gateway Time-out</html>"),
        httpx.ReadError("connection reset"),
        httpx.RemoteProtocolError("server disconnected"),
    ],
    ids=["500", "502", "503", "database", "504", "reset", "disconnected"],
)
def test_an_answer_lost_behind_the_gateway_is_named(monkeypatch, answer):
    """The gateway gives up after 30 s; its 504 gave advice about models."""
    jobs = _http_jobs(monkeypatch, answer)
    with pytest.raises(R4Error) as commit:
        jobs.commit(signed=SIGNED, digest="d" * 64)
    assert "may have started" in (commit.value.hint or "")
    assert "Commit the same plan again" in (commit.value.hint or "")
    with pytest.raises(R4Error) as plan:
        jobs.plan("/work/run.sh")
    assert (plan.value.hint or "").startswith("Nothing was started")


@pytest.mark.parametrize("status", [400, 401, 429])
def test_an_untyped_refusal_is_not_a_lost_answer(monkeypatch, status):
    jobs = _http_jobs(monkeypatch, httpx.Response(status, json={"detail": "no"}))
    with pytest.raises(R4Error) as caught:
        jobs.commit(signed=SIGNED, digest="d" * 64)
    assert "may have started" not in (caught.value.hint or "")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    fake = MagicMock()
    fake.jobs.plan.return_value = PLAN
    fake.jobs.commit.return_value = {"job_id": "job-1", "status": "queued", "existing_job": False}
    monkeypatch.setattr("r4.client.Client", lambda: fake)
    return fake


def _run(*argv: str) -> int:
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return cmd_job(parser.parse_args(["job", *argv]))


def test_plan_prints_the_signed_values_and_saves_the_plan(client, tmp_path, capsys):
    saved = tmp_path / "plan.json"
    argv = ["/work/run.sh", "--sbatch-args=--gpus=1 --time=01:00:00", "-o", str(saved)]
    assert _run("plan", *argv, "--max-attempts", "2") == 0
    client.jobs.plan.assert_called_once_with(
        "/work/run.sh", sbatch_args=["--gpus=1", "--time=01:00:00"], max_attempts=2
    )
    out = capsys.readouterr().out
    assert "cpus: not determined" in out and "WARNING" in out and "not its content" in out
    assert "99.5" not in out  # an unsigned field
    assert f"r4 job commit --plan {saved}" in out
    assert json.loads(saved.read_text()) == PLAN


def test_plan_json_is_the_whole_plan(client, capsys):
    assert _run("plan", "/work/run.sh", "--json") == 0
    assert json.loads(capsys.readouterr().out) == PLAN


def test_plan_refuses_arguments_it_cannot_split(client, capsys):
    assert _run("plan", "/work/run.sh", '--sbatch-args="--gpus=1') == 2
    client.jobs.plan.assert_not_called()
    assert "--sbatch-args" in capsys.readouterr().err


def _save(tmp_path, plan) -> str:
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(plan))
    return str(path)


def test_commit_sends_the_saved_plan_unchanged(client, tmp_path, capsys):
    path = _save(tmp_path, PLAN)
    assert _run("commit", "--plan", path, "--yes") == 0
    client.jobs.commit.assert_called_once_with(signed=SIGNED, digest="d" * 64)
    assert "job-1" in capsys.readouterr().out
    assert _run("commit", "--plan", path, "--yes", "--json") == 0
    assert json.loads(capsys.readouterr().out)["job_id"] == "job-1"


class _Stdin(io.StringIO):
    def __init__(self, text: str, tty: bool) -> None:
        super().__init__(text)
        self._tty = tty

    def isatty(self) -> bool:
        return self._tty


@pytest.mark.parametrize(
    ("typed", "flags", "tty", "started"),
    [
        ("y\n", (), True, True),
        ("\n", (), True, False),
        ("", (), True, False),
        ("y\n", (), False, False),
        ("", ("--yes",), False, True),
        ("", ("--yes", "--json"), False, True),
    ],
    ids=["yes", "enter", "end-of-input", "no-terminal", "flag", "json"],
)
def test_commit_shows_the_plan_before_it_starts(
    client, tmp_path, monkeypatch, capsys, typed, flags, tty, started
):
    """The file may come from the assistant: a commit printed only the job id."""
    shown: list[str] = []

    def commit(**_kwargs):
        shown.append(capsys.readouterr().err)
        return {"job_id": "job-1", "status": "queued"}

    client.jobs.commit.side_effect = commit
    # The module's name only: the test runner uses the real sys.stdin.
    fake_sys = SimpleNamespace(stdin=_Stdin(typed, tty), stderr=sys.stderr)
    monkeypatch.setattr("r4._cli.job.sys", fake_sys)
    assert _run("commit", "--plan", _save(tmp_path, PLAN), *flags) == (0 if started else 1)
    assert client.jobs.commit.call_count == int(started)
    text = (shown or [capsys.readouterr().err])[0]
    assert "/work/run.sh" in text and "max_gpu_hours: 0.0" in text
    assert "WARNING" in text and "not its content" in text


def test_commit_refuses_what_is_not_a_script_plan(client, tmp_path, capsys):
    workflow = {"signed": {"workflow_name": "relax"}, "digest": "d" * 64}
    assert _run("commit", "--plan", _save(tmp_path, workflow)) == 2
    assert "r4 workflow commit" in capsys.readouterr().err
    assert _run("commit", "--plan", _save(tmp_path, [])) == 2
    client.jobs.commit.assert_not_called()


def test_commit_refuses_in_the_assistants_shell(client, tmp_path, monkeypatch, capsys):
    """The command says that a person approved; the assistant has its tool."""
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    assert _run("commit", "--plan", _save(tmp_path, PLAN)) == 1
    client.jobs.commit.assert_not_called()
    assert "job_commit tool" in capsys.readouterr().err
