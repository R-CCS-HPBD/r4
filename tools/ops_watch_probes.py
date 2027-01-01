"""Fail-closed, transport-injectable role probes for Ops Watch (ADR-106 D-7).

The caller owns HTTP and credentials. This module only builds requests and
validates the synchronous ``(HTTP status, response body)`` values returned by
the injected transport. Later role probes can reuse ``request_json`` and the
bounded result/error types without adding a network client here.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

ROLES = ("chat", "fast")
TOOL_NAME = "report_status"
EXPECTED_ARGUMENTS = {"status": "ready"}
CHAT_COMPLETIONS_PATH = "/v1/chat/completions"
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


def _failure(role: str, model: str, error: ProbeError) -> ProbeResult:
    return ProbeResult(
        role=_bounded(role, 64),
        model=_bounded(model, 160),
        ok=False,
        error=error.error,
        detail=error.detail,
    )


def run_probe(role: str, model: str, request: Request, *, timeout: float = 10.0) -> ProbeResult:
    """Probe one chat or fast model; every other role fails before transport."""

    if role not in ROLES:
        return _failure(role, model, ProbeError("unknown_role", f"unsupported role {role!r}"))
    try:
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
