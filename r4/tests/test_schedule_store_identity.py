"""Regression tests for schedule ID and name lookup precedence."""

import json
import uuid
from unittest.mock import patch

import pytest

from r4.schedule_store import ScheduleStore


@pytest.fixture
def schedule_store_path(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    return path


def _add_two_records(store):
    first = store.add("first", "0 3 * * *", "connector_sync", {"record": "first"})
    second = store.add("second", "0 4 * * *", "connector_sync", {"record": "second"})
    return first, second


@pytest.mark.parametrize("operation", ["get", "pause", "resume", "remove"])
def test_exact_schedule_id_wins_over_another_records_name(schedule_store_path, operation):
    store = ScheduleStore()
    _add_two_records(store)
    second_id = store.list()[1].schedule_id
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"][0]["name"] = second_id
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")
    first, second = store.list()

    result = getattr(store, operation)(second_id)
    expected_status = "paused" if operation == "pause" else "active"
    expected_records = [first] if operation == "remove" else [first, result]

    assert result is not None
    assert result.schedule_id == second_id
    assert result.status == expected_status
    assert store.list() == expected_records


@pytest.mark.parametrize("operation", ["get", "pause", "resume", "remove"])
def test_name_lookup_still_addresses_only_the_matching_record(schedule_store_path, operation):
    store = ScheduleStore()
    first, second = _add_two_records(store)

    result = getattr(store, operation)(second.name)
    expected_status = "paused" if operation == "pause" else "active"
    expected_records = [first] if operation == "remove" else [first, result]

    assert result is not None
    assert result.schedule_id == second.schedule_id
    assert result.status == expected_status
    assert store.list() == expected_records


def test_add_retries_a_schedule_id_collision(schedule_store_path):
    store = ScheduleStore()
    first_id = uuid.UUID(hex="01234567" * 4)
    second_id = uuid.UUID(hex="89abcdef" * 4)

    with patch(
        "r4.schedule_store.uuid.uuid4",
        side_effect=[first_id, first_id, second_id],
    ) as generate_id:
        first = store.add("first", "0 3 * * *", "connector_sync", {"record": "first"})
        second = store.add("second", "0 4 * * *", "connector_sync", {"record": "second"})

    assert generate_id.call_count == 3
    assert (first.schedule_id, second.schedule_id) == (first_id.hex[:8], second_id.hex[:8])
    assert (store.get(first.schedule_id), store.get(second.schedule_id)) == (first, second)

    edited_first = store.edit(first.schedule_id, params={"record": "first-updated"})
    assert store.get(second.schedule_id) == second
    edited_second = store.edit(second.schedule_id, params={"record": "second-updated"})

    assert (store.get(first.schedule_id), store.get(second.schedule_id)) == (
        edited_first,
        edited_second,
    )
    assert (edited_first.params, edited_second.params) == (
        {"record": "first-updated"},
        {"record": "second-updated"},
    )
