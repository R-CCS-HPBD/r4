"""Regression coverage for concurrent local schedule-store mutations."""

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from r4.schedule_store import ScheduleStore


def _delay_write_reads(original_read):
    def read(self, for_write=False):
        records = original_read(self, for_write=for_write)
        if for_write:
            # Let the other caller finish its unlocked read on the old store.
            # The fixed store serializes this delay without a test barrier in
            # the critical section, so the second caller reads the first write.
            time.sleep(0.2)
        return records

    return read


def _add_after_barrier(store, name, start_together):
    start_together.wait(timeout=5)
    return store.add(name, "0 3 * * *", "connector_sync", {"name": name})


def _assert_both_records(path, stores):
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert len(payload["schedules"]) == 2
    assert {record["name"] for record in payload["schedules"]} == {"first", "second"}
    assert {record.name for record in stores[0].list()} == {"first", "second"}


def test_concurrent_adds_preserve_both_records(tmp_path, monkeypatch):
    """Two stores must not both write from the same pre-add snapshot."""
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    stores = (ScheduleStore(), ScheduleStore())
    start_together = threading.Barrier(2)
    monkeypatch.setattr(ScheduleStore, "_read", _delay_write_reads(ScheduleStore._read))

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(_add_after_barrier, store, name, start_together)
            for store, name in zip(stores, ("first", "second"))
        ]
        added = [future.result(timeout=10) for future in futures]

    assert {record.name for record in added} == {"first", "second"}
    _assert_both_records(path, stores)
