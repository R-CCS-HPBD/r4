"""Regression tests for the ``r4 workflow`` CLI ↔ SDK contract.

Audit 2026-04-27 (F-001/F-002/F-003): the CLI handlers in
``r4/src/r4/_cli/workflow.py`` were calling :class:`WorkflowClient` methods
with kwargs that the SDK rejects (``path``, ``workflow_name``, ``wait``).
These tests pin the CLI ↔ SDK signatures so a future drift fails loudly in
unit tests rather than silently breaking against a live deployment.
"""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from r4_contracts.workflows import WorkflowStatus

from r4._cli import workflow as workflow_cli
from r4._cli.workflow import _cmd_run, _cmd_status, _cmd_trigger, _cmd_upload, _status_to_dict
from r4.workflow_selection import validate_selection


def _selection_args(argv: list[str]) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", "trigger", "media", *argv])


def _run_selection_args(tmp_path: Path, selection: object, argv: list[str]) -> Namespace:
    manifest = {"name": "media", "steps": [], "selection": selection}
    (tmp_path / "workflow.json").write_text(json.dumps(manifest), encoding="utf-8")
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", "run", str(tmp_path), *argv])


def _run_workflow() -> MagicMock:
    wf = MagicMock()
    wf.upload.return_value = MagicMock(accepted=True, error=None)
    wf.trigger.return_value = MagicMock(execution_id="exec-run", status="queued", error=None)
    return wf


def _selection_workflow(selection: object, sizes: dict[str, int] | None = None) -> MagicMock:
    wf = MagicMock()
    wf.definition_package.return_value = {"steps": [], "selection": selection}
    wf.trigger.return_value = MagicMock(
        execution_id="exec-1", status="accepted", error=None, workflow_version="1.0.0"
    )
    metadata = wf._parent.files.metadata
    metadata.side_effect = lambda bucket, key: {"size": (sizes or {}).get(key, 1)}
    return wf


