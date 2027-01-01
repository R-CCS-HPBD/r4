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
    ("expression", "matching", "non_matching"),
    [
        pytest.param(
            "0 0 */3 * *",
            datetime(2025, 1, 1),
            datetime(2025, 1, 3),
            id="day-of-month-starts-at-one",
        ),
        pytest.param(
            "0 0 * */3 *",
            datetime(2025, 1, 1),
            datetime(2025, 3, 1),
            id="month-starts-at-one",
        ),
        pytest.param(
            "*/3 0 1 1 *",
            datetime(2025, 1, 1, 0, 3),
            datetime(2025, 1, 1, 0, 1),
            id="minute-starts-at-zero",
        ),
        pytest.param(
            "0 */3 1 1 *",
            datetime(2025, 1, 1, 3, 0),
            datetime(2025, 1, 1, 1, 0),
            id="hour-starts-at-zero",
        ),
        pytest.param(
            "0 0 * * */3",
            datetime(2025, 1, 5),
            datetime(2025, 1, 6),
            id="weekday-starts-at-sunday-zero",
        ),
    ],
)
def test_wildcard_steps_start_at_each_fields_minimum(
    expression: str, matching: datetime, non_matching: datetime
) -> None:
    assert cron_matches(expression, matching) is True
    assert cron_matches(expression, non_matching) is False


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


@pytest.mark.parametrize(
    ("expression", "dt", "expected"),
    [
        ("0 3 * * 0", datetime(2025, 1, 5, 3, 0), True),
        ("0 3 * * 0", datetime(2025, 1, 6, 3, 0), False),
        ("0 3 * * 1", datetime(2025, 1, 6, 3, 0), True),
        ("0 3 * * 1", datetime(2025, 1, 5, 3, 0), False),
        # Restricted day-of-month and day-of-week fields use standard cron OR.
        ("0 3 10 * 1", datetime(2025, 1, 6, 3, 0), True),
        ("0 3 10 * 1", datetime(2025, 1, 10, 3, 0), True),
        ("0 3 10 * 1", datetime(2025, 1, 5, 3, 0), False),
        # A wildcard day field retains AND behavior with the other day field.
        ("0 3 10 * *", datetime(2025, 1, 10, 3, 0), True),
        ("0 3 10 * *", datetime(2025, 1, 6, 3, 0), False),
        ("0 3 * * 1", datetime(2025, 1, 10, 3, 0), False),
        # Month, hour and minute remain conjunctive with the day predicate.
        ("0 3 10 2 1", datetime(2025, 1, 6, 3, 0), False),
        ("0 4 10 * 1", datetime(2025, 1, 6, 3, 0), False),
        ("1 3 10 * 1", datetime(2025, 1, 6, 3, 0), False),
    ],
)
def test_cron_matches_uses_sunday_zero_and_standard_dom_dow_or(
    expression: str, dt: datetime, expected: bool
) -> None:
    assert cron_matches(expression, dt) is expected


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


def test_named_month_and_weekday_aliases() -> None:
    cases = [
        ("0 9 * jAn-MaR mOn,WeD,fRi", datetime(2025, 1, 6, 9, 0), True),
        ("0 9 * jAn-MaR mOn,WeD,fRi", datetime(2025, 3, 5, 9, 0), True),
        ("0 9 * jAn-MaR mOn,WeD,fRi", datetime(2025, 4, 7, 9, 0), False),
        ("0 9 * jAn-MaR mOn,WeD,fRi", datetime(2025, 1, 7, 9, 0), False),
        ("0 9 * JAN,MAR MON-FRI", datetime(2025, 3, 7, 9, 0), True),
        ("0 9 * JAN,MAR MON-FRI", datetime(2025, 2, 8, 9, 0), False),
    ]
    for expression, dt, expected in cases:
        assert validate_cron(expression) == []
        assert cron_matches(expression, dt) is expected

    for invalid in (
        "0 0 * FOO *",
        "0 0 * * FUNDAY",
        "0 0 * JAN-FOO *",
        "0 0 * * MON-FUNDAY",
    ):
        assert validate_cron(invalid)
        assert cron_matches(invalid, datetime(2025, 1, 6, 9, 0)) is False
