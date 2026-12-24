"""Regression tests for local schedule CLI parameter handling."""

import json
from argparse import ArgumentParser, Namespace
from dataclasses import replace
from datetime import datetime
from unittest.mock import patch

import pytest

from r4._cli.schedule import ScheduleCommand
from r4.schedule_store import ScheduleStore


@pytest.fixture
def schedule_store_path(tmp_path, monkeypatch):
    path = tmp_path / "schedules.json"
    monkeypatch.setenv("R4_SCHEDULE_STORE", str(path))
    return path


def _add_args(*params: str) -> Namespace:
    return Namespace(
        name="nightly",
        cron="0 3 * * *",
        job_type="connector_sync",
        param=list(params),
    )


def _assert_mutation_payload(payload, action, enabled, schedule_id=None, next_run=True):
    schedule = payload["schedule"]
    assert payload["action"] == action
    assert schedule["name"] == "nightly"
    assert schedule["cron"] == "0 3 * * *"
    assert schedule["enabled"] is enabled
    assert (schedule["next_run"] is not None) is next_run
    assert schedule["schedule_id"]
    if schedule_id is not None:
        assert schedule["schedule_id"] == schedule_id


def test_schedule_mutations_emit_json(schedule_store_path, capsys):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)

    def run_json(*argv: str):
        args = parser.parse_args(["schedule", *argv, "--json"])
        assert command.handle(args) == 0
        captured = capsys.readouterr()
        assert captured.err == ""
        assert len(captured.out.splitlines()) == 1
        return json.loads(captured.out)

    added = run_json(
        "add",
        "--name",
        "nightly",
        "--cron",
        "0 3 * * *",
        "--job-type",
        "connector_sync",
    )
    _assert_mutation_payload(added, "add", enabled=True)
    schedule_id = added["schedule"]["schedule_id"]

    edited = run_json("edit", "nightly", "--param", "alpha=updated", "--param", "beta=two")
    _assert_mutation_payload(edited, "edit", enabled=True, schedule_id=schedule_id)
    assert edited["schedule"]["params"] == {"alpha": "updated", "beta": "two"}

    paused = run_json("pause", schedule_id)
    _assert_mutation_payload(
        paused, "pause", enabled=False, schedule_id=schedule_id, next_run=False
    )

    resumed = run_json("resume", schedule_id)
    _assert_mutation_payload(resumed, "resume", enabled=True, schedule_id=schedule_id)

    removed = run_json("remove", schedule_id)
    _assert_mutation_payload(removed, "remove", enabled=True, schedule_id=schedule_id)


def test_schedule_edit_updates_cron_and_params_without_changing_identity(
    schedule_store_path, capsys
):
    store = ScheduleStore()
    original = store.add(
        "nightly",
        "0 3 * * *",
        "connector_sync",
        {"alpha": "one", "unchanged": "original"},
        now=datetime(2025, 1, 1, 2, 59),
    )
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(
        [
            "schedule",
            "edit",
            original.name,
            "--cron",
            "30 4 * * *",
            "--param",
            "alpha=two",
            "--param",
            "beta=three",
        ]
    )

    with patch("r4.schedule_store.datetime") as clock:
        clock.now.return_value = datetime(2025, 1, 2, 12, 0)
        status = command.handle(args)

    assert status == 0
    captured = capsys.readouterr()
    assert captured.out == f"✓ Edited schedule: {original.schedule_id} (nightly)\n"
    assert captured.err == ""
    expected = replace(
        original,
        cron="30 4 * * *",
        params={"alpha": "two", "beta": "three"},
        next_run="2025-01-03T04:30:00",
    )
    assert store.get(original.schedule_id) == expected


@pytest.mark.parametrize(
    ("options", "diagnostic"),
    [
        (["--cron", "not a cron"], "Invalid cron expression"),
        (["--param", "missing-separator"], "expected KEY=VALUE"),
        (["--param", "=value"], "key must not be empty"),
    ],
    ids=["cron", "param-separator", "param-key"],
)
def test_schedule_edit_refuses_invalid_changes_without_writing(
    schedule_store_path, capsys, options, diagnostic
):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {"alpha": "one"})
    original_contents = schedule_store_path.read_bytes()
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "edit", original.schedule_id, *options])

    status = command.handle(args)

    captured = capsys.readouterr()
    assert status == 1
    assert diagnostic in captured.out + captured.err
    assert "Traceback" not in captured.err
    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(original.schedule_id) == original


