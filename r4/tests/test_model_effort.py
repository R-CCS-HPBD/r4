"""ADR-129 D-3: a reasoning effort checked against the model's catalog entry."""

from __future__ import annotations

import pytest

from r4 import model_effort

_KIMI = {"id": "kimi-k3.1-pro", "reasoning_effort_levels": ["low", "high", "max"]}


def test_the_vocabulary() -> None:
    assert model_effort.VOCABULARY == ("minimal", "low", "medium", "high", "xhigh", "max")


@pytest.mark.parametrize(
    ("entry", "levels"),
    [
        (_KIMI, ("low", "high", "max")),
        ({"id": "m"}, None),
        ({"id": "m", "reasoning_effort_levels": []}, None),
        ({"id": "m", "reasoning_effort_levels": "high"}, None),
        (None, None),
    ],
)
def test_levels_for(entry, levels) -> None:
    assert model_effort.levels_for(entry) == levels


def test_a_listed_level_is_accepted() -> None:
    assert model_effort.check(_KIMI, "high") == (True, "")


def test_a_level_outside_the_list_is_refused_with_the_list() -> None:
    ok, reason = model_effort.check(_KIMI, "medium")
    assert not ok
    assert "low, high, max" in reason and "medium" in reason


def test_a_model_that_does_not_support_it_refuses_every_value() -> None:
    entry = {"id": "glm-5.3", "supports_reasoning_effort": False}
    ok, reason = model_effort.check(entry, "high")
    assert not ok and "glm-5.3" in reason


def test_an_unknown_model_accepts_a_vocabulary_word_with_a_notice() -> None:
    ok, notice = model_effort.check({"id": "local-llm"}, "xhigh")
    assert ok
    assert notice == "Reasoning effort 'xhigh' is not known to be honoured by local-llm."


def test_an_unknown_model_refuses_a_word_outside_the_vocabulary() -> None:
    ok, reason = model_effort.check({"id": "local-llm"}, "turbo")
    assert not ok and "minimal" in reason


@pytest.mark.parametrize("value", [None, "", "  ", "default", "DEFAULT"])
def test_default_or_empty_means_unset(value) -> None:
    assert model_effort.check({"id": "glm-5.3", "supports_reasoning_effort": False}, value) == (
        True,
        "",
    )
    assert model_effort.is_unset(value)
