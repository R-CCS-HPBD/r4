"""Regression tests for read-only local schedule occurrence previews."""

import json
from argparse import ArgumentParser
from datetime import datetime

import pytest

from r4._cli.schedule import ScheduleCommand
from r4.schedule_store import ScheduleStore, _next_run


@pytest.fixture
def schedule_store_path(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    return path


def _parse_args(*argv: str):
    parser = ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    ScheduleCommand().register(sub)
    return parser.parse_args(["schedule", *argv])


def _run(capsys, *argv: str):
    args = _parse_args(*argv)
    code = ScheduleCommand().handle(args)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def _store_occurrences(cron: str, start: datetime, count: int) -> list[str]:
    expected = []
    cursor = start
    for _ in range(count):
        occurrence = _next_run(cron, cursor)
        if occurrence is None:
            break
        expected.append(occurrence.isoformat())
        cursor = occurrence
    return expected


def _assert_next_payload(payload, record, start: datetime, count: int) -> None:
    assert payload["action"] == "next"
    assert payload["schedule"]["schedule_id"] == record.schedule_id
    assert payload["schedule"]["enabled"] is True
    assert payload["start"] == start.isoformat()
    assert payload["occurrences"] == _store_occurrences(record.cron, start, count)
    assert payload["count"] == count


def test_next_previews_occurrences_without_mutating_schedule(schedule_store_path, capsys):
    store = ScheduleStore()
    record = store.add(
        "calendar",
        "0 3 10 * 1",
        "connector_sync",
        {"alpha": "one"},
        now=datetime(2025, 1, 1),
    )
    before = schedule_store_path.read_bytes()
    start = datetime(2025, 1, 2, 12, 0)

    code, out, err = _run(
        capsys,
        "next",
        record.name,
        "--count",
        "4",
        "--from",
        start.isoformat(),
        "--json",
    )

    assert code == 0
    assert err == ""
    _assert_next_payload(json.loads(out), record, start, 4)
    assert schedule_store_path.read_bytes() == before
    assert store.get(record.schedule_id) == record


def test_next_human_output_is_a_bounded_sequence(schedule_store_path, capsys):
    record = ScheduleStore().add("nightly", "0 3 * * *", "connector_sync", {})

    code, out, err = _run(
        capsys,
        "next",
        record.schedule_id,
        "--count",
        "3",
        "--start",
        "2025-01-02T12:00:00",
    )

    assert code == 0
    assert err == ""
    assert out.splitlines() == [
        f"Upcoming runs: {record.schedule_id} ({record.name})",
        "  Cron: 0 3 * * *",
        "  From: 2025-01-02T12:00:00",
        "  1. 2025-01-03T03:00:00",
        "  2. 2025-01-04T03:00:00",
        "  3. 2025-01-05T03:00:00",
    ]


def test_next_reuses_the_store_long_horizon_calendar(schedule_store_path, capsys):
    record = ScheduleStore().add("leap-day", "0 0 29 2 *", "connector_sync", {})

    code, out, err = _run(
        capsys,
        "next",
        record.name,
        "--count",
        "2",
        "--from",
        "2025-03-01T00:00:00",
        "--json",
    )

    assert code == 0
    assert err == ""
    assert json.loads(out)["occurrences"] == [
        "2028-02-29T00:00:00",
        "2032-02-29T00:00:00",
    ]


@pytest.mark.parametrize("value", ["0", "-1", "21", "many"])
def test_next_validates_count(value):
    with pytest.raises(SystemExit) as exc_info:
        _parse_args("next", "schedule-id", "--count", value)

    assert exc_info.value.code == 2


def test_next_count_defaults_to_five_and_allows_twenty():
    assert _parse_args("next", "schedule-id").count == 5
    assert _parse_args("next", "schedule-id", "--count", "20").count == 20


def test_next_rejects_a_paused_schedule_without_mutating_it(schedule_store_path, capsys):
    store = ScheduleStore()
    record = store.add("nightly", "0 3 * * *", "connector_sync", {})
    paused = store.pause(record.schedule_id)
    before = schedule_store_path.read_bytes()

    code, out, err = _run(capsys, "next", record.name, "--json")

    assert code == 1
    assert err == ""
    assert json.loads(out) == {
        "action": "next",
        "schedule": None,
        "error": f"Schedule is paused: {record.schedule_id}",
    }
    assert schedule_store_path.read_bytes() == before
    assert store.get(record.schedule_id) == paused


def test_next_reports_a_missing_schedule_like_show(schedule_store_path, capsys):
    code, out, err = _run(capsys, "next", "missing")

    assert code == 1
    assert out == ""
    assert err == "✗ Schedule not found: missing\n"


def test_next_rejects_an_invalid_start_as_json(schedule_store_path, capsys):
    record = ScheduleStore().add("nightly", "0 3 * * *", "connector_sync", {})

    code, out, err = _run(capsys, "next", record.name, "--from", "not-a-time", "--json")

    assert code == 1
    assert err == ""
    payload = json.loads(out)
    assert payload["action"] == "next"
    assert payload["schedule"] is None
    assert "Invalid --from value" in payload["error"]


def test_next_reports_a_start_beyond_the_cron_horizon(schedule_store_path, capsys):
    record = ScheduleStore().add("nightly", "0 3 * * *", "connector_sync", {})
    before = schedule_store_path.read_bytes()

    code, out, err = _run(capsys, "next", record.name, "--from", "9999-01-01T00:00:00", "--json")

    assert code == 1
    assert err == ""
    payload = json.loads(out)
    assert payload["action"] == "next"
    assert payload["schedule"] is None
    assert "date value out of range" in payload["error"]
    assert schedule_store_path.read_bytes() == before
