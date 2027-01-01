"""H5 (TB 4.0 harness plan 2026-10-24): same-call and A/B loops trip the guard.

Two loops ran undetected because their results changed: one timing benchmark
``shell_exec`` ran 181 times (biped ``ifD6J9q``, about 2 h), and two heredoc
scripts alternated about 53 times (layout ``HUWHQob``). The old guard needs
identical results too. Now 6 identical calls in a row, or an A/B pair over 6
steps, trip it whatever the results — except polls (``sleep``/``tail``/
``watch``/``wait``), selected scheduler and monitoring probes and read-only
probes. Repeated ``squeue`` is not exempt.
The guard runs in unattended runs (``R4_AUTONOMOUS=1``), where a trip is a
nudge; ``R4_COMPANION_SAME_CALL_GUARD=0`` is the off-switch there and ``=1``
opts an interactive session in (review 2026-10-24: an interactive user
watching a Slurm job with ``squeue`` was switched to answer mode).
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from r4.companion.agent import ResearchCompanion, _should_switch_to_answer_mode


@pytest.fixture(autouse=True)
def _guard_on(monkeypatch):
    """An unattended run, the switch unset: the guard's default-on case."""
    monkeypatch.delenv("R4_COMPANION_SAME_CALL_GUARD", raising=False)
    monkeypatch.setenv("R4_AUTONOMOUS", "1")


def _shell(command: str, result: str) -> dict[str, str]:
    arguments = json.dumps({"command": command}, sort_keys=True, separators=(",", ":"))
    return {"name": "shell_exec", "arguments": arguments, "result": result}


def _timed(command: str, count: int) -> list[dict[str, str]]:
    return [_shell(command, f"elapsed {0.41 + i / 100:.2f}s") for i in range(count)]


_BENCH = "cd /app && python3 bench_timing.py --steps 400"
_SCRIPT_A = "python3 - <<'EOF'\nimport layout\nlayout.render(1)\nEOF"
_SCRIPT_B = "python3 - <<'EOF'\nimport layout\nlayout.render(2)\nEOF"


def test_six_identical_calls_with_changing_results_trip_the_guard() -> None:
    reason = _should_switch_to_answer_mode(_timed(_BENCH, 6))
    assert reason is not None
    assert "6 times in a row" in reason


def test_five_identical_calls_do_not() -> None:
    assert _should_switch_to_answer_mode(_timed(_BENCH, 5)) is None


