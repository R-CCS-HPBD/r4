"""Focused tests for the synchronous chat/fast Ops Watch probes."""

from __future__ import annotations

import json

import pytest

from tools.ops_watch_probes import (
    MAX_BODY_BYTES,
    MAX_DETAIL_CHARS,
    ROLES,
    ProbeError,
    ProbeResult,
    request_json,
    run_probe,
)

SECRET_MARKER = "private-marker-do-not-echo"


def _tool_response(
    *,
    name: str = "report_status",
    arguments: str = '{"status":"ready"}',
    tool_type: str = "function",
) -> dict:
    return {
        "choices": [
            {
                "message": {
                    "role": "assistant",
                    "tool_calls": [
                        {"type": tool_type, "function": {"name": name, "arguments": arguments}}
                    ],
                }
            }
        ]
    }


def _reply(response: dict) -> tuple[int, str]:
    return 200, json.dumps(response)


def _static_transport(response):
    return lambda *_args: response


def _oversized_tool_reply() -> str:
    response = _tool_response()
    response["padding"] = "x" * MAX_BODY_BYTES
    return json.dumps(response)


def _assert_forced_tool_payload(payload: dict, model: str) -> None:
    assert payload["model"] == model
    assert payload["tool_choice"] == "required"
    assert len(payload["tools"]) == 1
    function = payload["tools"][0]["function"]
    assert function["name"] == "report_status"
    assert function["parameters"]["required"] == ["status"]


@pytest.mark.parametrize("role", ROLES)
def test_chat_and_fast_require_the_forced_tool_call(role: str) -> None:
    assert ROLES == ("chat", "fast")
    requests = []

    def transport(path, payload, timeout):
        requests.append((path, payload, timeout))
        return _reply(_tool_response())

    result = run_probe(role, f"{role}-model", transport)
    assert (result.ok, result.error, result.role, result.model) == (
        True,
        "",
        role,
        f"{role}-model",
    )
    assert len(requests) == 1
    path, payload, timeout = requests[0]
    assert (path, timeout) == ("/v1/chat/completions", 10.0)
    _assert_forced_tool_payload(payload, f"{role}-model")

    bad_responses = (
        {"choices": [{"message": {"content": "ready"}}]},
        _tool_response(name="not_the_probe"),
        _tool_response(tool_type="custom"),
        _tool_response(arguments="not-json"),
        _tool_response(arguments='{"status":"not_ready"}'),
    )
    for response in bad_responses:
        failed = run_probe(role, "model", _static_transport(_reply(response)))
        assert not failed.ok, (role, response)
        assert failed.error and failed.detail


def _assert_bounded_failure(result: ProbeResult) -> None:
    assert (result.ok, result.role, result.model) == (False, "chat", "model")
    assert result.error and result.detail
    assert len(result.detail) <= MAX_DETAIL_CHARS
    assert SECRET_MARKER not in str(result.as_dict())
    assert "x" * 100 not in result.detail


@pytest.mark.parametrize(
    ("exception", "error"),
    [
        (TimeoutError(SECRET_MARKER), "timeout"),
        (RuntimeError(SECRET_MARKER), "transport_error"),
        (ProbeError("transport", SECRET_MARKER), "transport_error"),
    ],
    ids=["timeout", "runtime-error", "transport-probe-error"],
)
def test_transport_exceptions_are_bounded_and_do_not_echo(exception, error) -> None:
    def transport(_path, _payload, _timeout):
        raise exception

    result = run_probe("chat", "model", transport)
    _assert_bounded_failure(result)
    assert result.error == error


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (503, SECRET_MARKER, "bad_status"),
        (200, f"{{not json {SECRET_MARKER}", "malformed_answer"),
        (200, _oversized_tool_reply(), "answer_too_large"),
    ],
    ids=["non-200", "malformed-json", "oversized-body"],
)
def test_response_failures_are_bounded_and_do_not_echo(status, body, error) -> None:
    result = run_probe("chat", "model", _static_transport((status, body)))
    _assert_bounded_failure(result)
    assert result.error == error


def test_unknown_roles_fail_before_transport() -> None:
    calls = []

    def transport(*args):
        calls.append(args)
        return _reply(_tool_response())

    for role in ("decision", "vision", "ocr", "embed", "rerank", "CHAT"):
        result = run_probe(role, "model", transport)
        assert not result.ok
        assert result.error == "unknown_role"
        assert role in result.detail
    assert calls == []


def test_request_json_enforces_object_and_size_rules() -> None:
    def transport(_path, _payload, _timeout):
        return 200, '{"ready":true}'

    assert request_json(transport, "/probe", {}, 1.0) == {"ready": True}
    for body in ("[]", "null"):
        with pytest.raises(ProbeError) as raised:
            request_json(_static_transport((200, body)), "/probe", {}, 1.0)
        assert raised.value.error == "malformed_answer"
        assert len(raised.value.detail) <= MAX_DETAIL_CHARS


def test_absent_multiple_and_non_object_tool_calls_never_pass() -> None:
    responses = (
        {},
        {"choices": []},
        {"choices": [{"message": {"tool_calls": []}}]},
        {"choices": [{"message": {"tool_calls": [{}, {}]}}]},
    )
    for response in responses:
        result = run_probe("chat", "model", _static_transport(_reply(response)))
        assert not result.ok
    with pytest.raises(ProbeError, match="JSON root"):
        request_json(lambda *_args: (200, '"ready"'), "/probe", {}, 1.0)