def test_selection_refs_use_the_declared_parameter(capsys):
    wf = _selection_workflow(
        {
            "param": "videos",
            "form": "refs",
            "accept": [".mp4"],
            "max_items": 2,
            "max_bytes": 3,
        },
        {"one.mp4": 1, "two.MP4": 2},
    )
    args = _selection_args(["--select", "s3://media/one.mp4", "--select", "s3://media/two.MP4"])

    assert _cmd_trigger(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {
        "videos": ["s3://media/one.mp4", "s3://media/two.MP4"]
    }
    assert "input_batch" not in wf.trigger.call_args.kwargs["parameters"]
    assert wf._parent.files.metadata.call_count == 2
    assert "Error" not in capsys.readouterr().err


def test_selection_stems_and_adr_byte_limit_name(capsys):
    wf = _selection_workflow(
        {"param": "clips", "form": "stems", "accept": [".mp4"], "max_total_bytes": 2}
    )
    args = _selection_args(["--select", "s3://media/one.mp4"])

    assert _cmd_trigger(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {"clips": ["s3://media/one.mp4"]}
    assert "Error" not in capsys.readouterr().err


def test_trigger_select_includes_frozen_digest(capsys):
    digest = "sha256:" + "0123456789abcdef" * 4
    wf = _selection_workflow({"param": "videos", "form": "refs"})
    args = _selection_args(
        [
            "--select",
            "s3://media/one.mp4",
            "--select",
            "s3://media/two.mp4",
            "--selection-digest",
            digest,
        ]
    )

    assert _cmd_trigger(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {
        "videos": {
            "refs": ["s3://media/one.mp4", "s3://media/two.mp4"],
            "selection_digest": digest,
        }
    }


def test_select_from_file_loads_refs_and_digest(tmp_path, capsys):
    refs = ["s3://media/one.mp4", "s3://media/two.mp4"]
    digest = "sha256:" + "0123456789abcdef" * 4
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(
        json.dumps({"refs": refs, "selection_digest": digest}), encoding="utf-8"
    )
    wf = _selection_workflow({"param": "videos", "form": "refs", "max_items": 2})
    args = _selection_args(["--select-from", str(selection_file)])

    assert _cmd_trigger(wf, args) == 0
    wf.trigger.assert_called_once_with(
        workflow_id="media",
        version=None,
        parameters={"videos": {"refs": refs, "selection_digest": digest}},
        input_files=None,
        project_id=None,
        wait=False,
    )
    assert "Error" not in capsys.readouterr().err


def test_run_select_from_file_loads_refs_and_digest(tmp_path, capsys):
    refs = ["s3://media/one.mp4", "s3://media/two.mp4"]
    digest = "sha256:" + "0123456789abcdef" * 4
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(
        json.dumps({"refs": refs, "selection_digest": digest}), encoding="utf-8"
    )
    args = _run_selection_args(
        tmp_path,
        {"param": "videos", "form": "refs", "max_items": 2},
        ["--select-from", str(selection_file)],
    )
    wf = _run_workflow()

    assert _cmd_run(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {
        "videos": {"refs": refs, "selection_digest": digest}
    }
    assert "Error" not in capsys.readouterr().err


def test_run_select_from_file_accepts_supplied_digest(tmp_path, capsys):
    refs = ["s3://media/one.mp4"]
    digest = "sha256:" + "abcdef0123456789" * 4
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(json.dumps({"refs": refs}), encoding="utf-8")
    args = _run_selection_args(
        tmp_path,
        {"param": "videos", "form": "refs"},
        ["--select-from", str(selection_file), "--selection-digest", digest],
    )
    wf = _run_workflow()

    assert _cmd_run(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {
        "videos": {"refs": refs, "selection_digest": digest}
    }
    assert "Error" not in capsys.readouterr().err


def test_selection_digest_matches_registered_declaration(capsys):
    registered_digest = "sha256:" + "0123456789abcdef" * 4
    cli_digest = "sha256:" + "abcdef0123456789" * 4
    wf = _selection_workflow(
        {
            "param": "videos",
            "form": "refs",
            "max_bytes": 1,
            "selection_digest": registered_digest,
        },
        {"one.mp4": 1},
    )
    args = _selection_args(
        [
            "--select",
            "s3://media/one.mp4",
            "--selection-digest",
            cli_digest,
        ]
    )

    assert _cmd_trigger(wf, args) == 2

    wf.trigger.assert_not_called()
    wf._parent.files.metadata.assert_not_called()
    error = capsys.readouterr().err
    assert "does not match the registered selection.selection_digest" in error
    assert registered_digest in error
    assert cli_digest in error


def test_selection_digest_matching_registered_declaration_succeeds():
    digest = "sha256:" + "0123456789abcdef" * 4
    wf = _selection_workflow({"param": "videos", "form": "refs", "selection_digest": digest})
    args = _selection_args(
        [
            "--select",
            "s3://media/one.mp4",
            "--select",
            "s3://media/two.mp4",
            "--selection-digest",
            digest,
        ]
    )

    assert _cmd_trigger(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"] == {
        "videos": {
            "refs": ["s3://media/one.mp4", "s3://media/two.mp4"],
            "selection_digest": digest,
        }
    }


def test_selection_digest_requires_select(capsys):
    wf = _selection_workflow({"param": "videos", "form": "refs"})
    args = _selection_args(["--selection-digest", "sha256:" + "a" * 64])

    assert _cmd_trigger(wf, args) == 2
    wf.trigger.assert_not_called()
    assert "--selection-digest requires --select" in capsys.readouterr().err


def test_selection_digest_rejects_malformed_value(capsys):
    wf = _selection_workflow({"param": "videos", "form": "refs"})
    args = _selection_args(
        ["--select", "s3://media/one.mp4", "--selection-digest", "sha256:not-a-digest"]
    )

    assert _cmd_trigger(wf, args) == 2
    wf.trigger.assert_not_called()
    assert "selection.selection_digest must be sha256" in capsys.readouterr().err


def test_input_batch_is_sent_for_the_server_to_expand():
    wf = _selection_workflow({"param": "videos", "form": "refs"})
    args = _selection_args(["--input-batch", "batch-123"])

    assert _cmd_trigger(wf, args) == 0
    assert wf.trigger.call_args.kwargs["parameters"]["videos"] == {"input_batch": "batch-123"}
    wf._parent.files.metadata.assert_not_called()


def test_parser_rejects_select_with_input_batch():
    with pytest.raises(SystemExit):
        _selection_args(["--select", "s3://media/one.mp4", "--input-batch", "batch-123"])


@pytest.mark.parametrize(
    "argv",
    [
        ["--select", "s3://media/one.mp4", "--select-from", "selection.json"],
        ["--select-from", "selection.json", "--input-batch", "batch-123"],
    ],
)
def test_parser_rejects_conflicting_select_from_flags(argv):
    with pytest.raises(SystemExit):
        _selection_args(argv)


@pytest.mark.parametrize(
    ("selection", "argv", "message"),
    [
        (None, ["--select", "s3://media/one.mp4"], "does not declare selection"),
        ({"form": "refs"}, ["--input-batch", "batch-123"], "selection.param"),
        (
            {"param": "videos", "form": "other"},
            ["--select", "s3://media/one.mp4"],
            "selection.form",
        ),
        (
            {"param": "videos", "form": "refs", "accept": ".mp4"},
            ["--select", "s3://media/one.mp4"],
            "selection.accept",
        ),
        (
            {"param": "videos", "form": "refs", "max_items": 0},
            ["--select", "s3://media/one.mp4"],
            "selection.max_items",
        ),
        (
            {"param": "videos", "form": "refs", "max_bytes": "many"},
            ["--select", "s3://media/one.mp4"],
            "selection.max_bytes",
        ),
        (
            {"param": "videos", "form": "refs", "max_bytes": 1, "max_total_bytes": 2},
            ["--select", "s3://media/one.mp4"],
            "only one",
        ),
    ],
)
def test_malformed_selection_declarations_fail_before_trigger(selection, argv, message, capsys):
    wf = _selection_workflow(selection)

    assert _cmd_trigger(wf, _selection_args(argv)) == 2
    wf.trigger.assert_not_called()
    assert message in capsys.readouterr().err


def test_selection_adr_byte_limit_error_uses_declared_name(capsys):
    wf = _selection_workflow(
        {"param": "videos", "form": "refs", "max_total_bytes": 1},
        {"one.mp4": 2},
    )
    args = _selection_args(["--select", "s3://media/one.mp4"])

    assert _cmd_trigger(wf, args) == 2

    wf.trigger.assert_not_called()
    error = capsys.readouterr().err
    assert "selection is 2 bytes; max_total_bytes is 1" in error
    assert "max_bytes" not in error


def test_shared_selection_validator_leaves_optional_controls_absent():
    declaration = {"param": "videos", "form": "refs"}

    assert validate_selection(declaration) is None
    assert declaration == {"param": "videos", "form": "refs"}


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("mode", "fan_out", "selection.mode"),
        ("mode", None, "selection.mode"),
        ("chunk_items", "2", "selection.chunk_items"),
        ("chunk_items", 1.5, "selection.chunk_items"),
        ("chunk_items", None, "selection.chunk_items"),
        ("chunk_items", True, "selection.chunk_items"),
        ("chunk_items", False, "selection.chunk_items"),
        ("chunk_items", 0, "selection.chunk_items"),
        ("chunk_items", -1, "selection.chunk_items"),
        ("chunk_items", 1, "selection.chunk_items"),
    ],
)
def test_selection_execution_controls_fail_before_metadata_or_trigger(
    field, value, message, capsys
):
    selection = {"param": "videos", "form": "refs", "max_bytes": 10, field: value}
    wf = _selection_workflow(selection, {"one.mp4": 2})

    assert _cmd_trigger(wf, _selection_args(["--select", "s3://media/one.mp4"])) == 2
    wf._parent.files.metadata.assert_not_called()
    wf.trigger.assert_not_called()
    assert message in capsys.readouterr().err


@pytest.mark.parametrize(
    "controls",
    [
        {},
        {"mode": "one_run"},
        {"mode": "chunked"},
        {"mode": "chunked", "chunk_items": 2},
    ],
)
def test_valid_selection_execution_controls_keep_trigger_parameters(controls):
    selection = {"param": "videos", "form": "refs", **controls}
    wf = _selection_workflow(selection, {"one.mp4": 2})

    assert _cmd_trigger(wf, _selection_args(["--select", "s3://media/one.mp4"])) == 0
    wf.trigger.assert_called_once_with(
        workflow_id="media",
        version=None,
        parameters={"videos": ["s3://media/one.mp4"]},
        input_files=None,
        project_id=None,
        wait=False,
    )


@pytest.mark.parametrize(
    ("selection", "argv", "message"),
    [
        (
            {"param": "videos", "form": "refs", "accept": [".mp4"]},
            ["--select", "s3://media/one.avi"],
            "accept",
        ),
        (
            {"param": "videos", "form": "refs", "max_items": 1},
            ["--select", "s3://media/one.mp4", "--select", "s3://media/two.mp4"],
            "max_items",
        ),
        (
            {"param": "videos", "form": "refs", "max_bytes": 1},
            ["--select", "s3://media/one.mp4"],
            "max_bytes",
        ),
        (
            {"param": "videos", "form": "stems"},
            ["--select", "s3://media/one.mp4", "--select", "s3://other/one.mov"],
            "stem_collision",
        ),
        (
            {"param": "videos", "form": "refs"},
            ["--select", "not-an-object-ref"],
            "s3://bucket/key",
        ),
    ],
)
def test_invalid_selections_fail_before_trigger(selection, argv, message, capsys):
    wf = _selection_workflow(selection, {"one.mp4": 2})

    assert _cmd_trigger(wf, _selection_args(argv)) == 2
    wf.trigger.assert_not_called()
    assert message in capsys.readouterr().err


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ("{", "cannot read"),
        (json.dumps([]), "JSON object"),
        (json.dumps({"refs": []}), "must not be empty"),
        (json.dumps({"refs": ["not-an-object-ref"]}), "s3://bucket/key"),
        (json.dumps({"refs": ["s3://media/one.mp4"], "extra": True}), "only refs"),
        (
            json.dumps({"refs": ["s3://media/one.mp4"], "selection_digest": "bad"}),
            "selection.selection_digest",
        ),
        (
            json.dumps({"refs": ["s3://media/one.mp4"], "selection_digest": None}),
            "selection_digest must be a string",
        ),
    ],
)
def test_invalid_select_from_files_fail_before_trigger(tmp_path, payload, message, capsys):
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(payload, encoding="utf-8")
    wf = _selection_workflow({"param": "videos", "form": "refs"})

    assert _cmd_trigger(wf, _selection_args(["--select-from", str(selection_file)])) == 2
    wf.trigger.assert_not_called()
    assert message in capsys.readouterr().err


@pytest.mark.parametrize("command", ["trigger", "run"])
def test_empty_select_from_path_fails_before_launch(tmp_path, capsys, command):
    selection = {"param": "videos", "form": "refs"}
    if command == "trigger":
        wf = _selection_workflow(selection)
        rc = _cmd_trigger(wf, _selection_args(["--select-from", ""]))
    else:
        wf = _run_workflow()
        args = _run_selection_args(tmp_path, selection, ["--select-from", ""])
        rc = _cmd_run(wf, args)

    assert rc == 2
    wf.trigger.assert_not_called()
    if command == "run":
        wf.upload.assert_not_called()
    assert "cannot read --select-from file" in capsys.readouterr().err


def test_run_rejects_conflicting_select_from_before_upload(tmp_path, capsys):
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(json.dumps({"refs": ["s3://media/one.mp4"]}), encoding="utf-8")
    args = _run_selection_args(
        tmp_path,
        {"param": "videos", "form": "refs"},
        ["--select-from", str(selection_file), "--input-batch", "batch-123"],
    )
    wf = _run_workflow()

    assert _cmd_run(wf, args) == 2
    wf.upload.assert_not_called()
    wf.trigger.assert_not_called()
    assert "Use only one" in capsys.readouterr().err


def test_run_rejects_select_and_select_from_before_upload(tmp_path, capsys):
    selection_file = tmp_path / "selection.json"
    selection_file.write_text(json.dumps({"refs": ["s3://media/two.mp4"]}), encoding="utf-8")
    args = _run_selection_args(
        tmp_path,
        {"param": "videos", "form": "refs"},
        ["--select", "s3://media/one.mp4", "--select-from", str(selection_file)],
    )
    wf = _run_workflow()

    assert _cmd_run(wf, args) == 2
    wf.upload.assert_not_called()
    wf.trigger.assert_not_called()
    assert "Use only one of --select and --select-from" in capsys.readouterr().err


def test_selection_does_not_overwrite_an_existing_parameter(capsys):
    wf = _selection_workflow({"param": "videos", "form": "refs"})
    args = _selection_args(
        ["--params-json", '{"videos": ["s3://media/old.mp4"]}', "--input-batch", "new"]
    )

    assert _cmd_trigger(wf, args) == 2
    wf.trigger.assert_not_called()
    assert "conflicts" in capsys.readouterr().err


@pytest.mark.parametrize(
    "selection_argv",
    [
        ["--select", "s3://media/new.mp4"],
        ["--input-batch", "batch-123"],
    ],
)
def test_selection_rejects_input_file_for_legacy_parameter(selection_argv, capsys):
    wf = _selection_workflow({"param": "input_files", "form": "refs"})
    args = _selection_args([*selection_argv, "--input-file", "s3://media/legacy.mp4"])

    assert _cmd_trigger(wf, args) == 2
    wf.trigger.assert_not_called()
    assert "conflicts with --input-file" in capsys.readouterr().err


def test_cmd_upload_uses_workflow_path_kwarg():
    """F-001: CLI must call ``WorkflowClient.upload(workflow_path=...)``."""
    wf = MagicMock()
    wf.upload.return_value = MagicMock(
        workflow_id="wf-1", status="accepted", message=None, error=None, accepted=True
    )
    args = Namespace(path="/tmp/wf.zip", name=None, as_json=False)

    rc = _cmd_upload(wf, args)

    assert rc == 0
    wf.upload.assert_called_once()
    _, kwargs = wf.upload.call_args
    # The SDK's ``upload`` method only accepts ``workflow_path`` and
    # ``workflow_name`` — never ``path``.
    assert kwargs.get("workflow_path") == "/tmp/wf.zip"
    assert kwargs.get("workflow_name") is None
    assert "path" not in kwargs


def test_cmd_trigger_uses_workflow_id_kwarg():
    """F-002: CLI must call ``WorkflowClient.trigger(workflow_id=...)``."""
    wf = MagicMock()
    wf.trigger.return_value = MagicMock(execution_id="exec-1", status="queued", error=None)
    args = Namespace(
        workflow_name="literature_review",
        param=["topic=climate"],
        input_file=[],
        project_id=None,
        wait=False,
        as_json=False,
    )

    rc = _cmd_trigger(wf, args)

    assert rc == 0
    wf.trigger.assert_called_once()
    _, kwargs = wf.trigger.call_args
    # The SDK's ``trigger`` method takes ``workflow_id`` (not ``workflow_name``).
    assert kwargs.get("workflow_id") == "literature_review"
    assert "workflow_name" not in kwargs


def test_cmd_trigger_wait_flag_is_forwarded_to_sdk(capsys):
    """``--wait`` is now forwarded to the SDK which polls executions."""
    wf = MagicMock()
    wf.trigger.return_value = MagicMock(execution_id="exec-1", status="succeeded", error=None)
    args = Namespace(
        workflow_name="literature_review",
        param=[],
        input_file=[],
        project_id=None,
        wait=True,
        as_json=False,
    )

    rc = _cmd_trigger(wf, args)

    assert rc == 0
    _, kwargs = wf.trigger.call_args
    # Gateway-backed status/results endpoints now exist, so wait=True is
    # forwarded and the SDK polls until terminal.
    assert kwargs.get("wait") is True
    captured = capsys.readouterr()
    assert "not supported" not in captured.err


def test_cmd_trigger_params_json_object_is_forwarded():
    """--params-json passes the same JSON object the Studio view sends."""
    wf = MagicMock()
    wf.trigger.return_value = MagicMock(execution_id="exec-2", status="queued", error=None)
    args = Namespace(
        workflow_name="literature_review",
        param=["limit=10"],
        params_json='{"topic": "climate", "limit": 5}',
        params_file=None,
        input_file=[],
        project_id=None,
        wait=False,
        as_json=False,
    )

    rc = _cmd_trigger(wf, args)

    assert rc == 0
    _, kwargs = wf.trigger.call_args
    # JSON object first, then --param KEY=VALUE overrides on top.
    assert kwargs.get("parameters") == {"topic": "climate", "limit": "10"}


def test_cmd_trigger_params_file_is_loaded(tmp_path):
    wf = MagicMock()
    wf.trigger.return_value = MagicMock(execution_id="exec-3", status="queued", error=None)
    (tmp_path / "params.json").write_text('{"a": 1}', encoding="utf-8")
    args = Namespace(
        workflow_name="literature_review",
        param=[],
        params_json=None,
        params_file=str(tmp_path / "params.json"),
        input_file=[],
        project_id=None,
        wait=False,
        as_json=False,
    )

    rc = _cmd_trigger(wf, args)

    assert rc == 0
    _, kwargs = wf.trigger.call_args
    assert kwargs.get("parameters") == {"a": 1}


def test_cmd_trigger_rejects_invalid_params_json(capsys):
    wf = MagicMock()
    args = Namespace(
        workflow_name="literature_review",
        param=[],
        params_json="not-json",
        params_file=None,
        input_file=[],
        project_id=None,
        wait=False,
        as_json=False,
    )

    rc = _cmd_trigger(wf, args)

    assert rc == 2
    wf.trigger.assert_not_called()


def test_cmd_run_uploads_then_triggers_with_definition():
    """run = the CLI counterpart of the Studio runWorkflow, plus definition upload."""
    wf = MagicMock()
    wf.upload.return_value = MagicMock(
        workflow_id="wf-run", status="accepted", message=None, error=None, accepted=True
    )
    wf.trigger.return_value = MagicMock(execution_id="exec-4", status="running", error=None)
    args = Namespace(
        path="/tmp/wf_dir",
        name=None,
        param=[],
        params_json='{"threshold": 0.8}',
        params_file=None,
        input_file=["s3://bucket/scan.tif"],
        project_id="proj-1",
        wait=True,
        as_json=False,
    )

    rc = _cmd_run(wf, args)

    assert rc == 0
    _, up_kwargs = wf.upload.call_args
    assert up_kwargs.get("workflow_path") == "/tmp/wf_dir"
    assert up_kwargs.get("workflow_name") is None
    _, tr_kwargs = wf.trigger.call_args
    assert tr_kwargs.get("workflow_id") == "wf-run"
    assert tr_kwargs.get("parameters") == {"threshold": 0.8}
    assert tr_kwargs.get("input_files") == ["s3://bucket/scan.tif"]
    assert tr_kwargs.get("project_id") == "proj-1"
    assert tr_kwargs.get("wait") is True


def test_cmd_run_stops_when_upload_is_not_accepted(capsys):
    wf = MagicMock()
    wf.upload.return_value = MagicMock(
        workflow_id="wf-run",
        status="rejected",
        message="bad bundle",
        error="lint error",
        accepted=False,
    )
    args = Namespace(
        path="/tmp/wf_dir",
        name=None,
        param=[],
        params_json=None,
        params_file=None,
        input_file=[],
        project_id=None,
        wait=False,
        as_json=False,
    )

    rc = _cmd_run(wf, args)

    assert rc == 1
    wf.trigger.assert_not_called()
    captured = capsys.readouterr()
    assert "lint error" in captured.err


@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        (
            [
                "--select",
                "s3://media/one.mp4",
                "--select",
                "s3://media/two.MP4",
            ],
            {"videos": ["s3://media/one.mp4", "s3://media/two.MP4"]},
        ),
    ],
    ids=["refs"],
)
def test_cmd_run_applies_local_selection(tmp_path, argv, expected):
    wf = _run_workflow()
    selection = {"param": "videos", "form": "refs", "accept": [".mp4"]}
    args = _run_selection_args(tmp_path, selection, argv)

    rc = _cmd_run(wf, args)

    assert rc == 0
    wf.upload.assert_called_once_with(workflow_path=str(tmp_path), workflow_name=None)
    assert wf.trigger.call_args.kwargs["parameters"] == expected