def test_schedule_edit_missing_target_emits_structured_not_found(schedule_store_path, capsys):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(
        ["schedule", "edit", "missing-schedule", "--cron", "0 4 * * *", "--json"]
    )

    status = command.handle(args)

    captured = capsys.readouterr()
    assert status == 1
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "action": "edit",
        "schedule": None,
        "error": "Schedule not found: missing-schedule",
    }
    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(original.schedule_id) == original


def test_schedule_edit_keeps_paused_schedule_without_next_run(schedule_store_path):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {"alpha": "one"})
    paused = store.pause(original.schedule_id)

    with patch.object(store, "_save", wraps=store._save) as save:
        edited = store.edit(
            paused.name,
            cron="15 5 * * *",
            params={"beta": "two"},
            now=datetime(2025, 1, 2, 12, 0),
        )

    save.assert_called_once()
    assert edited == replace(
        paused,
        cron="15 5 * * *",
        params={"beta": "two"},
        next_run=None,
    )
    assert store.get(original.schedule_id) == edited


def test_schedule_edit_rejects_unschedulable_cron_for_paused_schedule(schedule_store_path):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})
    paused = store.pause(original.schedule_id)
    original_contents = schedule_store_path.read_bytes()

    with pytest.raises(ValueError, match="no next run within one year"):
        store.edit(paused.schedule_id, cron="0 0 31 2 *")

    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(paused.schedule_id) == paused


def test_edit_renames_schedule_and_changes_job_type(schedule_store_path, capsys):
    store = ScheduleStore()
    original = store.add(
        "nightly",
        "0 3 * * *",
        "connector_sync",
        {"alpha": "one"},
        now=datetime(2025, 1, 1, 2, 59),
    )
    paused = store.pause(original.schedule_id)
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(
        [
            "schedule",
            "edit",
            original.schedule_id,
            "--name",
            "weekly",
            "--job-type",
            "recipe_run",
            "--json",
        ]
    )

    assert command.handle(args) == 0

    captured = capsys.readouterr()
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["action"] == "edit"
    assert payload["schedule"]["name"] == "weekly"
    assert payload["schedule"]["job_type"] == "recipe_run"
    assert payload["schedule"]["schedule_id"] == original.schedule_id
    assert payload["schedule"]["status"] == "paused"
    assert store.get(original.schedule_id) == replace(paused, name="weekly", job_type="recipe_run")


def test_schedule_edit_name_and_job_type_combine_with_cron_and_params(schedule_store_path):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {"alpha": "one"})

    edited = store.edit(
        original.schedule_id,
        name="weekly",
        job_type="recipe_run",
        cron="30 4 * * *",
        params={"beta": "two"},
        now=datetime(2025, 1, 1, 2, 59),
    )

    assert edited == replace(
        original,
        name="weekly",
        job_type="recipe_run",
        cron="30 4 * * *",
        params={"beta": "two"},
        next_run="2025-01-01T04:30:00",
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [("name", "weekly"), ("job_type", "recipe_run")],
    ids=["name", "job-type"],
)
def test_schedule_edit_identity_fields_change_independently(schedule_store_path, field, value):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})

    edited = store.edit(
        original.schedule_id,
        **{field: value},
        now=datetime(2025, 1, 1, 2, 59),
    )

    assert edited == replace(original, **{field: value, "next_run": "2025-01-01T03:00:00"})


def test_schedule_edit_rejects_duplicate_name_without_writing(schedule_store_path):
    store = ScheduleStore()
    first = store.add("first", "0 3 * * *", "connector_sync", {})
    second = store.add("second", "0 4 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()

    with pytest.raises(ValueError, match="Schedule name already exists: first"):
        store.edit(second.schedule_id, name="first")

    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(first.schedule_id) == first
    assert store.get(second.schedule_id) == second


def test_schedule_edit_allows_unchanged_name(schedule_store_path):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})
    paused = store.pause(original.schedule_id)

    edited = store.edit(paused.schedule_id, name=paused.name)

    assert edited == paused


@pytest.mark.parametrize("name", ["", " ", "\t"], ids=["empty", "spaces", "tab"])
def test_schedule_edit_rejects_blank_name_without_writing(schedule_store_path, name):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()

    with pytest.raises(ValueError, match="Schedule name must not be blank"):
        store.edit(original.schedule_id, name=name)

    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(original.schedule_id) == original


