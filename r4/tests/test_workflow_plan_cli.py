"""Signed workflow plan/commit CLI round trips (ADR-115 D-77 S4)."""

from __future__ import annotations

import io
import json
import sys
from argparse import ArgumentParser, Namespace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as workflow_cli
from r4._cli.workflow import _cmd_commit, _cmd_plan, _cmd_trigger
from r4.errors import R4Error

_SELECTION_DIGEST = "sha256:" + "0123456789abcdef" * 4
_PLAN_DIGEST = "abcdef0123456789" * 4
_REFS = ["s3://media/cam-a/one.mp4", "s3://media/cam-b/two.mp4"]
_SIGNED = {
    "plan_id": "plan-123",
    "workflow_name": "media",
    "version": "1.2.0",
    "parameters": {"mode": "preview"},
    "input_manifest_digest": _SELECTION_DIGEST,
}
_PLAN = {
    "signed": _SIGNED,
    "digest": _PLAN_DIGEST,
    "quote": {"steps": [], "total_wall_seconds": 60},
    "auto_commit": False,
}


class _Workflow:
    def __init__(self, selection: dict[str, Any] | None = None) -> None:
        self.selection = selection
        self.plan_calls: list[dict[str, Any]] = []
        self.commit_calls: list[dict[str, Any]] = []
        self.trigger = MagicMock()
        self.upload = MagicMock()
        self.describe = MagicMock()
        self._config = SimpleNamespace(project_id=None)

    def definition_package(self, name: str, version: str | None = None) -> dict[str, Any]:
        return {"steps": [], "selection": self.selection}

    def plan(
        self,
        workflow_name: str,
        *,
        parameters: dict[str, Any] | None = None,
        input_files: list[str] | None = None,
        version: str | None = None,
    ) -> dict[str, Any]:
        self.plan_calls.append(
            {
                "workflow_name": workflow_name,
                "parameters": parameters,
                "input_files": input_files,
                "version": version,
            }
        )
        return _PLAN

    def commit(self, workflow_name: str, *, signed: dict[str, Any], digest: str) -> dict[str, Any]:
        self.commit_calls.append(
            {"workflow_name": workflow_name, "signed": signed, "digest": digest}
        )
        return {"execution_id": "exec-123", "plan_id": "plan-123", "status": "accepted"}


def _args(command: str, argv: list[str]) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", command, *argv])


