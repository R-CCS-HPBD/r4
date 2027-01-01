"""Offline pins for the ADR-115 D-8 ``r4 media playable`` client slice."""

from __future__ import annotations

import json
from argparse import Namespace
from copy import deepcopy

import pytest

from r4._cli.media import cmd_media
from r4.errors import APIError, R4ConnectionError


class _FakeClient:
    def __init__(self, payload=None, *, prefix="/gw", error=None):
        self.payload = payload
        self._api_prefix = prefix
        self.error = error
        self.calls = []

    def get(self, path, *, params):
        self.calls.append((path, params))
        if self.error is not None:
            raise self.error
        return self.payload


def _args(**overrides):
    values = {
        "media_command": "playable",
        "bucket": "project-output",
        "key": "runs/run-1/source.hevc.mp4",
        "as_json": False,
    }
    values.update(overrides)
    return Namespace(**values)


def _wire(monkeypatch, client):
    monkeypatch.setattr("r4.client.Client", lambda: client)


def _playable_payload():
    return {
        "status": "playable",
        "derivative": {
            "bucket": "project-output",
            "key": "runs/run-1/source.h264.mp4",
            "content_type": "video/mp4",
            "sha256": "abc123",
        },
    }


def test_media_is_registered_and_parses_through_top_level_dispatch():
    from r4.cli import (
        _DISPATCH_MODULES,
        _PRE_REGISTER_COMMANDS,
        _PRE_REGISTER_MODULES,
        _build_parser,
    )

    assert "media" in _PRE_REGISTER_MODULES
    assert "media" in _PRE_REGISTER_COMMANDS
    assert "media" in _DISPATCH_MODULES

    args = _build_parser().parse_args(
        ["media", "playable", "--bucket", "project-output", "--key", "clip.mp4", "--json"]
    )
    assert args.command == "media"
    assert args.media_command == "playable"
    assert (args.bucket, args.key, args.as_json) == ("project-output", "clip.mp4", True)


def test_media_dispatches_through_the_real_cli(monkeypatch, capsys):
    import sys

    from r4.cli import main

    client = _FakeClient(_playable_payload())
    _wire(monkeypatch, client)
    monkeypatch.setattr(
        sys,
        "argv",
        ["r4", "media", "playable", "--bucket", "project-output", "--key", "clip.mp4"],
    )

    with pytest.raises(SystemExit) as exc_info:
        main()

    assert exc_info.value.code == 0
    assert client.calls[0][0] == "/gw/media/playable"
    assert "Playable derivative:" in capsys.readouterr().out


@pytest.mark.parametrize(
    "argv",
    [
        ["media", "playable", "--key", "clip.mp4"],
        ["media", "playable", "--bucket", "project-output"],
    ],
    ids=["missing-bucket", "missing-key"],
)
def test_playable_requires_bucket_and_key(argv, capsys):
    from r4.cli import _build_parser

    with pytest.raises(SystemExit) as exc_info:
        _build_parser().parse_args(argv)

    assert exc_info.value.code == 2
    assert "required" in capsys.readouterr().err


@pytest.mark.parametrize("prefix", ["/gw", "/umrs"])
def test_playable_uses_lookup_prefix_but_gateway_review_url(monkeypatch, capsys, prefix):
    client = _FakeClient(_playable_payload(), prefix=prefix)
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 0

    assert client.calls == [
        (
            f"{prefix}/media/playable",
            {"bucket": "project-output", "key": "runs/run-1/source.hevc.mp4"},
        )
    ]
    out = capsys.readouterr().out
    assert "Playable derivative:" in out
    assert "runs/run-1/source.h264.mp4" in out
    assert "video/mp4" in out
    assert "abc123" in out
    assert (
        "  review_url: /gw/files/download/runs/run-1/source.h264.mp4"
        "?bucket=project-output&disposition=inline\n"
    ) in out


def test_playable_human_output_prints_nested_review_url(monkeypatch, capsys):
    client = _FakeClient(_playable_payload())
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 0

    assert capsys.readouterr().out == (
        "Requested source:\n"
        "  bucket: project-output\n"
        "  key: runs/run-1/source.hevc.mp4\n"
        "Playable derivative:\n"
        "  bucket: project-output\n"
        "  key: runs/run-1/source.h264.mp4\n"
        "  content_type: video/mp4\n"
        "  sha256: abc123\n"
        "  review_url: /gw/files/download/runs/run-1/source.h264.mp4"
        "?bucket=project-output&disposition=inline\n"
    )


def test_playable_human_output_identifies_requested_source(monkeypatch, capsys):
    client = _FakeClient(_playable_payload())
    _wire(monkeypatch, client)

    assert cmd_media(_args(bucket="requested-bucket", key="requested/source.mov")) == 0

    captured = capsys.readouterr()
    assert captured.out.startswith(
        "Requested source:\n"
        "  bucket: requested-bucket\n"
        "  key: requested/source.mov\n"
        "Playable derivative:\n"
    )
    assert "  bucket: project-output\n" in captured.out
    assert "  key: runs/run-1/source.h264.mp4\n" in captured.out
    assert "  content_type: video/mp4\n" in captured.out
    assert "  sha256: abc123\n" in captured.out
    assert (
        "  review_url: /gw/files/download/runs/run-1/source.h264.mp4"
        "?bucket=project-output&disposition=inline\n"
    ) in captured.out
    assert captured.err == ""


