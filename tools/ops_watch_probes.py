"""Fail-closed, transport-injectable role probes for Ops Watch (ADR-106 D-7).

The caller owns HTTP and credentials. This module only builds requests and
validates the synchronous ``(HTTP status, response body)`` values returned by
the injected transport. Decision requests and answers are owned by R4's
existing ``DecisionModel``; this module only adapts its completion client and
checks the raw responses against checked-in expectations.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROLES = ("chat", "fast", "decision")
TOOL_NAME = "report_status"
EXPECTED_ARGUMENTS = {"status": "ready"}
CHAT_COMPLETIONS_PATH = "/v1/chat/completions"
COMPLETIONS_PATH = "/v1/completions"
FIXTURE_DIR = Path(__file__).resolve().parents[1] / "r4" / "tests" / "fixtures"
DEFAULT_GOLDEN_PATH = FIXTURE_DIR / "nimble_golden_prompts.json"
DEFAULT_EXPECTATIONS_PATH = FIXTURE_DIR / "ops_watch_decision.json"
MAX_BODY_BYTES = 64 * 1024
MAX_DETAIL_CHARS = 240

Request = Callable[[str, dict[str, Any], float], tuple[int, str | bytes]]


def _bounded(value: Any, limit: int = MAX_DETAIL_CHARS) -> str:
    return str(value)[:limit]


@dataclass(frozen=True)
class ProbeResult:
    """A small, serializable probe outcome with bounded diagnostic strings."""

    role: str
    model: str
    ok: bool
    error: str = ""
    detail: str = ""

    def as_dict(self) -> dict[str, str | bool]:
        return {
            "role": self.role,
            "model": self.model,
            "ok": self.ok,
            "error": self.error,
            "detail": self.detail,
        }


class ProbeError(Exception):
    """A named, bounded failure that a role entry point can return."""

    def __init__(self, error: str, detail: str):
        self.error = _bounded(error, 64)
        self.detail = _bounded(detail)
        super().__init__(f"{self.error}: {self.detail}")


def _decode_json_object(body: str | bytes) -> dict[str, Any]:
    if not isinstance(body, (str, bytes)):
        raise ProbeError("malformed_answer", "response body is not JSON text")
    try:
        size = len(body) if isinstance(body, bytes) else len(body.encode("utf-8"))
    except UnicodeError as exc:
        raise ProbeError("malformed_answer", "response body is not valid UTF-8") from exc
    if size > MAX_BODY_BYTES:
        raise ProbeError("answer_too_large", "response body exceeds the 64 KiB limit")
    try:
        decoded = json.loads(body)
    except (TypeError, ValueError, RecursionError) as exc:
        raise ProbeError("malformed_answer", "response body is malformed JSON") from exc
    if not isinstance(decoded, dict):
        raise ProbeError("malformed_answer", "response JSON root is not an object")
    return decoded


def request_json(
    request: Request, path: str, payload: dict[str, Any], timeout: float
) -> dict[str, Any]:
    """Make one synchronous request and return its bounded JSON-object body."""

    try:
        response = request(path, payload, timeout)
    except TimeoutError as exc:
        raise ProbeError("timeout", "request timed out") from exc
    except Exception as exc:
        raise ProbeError("transport_error", f"request failed ({type(exc).__name__})") from exc
    try:
        status, body = response
    except (TypeError, ValueError) as exc:
        raise ProbeError("transport_error", "transport returned an invalid response") from exc
    if status != 200:
        detail = (
            f"endpoint returned HTTP {status}"
            if isinstance(status, int)
            else "endpoint returned a non-200 response"
        )
        raise ProbeError("bad_status", detail)
    return _decode_json_object(body)


def _tool_payload(model: str) -> dict[str, Any]:
    return {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": f"Call the tool {TOOL_NAME} with status set to ready.",
            }
        ],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": TOOL_NAME,
                    "description": "Report the status of this service.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "status": {"type": "string", "enum": ["ready", "not_ready"]}
                        },
                        "required": ["status"],
                    },
                },
            }
        ],
        "tool_choice": "required",
        "temperature": 0.0,
        "max_tokens": 1024,
    }


def _response_tool_call(body: dict[str, Any]) -> dict[str, Any]:
    try:
        calls = body["choices"][0]["message"]["tool_calls"]
    except (KeyError, IndexError, TypeError) as exc:
        raise ProbeError("no_tool_call", "response has no assistant tool call") from exc
    if not isinstance(calls, list) or len(calls) != 1:
        raise ProbeError("no_tool_call", "response must contain exactly one tool call")
    call = calls[0]
    if not isinstance(call, dict) or call.get("type") != "function":
        raise ProbeError("malformed_answer", "tool call is not a function call")
    if not isinstance(call.get("function"), dict):
        raise ProbeError("malformed_answer", "tool call has no function object")
    return call["function"]


def _validate_tool_response(body: dict[str, Any]) -> None:
    function = _response_tool_call(body)
    if function.get("name") != TOOL_NAME:
        raise ProbeError("wrong_tool", f"expected the {TOOL_NAME} tool")
    arguments = function.get("arguments")
    if not isinstance(arguments, str):
        raise ProbeError("bad_tool_arguments", "tool arguments are not a JSON string")
    try:
        parsed = json.loads(arguments)
    except (TypeError, ValueError, RecursionError) as exc:
        raise ProbeError("bad_tool_arguments", "tool arguments are malformed JSON") from exc
    if parsed != EXPECTED_ARGUMENTS:
        raise ProbeError("bad_tool_arguments", 'tool arguments must be {"status": "ready"}')


class _DecisionClient:
    """Adapt the collector transport to DecisionModel's completion client."""

    def __init__(self, request: Request):
        self._request = request
        self.responses: dict[str, dict[str, Any]] = {}

    def text_completion(self, payload: dict[str, Any], *, timeout: float) -> dict[str, Any]:
        body = request_json(self._request, COMPLETIONS_PATH, payload, timeout)
        self.responses[payload["prompt"]] = body
        return body


