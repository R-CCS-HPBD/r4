"""Behavioral tests for the five-field cron validator."""

from __future__ import annotations

from datetime import datetime

import pytest

from r4_contracts.scheduler import cron_matches, validate_cron

_FIELD_SPECS = [
    (0, "minute", 0, 59),
    (1, "hour", 0, 23),
    (2, "day_of_month", 1, 31),
    (3, "month", 1, 12),
    (4, "day_of_week", 0, 6),
]


def _expression_with(field_index: int, token: str) -> str:
    fields = ["0", "0", "1", "1", "0"]
    fields[field_index] = token
    return " ".join(fields)


@pytest.mark.parametrize(
    ("field_index", "token"),
    [(0, "*"), (1, "*"), (2, "*"), (3, "*"), (4, "*")],
)
def test_valid_wildcards(field_index: int, token: str) -> None:
    assert validate_cron(_expression_with(field_index, token)) == []


@pytest.mark.parametrize(
    ("field_index", "token"),
    [(0, "*/5"), (1, "*/2"), (2, "*/3"), (3, "*/2"), (4, "*/2")],
)
def test_valid_steps(field_index: int, token: str) -> None:
    assert validate_cron(_expression_with(field_index, token)) == []


@pytest.mark.parametrize(
    ("field_index", "token"),
    [
        (0, "0-59"),
        (1, "0-23"),
        (2, "1-31"),
        (3, "1-12"),
        (4, "0-6"),
    ],
)
def test_valid_ranges(field_index: int, token: str) -> None:
    assert validate_cron(_expression_with(field_index, token)) == []


@pytest.mark.parametrize(
    ("field_index", "token"),
    [
        (0, "0,15,30,45"),
        (1, "0,6,12,18"),
        (2, "1,15,31"),
        (3, "1,6,12"),
        (4, "0,2,4,6"),
    ],
)
def test_valid_comma_expressions(field_index: int, token: str) -> None:
    assert validate_cron(_expression_with(field_index, token)) == []


@pytest.mark.parametrize(("field_index", "_field_name", "low", "high"), _FIELD_SPECS)
def test_field_bounds_are_inclusive(
    field_index: int, _field_name: str, low: int, high: int
) -> None:
    assert validate_cron(_expression_with(field_index, str(low))) == []
    assert validate_cron(_expression_with(field_index, str(high))) == []


@pytest.mark.parametrize(
    ("field_index", "field_name", "value", "low", "high"),
    [
        (0, "minute", 60, 0, 59),
        (1, "hour", 24, 0, 23),
        (2, "day_of_month", 0, 1, 31),
        (2, "day_of_month", 32, 1, 31),
        (3, "month", 0, 1, 12),
        (3, "month", 13, 1, 12),
        (4, "day_of_week", 7, 0, 6),
    ],
)
def test_out_of_bounds_values(
    field_index: int, field_name: str, value: int, low: int, high: int
) -> None:
    expression = _expression_with(field_index, str(value))
    assert validate_cron(expression) == [
        f"{field_name}: value {value} out of bounds ({low}-{high})"
    ]


@pytest.mark.parametrize(
    ("expression", "field_count"),
    [("", 0), ("* * * *", 4), ("* * * * * *", 6)],
)
def test_malformed_field_counts(expression: str, field_count: int) -> None:
    assert validate_cron(expression) == [f"Expected 5 fields, got {field_count}"]


@pytest.mark.parametrize(("field_index", "field_name", "_low", "_high"), _FIELD_SPECS)
@pytest.mark.parametrize(
    ("token", "message"),
    [
        ("*/0", "step must be >= 1"),
        ("*/-1", "step must be >= 1"),
        ("*/x", "invalid step '*/x'"),
        ("*/", "invalid step '*/'"),
    ],
)
def test_malformed_steps(
    field_index: int, field_name: str, _low: int, _high: int, token: str, message: str
) -> None:
    expression = _expression_with(field_index, token)
    assert validate_cron(expression) == [f"{field_name}: {message}"]


@pytest.mark.parametrize(("field_index", "field_name", "_low", "_high"), _FIELD_SPECS)
@pytest.mark.parametrize(
    ("token", "message"),
    [
        ("1-2-3", "invalid range '1-2-3'"),
        ("a-2", "non-numeric range 'a-2'"),
    ],
)
def test_malformed_ranges(
    field_index: int, field_name: str, _low: int, _high: int, token: str, message: str
) -> None:
    expression = _expression_with(field_index, token)
    assert validate_cron(expression) == [f"{field_name}: {message}"]


@pytest.mark.parametrize(("field_index", "field_name", "low", "high"), _FIELD_SPECS)
def test_out_of_bounds_ranges(field_index: int, field_name: str, low: int, high: int) -> None:
    token = f"{low}-{high + 1}"
    expression = _expression_with(field_index, token)
    assert validate_cron(expression) == [
        f"{field_name}: range {token} out of bounds ({low}-{high})"
    ]


@pytest.mark.parametrize(("field_index", "field_name", "low", "high"), _FIELD_SPECS)
def test_reversed_ranges(field_index: int, field_name: str, low: int, high: int) -> None:
    expression = _expression_with(field_index, "2-1")
    assert validate_cron(expression) == [f"{field_name}: range 2-1 out of bounds ({low}-{high})"]


@pytest.mark.parametrize(("field_index", "field_name", "_low", "_high"), _FIELD_SPECS)
@pytest.mark.parametrize(("token", "invalid_token"), [("x", "x"), ("1,,2", "")])
def test_malformed_tokens(
    field_index: int,
    field_name: str,
    _low: int,
    _high: int,
    token: str,
    invalid_token: str,
) -> None:
    expression = _expression_with(field_index, token)
    assert validate_cron(expression) == [f"{field_name}: non-numeric value '{invalid_token}'"]


def test_day_of_week_accepts_zero_and_rejects_seven() -> None:
    assert validate_cron("0 0 1 1 0") == []
    assert validate_cron("0 0 1 1 7") == ["day_of_week: value 7 out of bounds (0-6)"]


def test_validate_cron_returns_a_list_of_strings() -> None:
    errors = validate_cron("not a cron expression")
    assert isinstance(errors, list)
    assert all(isinstance(error, str) for error in errors)


@pytest.mark.parametrize(
    "expression",
    [
        pytest.param("*/0 0 1 1 0", id="zero-step"),
        pytest.param("1-2-3 0 1 1 0", id="malformed-range"),
        pytest.param("x 0 1 1 0", id="non-numeric"),
        pytest.param("0 0 1 1", id="wrong-field-count"),
    ],
)
def test_cron_matches_returns_false_for_malformed_expressions(
    expression: str,
) -> None:
    assert cron_matches(expression, datetime(2024, 1, 1)) is False
