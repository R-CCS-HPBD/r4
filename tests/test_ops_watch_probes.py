"""Focused tests for the synchronous Ops Watch role probes."""

from __future__ import annotations

import copy
import json
from pathlib import Path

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
FIXTURE_DIR = Path(__file__).parents[1] / "r4" / "tests" / "fixtures"
GOLDEN_PATH = FIXTURE_DIR / "nimble_golden_prompts.json"
EXPECTATIONS_PATH = FIXTURE_DIR / "ops_watch_decision.json"
GOLDEN = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
EXPECTATIONS = json.loads(EXPECTATIONS_PATH.read_text(encoding="utf-8"))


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


@pytest.mark.parametrize("role", ("chat", "fast"))
def test_chat_and_fast_require_the_forced_tool_call(role: str) -> None:
    assert ROLES == ("chat", "fast", "decision")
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

    for role in ("vision", "ocr", "embed", "rerank", "CHAT"):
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


def _golden_field(prompt: str) -> tuple[int, str]:
    for case_index, case in enumerate(GOLDEN["cases"]):
        for field, candidate in case["prompts"].items():
            if candidate == prompt:
                return case_index, field
    raise AssertionError("request prompt is not in the golden fixture")


def _decision_transport(requests: list, transform=None):
    def transport(path, payload, timeout):
        case_index, field = _golden_field(payload["prompt"])
        expected = EXPECTATIONS["cases"][case_index]["fields"][field]
        values = list(expected["candidate_logprobs"])
        if transform is not None:
            values = transform(case_index, field, values)
        top_index = max(range(len(values)), key=values.__getitem__)
        top = {chr(65 + index): value for index, value in enumerate(values)}
        response = {"choices": [{"text": chr(65 + top_index), "logprobs": {"top_logprobs": [top]}}]}
        requests.append((path, payload, timeout))
        return _reply(response)

    return transport


def _flip_kind(kind: str):
    def transform(case_index, field, values):
        question = GOLDEN["cases"][case_index]["questions"][field]
        if question["type"] == kind:
            top = max(range(len(values)), key=values.__getitem__)
            other = 1 if top == 0 else 0
            values[top], values[other] = values[other], values[top]
        return values

    return transform


def _assert_decision_request(path: str, payload: dict, timeout: float) -> None:
    case_index, field = _golden_field(payload["prompt"])
    assert path == "/v1/completions"
    assert timeout == 10.0
    assert payload["max_tokens"] == 1
    assert payload["add_special_tokens"] is False
    assert payload["logprob_token_ids"] == GOLDEN["cases"][case_index]["labels"][field]


def _assert_decision_requests(requests: list) -> None:
    expected_prompts = {prompt for case in GOLDEN["cases"] for prompt in case["prompts"].values()}
    assert len(requests) == 6
    assert {payload["prompt"] for _, payload, _ in requests} == expected_prompts
    for request in requests:
        _assert_decision_request(*request)


def _write_expectations(tmp_path: Path, name: str, expectations: dict) -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(expectations), encoding="utf-8")
    return path


def _assert_bad_expectations(tmp_path: Path) -> None:
    missing = copy.deepcopy(EXPECTATIONS)
    del missing["cases"][0]["fields"]["refund"]
    unknown = copy.deepcopy(EXPECTATIONS)
    unknown["cases"][0]["fields"]["refund"]["expected_option_key"] = "unknown"
    transport = _decision_transport([])
    for name, expectations, error in (
        ("missing.json", missing, "missing_expectations"),
        ("unknown.json", unknown, "unknown_option_key"),
    ):
        path = _write_expectations(tmp_path, name, expectations)
        result = run_probe("decision", "model", transport, expectations_path=path)
        assert not result.ok and result.error == error
        assert len(result.detail) <= MAX_DETAIL_CHARS


def _assert_flipped_answers() -> None:
    for kind in ("noul", "choice", "score"):
        result = run_probe("decision", "model", _decision_transport([], _flip_kind(kind)))
        assert not result.ok and result.error == "answer_mismatch", kind
        assert len(result.detail) <= MAX_DETAIL_CHARS


def _assert_bad_decision_responses(tmp_path: Path) -> None:
    def drift(_case_index, _field, values):
        values[0] += EXPECTATIONS["tolerance"] * 10
        return values

    drifted = run_probe("decision", "model", _decision_transport([], drift))
    absent = run_probe("decision", "model", _static_transport(_reply({"choices": [{"text": "A"}]})))
    malformed = run_probe("decision", "model", _static_transport((200, "{not json")))

    def failed_transport(_path, _payload, _timeout):
        raise TimeoutError(SECRET_MARKER)

    failed = run_probe("decision", "model", failed_transport)
    for result, error in (
        (drifted, "logprob_drift"),
        (absent, "malformed_answer"),
        (malformed, "malformed_answer"),
        (failed, "timeout"),
    ):
        assert not result.ok and result.error == error
        assert len(result.detail) <= MAX_DETAIL_CHARS
        assert SECRET_MARKER not in str(result.as_dict())
    _assert_bad_expectations(tmp_path)


def test_decision_replays_golden_prompts_and_expected_option_keys(tmp_path: Path) -> None:
    requests = []
    result = run_probe("decision", "nimble-model", _decision_transport(requests))
    assert result.ok, result.detail
    assert "6" in result.detail
    _assert_decision_requests(requests)
    _assert_flipped_answers()
    _assert_bad_decision_responses(tmp_path)
