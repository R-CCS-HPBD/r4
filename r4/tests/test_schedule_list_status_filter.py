"""Regression tests for filtering local schedule listings by status."""

import json
from argparse import ArgumentParser
from unittest.mock import patch

import pytest

from r4._cli.schedule import ScheduleCommand
from r4.schedule_store import ScheduleStore


@pytest.fixture
def schedule_store_path(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    return path


def _command_and_parser():
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    return command, parser


def _add_active_and_paused_schedules():
    store = ScheduleStore()
    store.add("active-schedule", "0 3 * * *", "connector_sync", {})
    paused = store.add("paused-schedule", "0 4 * * *", "connector_sync", {})
    assert store.pause(paused.schedule_id) is not None


def _run_list(command, parser, capsys, *argv):
    args = parser.parse_args(["schedule", "list", *argv])
    assert command.handle(args) == 0
    captured = capsys.readouterr()
    assert captured.err == ""
    return captured.out


def _assert_list_json_schema(payload, expected_names):
    assert set(payload) == {"action", "schedules", "count"}
    assert payload["action"] == "list"
    assert payload["count"] == len(expected_names)
    assert {row["name"] for row in payload["schedules"]} == expected_names


def _assert_filtered_json_rows(rows, status):
    assert all(row["status"] == status for row in rows)
    assert all(row["enabled"] is (status == "active") for row in rows)
    assert all((row["next_run"] is None) == (status == "paused") for row in rows)


@pytest.mark.parametrize(
    ("status", "visible", "hidden"),
    [
        ("active", "active-schedule", "paused-schedule"),
        ("paused", "paused-schedule", "active-schedule"),
    ],
)
def test_schedule_list_status_filter_human(schedule_store_path, capsys, status, visible, hidden):
    _add_active_and_paused_schedules()
    command, parser = _command_and_parser()

    output = _run_list(command, parser, capsys, "--status", status)

    assert visible in output
    assert hidden not in output


def test_schedule_list_default_human_output_remains_unfiltered(schedule_store_path, capsys):
    _add_active_and_paused_schedules()
    command, parser = _command_and_parser()

    output = _run_list(command, parser, capsys)

    assert "active-schedule" in output
    assert "paused-schedule" in output


@pytest.mark.parametrize(
    ("status", "expected_names"),
    [
        (None, {"active-schedule", "paused-schedule"}),
        ("active", {"active-schedule"}),
        ("paused", {"paused-schedule"}),
    ],
)
def test_schedule_list_status_filter_json(schedule_store_path, capsys, status, expected_names):
    _add_active_and_paused_schedules()
    original_store = schedule_store_path.read_bytes()
    command, parser = _command_and_parser()
    argv = ("--json",) if status is None else ("--json", "--status", status)

    output = _run_list(command, parser, capsys, *argv)

    payload = json.loads(output)
    _assert_list_json_schema(payload, expected_names)
    if status is not None:
        _assert_filtered_json_rows(payload["schedules"], status)
    assert schedule_store_path.read_bytes() == original_store


@pytest.mark.parametrize("as_json", [False, True])
def test_schedule_list_empty_filtered_result_succeeds(schedule_store_path, capsys, as_json):
    ScheduleStore().add("active-schedule", "0 3 * * *", "connector_sync", {})
    command, parser = _command_and_parser()
    argv = ("--status", "paused", "--json") if as_json else ("--status", "paused")

    output = _run_list(command, parser, capsys, *argv)

    if as_json:
        assert json.loads(output) == {"action": "list", "count": 0, "schedules": []}
    else:
        assert output.endswith("  (none yet — add one with `r4 schedule add`)\n")


def test_schedule_list_rejects_invalid_status_before_store_access(schedule_store_path):
    _, parser = _command_and_parser()

    with patch.object(ScheduleCommand, "_store") as store:
        with pytest.raises(SystemExit) as exc_info:
            parser.parse_args(["schedule", "list", "--status", "unknown"])

    assert exc_info.value.code == 2
    store.assert_not_called()