def _load_fixture(path: Path, description: str) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ProbeError("invalid_fixture", f"cannot load {description}") from exc
    if not isinstance(data, dict):
        raise ProbeError("invalid_fixture", f"{description} must be a JSON object")
    return data


def _validate_field_expectation(case: dict[str, Any], field: str, expected: Any) -> None:
    if not isinstance(expected, dict):
        raise ProbeError("missing_expectations", f"{field}: expectation must be an object")
    key = expected.get("expected_option_key")
    if not isinstance(key, str) or key not in case["option_keys"][field]:
        raise ProbeError("unknown_option_key", f"{field}: unknown expected option key")
    values = expected.get("candidate_logprobs")
    labels = case["labels"][field]
    if not isinstance(values, list) or len(values) != len(labels):
        raise ProbeError("invalid_expectations", f"{field}: candidate vector has wrong shape")
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in values):
        raise ProbeError("invalid_expectations", f"{field}: candidate vector must be finite")


def _validate_case_expectations(case: dict[str, Any], expected: Any, index: int) -> None:
    if not isinstance(expected, dict) or expected.get("case_index") != index:
        raise ProbeError("missing_expectations", f"case {index}: missing or misaligned entry")
    fields = expected.get("fields")
    questions = case.get("questions")
    if not isinstance(fields, dict) or not isinstance(questions, dict):
        raise ProbeError("missing_expectations", f"case {index}: fields are missing")
    if set(fields) != set(questions):
        raise ProbeError("missing_expectations", f"case {index}: field expectations differ")
    for field in questions:
        _validate_field_expectation(case, field, fields[field])


def _expectation_tolerance(expectations: dict[str, Any]) -> float:
    tolerance = expectations.get("tolerance")
    if type(tolerance) not in (int, float) or not math.isfinite(tolerance) or tolerance < 0:
        raise ProbeError("invalid_expectations", "tolerance must be a nonnegative finite number")
    return float(tolerance)


def _validate_decision_fixtures(
    golden: dict[str, Any], expectations: dict[str, Any], golden_path: Path
) -> float:
    cases = golden.get("cases")
    expected_cases = expectations.get("cases")
    if not isinstance(cases, list) or not isinstance(expected_cases, list):
        raise ProbeError("missing_expectations", "golden and expectation cases must be lists")
    if len(cases) != len(expected_cases):
        raise ProbeError("missing_expectations", "each golden case needs one expectation entry")
    if expectations.get("golden_fixture") != golden_path.name:
        raise ProbeError("invalid_expectations", "expectations reference a different golden file")
    for index, (case, expected) in enumerate(zip(cases, expected_cases, strict=True)):
        if not isinstance(case, dict):
            raise ProbeError("invalid_fixture", f"golden case {index} must be an object")
        _validate_case_expectations(case, expected, index)
    return _expectation_tolerance(expectations)