def test_schedule_edit_without_mutable_fields_emits_json_error_without_writing(
    schedule_store_path, capsys
):
    store = ScheduleStore()
    original = store.add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "edit", original.schedule_id, "--json"])

    assert command.handle(args) == 1

    captured = capsys.readouterr()
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "action": "edit",
        "schedule": None,
        "error": "No changes specified; provide at least one field to edit",
    }
    assert schedule_store_path.read_bytes() == original_contents


@pytest.mark.parametrize("action", ["pause", "resume", "remove"])
def test_schedule_lifecycle_not_found_emits_json(schedule_store_path, capsys, action):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    missing_id = "missing-schedule"
    args = parser.parse_args(["schedule", action, missing_id, "--json"])

    assert command.handle(args) == 1

    captured = capsys.readouterr()
    assert captured.err == ""
    assert len(captured.out.splitlines()) == 1
    payload = json.loads(captured.out)
    assert payload["action"] == action
    assert payload["schedule"] is None
    assert missing_id in payload["error"]
    assert f"✗ Schedule not found: {missing_id}" not in captured.out


def test_pause_reports_storage_failure_json(schedule_store_path, capsys):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "pause", "sched-1", "--json"])

    with patch.object(ScheduleStore, "pause", side_effect=OSError("storage unavailable")):
        status = command.handle(args)

    captured = capsys.readouterr()
    assert status == 1
    assert captured.err == ""
    assert len(captured.out.splitlines()) == 1
    assert json.loads(captured.out) == {
        "action": "pause",
        "schedule": None,
        "error": "storage unavailable",
    }
    assert "Traceback" not in captured.err
    assert "Paused schedule" not in captured.out


def test_pause_storage_failure_text_returns_error(schedule_store_path, capsys):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "pause", "sched-1"])

    with patch.object(ScheduleStore, "pause", side_effect=OSError("storage unavailable")):
        status = command.handle(args)

    captured = capsys.readouterr()
    assert status == 1
    assert captured.out == ""
    assert captured.err == "✗ storage unavailable\n"
    assert "Traceback" not in captured.err
    assert "Paused schedule" not in captured.out
    assert "Resumed schedule" not in captured.out


def test_schedule_list_json_includes_enabled_state(schedule_store_path, capsys):
    store = ScheduleStore()
    store.add("active", "0 3 * * *", "connector_sync", {})
    paused = store.add("paused", "0 4 * * *", "connector_sync", {})
    store.pause(paused.schedule_id)

    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "list", "--json"])

    assert command.handle(args) == 0
    captured = capsys.readouterr()
    assert captured.err == ""
    rows = json.loads(captured.out)
    assert [(row["status"], row["enabled"], type(row["enabled"])) for row in rows] == [
        ("active", True, bool),
        ("paused", False, bool),
    ]


def test_show_json_returns_one_schedule(schedule_store_path, capsys):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)

    add_args = parser.parse_args(
        [
            "schedule",
            "add",
            "--name",
            "nightly",
            "--cron",
            "0 3 * * *",
            "--job-type",
            "connector_sync",
            "--param",
            "alpha=one",
            "--json",
        ]
    )
    assert command.handle(add_args) == 0
    added = json.loads(capsys.readouterr().out)["schedule"]

    show_args = parser.parse_args(["schedule", "show", added["schedule_id"], "--json"])
    assert command.handle(show_args) == 0

    captured = capsys.readouterr()
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["schedule_id"] == added["schedule_id"]
    assert payload["name"] == "nightly"
    assert payload["cron"] == "0 3 * * *"
    assert payload["params"] == {"alpha": "one"}
    assert payload["enabled"] is True


def test_show_by_name_matches_id_and_human_output(schedule_store_path, capsys):
    record = ScheduleStore().add("nightly", "0 3 * * *", "connector_sync", {"alpha": "one"})
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)

    by_id = parser.parse_args(["schedule", "show", record.schedule_id, "--json"])
    assert command.handle(by_id) == 0
    id_payload = json.loads(capsys.readouterr().out)
    by_name = parser.parse_args(["schedule", "show", record.name, "--json"])
    assert command.handle(by_name) == 0
    name_payload = json.loads(capsys.readouterr().out)
    assert name_payload == id_payload

    human_args = parser.parse_args(["schedule", "show", record.name])
    assert command.handle(human_args) == 0
    captured = capsys.readouterr()
    assert captured.err == ""
    assert record.schedule_id in captured.out
    assert record.name in captured.out
    assert record.cron in captured.out