def test_plan_emits_complete_signed_json_without_starting_work(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    params_file = tmp_path / "params.json"
    params_file.write_text('{"mode": "preview"}', encoding="utf-8")
    wf = _Workflow()
    args = _args(
        "plan",
        [
            "media",
            "--version",
            "1.2.0",
            "--params-file",
            str(params_file),
            "--project",
            "project-1",
            "--input-file",
            "s3://media/input.mp4",
        ],
    )

    assert _cmd_plan(wf, args) == 0

    assert json.loads(capsys.readouterr().out) == _PLAN
    assert wf.plan_calls == [
        {
            "workflow_name": "media",
            "parameters": {"mode": "preview", "project_id": "project-1"},
            "input_files": ["s3://media/input.mp4"],
            "version": "1.2.0",
        }
    ]
    assert wf.commit_calls == []
    wf.trigger.assert_not_called()
    wf.upload.assert_not_called()


def _save_selected_plan(wf: _Workflow, plan_file: Path) -> None:
    wf.selection = {"param": "videos", "form": "refs", "accept": [".mp4"]}
    select_args = [item for ref in _REFS for item in ("--select", ref)]
    args = _args(
        "plan",
        [
            "media@1.2.0",
            "--param",
            "mode=preview",
            *select_args,
            "--selection-digest",
            _SELECTION_DIGEST,
            "--output",
            str(plan_file),
        ],
    )

    assert _cmd_plan(wf, args) == 0


def _assert_saved_plan(wf: _Workflow, plan_file: Path) -> None:
    assert json.loads(plan_file.read_text(encoding="utf-8")) == _PLAN
    assert wf.plan_calls[0]["parameters"] == {
        "mode": "preview",
        "videos": {"refs": _REFS, "selection_digest": _SELECTION_DIGEST},
    }
    assert wf.commit_calls == []
    wf.trigger.assert_not_called()


def _assert_commit_replay(wf: _Workflow, plan_file: Path) -> None:
    commit_args = _args("commit", ["media@1.2.0", "--plan", str(plan_file)])
    assert _cmd_commit(wf, commit_args) == 0
    assert wf.commit_calls == [
        {"workflow_name": "media", "signed": _SIGNED, "digest": _PLAN_DIGEST}
    ]
    assert wf.commit_calls[0]["signed"] == _PLAN["signed"]


def test_saved_plan_commit_replays_the_exact_signed_object(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    plan_file = tmp_path / "plan.json"
    wf = _Workflow()
    _save_selected_plan(wf, plan_file)
    _assert_saved_plan(wf, plan_file)
    capsys.readouterr()
    _assert_commit_replay(wf, plan_file)
    output = capsys.readouterr().out
    assert "execution_id : exec-123" in output
    assert "plan_id      : plan-123" in output
    wf.trigger.assert_not_called()
    wf.upload.assert_not_called()


def test_plan_stem_selection_matches_the_trigger_wire_shape(
    capsys: pytest.CaptureFixture[str],
) -> None:
    wf = _Workflow({"param": "videos", "form": "stems"})
    wf.trigger.return_value = SimpleNamespace(
        execution_id="exec-123",
        status="queued",
        workflow_version="1.2.0",
        workflow_name="media",
        error=None,
    )
    selection_args = [
        "media@1.2.0",
        "--select",
        _REFS[0],
        "--select",
        _REFS[1],
        "--selection-digest",
        _SELECTION_DIGEST,
    ]

    assert _cmd_plan(wf, _args("plan", selection_args)) == 0
    assert json.loads(capsys.readouterr().out)["signed"] == _SIGNED
    planned = wf.plan_calls[0]["parameters"]
    assert _cmd_trigger(wf, _args("trigger", selection_args)) == 0
    triggered = wf.trigger.call_args.kwargs["parameters"]

    # UMRS derives stems from the refs; both commands send the same declaration
    # parameter and frozen selection digest.
    expected = {"videos": {"refs": _REFS, "selection_digest": _SELECTION_DIGEST}}
    assert planned == triggered == expected
    wf.upload.assert_not_called()


def test_commit_rejects_a_plan_without_signed_digest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    plan_file = tmp_path / "bad-plan.json"
    plan_file.write_text('{"signed": {}}', encoding="utf-8")
    wf = _Workflow()
    args = _args("commit", ["media@1.2.0", "--plan", str(plan_file)])

    assert _cmd_commit(wf, args) == 2

    assert "signed object and a digest string" in capsys.readouterr().err
    assert wf.commit_calls == []
    wf.trigger.assert_not_called()


# ── ADR-139: a plan-only project, a run that needs a signature, an agent's plan ──


def _plan_required() -> R4Error:
    text = "project 'p' requires a plan: use POST /umrs/workflows/media/plan then POST ..."
    return R4Error(text, {"code": "workflows.plan_required"})


def test_a_refused_trigger_names_the_plan_commands(capsys: pytest.CaptureFixture[str]) -> None:
    """UMRS names its REST routes; the person needs the two r4 commands."""
    wf = _Workflow()
    wf.trigger.side_effect = _plan_required()
    assert _cmd_trigger(wf, _args("trigger", ["media"])) == 1
    err = capsys.readouterr().err
    found = [text in err for text in ("code : workflows.plan_required", "r4 workflow plan")]
    assert found == [True, True]


def test_a_refused_run_of_a_bundle_names_the_plan_commands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """`r4 workflow run PATH` triggers after its upload and has its own error line."""
    wf = _Workflow()
    wf.trigger.side_effect = _plan_required()
    monkeypatch.setattr(workflow_cli, "_prepare_run", lambda *a: None)
    monkeypatch.setattr(workflow_cli, "_run_upload", lambda *a: (("media", "1.2.0"), None))
    assert workflow_cli._cmd_run(wf, _args("run", [str(tmp_path)])) == 1
    err = capsys.readouterr().err
    found = [
        text in err
        for text in ("Error (trigger):", "code : workflows.plan_required", "r4 workflow commit")
    ]
    assert found == [True, True, True]


def test_a_refused_definition_run_names_the_plan_commands(
    capsys: pytest.CaptureFixture[str],
) -> None:
    wf = _Workflow()
    wf.trigger_run_definition = MagicMock(side_effect=_plan_required())
    assert workflow_cli._cmd_definition(wf, _args("definition", ["run", "nightly"])) == 1
    err = capsys.readouterr().err
    assert ("r4 workflow commit" in err, "r4 workflow definition show" in err) == (True, True)


@pytest.mark.parametrize(
    ("advice", "noted"),
    [
        ({"requires_intent": True, "grant_id": None}, True),
        ({"requires_intent": True, "grant_id": "grant-1"}, False),
        ({"requires_intent": False}, False),
        ({}, False),
    ],
    ids=["signature", "covering-grant", "service-account", "older-server"],
)
def test_plan_says_when_a_commit_cannot_start_the_run(
    capsys: pytest.CaptureFixture[str], advice: dict[str, Any], noted: bool
) -> None:
    """The person learned it only from the refused commit."""
    wf = _Workflow()
    answer = {**_PLAN, "workflow_name": "media", "version": "1.2.0", **advice}
    wf.plan = MagicMock(return_value=answer)
    assert _cmd_plan(wf, _args("plan", ["media"])) == 0
    out, err = capsys.readouterr()
    # stdout stays the plan's JSON; the note is on stderr.
    told = ("r4 workflow trigger media@1.2.0" in err, "plan again" in err)
    assert (json.loads(out), *told) == (answer, noted, noted)
    # An empty grant_id is not proof that no grant exists: the note must not say so.
    assert "no standing grant of yours covers" not in err


_AGENT_SIGNED = {**_SIGNED, "origin_actor": "agent", "expires_at": "2026-12-30T12:00:00Z"}
_APPROVAL = {"digest": _PLAN_DIGEST, "expires_at": "2026-12-30T12:00:00Z"}


class _Stdin(io.StringIO):
    def __init__(self, text: str, tty: bool) -> None:
        super().__init__(text)
        self._tty = tty

    def isatty(self) -> bool:
        return self._tty


def _commit_agent_plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, typed: str, tty: bool, flags: tuple[str, ...]
) -> tuple[int, MagicMock]:
    plan_file = tmp_path / "plan.json"
    plan_file.write_text(json.dumps({"signed": _AGENT_SIGNED, "digest": _PLAN_DIGEST}))
    wf = _Workflow()
    wf.commit = MagicMock(return_value={"execution_id": "exec-123", "plan_id": "plan-123"})
    # The module's name only: the test runner uses the real sys.stdin.
    fake_sys = SimpleNamespace(stdin=_Stdin(typed, tty), stderr=sys.stderr, stdout=sys.stdout)
    monkeypatch.setattr("r4._cli.workflow.sys", fake_sys)
    code = _cmd_commit(wf, _args("commit", ["media", "--plan", str(plan_file), *flags]))
    return code, wf.commit


@pytest.mark.parametrize(
    ("typed", "tty", "flags", "started"),
    [
        ("y\n", True, (), True),
        ("\n", True, (), False),
        ("y\n", False, (), False),
        ("", False, ("--yes",), True),
    ],
    ids=["yes", "enter", "no-terminal", "flag"],
)
def test_commit_of_the_assistants_plan_asks_the_person_first(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    typed: str,
    tty: bool,
    flags: tuple[str, ...],
    started: bool,
) -> None:
    """The commit sends the person's approval: they see the plan and say yes."""
    code, commit = _commit_agent_plan(tmp_path, monkeypatch, typed, tty, flags)
    assert (code, commit.call_count) == ((0, 1) if started else (1, 0))
    err = capsys.readouterr().err
    assert ("origin_actor: agent" in err, 'parameters: {"mode": "preview"}' in err) == (True, True)
    if started:
        commit.assert_called_once_with(
            "media", signed=_AGENT_SIGNED, digest=_PLAN_DIGEST, approval=_APPROVAL
        )


def test_commit_of_the_assistants_plan_refuses_in_its_shell(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """There is no person in the assistant's shell, with or without --yes."""
    monkeypatch.setenv("R4_COMPANION_SESSION", "1")
    code, commit = _commit_agent_plan(tmp_path, monkeypatch, "y\n", True, ("--yes",))
    assert (code, commit.call_count) == (1, 0)
    assert "job_commit tool" in capsys.readouterr().err


def test_a_persons_own_plan_commits_without_a_question(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Scripts that commit a person's own plan keep working: no terminal, no --yes."""
    plan_file = tmp_path / "plan.json"
    plan_file.write_text(json.dumps(_PLAN))
    wf = _Workflow()
    fake_sys = SimpleNamespace(stdin=_Stdin("", False), stderr=sys.stderr, stdout=sys.stdout)
    monkeypatch.setattr("r4._cli.workflow.sys", fake_sys)
    assert _cmd_commit(wf, _args("commit", ["media", "--plan", str(plan_file)])) == 0
    assert wf.commit_calls == [
        {"workflow_name": "media", "signed": _SIGNED, "digest": _PLAN_DIGEST}
    ]