def _answer_matches(answer: dict[str, Any], expected_key: str) -> bool:
    kind = answer.get("type")
    if kind == "noul":
        return (answer["noul"] >= 0.5) == (expected_key == "true")
    if kind == "choice":
        return answer["choice"] == expected_key
    if kind == "score":
        top = max(answer["probabilities"], key=answer["probabilities"].__getitem__)
        return int(top) == int(expected_key)
    return False


def _check_decision_field(
    field: str,
    answer: dict[str, Any],
    expected: dict[str, Any],
    actual: list[float],
    tolerance: float,
) -> None:
    if not _answer_matches(answer, expected["expected_option_key"]):
        raise ProbeError("answer_mismatch", f"{field}: top-letter answer differs from expectation")
    pinned = expected["candidate_logprobs"]
    if len(actual) != len(pinned) or any(not math.isfinite(value) for value in actual):
        raise ProbeError("missing_logprobs", f"{field}: candidate logprobs are absent or invalid")
    if any(abs(value - target) > tolerance for value, target in zip(actual, pinned, strict=True)):
        raise ProbeError("logprob_drift", f"{field}: candidate logprobs exceed tolerance")


def _probe_decision(
    model: str,
    request: Request,
    timeout: float,
    golden_path: Path,
    expectations_path: Path,
) -> ProbeResult:
    from r4.decisions.evaluator import DecisionModel, candidate_logprobs
    from r4.decisions.questions import DecisionError

    golden = _load_fixture(golden_path, "Nimble golden fixture")
    expectations = _load_fixture(expectations_path, "decision expectation fixture")
    tolerance = _validate_decision_fixtures(golden, expectations, golden_path)
    client = _DecisionClient(request)
    evaluator = DecisionModel(client, model, timeout=timeout)
    fields = 0
    try:
        for case, expected_case in zip(golden["cases"], expectations["cases"], strict=True):
            evaluation = evaluator.evaluate(case["state"], case["questions"])
            for field, answer in evaluation.answers.items():
                response = client.responses[case["prompts"][field]]
                actual = candidate_logprobs(response, len(case["labels"][field]))
                _check_decision_field(
                    field, answer, expected_case["fields"][field], actual, tolerance
                )
                fields += 1
    except DecisionError as exc:
        raise ProbeError("malformed_answer", str(exc)) from exc
    return ProbeResult(
        role="decision",
        model=_bounded(model, 160),
        ok=True,
        detail=f"validated {fields} golden decision fields",
    )


def _failure(role: str, model: str, error: ProbeError) -> ProbeResult:
    return ProbeResult(
        role=_bounded(role, 64),
        model=_bounded(model, 160),
        ok=False,
        error=error.error,
        detail=error.detail,
    )


def run_probe(
    role: str,
    model: str,
    request: Request,
    *,
    timeout: float = 10.0,
    golden_path: str | Path = DEFAULT_GOLDEN_PATH,
    expectations_path: str | Path = DEFAULT_EXPECTATIONS_PATH,
) -> ProbeResult:
    """Probe one chat, fast, or decision model; other roles fail closed."""

    if role not in ROLES:
        return _failure(role, model, ProbeError("unknown_role", f"unsupported role {role!r}"))
    try:
        if role == "decision":
            return _probe_decision(
                model, request, timeout, Path(golden_path), Path(expectations_path)
            )
        body = request_json(request, CHAT_COMPLETIONS_PATH, _tool_payload(model), timeout)
        _validate_tool_response(body)
    except ProbeError as exc:
        return _failure(role, model, exc)
    except Exception as exc:
        error = ProbeError("probe_error", f"probe failed ({type(exc).__name__})")
        return _failure(role, model, error)
    return ProbeResult(
        role=role,
        model=_bounded(model, 160),
        ok=True,
        detail="forced report_status tool call returned ready",
    )