def test_cmd_run_selection_error_stops_before_upload_and_trigger(tmp_path, capsys, monkeypatch):
    wf = _run_workflow()
    monkeypatch.setattr(workflow_cli.workflow_setup, "FilesClient", lambda: wf._parent.files)
    selection = {"param": "videos", "form": "refs", "accept": [".mp4"]}
    data = tmp_path / "clip.txt"
    data.write_text("not a selected video", encoding="utf-8")
    args = _run_selection_args(
        tmp_path,
        selection,
        ["--select", "s3://media/one.txt", "--data", f"videos={data}", "-p", "bucket=media"],
    )

    rc = _cmd_run(wf, args)

    assert rc == 2
    wf._parent.files.upload_file.assert_not_called()
    wf.upload.assert_not_called()
    wf.trigger.assert_not_called()
    assert "selected object extension is not accepted" in capsys.readouterr().err


def test_status_json_additive(capsys):
    """Slice 5c: ``status --json`` keeps every key it printed before (the
    ``_status_to_dict`` contract) and only adds ``steps`` and ``serving``;
    the CLI reads status and record from one ``status_with_detail`` GET."""
    status = WorkflowStatus(execution_id="exec-1", workflow_name="wf", status="running")
    wf = MagicMock()
    wf.status_with_detail.return_value = (status, {"execution_id": "exec-1"})

    rc = _cmd_status(wf, Namespace(execution_id="exec-1", as_json=True))

    payload = json.loads(capsys.readouterr().out)
    assert rc == 0
    old = json.loads(json.dumps(_status_to_dict(status), default=str))
    assert old.items() <= payload.items()
    assert set(payload) - set(old) == {"steps", "serving"}
    assert payload["serving"] is None
    wf.status.assert_not_called()
    wf.get_execution_detail.assert_not_called()