def test_show_unknown_schedule_returns_not_found_without_writing(schedule_store_path, capsys):
    record = ScheduleStore().add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", "show", "missing-schedule"])

    assert command.handle(args) != 0

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Schedule not found: missing-schedule" in captured.err
    assert "Traceback" not in captured.err
    assert schedule_store_path.read_bytes() == original_contents
    assert ScheduleStore().get(record.schedule_id) == record


@pytest.mark.parametrize(
    ("param", "diagnostic"),
    [("missing-separator", "expected KEY=VALUE"), ("=value", "key must not be empty")],
)
def test_add_rejects_malformed_params(schedule_store_path, capsys, param, diagnostic):
    result = ScheduleCommand()._add(_add_args(param))

    captured = capsys.readouterr()
    assert result != 0
    assert captured.out == ""
    assert "Invalid --param" in captured.err
    assert diagnostic in captured.err
    assert param in captured.err
    assert not schedule_store_path.exists()


def test_schedule_json_errors_cover_validation_and_storage_failures(schedule_store_path, capsys):
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)

    def assert_json_failure(argv, action, null_key, store_method=None):
        args = parser.parse_args(["schedule", *argv, "--json"])
        if store_method is None:
            status = command.handle(args)
        else:
            with patch.object(
                ScheduleStore, store_method, side_effect=OSError("storage unavailable")
            ):
                status = command.handle(args)

        captured = capsys.readouterr()
        assert (status, captured.err, len(captured.out.splitlines())) == (1, "", 1)
        payload = json.loads(captured.out)
        assert set(payload) == {"action", null_key, "error"}
        assert payload["action"] == action
        assert payload[null_key] is None
        assert payload["error"]
        assert "Traceback" not in captured.out
        assert "Traceback" not in captured.err

    assert_json_failure(
        [
            "add",
            "--name",
            "nightly",
            "--cron",
            "0 3 * * *",
            "--job-type",
            "connector_sync",
            "--param",
            "missing-separator",
        ],
        "add",
        "schedule",
    )
    assert_json_failure(["list"], "list", "schedule", "list")
    assert_json_failure(["resume", "sched-1"], "resume", "schedule", "resume")
    assert_json_failure(["remove", "sched-1"], "remove", "schedule", "remove")


@pytest.mark.parametrize("action", ["list", "pause", "resume", "remove"])
def test_unreadable_store_errors_for_list_and_mutations(schedule_store_path, capsys, action):
    original = b'{"version": 1, "schedules": ['
    schedule_store_path.write_bytes(original)
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(
        ["schedule", action, *([] if action == "list" else ["sched-1"]), "--json"]
    )

    with patch("r4.schedule_store.os.replace") as replace:
        status = command.handle(args)
        replace.assert_not_called()

    captured = capsys.readouterr()
    assert (status, captured.err, len(captured.out.splitlines())) == (1, "", 1)
    payload = json.loads(captured.out)
    assert set(payload) == {"action", "schedule", "error"}
    assert (payload["action"], payload["schedule"]) == (action, None)
    assert "unreadable" in payload["error"]
    assert "Schedule not found" not in captured.out
    assert "Traceback" not in captured.out

    assert schedule_store_path.read_bytes() == original


@pytest.mark.parametrize("action", ["list", "pause", "resume", "remove"])
def test_unreadable_store_errors_for_list_and_mutations_text(schedule_store_path, capsys, action):
    original = b'{"version": 1, "schedules": ['
    schedule_store_path.write_bytes(original)
    command = ScheduleCommand()
    parser = ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    command.register(subparsers)
    args = parser.parse_args(["schedule", action, *([] if action == "list" else ["sched-1"])])

    with patch("r4.schedule_store.os.replace") as replace:
        status = command.handle(args)
        replace.assert_not_called()

    captured = capsys.readouterr()
    assert (status, captured.out) == (1, "")
    assert captured.err.startswith("✗ ")
    assert "unreadable" in captured.err
    assert "Schedule not found" not in captured.err
    assert "Traceback" not in captured.err

    assert schedule_store_path.read_bytes() == original