def test_polling_a_growing_log_is_exempt() -> None:
    steps = [_shell("sleep 60; tail -n 50 job.log", f"epoch {i}") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_read_only_probe_is_exempt() -> None:
    steps = [_shell("cat /app/progress.txt", f"{i}%") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_a_heredoc_that_mentions_wait_is_not_a_poll() -> None:
    script = "python3 - <<'EOF'\nimport time\n# wait for the cache\nprint(time.time())\nEOF"
    assert _should_switch_to_answer_mode(_timed(script, 6)) is not None


def test_ab_alternation_trips_the_guard() -> None:
    steps = []
    for i in range(3):
        steps += [_shell(_SCRIPT_A, f"a {i}"), _shell(_SCRIPT_B, f"b {i}")]
    reason = _should_switch_to_answer_mode(steps)
    assert reason is not None
    assert "alternated" in reason


@pytest.mark.parametrize("value", ["0", "false", "off", "no"])
def test_off_switch(monkeypatch, value) -> None:
    """Every off word works (review 2026-10-24: only ``0`` did)."""
    monkeypatch.setenv("R4_COMPANION_SAME_CALL_GUARD", value)
    assert _should_switch_to_answer_mode(_timed(_BENCH, 8)) is None


def test_interactive_sessions_keep_the_old_guard(monkeypatch) -> None:
    """Review 2026-10-24: off by default without R4_AUTONOMOUS (old code tripped)."""
    monkeypatch.delenv("R4_AUTONOMOUS")
    assert _should_switch_to_answer_mode(_timed(_BENCH, 8)) is None
    monkeypatch.setenv("R4_COMPANION_SAME_CALL_GUARD", "1")
    assert _should_switch_to_answer_mode(_timed(_BENCH, 8)) is not None


@pytest.mark.parametrize(
    "command",
    [
        "sacct -j 4242 --format=State",
        "pjstat",
        "qstat -u me",
        "nvidia-smi",
        "git status --short",
        "curl -s localhost:8000/health",
    ],
)
def test_scheduler_and_monitoring_probes_are_exempt(command) -> None:
    """Review 2026-10-24: watching a job repeats one command while its output changes."""
    assert _should_switch_to_answer_mode(_timed(command, 8)) is None


def test_repeated_squeue_trips_unattended_same_call_guard(monkeypatch) -> None:
    monkeypatch.setenv("R4_AUTONOMOUS", "1")
    monkeypatch.delenv("R4_COMPANION_SAME_CALL_GUARD", raising=False)
    reason = _should_switch_to_answer_mode(_timed("squeue -u $USER", 6))
    assert reason == (
        "the same 'shell_exec' call ran 6 times in a row and only details of its output changed"
    )


@pytest.mark.parametrize("tool", ["team_plan_result", "workflow_results", "platform_health"])
def test_status_like_tools_are_exempt(tool) -> None:
    steps = [{"name": tool, "arguments": '{"id":"r1"}', "result": f"{i}%"} for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_unattended_run_gets_the_change_approach_nudge(monkeypatch) -> None:
    monkeypatch.setenv("R4_AUTONOMOUS", "1")
    model = "glm-5.3@rikyu"
    agent = ResearchCompanion(SimpleNamespace(_config=SimpleNamespace(model=model)), model=model)
    messages: list[dict] = []
    force, cont, _ = agent._post_tool_round_mode_control(
        messages, _timed(_BENCH, 6), force_text_response=False, corrective_nudge_sent=False
    )
    assert (force, cont) == (False, True)
    assert messages[-1]["role"] == "user"
    assert "Change approach" in messages[-1]["content"]


def _read(path: str, offset: int, text: str) -> dict[str, str]:
    arguments = json.dumps({"path": path, "offset": offset}, sort_keys=True, separators=(",", ":"))
    return {"name": "file_read", "arguments": arguments, "result": text}


def test_a_cycle_of_three_unchanged_reads_trips_the_guard() -> None:
    # 2026-12-21: workers re-read lines 74, 3952 and 8207 of one file in turn
    # until their time limit, without an edit.
    cycle = [
        _read("src/client.py", 74, "74|    parser = ..."),
        _read("src/client.py", 3952, "3952|    def run_workflow"),
        _read("src/client.py", 8207, "8207|    bucket_sub = ..."),
    ]
    reason = _should_switch_to_answer_mode((cycle * 3)[:8])
    assert reason is not None and "gave only 3 results" in reason


def test_reading_many_different_places_is_exploration_not_a_loop() -> None:
    steps = [_read("src/client.py", 100 * i, f"{100 * i}|    line") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_a_reread_whose_result_changed_is_not_a_loop() -> None:
    steps = [_read("out/progress.txt", 0, f"step {i % 4}") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_an_edit_in_the_window_is_progress() -> None:
    cycle = [_read("a.py", 1, "1|x"), _read("a.py", 50, "50|y")]
    steps = (cycle * 4)[:7] + [{"name": "file_edit", "arguments": "{}", "result": "ok"}]
    assert _should_switch_to_answer_mode(steps) is None


def test_the_reread_guard_follows_the_same_off_switch(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_SAME_CALL_GUARD", "0")
    cycle = [_read("a.py", 1, "1|x"), _read("a.py", 50, "50|y")]
    assert _should_switch_to_answer_mode(cycle * 4) is None


def _shell(command: str, text: str) -> dict[str, str]:
    arguments = json.dumps({"command": command}, sort_keys=True, separators=(",", ":"))
    return {"name": "shell_exec", "arguments": arguments, "result": text}


def test_read_only_shell_commands_worded_differently_are_the_same_cycle() -> None:
    # 2026-12-21: two outputs 160 times each in 385 calls, never an edit.
    steps = [
        _shell(f"grep -n{'i' * (i % 3)} 'create_job' src/store.py", "job_id = store.create_job(")
        if i % 2
        else _shell(f"sed -n '{10 + i},40p' src/store.py", "Supports Postgres advisory")
        for i in range(8)
    ]
    reason = _should_switch_to_answer_mode(steps)
    assert reason is not None and "gave only 2 results" in reason


def test_shell_edits_with_a_quiet_output_are_progress() -> None:
    steps = [_shell(f"sed -i 's/a{i}/b{i}/' src/store.py", "(no output)") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_shell_reads_with_new_output_are_exploration() -> None:
    steps = [_shell(f"grep -n x{i} src/store.py", f"{i}: x{i}") for i in range(8)]
    assert _should_switch_to_answer_mode(steps) is None


def test_a_shell_command_that_writes_breaks_the_cycle() -> None:
    reads = [
        _shell("grep -n x src/a.py 2>/dev/null", "1: x"),
        _shell("cd src && sed -n 1,9p a.py", "y"),
    ]
    steps = (reads * 4)[:7] + [_shell("grep -n x src/a.py > out.txt", "")]
    assert _should_switch_to_answer_mode(steps) is None
    assert _should_switch_to_answer_mode((reads * 4)[:8]) is not None


def _history(steps: list[dict[str, str]]):
    from r4.companion.agent import _ReadHistory

    history = _ReadHistory()
    for step in steps:
        history.add(step)
    return history


def test_a_cycle_of_four_results_trips_the_long_guard() -> None:
    # 2026-12-22 (#3360): a read and three outputs, about 90 times each.
    cycle = [
        _read("tools/autodev/pipeline.py", 387, "387|def _conclude_pull_error(outco"),
        _shell("grep -n 'return 1' tools/autodev/x.py", "return 1"),
        _shell("sed -n 40,60p tools/autodev/x.py", 'name=record.get("name", ""),'),
        _read("tools/autodev/supervisor.py", 1, "…[665 more lines, 1648 total]"),
    ]
    assert _should_switch_to_answer_mode(cycle * 2) is None, "too wide for the 8-step window"
    reason = _history(cycle * 6).reason()
    assert reason is not None and "gave only 4 results" in reason


def test_long_reading_without_a_change_trips_the_long_guard() -> None:
    # 2026-12-22 (#3221): 397 shell reads, no edit, until the time limit.
    steps = [_shell(f"sed -n {i},{i + 9}p src/client.py", f"line {i}") for i in range(120)]
    reason = _history(steps).reason()
    assert reason is not None and "120 reads in a row" in reason
    assert _history(steps[:119]).reason() is None


def test_an_edit_or_a_test_run_resets_the_long_guard() -> None:
    reads = [_shell(f"sed -n {i},{i + 9}p a.py", f"line {i}") for i in range(119)]
    edit = {"name": "file_edit", "arguments": "{}", "result": "ok"}
    tests = _shell("python -m pytest -q tests/test_a.py", "3 passed")
    assert _history([*reads, edit, *reads]).reason() is None
    assert _history([*reads, tests, *reads]).reason() is None


def test_varied_exploration_does_not_trip_the_long_guard() -> None:
    steps = [_read("src/a.py", 50 * i, f"{50 * i}|x") for i in range(60)]
    assert _history(steps).reason() is None


def test_the_long_guard_follows_the_same_off_switch(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_SAME_CALL_GUARD", "0")
    steps = [_shell(f"sed -n {i},{i + 9}p a.py", f"line {i}") for i in range(130)]
    assert _history(steps).reason() is None


def test_the_agent_nudges_on_a_long_loop_its_short_window_cannot_see(monkeypatch) -> None:
    monkeypatch.setenv("R4_AUTONOMOUS", "1")
    model = "glm-5.3@rikyu"
    agent = ResearchCompanion(SimpleNamespace(_config=SimpleNamespace(model=model)), model=model)
    steps = [_shell(f"sed -n {i},{i + 9}p src/client.py", f"line {i}") for i in range(120)]
    for step in steps:
        agent._read_history.add(step)
    messages: list[dict] = []
    force, cont, _ = agent._post_tool_round_mode_control(
        messages, steps[-8:], force_text_response=False, corrective_nudge_sent=False
    )
    assert (force, cont) == (False, True)
    assert "120 reads in a row" in messages[-1]["content"]