def test_playable_review_url_preserves_execution_identity(monkeypatch, capsys):
    from r4.cli import _build_parser

    execution_id = "run/execution 1?#"
    argv = [
        "media",
        "playable",
        "--bucket",
        "project-output",
        "--key",
        "runs/run-1/source.hevc.mp4",
        "--execution-id",
        execution_id,
    ]
    expected_url = (
        "/gw/files/download/runs/run-1/source.h264.mp4"
        "?bucket=project-output&disposition=inline"
        "&execution_id=run%2Fexecution%201%3F%23"
    )
    payload = _playable_payload()
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    json_args = _build_parser().parse_args([*argv, "--json"])
    assert cmd_media(json_args) == 0
    assert json.loads(capsys.readouterr().out) == {
        **payload,
        "review_url": expected_url,
    }

    human_args = _build_parser().parse_args(argv)
    assert cmd_media(human_args) == 0
    assert f"  review_url: {expected_url}\n" in capsys.readouterr().out
    assert client.calls == [
        ("/gw/media/playable", {"bucket": "project-output", "key": "runs/run-1/source.hevc.mp4"}),
        ("/gw/media/playable", {"bucket": "project-output", "key": "runs/run-1/source.hevc.mp4"}),
    ]


def test_playable_review_url_escapes_key_and_bucket(monkeypatch, capsys):
    payload = _playable_payload()
    payload["derivative"]["bucket"] = "project output+review&draft"
    payload["derivative"]["key"] = "runs/run 1/review #1?draft=true&x=100%.mp4"
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 0

    assert (
        "  review_url: /gw/files/download/runs/run%201/"
        "review%20%231%3Fdraft%3Dtrue%26x%3D100%25.mp4"
        "?bucket=project+output%2Breview%26draft&disposition=inline\n"
    ) in capsys.readouterr().out


def test_playable_json_emits_the_returned_payload(monkeypatch, capsys):
    payload = _playable_payload()
    payload["verification"] = {"manifest_sha256": "def456"}
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    assert cmd_media(_args(as_json=True)) == 0

    assert json.loads(capsys.readouterr().out) == {
        **payload,
        "review_url": (
            "/gw/files/download/runs/run-1/source.h264.mp4?bucket=project-output&disposition=inline"
        ),
    }


def test_playable_json_includes_review_url(monkeypatch, capsys):
    payload = _playable_payload()
    payload["derivative"]["bucket"] = "project output+review&draft"
    payload["derivative"]["key"] = "runs/run 1/review #1?draft=true&x=100%.mp4"
    original = deepcopy(payload)
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    assert cmd_media(_args(as_json=True)) == 0

    assert json.loads(capsys.readouterr().out) == {
        **original,
        "review_url": (
            "/gw/files/download/runs/run%201/"
            "review%20%231%3Fdraft%3Dtrue%26x%3D100%25.mp4"
            "?bucket=project+output%2Breview%26draft&disposition=inline"
        ),
    }
    assert payload == original


def test_not_playable_reports_the_typed_reason(monkeypatch, capsys):
    client = _FakeClient({"status": "not_playable", "reason": "no_verified_derivative"})
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 0

    captured = capsys.readouterr()
    assert captured.out == "Not playable: no_verified_derivative\n"
    assert "review_url" not in captured.out
    assert captured.err == ""


def test_boolean_response_forms_are_rendered(monkeypatch, capsys):
    playable = _playable_payload()
    playable.pop("status")
    playable["playable"] = True
    client = _FakeClient(playable)
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 0
    assert "Playable derivative:" in capsys.readouterr().out

    client.payload = {"playable": False, "reason_code": "derivative_not_verified"}
    assert cmd_media(_args()) == 0
    captured = capsys.readouterr()
    assert captured.out == "Not playable: derivative_not_verified\n"
    assert "review_url" not in captured.out


def test_response_without_playable_status_is_a_concise_failure(monkeypatch, capsys):
    client = _FakeClient({"status": "unknown"})
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "Media playable lookup failed: response has no playable status.\n"


def test_playable_json_rejects_missing_derivative(monkeypatch, capsys):
    payload = _playable_payload()
    del payload["derivative"]["key"]
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    assert cmd_media(_args(as_json=True)) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "Media playable lookup failed: response has no derivative key.\n"
    assert "review_url" not in captured.out


def test_response_without_a_derivative_is_a_concise_failure(monkeypatch, capsys):
    client = _FakeClient({"status": "playable"})
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "Media playable lookup failed: response has no derivative key.\n"


@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
@pytest.mark.parametrize(
    "payload",
    [[], None, "playable", 1, True],
    ids=["list", "null", "string", "number", "boolean"],
)
def test_non_object_responses_are_concise_failures(monkeypatch, capsys, payload, as_json):
    client = _FakeClient(payload)
    _wire(monkeypatch, client)

    assert cmd_media(_args(as_json=as_json)) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "Media playable lookup failed: response is not a JSON object.\n"
    assert "Traceback" not in captured.err


@pytest.mark.parametrize(
    "error",
    [
        R4ConnectionError("connection refused"),
        APIError("service unavailable", status_code=503),
    ],
    ids=["transport", "http"],
)
def test_request_failures_are_concise_and_nonzero(monkeypatch, capsys, error):
    client = _FakeClient(error=error)
    _wire(monkeypatch, client)

    assert cmd_media(_args()) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == f"Media playable lookup failed: {error}\n"
    assert "Traceback" not in captured.err
