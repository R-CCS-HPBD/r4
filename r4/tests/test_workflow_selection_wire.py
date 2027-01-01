"""Regression tests for the workflow selection wire format (ADR-115 S4)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as workflow_cli
from r4._cli.workflow import _cmd_run, _cmd_trigger

_DIGEST = "sha256:" + "0123456789abcdef" * 4
_REFS = ["s3://media/a.mp4", "s3://media/b.mp4"]


def _args(command: str, argv: list[str]) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", command, *argv])


def _trigger_args(argv: list[str]) -> Namespace:
    return _args("trigger", ["media", *argv])


def _workflow(selection: dict[str, object] | None) -> MagicMock:
    wf = MagicMock()
    wf.definition_package.return_value = {"steps": [], "selection": selection}
    wf.upload.return_value = MagicMock(
        accepted=True, error=None, workflow_id="media", version="1.0.0"
    )
    wf.trigger.return_value = MagicMock(execution_id="exec-1", status="queued", error=None)
    return wf


def _select_refs() -> list[str]:
    return [value for ref in _REFS for value in ("--select", ref)]


def test_stems_declaration_sends_object_refs() -> None:
    wf = _workflow({"param": "videos", "form": "stems"})

    assert _cmd_trigger(wf, _trigger_args(_select_refs())) == 0

    assert wf.trigger.call_args.kwargs["parameters"] == {"videos": _REFS}


def test_stems_declaration_sends_refs_beside_selection_digest() -> None:
    wf = _workflow({"param": "videos", "form": "stems"})
    args = _trigger_args([*_select_refs(), "--selection-digest", _DIGEST])

    assert _cmd_trigger(wf, args) == 0

    selected = wf.trigger.call_args.kwargs["parameters"]["videos"]
    assert selected == {"refs": _REFS, "selection_digest": _DIGEST}
    assert "stems" not in selected


def test_stems_declaration_keeps_local_collision_refusal(capsys) -> None:
    wf = _workflow({"param": "videos", "form": "stems"})
    args = _trigger_args(["--select", "s3://media/a.mp4", "--select", "s3://other/a.mov"])

    assert _cmd_trigger(wf, args) == 2

    wf.trigger.assert_not_called()
    assert "selection.stem_collision" in capsys.readouterr().err


@pytest.mark.parametrize("command", ["trigger", "run"])
def test_input_batch_goes_to_the_server(command: str, tmp_path: Path) -> None:
    selection = {"param": "videos", "form": "refs"}
    wf = _workflow(selection)
    target = "media" if command == "trigger" else str(tmp_path)
    if command == "run":
        manifest = {"name": "media", "steps": [], "selection": selection}
        (tmp_path / "workflow.json").write_text(json.dumps(manifest), encoding="utf-8")
    args = _args(command, [target, "--input-batch", "batch-123"])
    handler = _cmd_trigger if command == "trigger" else _cmd_run

    assert handler(wf, args) == 0

    assert wf.trigger.call_args.kwargs["parameters"]["videos"] == {"input_batch": "batch-123"}


def test_reserved_input_manifest_is_dropped_before_trigger(capsys) -> None:
    wf = _workflow(None)
    params = {"x": 1, "_input_manifest": {"digest": _DIGEST, "items": []}}
    args = _trigger_args(["--params-json", json.dumps(params)])

    assert _cmd_trigger(wf, args) == 0

    assert wf.trigger.call_args.kwargs["parameters"] == {"x": 1}
    err = capsys.readouterr().err
    assert "_input_manifest" in err
    assert "dropped" in err


@pytest.mark.parametrize("command", ["trigger", "run"])
def test_selection_help_describes_the_server_contract(command: str, capsys) -> None:
    with pytest.raises(SystemExit) as exited:
        _args(command, ["--help"])

    assert exited.value.code == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert "refs or stems" not in help_text
    assert "input_manifest_digest" in help_text
    assert "its verified objects of yours" in help_text
