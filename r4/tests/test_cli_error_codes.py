"""Focused contract tests for HTTP status classification."""

from __future__ import annotations

import pytest

from r4._cli.error_codes import (
    ALREADY_EXISTS,
    AUTH_FAILED,
    FORBIDDEN,
    NOT_FOUND,
    RATE_LIMITED,
    SERVICE_UNAVAILABLE,
    TIMEOUT,
    VALIDATION_ERROR,
    CLIError,
    classify_http_error,
)


@pytest.mark.parametrize(
    ("status_code", "expected"),
    [
        (401, AUTH_FAILED),
        (403, FORBIDDEN),
        (404, NOT_FOUND),
        (408, TIMEOUT),
        (504, TIMEOUT),
        (409, ALREADY_EXISTS),
        (422, VALIDATION_ERROR),
        (429, RATE_LIMITED),
        (503, SERVICE_UNAVAILABLE),
    ],
)
def test_classify_http_error_maps_known_statuses(status_code: int, expected: CLIError) -> None:
    assert classify_http_error(status_code) is expected


@pytest.mark.parametrize("status_code", [400, 500, 599])
def test_classify_http_error_uses_default_fallback(status_code: int) -> None:
    assert classify_http_error(status_code) == CLIError(
        1, f"http.{status_code}", f"HTTP {status_code}"
    )


def test_classify_http_error_uses_custom_fallback_message() -> None:
    assert classify_http_error(500, "Upstream unavailable") == CLIError(
        1, "http.500", "Upstream unavailable"
    )
