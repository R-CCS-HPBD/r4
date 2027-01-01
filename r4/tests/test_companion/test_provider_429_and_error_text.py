"""Rate limits retry, and provider errors read once (companion sweep 2026-10-21).

Through the real bridge against an OpenAI-compatible source:

- a streamed 429 (RateLimitError, which has no status_code) was raised
  after ONE request although the agent treats 429 as transient;
- the console error repeated the provider's reason and showed it as a
  Python dict: "API error: 400: too long — {'message': 'too long'}";
- a RateLimitError carried no hint at all.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone

from r4.companion.agent import (
    _attempts_for,
    _busy_wait_seconds,
    _is_transient_provider_error,
    _status_is_transient,
)
from r4.companion.ui.bridge_server import _bridge_error_response
from r4.errors import APIError, RateLimitError


def test_rate_limit_error_is_transient() -> None:
    assert _status_is_transient(RateLimitError("Rate limit exceeded: slow down"))
    assert _is_transient_provider_error(RateLimitError(retry_after=None)) is not None


def test_rate_limit_retry_after_is_honoured() -> None:
    assert _is_transient_provider_error(RateLimitError(retry_after=7)) == 7.0


def test_provider_reason_is_shown_once_and_not_as_a_dict() -> None:
    body = json.dumps({"error": {"message": "maximum context length is 8192 tokens"}})
    exc = APIError(
        "API error: 400: maximum context length is 8192 tokens",
        status_code=400,
        response_body=body,
    )
    message = _bridge_error_response(1, exc)["error"]["message"]
    assert message == "API error: 400: maximum context length is 8192 tokens"


def test_an_unparsed_body_still_adds_its_detail() -> None:
    exc = APIError("API error: 500", status_code=500, response_body="Internal Server Error")
    assert _bridge_error_response(1, exc)["error"]["message"] == (
        "API error: 500 — Internal Server Error"
    )


def test_openai_error_body_detail_is_its_message() -> None:
    body = json.dumps({"error": {"message": "upstream down"}})
    exc = APIError("API error: 502", status_code=502, response_body=body)
    assert _bridge_error_response(1, exc)["error"]["message"] == "API error: 502 — upstream down"


def test_rate_limit_error_gets_a_hint() -> None:
    error = _bridge_error_response(1, RateLimitError("Rate limit exceeded"))["error"]
    # 2027-01-01 (UX review 2026-12-30): the hint is a plain sentence now;
    # it read "Rate limited — check /quota first (owner-scoped gauge), …".
    assert error["hint"] == (
        "Too many requests. Wait and send again, see your quota with /quota, "
        "or pick another model with /models."
    )


# 2026-12-22: the endpoint's own count of parallel requests, as it says it.
_BUSY = (
    "Rate limit exceeded: Rate limit exceeded for api_key: abc. Limit type: "
    "max_parallel_requests. Current limit: 10, Remaining: 0. "
    "Limit resets at: 2026-12-21 14:52:13 UTC"
)


def _utc(text: str) -> float:
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc).timestamp()


def test_a_busy_endpoint_is_waited_for_until_its_reset() -> None:
    wait = _busy_wait_seconds(RateLimitError(_BUSY), now=_utc("2026-12-21 14:51:43"))
    assert wait is not None and 31.0 <= wait <= 31.0 * 1.25


def test_a_busy_wait_stays_between_five_seconds_and_a_minute() -> None:
    soon = _busy_wait_seconds(RateLimitError(_BUSY), now=_utc("2026-12-21 14:52:13"))
    late = _busy_wait_seconds(RateLimitError(_BUSY), now=_utc("2026-12-21 14:40:00"))
    assert soon is not None and 5.0 <= soon <= 5.0 * 1.25
    assert late is not None and 60.0 <= late <= 60.0 * 1.25


def test_a_busy_refusal_without_a_time_waits_fifteen_seconds() -> None:
    wait = _busy_wait_seconds(RateLimitError("Limit type: max_parallel_requests"))
    assert wait is not None and 15.0 <= wait <= 15.0 * 1.25


def test_only_a_busy_endpoint_gets_more_tries() -> None:
    assert _attempts_for(RateLimitError(_BUSY), 3) == 10
    assert _attempts_for(RateLimitError("Rate limit exceeded"), 3) == 3
    assert _busy_wait_seconds(RateLimitError("Rate limit exceeded")) is None