def test_add_preserves_valid_params(schedule_store_path, capsys):
    result = ScheduleCommand()._add(_add_args("alpha=one", "key=value=with=equals", "empty="))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    records = ScheduleStore().list()
    assert len(records) == 1
    assert records[0].params == {
        "alpha": "one",
        "key": "value=with=equals",
        "empty": "",
    }
    assert schedule_store_path.exists()


@pytest.mark.parametrize("status", ["active", "paused"])
def test_add_rejects_duplicate_name_without_rewriting_store(schedule_store_path, status):
    store = ScheduleStore()
    added = store.add("nightly", "0 3 * * *", "connector_sync", {})
    if status == "paused":
        store.pause(added.schedule_id)
    original_records = store.list()
    original_contents = schedule_store_path.read_bytes()

    with pytest.raises(ValueError, match="Schedule name already exists: nightly"):
        store.add("nightly", "0 4 * * *", "connector_sync", {})

    assert schedule_store_path.read_bytes() == original_contents
    assert store.list() == original_records


def test_add_validation_errors_emit_json(schedule_store_path, capsys):
    store = ScheduleStore()
    store.add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()
    args = _add_args()
    args.as_json = True

    status = ScheduleCommand()._add(args)

    assert status == 1
    captured = capsys.readouterr()
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "action": "add",
        "schedule": None,
        "error": "Schedule name already exists: nightly",
    }
    assert schedule_store_path.read_bytes() == original_contents


def test_add_rejects_unschedulable_cron(schedule_store_path):
    store = ScheduleStore()

    with pytest.raises(ValueError, match="no next run within one year"):
        store.add("never", "0 0 31 2 *", "connector_sync", {})

    assert not schedule_store_path.exists()


def test_add_unschedulable_cron_emits_json(schedule_store_path, capsys):
    args = _add_args()
    args.cron = "0 0 31 2 *"
    args.as_json = True

    status = ScheduleCommand()._add(args)

    assert status == 1
    captured = capsys.readouterr()
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "action": "add",
        "schedule": None,
        "error": "Cron expression has no next run within one year: 0 0 31 2 *",
    }


def test_add_invalid_cron_json_reports_structured_error(schedule_store_path, capsys):
    args = _add_args()
    args.cron = "not a cron"
    args.as_json = True

    assert ScheduleCommand()._add(args) == 1

    captured = capsys.readouterr()
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert set(payload) == {"action", "schedule", "error"}
    assert (payload["action"], payload["schedule"]) == ("add", None)
    assert payload["error"].startswith("Invalid cron expression: ")
    assert not schedule_store_path.exists()


def test_add_invalid_cron_text_stays_on_stdout(schedule_store_path, capsys):
    args = _add_args()
    args.cron = "not a cron"

    assert ScheduleCommand()._add(args) == 1

    captured = capsys.readouterr()
    assert captured.out.startswith("Invalid cron expression:\n  - ")
    assert captured.err == ""


def test_add_duplicate_name_cli_returns_clean_error(schedule_store_path, capsys):
    command = ScheduleCommand()
    assert command._add(_add_args()) == 0
    capsys.readouterr()
    original_contents = schedule_store_path.read_bytes()

    result = command._add(_add_args())

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert "Schedule name already exists: nightly" in captured.err
    assert "Traceback" not in captured.err
    assert schedule_store_path.read_bytes() == original_contents
    assert len(ScheduleStore().list()) == 1


def test_add_reports_unreadable_store_json(schedule_store_path, capsys):
    args = _add_args()
    args.as_json = True

    with patch.object(ScheduleStore, "add", side_effect=OSError("storage unavailable")):
        assert ScheduleCommand()._add(args) == 1

    captured = capsys.readouterr()
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "action": "add",
        "schedule": None,
        "error": "storage unavailable",
    }


def test_add_reports_unreadable_store_text(schedule_store_path, capsys):
    with patch.object(ScheduleStore, "add", side_effect=OSError("storage unavailable")):
        assert ScheduleCommand()._add(_add_args()) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "✗ storage unavailable\n"
    assert "Traceback" not in captured.err


def test_existing_duplicate_names_remain_readable_without_rewrite(schedule_store_path):
    store = ScheduleStore()
    first = store.add("first", "0 3 * * *", "connector_sync", {})
    second = store.add("second", "0 4 * * *", "connector_sync", {})
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"][0]["name"] = "nightly"
    payload["schedules"][1]["name"] = "nightly"
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")
    original_contents = schedule_store_path.read_bytes()

    records = store.list()

    assert [record.schedule_id for record in records] == [
        first.schedule_id,
        second.schedule_id,
    ]
    assert store.get("nightly") == records[0]
    assert schedule_store_path.read_bytes() == original_contents


