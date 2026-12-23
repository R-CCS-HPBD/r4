"""`r4 workflow outputs <id>` — the server-built outputs manifest (ADR-115 D-4)."""

from __future__ import annotations

import json
import shlex
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from r4._cli.workflow import WorkflowCommand, _cmd_outputs
from r4.workflows import WorkflowClient

GW = "https://gw.example"
MANIFEST = {
    "execution_id": "wf-1",
    "execution_status": "succeeded",
    "outputs_source": "run_record",
    "outputs": [
        {
            "step": "detect",
            "bucket": "project-output",
            "key": "runs/wf-1/detect/clip.mp4",
            "size": 42,
            "provenance": {"source_kind": "step_output", "sha256": "abc123"},
            "playback_candidates": [
                {
                    "bucket": "project-output",
                    "key": "runs/wf-1/detect/clip.mp4",
                    "kind": "original",
                },
                {
                    "bucket": "project-output",
                    "key": "runs/wf-1/detect/clip.webm",
                    "kind": "review",
                },
            ],
            "evidence_keys": ["runs/wf-1/detect/metrics.json"],
        }
    ],
}


def _parse(*argv: str):
    parser = ArgumentParser()
    WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", *argv])


def test_client_requests_the_outputs_url_and_returns_the_server_object():
    http = MagicMock()
    http.get.return_value = MANIFEST
    parent = SimpleNamespace(
        http=http,
        config=SimpleNamespace(gateway_url=GW, timeout=17),
    )

    assert WorkflowClient(parent).get_outputs("wf-1") is MANIFEST
    http.get.assert_called_once_with(
        f"{GW}/gw/workflows/executions/wf-1/outputs",
        timeout=17,
    )


def test_outputs_parser_dispatch_and_json_payload(capsys):
    args = _parse("outputs", "wf-1", "--json")
    assert args.workflow_command == "outputs"
    assert (args.execution_id, args.as_json) == ("wf-1", True)

    with patch("r4._cli._helpers._preflight_check"), patch("r4.client.Client") as client_type:
        workflows = client_type.return_value.workflows
        workflows.get_outputs.return_value = MANIFEST
        assert WorkflowCommand().handle(args) == 0

    workflows.get_outputs.assert_called_once_with("wf-1")
    assert json.loads(capsys.readouterr().out) == MANIFEST


def test_outputs_human_output_is_deterministic_and_complete(capsys):
    workflows = MagicMock()
    workflows.get_outputs.return_value = MANIFEST
    args = Namespace(execution_id="wf-1", as_json=False)

    assert _cmd_outputs(workflows, args) == 0
    first = capsys.readouterr().out
    assert _cmd_outputs(workflows, args) == 0
    assert first == capsys.readouterr().out
    assert first == (
        "execution : wf-1\n"
        "status    : succeeded\n"
        "source    : run_record\n"
        "\n"
        "[detect] runs/wf-1/detect/clip.mp4\n"
        "  bucket    : project-output\n"
        "  size      : 42\n"
        '  evidence_keys: ["runs/wf-1/detect/metrics.json"]\n'
        "  playback_candidates: "
        '[{"bucket": "project-output", "key": "runs/wf-1/detect/clip.mp4", '
        '"kind": "original"}, {"bucket": "project-output", '
        '"key": "runs/wf-1/detect/clip.webm", "kind": "review"}]\n'
        '  provenance: {"sha256": "abc123", "source_kind": "step_output"}\n'
        "  review: r4 media playable --bucket project-output "
        "--key runs/wf-1/detect/clip.mp4\n"
        "  review: r4 media playable --bucket project-output "
        "--key runs/wf-1/detect/clip.webm\n"
    )


