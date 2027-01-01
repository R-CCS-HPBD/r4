"""Regression tests for calendar-aware local schedule expansion."""

from datetime import datetime
from unittest.mock import patch

import pytest

from r4.schedule_store import ScheduleStore

LEAP_DAY_CRON = "0 0 29 2 *"
LEAP_DAY_2028 = "2028-02-29T00:00:00"


@pytest.fixture
def schedule_store_path(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    return path


def test_leap_day_schedule_finds_next_run_beyond_one_year(schedule_store_path):
    store = ScheduleStore()

    added = store.add(
        "leap-day",
        LEAP_DAY_CRON,
        "connector_sync",
        {},
        now=datetime(2025, 3, 1),
    )

    assert added.next_run == LEAP_DAY_2028
    assert store.get(added.schedule_id) == added


def test_sparse_calendar_schedule_preserves_time_fields(schedule_store_path):
    added = ScheduleStore().add(
        "leap-day-lunch",
        "30 12 29 2 *",
        "connector_sync",
        {},
        now=datetime(2025, 3, 1),
    )

    assert added.next_run == "2028-02-29T12:30:00"


def test_leap_day_edit_recomputes_active_next_run(schedule_store_path):
    store = ScheduleStore()
    added = store.add("nightly", "0 3 * * *", "connector_sync", {}, now=datetime(2025, 3, 1))

    edited = store.edit(added.schedule_id, cron=LEAP_DAY_CRON, now=datetime(2025, 3, 1))

    assert edited is not None
    assert edited.next_run == LEAP_DAY_2028
    assert store.get(added.schedule_id) == edited


def test_leap_day_edit_keeps_paused_schedule_without_next_run(schedule_store_path):
    store = ScheduleStore()
    added = store.add("nightly", "0 3 * * *", "connector_sync", {}, now=datetime(2025, 3, 1))
    paused = store.pause(added.schedule_id)
    assert paused is not None

    edited = store.edit(paused.schedule_id, cron=LEAP_DAY_CRON, now=datetime(2025, 3, 1))

    assert edited is not None
    assert edited.status == "paused"
    assert edited.next_run is None
    assert store.get(added.schedule_id) == edited


def test_leap_day_resume_recomputes_next_run_beyond_one_year(schedule_store_path):
    store = ScheduleStore()
    with patch("r4.schedule_store.datetime") as clock:
        clock.now.return_value = datetime(2024, 2, 28, 12, 0)
        added = store.add("leap-day", LEAP_DAY_CRON, "connector_sync", {})
        paused = store.pause(added.schedule_id)
        clock.now.return_value = datetime(2025, 3, 1)
        resumed = store.resume(added.schedule_id)

    assert added.next_run == "2024-02-29T00:00:00"
    assert paused is not None and paused.next_run is None
    assert resumed is not None
    assert resumed.status == "active"
    assert resumed.next_run == LEAP_DAY_2028
    assert store.get(added.schedule_id) == resumed


def test_impossible_calendar_date_keeps_existing_diagnostic(schedule_store_path):
    store = ScheduleStore()

    with pytest.raises(ValueError) as exc_info:
        store.add(
            "impossible",
            "0 0 31 2 *",
            "connector_sync",
            {},
            now=datetime(2025, 3, 1),
        )

    assert str(exc_info.value) == "Cron expression has no next run within one year: 0 0 31 2 *"
    assert not schedule_store_path.exists()


@pytest.mark.parametrize(
    ("cron", "now", "expected"),
    [
        ("0 3 * * *", datetime(2025, 1, 2, 12, 0), "2025-01-03T03:00:00"),
        ("15 5 * * 0", datetime(2025, 1, 2, 12, 0), "2025-01-05T05:15:00"),
    ],
)
def test_ordinary_schedules_keep_their_next_run(schedule_store_path, cron, now, expected):
    added = ScheduleStore().add("ordinary", cron, "connector_sync", {}, now=now)

    assert added.next_run == expected


@pytest.mark.parametrize(
    ("cron", "now", "expected"),
    [
        ("0 3 * * 0", datetime(2025, 1, 2, 12, 0), "2025-01-05T03:00:00"),
        ("0 3 * * 1", datetime(2025, 1, 2, 12, 0), "2025-01-06T03:00:00"),
        ("0 3 10 * 1", datetime(2025, 1, 2, 12, 0), "2025-01-06T03:00:00"),
        ("0 3 10 * 1", datetime(2025, 1, 6, 4, 0), "2025-01-10T03:00:00"),
        ("0 3 10 * *", datetime(2025, 1, 2, 12, 0), "2025-01-10T03:00:00"),
    ],
)
def test_standard_cron_calendar_semantics(schedule_store_path, cron, now, expected):
    store = ScheduleStore()

    added = store.add("standard", cron, "connector_sync", {}, now=now)

    assert added.next_run == expected
    assert store.get(added.schedule_id) == added