@pytest.mark.parametrize("remove_by_id", [False, True], ids=["name", "exact-id"])
def test_remove_deletes_only_addressed_duplicate_name(schedule_store_path, remove_by_id):
    store = ScheduleStore()
    store.add("first", "0 3 * * *", "connector_sync", {})
    store.add("second", "0 4 * * *", "connector_sync", {})
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"][0]["name"] = "nightly"
    payload["schedules"][1]["name"] = "nightly"
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")
    first, second = store.list()

    target = second.schedule_id if remove_by_id else "nightly"
    removed = second if remove_by_id else first
    remaining = first if remove_by_id else second

    assert store.remove(target) == removed
    assert store.list() == [remaining]


def _store_with_malformed_record(schedule_store_path):
    store = ScheduleStore()
    valid = store.add(
        name="nightly",
        cron="0 3 * * *",
        job_type="connector_sync",
        params={"alpha": "one"},
    )
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"].insert(0, {"name": "broken"})
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")
    return store, valid


def _assert_raw_entries(path, *expected):
    entries = json.loads(path.read_text(encoding="utf-8"))["schedules"]
    for entry in expected:
        assert entry in entries


def test_add_preserves_unparsed_schedule_entries(schedule_store_path):
    store, valid = _store_with_malformed_record(schedule_store_path)
    malformed = {"name": "broken"}
    unknown = {"schedule_id": "future", "version": 99, "payload": {"opaque": True}}
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"].append(unknown)
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")

    added = store.add("weekly", "0 4 * * *", "connector_sync", {})

    assert {record.schedule_id for record in store.list()} == {
        valid.schedule_id,
        added.schedule_id,
    }
    _assert_raw_entries(schedule_store_path, malformed, unknown)


def test_status_transition_preserves_unparsed_schedule_entries(schedule_store_path):
    with patch("r4.schedule_store.datetime") as clock:
        clock.now.return_value = datetime(2025, 1, 1, 2, 59)
        store, valid = _store_with_malformed_record(schedule_store_path)
        malformed = {"name": "broken"}
        unknown = {"schedule_id": "future", "version": 99, "payload": {"opaque": True}}
        payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
        payload["schedules"].append(unknown)
        schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")

        paused = store.pause(valid.schedule_id)

        assert paused == replace(valid, status="paused", next_run=None)
        _assert_raw_entries(schedule_store_path, malformed, unknown)

        resumed = store.resume(valid.schedule_id)

        assert resumed == valid
        _assert_raw_entries(schedule_store_path, malformed, unknown)


def test_remove_preserves_unparsed_schedule_entries(schedule_store_path):
    store, valid = _store_with_malformed_record(schedule_store_path)
    malformed = {"name": "broken"}
    unknown = {"schedule_id": "future", "version": 99, "payload": {"opaque": True}}
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    payload["schedules"].append(unknown)
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")

    assert store.remove(valid.schedule_id) == valid
    assert store.list() == []
    entries = json.loads(schedule_store_path.read_text(encoding="utf-8"))["schedules"]
    assert entries == [malformed, unknown]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("params", None),
        ("params", []),
        ("schedule_id", None),
        ("name", 42),
        ("cron", []),
        ("job_type", {}),
        ("status", None),
        ("status", "unknown"),
        ("created_at", None),
        ("created_at", 123),
        ("next_run", 123),
        ("next_run", []),
    ],
    ids=[
        "params-null",
        "params-array",
        "schedule-id-null",
        "name-number",
        "cron-array",
        "job-type-object",
        "status-null",
        "status-unknown",
        "created-at-null",
        "created-at-number",
        "next-run-number",
        "next-run-array",
    ],
)
def test_malformed_record_fields_are_skipped_without_hiding_valid_schedules(
    schedule_store_path, caplog, field, value
):
    store = ScheduleStore()
    before = store.add("before", "0 3 * * *", "connector_sync", {})
    after = store.add("after", "0 4 * * *", "connector_sync", {})
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    malformed = before.to_dict()
    malformed["schedule_id"] = "sched-malformed"
    malformed["name"] = "malformed"
    malformed[field] = value
    payload["schedules"].insert(1, malformed)
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")
    original_contents = schedule_store_path.read_bytes()

    with caplog.at_level("WARNING", logger="r4.schedule_store"):
        records = store.list()

    assert [record.schedule_id for record in records] == [
        before.schedule_id,
        after.schedule_id,
    ]
    assert "Skipping malformed schedule record" in caplog.text
    assert schedule_store_path.read_bytes() == original_contents


