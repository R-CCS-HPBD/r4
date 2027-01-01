"""Contract tests for model certification evidence reads and writes."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from unittest.mock import MagicMock, call

import httpx
import pytest

from r4._cli import model as model_cli
from r4.config import Config
from r4.errors import APIError
from r4.models import ModelClient


def _evidence() -> dict:
    return {
        "launcher_fingerprint": "launcher-sha256",
        "sif_version": "v4",
        "sif_sha256": "abc123",
        "certified_config": {"tool_call_parser": "glm47"},
        "smoke_test_passed": True,
        "smoke_test_duration_ms": 123.5,
        "smoke_test_output_hash": "0123456789abcdef",
        "smoke_test_prompt": "What is 2+2?",
        "smoke_test_messages": [{"role": "assistant", "content": "4"}],
        "tester": "operator",
        "notes": "Recorded from an external smoke-test run",
    }


def _parse_certify(*arguments: str) -> Namespace:
    parser = ArgumentParser()
    model_cli.ModelCommand().register(parser.add_subparsers())
    return parser.parse_args(["model", "certify", *arguments])


def _parse_invalidate_certification(*arguments: str) -> Namespace:
    parser = ArgumentParser()
    model_cli.ModelCommand().register(parser.add_subparsers())
    return parser.parse_args(["model", "invalidate-certification", *arguments])


def _parse_certifications(*arguments: str) -> Namespace:
    parser = ArgumentParser()
    model_cli.ModelCommand().register(parser.add_subparsers())
    return parser.parse_args(["model", "certifications", *arguments])


def test_model_certify_posts_evidence_and_prints_certificate(monkeypatch, capsys) -> None:
    evidence = _evidence()
    seen: dict[str, object] = {}

    def post(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["payload"] = json.loads(request.content)
        seen["headers"] = request.headers
        return httpx.Response(201, json={"cert_id": "cert-recorded", **evidence})

    client = ModelClient(
        config=Config(
            gateway_url="http://gateway.test:8080",
            api_key="test-key",
            project_id="project-test",
            umrs_username="admin-test",
        )
    )
    client._is_umrs_direct = False
    http = MagicMock()
    http.post.side_effect = lambda url, **kwargs: post(
        httpx.Request("POST", url, json=kwargs["json_body"], headers=client._build_headers())
    ).json()
    client._http_core = http

    certificate = client.record_certification("model-test", evidence)

    assert certificate["cert_id"] == "cert-recorded"
    assert seen["url"] == "http://gateway.test:8080/gw/models/model-test/certifications"
    assert seen["payload"] == evidence
    headers = seen["headers"]
    assert headers["authorization"] == "Bearer test-key"
    assert headers["x-project-id"] == "project-test"
    assert headers["x-user-id"] == "admin-test"

    recorder = MagicMock(return_value={"cert_id": "cert-cli"})
    monkeypatch.setattr("r4.models.ModelClient.record_certification", recorder)
    args = _parse_certify(
        "model-test",
        "--passed",
        "--launcher-fingerprint",
        evidence["launcher_fingerprint"],
        "--sif-version",
        evidence["sif_version"],
        "--sif-sha256",
        evidence["sif_sha256"],
        "--certified-config",
        json.dumps(evidence["certified_config"]),
        "--smoke-test-duration-ms",
        str(evidence["smoke_test_duration_ms"]),
        "--smoke-test-output-hash",
        evidence["smoke_test_output_hash"],
        "--smoke-test-prompt",
        evidence["smoke_test_prompt"],
        "--smoke-test-messages",
        json.dumps(evidence["smoke_test_messages"]),
        "--tester",
        evidence["tester"],
        "--notes",
        evidence["notes"],
    )

    assert model_cli.cmd_model(args) == 0
    recorder.assert_called_once_with("model-test", evidence)
    assert "cert-cli" in capsys.readouterr().out


def test_model_certify_api_error_is_not_a_success(monkeypatch, capsys) -> None:
    recorder = MagicMock(side_effect=APIError("Forbidden", status_code=403))
    monkeypatch.setattr("r4.models.ModelClient.record_certification", recorder)
    args = _parse_certify("model-test", "--failed")

    assert model_cli.cmd_model(args) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Forbidden" in captured.err
    assert "cert-" not in captured.out


def test_model_certify_rejects_non_object_json_evidence() -> None:
    with pytest.raises(SystemExit) as exc:
        _parse_certify("model-test", "--passed", "--certified-config", "[]")
    assert exc.value.code == 2


def test_model_invalidate_certification_posts_reason(monkeypatch, capsys) -> None:
    record = {
        "cert_id": "cert-stale",
        "model_id": "model-test",
        "invalidated_at": "2026-12-25T12:00:00Z",
        "invalidated_reason": "Superseded by fresh evidence",
    }
    client = ModelClient(config=Config(gateway_url="http://gateway.test:8080"))
    client._is_umrs_direct = False
    http = MagicMock()
    http.post.return_value = record
    client._http_core = http
    monkeypatch.setattr("r4.models.ModelClient", lambda: client)
    args = _parse_invalidate_certification(
        "model-test",
        "cert-stale",
        "--reason",
        "Superseded by fresh evidence",
    )

    assert model_cli.cmd_model(args) == 0
    http.post.assert_called_once_with(
        "http://gateway.test:8080/gw/models/model-test/certifications/cert-stale/invalidate",
        json_body={"reason": "Superseded by fresh evidence"},
        timeout=30,
    )
    assert json.loads(capsys.readouterr().out) == record


@pytest.mark.parametrize("reason", ["", "   "])
def test_model_invalidate_certification_rejects_blank_reason(monkeypatch, reason) -> None:
    constructor = MagicMock()
    preflight = MagicMock()
    monkeypatch.setattr("r4.models.ModelClient", constructor)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", preflight)

    args = _parse_invalidate_certification("model-test", "cert-stale", "--reason", reason)
    assert model_cli.ModelCommand().handle(args) == 1
    preflight.assert_not_called()
    constructor.assert_not_called()


def test_model_invalidate_certification_api_error_is_not_a_success(monkeypatch, capsys) -> None:
    invalidator = MagicMock(side_effect=APIError("Forbidden", status_code=403))
    monkeypatch.setattr("r4.models.ModelClient.invalidate_certification", invalidator)
    args = _parse_invalidate_certification("model-test", "cert-stale", "--reason", "Stale evidence")

    assert model_cli.cmd_model(args) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Forbidden" in captured.err


def _history_json_list(http: MagicMock, record: dict, capsys) -> None:
    http.get.return_value = [record]
    args = _parse_certifications("model-test", "--limit", "2", "--offset", "1", "--json")
    assert model_cli.cmd_model(args) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == [record]
    assert captured.err == ""
    assert http.get.call_args_list == [
        call(
            "http://gateway.test:8080/gw/models/model-test/certifications",
            params={"limit": 2, "offset": 1},
            timeout=30,
        )
    ]


def _history_json_detail(http: MagicMock, record: dict, capsys) -> None:
    http.get.reset_mock()
    http.get.return_value = record
    args = _parse_certifications("model-test", "cert-history", "--json")
    assert model_cli.cmd_model(args) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == record
    assert captured.err == ""
    assert http.get.call_args_list == [
        call(
            "http://gateway.test:8080/gw/models/model-test/certifications/cert-history",
            timeout=30,
        )
    ]


def _history_human_list(http: MagicMock, record: dict, capsys) -> None:
    http.get.reset_mock()
    http.get.return_value = [record]
    args = _parse_certifications("model-test")
    assert (args.limit, args.offset, args.cert_id, args.as_json) == (100, 0, None, False)
    assert model_cli.cmd_model(args) == 0
    captured = capsys.readouterr()
    assert "cert-history" in captured.out
    assert "2026-12-29T01:02:03Z" in captured.out
    assert "Smoke test: PASS" in captured.out
    assert "Invalidated: yes" in captured.out
    assert "Superseded by a newer smoke test" in captured.out
    assert http.get.call_args_list == [
        call(
            "http://gateway.test:8080/gw/models/model-test/certifications",
            params={"limit": 100, "offset": 0},
            timeout=30,
        )
    ]


def _history_human_detail(http: MagicMock, record: dict, capsys) -> None:
    http.get.reset_mock()
    http.get.return_value = record
    args = _parse_certifications("model-test", "cert-history")
    assert model_cli.cmd_model(args) == 0
    captured = capsys.readouterr()
    assert "launcher_fingerprint: launcher-sha256" in captured.out
    assert "certified_config" in captured.out
    assert "smoke_test_messages" in captured.out
    assert "What is 2+2?" in captured.out
    assert "invalidated_reason: Superseded by a newer smoke test" in captured.out


def _history_empty(http: MagicMock, capsys) -> None:
    http.get.reset_mock()
    http.get.return_value = []
    args = _parse_certifications("model-test")
    assert model_cli.cmd_model(args) == 0
    captured = capsys.readouterr()
    assert "No certifications found for model 'model-test'." in captured.out
    assert captured.err == ""


def test_model_certification_history_reads(monkeypatch, capsys) -> None:
    record = {
        "cert_id": "cert-history",
        "model_id": "model-test",
        "model_name": "model-test-name",
        **_evidence(),
        "certified_at": "2026-12-29T01:02:03Z",
        "invalidated_at": "2026-12-29T02:03:04Z",
        "invalidated_reason": "Superseded by a newer smoke test",
    }
    client = ModelClient(config=Config(gateway_url="http://gateway.test:8080"))
    client._is_umrs_direct = False
    http = MagicMock()
    client._http_core = http
    monkeypatch.setattr("r4.models.ModelClient", lambda: client)

    _history_json_list(http, record, capsys)
    _history_json_detail(http, record, capsys)
    _history_human_list(http, record, capsys)
    _history_human_detail(http, record, capsys)
    _history_empty(http, capsys)


def test_model_certification_history_api_error_is_not_a_success(monkeypatch, capsys) -> None:
    reader = MagicMock(side_effect=APIError("Certification not found", status_code=404))
    monkeypatch.setattr("r4.models.ModelClient.get_certification", reader)
    args = _parse_certifications("model-test", "cert-missing")

    assert model_cli.cmd_model(args) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Certification not found" in captured.err
    reader.assert_called_once_with("model-test", "cert-missing")
