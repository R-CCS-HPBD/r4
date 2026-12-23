"""Regression tests for writes after an unreadable schedule-store load."""

from unittest.mock import patch

import pytest

from r4.schedule_store import ScheduleStore


def test_add_does_not_replace_an_unreadable_schedule_store(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    original = b'{"version": 1, "schedules": ['
    path.write_bytes(original)
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    store = ScheduleStore()

    with patch("r4.schedule_store.os.replace") as replace:
        with pytest.raises(OSError, match="unreadable"):
            store.add("nightly", "0 3 * * *", "connector_sync", {})
        replace.assert_not_called()

    assert path.read_bytes() == original


@pytest.mark.parametrize(
    "original",
    [
        b"[]",
        b"null",
        b'{"version": 1}',
        b'{"version": 1, "schedules": {}}',
        b'{"version": 1, "schedules": "invalid"}',
    ],
    ids=["array-root", "null-root", "missing-schedules", "object-schedules", "string-schedules"],
)
@pytest.mark.parametrize("operation", ["add", "pause", "resume", "remove"])
def test_structurally_invalid_store_is_not_overwritten(tmp_path, monkeypatch, original, operation):
    path = tmp_path / "schedules.json"
    path.write_bytes(original)
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    store = ScheduleStore()

    with patch("r4.schedule_store.os.replace") as replace:
        with pytest.raises(OSError, match="unreadable"):
            if operation == "add":
                store.add("nightly", "0 3 * * *", "connector_sync", {})
            else:
                getattr(store, operation)("sched-1")
        replace.assert_not_called()

    assert path.read_bytes() == original
