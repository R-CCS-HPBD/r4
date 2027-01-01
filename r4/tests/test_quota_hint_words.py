"""The words a researcher reads when the service refuses for quota.

UX review 2026-12-30, section 3 (texts that more than one client shows): the
hint beside a rate-limit error read ``Rate limited — check /quota first
(owner-scoped gauge), or switch models.`` It comes from the companion, so
every client printed it. It now says what happened and names next steps
that exist, without the service's own terms.
"""

from __future__ import annotations

import pytest

from r4.companion.quota_notice import RATE_LIMIT_HINT
from r4.companion.ui.bridge_server import (
    _bridge_error_response,
    _hint_for_api_error,
    _suggest_next_slash,
)
from r4.errors import APIError, RateLimitError

INTERNAL_TERMS = ("owner-scoped", "gauge", "Rate limited —")


def _plain(text: str) -> None:
    for term in INTERNAL_TERMS:
        assert term not in text, text


def test_the_rate_limit_hint_is_a_sentence_with_next_steps() -> None:
    assert RATE_LIMIT_HINT == (
        "Too many requests. Wait and send again, see your quota with /quota, "
        "or pick another model with /models."
    )
    _plain(RATE_LIMIT_HINT)


def test_the_bridge_shows_that_hint_beside_a_rate_limit_error() -> None:
    error = _bridge_error_response(1, RateLimitError("Rate limit exceeded", retry_after=3))["error"]
    assert error["hint"] == RATE_LIMIT_HINT
    assert _hint_for_api_error(APIError("refused", status_code=429)) == RATE_LIMIT_HINT


def test_a_used_up_quota_says_where_to_look() -> None:
    hint = _hint_for_api_error(APIError("refused", status_code=503, response_body="quota cap"))
    assert hint == "Your quota is used up. See what is left and when it resets with /quota."
    _plain(hint)


@pytest.mark.parametrize(
    ("reply", "suggestion"),
    [
        ("The quota was reached.", "/quota — see what is left of your quota, and when it resets"),
        ("The server answered 429.", "/quota — see your request limit before you send again"),
    ],
)
def test_the_suggestion_after_a_turn_uses_plain_words(reply: str, suggestion: str) -> None:
    assert _suggest_next_slash(reply) == suggestion
    _plain(suggestion)