@pytest.mark.parametrize("field", ["schedule_id", "name", "cron", "job_type"])
def test_missing_required_record_metadata_is_skipped(schedule_store_path, field):
    store = ScheduleStore()
    valid = store.add("valid", "0 3 * * *", "connector_sync", {})
    payload = json.loads(schedule_store_path.read_text(encoding="utf-8"))
    malformed = valid.to_dict()
    del malformed[field]
    payload["schedules"].append(malformed)
    schedule_store_path.write_text(json.dumps(payload), encoding="utf-8")

    assert [record.schedule_id for record in store.list()] == [valid.schedule_id]


@pytest.mark.parametrize(
    "schedules",
    [None, 42, {"unexpected": "value"}],
    ids=["null", "scalar", "object"],
)
def test_malformed_schedule_collection_returns_empty_without_rewrite(
    schedule_store_path, schedules
):
    schedule_store_path.write_text(
        json.dumps({"version": 1, "schedules": schedules}), encoding="utf-8"
    )
    original_contents = schedule_store_path.read_bytes()
    store = ScheduleStore()

    assert store.list() == []
    assert store.get("missing") is None
    assert schedule_store_path.read_bytes() == original_contents


def test_malformed_record_does_not_hide_valid_schedules(schedule_store_path):
    store, valid = _store_with_malformed_record(schedule_store_path)
    original_contents = schedule_store_path.read_bytes()

    records = store.list()

    assert [record.to_dict() for record in records] == [valid.to_dict()]
    assert schedule_store_path.read_bytes() == original_contents

    added = store.add("weekly", "0 4 * * *", "connector_sync", {})
    assert {record.schedule_id for record in store.list()} == {
        valid.schedule_id,
        added.schedule_id,
    }


def test_save_preserves_previous_store_when_replace_fails(schedule_store_path, monkeypatch):
    store = ScheduleStore()
    record = store.add("nightly", "0 3 * * *", "connector_sync", {})
    original_contents = schedule_store_path.read_bytes()
    assert not list(schedule_store_path.parent.glob("*.tmp"))

    def fail_replace(_source, _destination):
        raise OSError("replace failed")

    monkeypatch.setattr("r4.schedule_store.os.replace", fail_replace)

    with pytest.raises(OSError, match="replace failed"):
        store.pause(record.schedule_id)

    assert schedule_store_path.read_bytes() == original_contents
    assert store.get(record.schedule_id) == record
    assert not list(schedule_store_path.parent.glob("*.tmp"))


def test_malformed_record_does_not_block_status_transitions(schedule_store_path):
    with patch("r4.schedule_store.datetime") as clock:
        clock.now.return_value = datetime(2025, 1, 1, 2, 59)
        store, valid = _store_with_malformed_record(schedule_store_path)

        paused = store.pause(valid.schedule_id)
        resumed = store.resume(valid.schedule_id)

    assert paused == replace(valid, status="paused", next_run=None)
    assert resumed == valid
    assert store.get(valid.schedule_id) == resumed
    assert store.remove(valid.schedule_id) == resumed
    assert store.list() == []


def test_resume_recomputes_next_run_from_resume_time(schedule_store_path):
    store = ScheduleStore()
    pause_time = datetime(2025, 1, 1, 2, 59)
    resume_time = datetime(2025, 1, 2, 12, 0)

    with patch("r4.schedule_store.datetime") as clock:
        clock.now.return_value = pause_time
        added = store.add("nightly", "0 3 * * *", "connector_sync", {"alpha": "one"})
        paused = store.pause(added.schedule_id)
        assert store.get(added.schedule_id) == paused
        clock.now.return_value = resume_time
        resumed = store.resume(added.schedule_id)

    assert paused == replace(added, status="paused", next_run=None)
    assert resumed == replace(added, status="active", next_run="2025-01-03T03:00:00")
    assert store.get(added.schedule_id) == resumed