def test_outputs_human_output_quotes_playback_review_commands(capsys):
    bucket = "project output;$(echo unsafe)"
    key = "runs/wf 1/it's $HOME.mp4"
    workflows = MagicMock()
    workflows.get_outputs.return_value = {
        **MANIFEST,
        "outputs": [
            {
                **MANIFEST["outputs"][0],
                "playback_candidates": [{"bucket": bucket, "key": key}],
            }
        ],
    }

    assert _cmd_outputs(workflows, Namespace(execution_id="wf-1", as_json=False)) == 0

    output = capsys.readouterr().out
    assert (
        f"  review: r4 media playable --bucket {shlex.quote(bucket)} --key {shlex.quote(key)}\n"
    ) in output


def test_outputs_human_output_skips_incomplete_playback_review_commands(capsys):
    workflows = MagicMock()
    workflows.get_outputs.return_value = {
        **MANIFEST,
        "outputs": [
            {
                **MANIFEST["outputs"][0],
                "playback_candidates": [
                    {},
                    {"bucket": "bucket"},
                    {"key": "key"},
                    {"bucket": "", "key": "key"},
                    {"bucket": "bucket", "key": ""},
                    {"bucket": None, "key": "key"},
                    {"bucket": "bucket", "key": 42},
                    {"bucket": "bucket", "key": "key"},
                ],
            }
        ],
    }

    assert _cmd_outputs(workflows, Namespace(execution_id="wf-1", as_json=False)) == 0

    output = capsys.readouterr().out
    assert output.count("  review: r4 media playable") == 1
    assert "  review: r4 media playable --bucket bucket --key key\n" in output


def test_outputs_human_output_handles_an_empty_manifest(capsys):
    workflows = MagicMock()
    workflows.get_outputs.return_value = {
        "execution_id": "wf-empty",
        "execution_status": "running",
        "outputs_source": "run_record",
        "outputs": [],
    }

    assert _cmd_outputs(workflows, Namespace(execution_id="wf-empty", as_json=False)) == 0
    assert capsys.readouterr().out == (
        "execution : wf-empty\nstatus    : running\nsource    : run_record\nNo outputs.\n"
    )


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
@pytest.mark.parametrize(
    ("manifest", "diagnostic"),
    [
        (
            ["not-an-object"],
            "Error: malformed workflow outputs manifest: expected an object\n",
        ),
        (
            {"outputs": {"not": "a-list"}},
            "Error: malformed workflow outputs manifest: 'outputs' must be a list\n",
        ),
        (
            {
                "execution_id": "wf-1",
                "execution_status": "succeeded",
                "outputs_source": "run_record",
                "outputs": [MANIFEST["outputs"][0], "not-an-object"],
            },
            "Error: malformed workflow outputs manifest: output rows must be objects\n",
        ),
        (
            {
                **MANIFEST,
                "outputs": [
                    {**MANIFEST["outputs"][0], "playback_candidates": None},
                ],
            },
            "Error: malformed workflow outputs manifest: 'playback_candidates' must be a list\n",
        ),
        (
            {
                **MANIFEST,
                "outputs": [
                    {**MANIFEST["outputs"][0], "playback_candidates": "not-a-list"},
                ],
            },
            "Error: malformed workflow outputs manifest: 'playback_candidates' must be a list\n",
        ),
        (
            {
                **MANIFEST,
                "outputs": [
                    {
                        **MANIFEST["outputs"][0],
                        "playback_candidates": ["not-an-object"],
                    },
                ],
            },
            "Error: malformed workflow outputs manifest: playback candidates must be objects\n",
        ),
    ],
    ids=[
        "non-object-manifest",
        "non-list-outputs",
        "non-object-output-row",
        "null-playback-candidates",
        "non-list-playback-candidates",
        "non-object-playback-candidate",
    ],
)
def test_outputs_rejects_malformed_manifests_without_partial_output(
    capsys, manifest, diagnostic, as_json
):
    workflows = MagicMock()
    workflows.get_outputs.return_value = manifest

    assert _cmd_outputs(workflows, Namespace(execution_id="wf-1", as_json=as_json)) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == diagnostic
    workflows.get_outputs.assert_called_once_with("wf-1")
