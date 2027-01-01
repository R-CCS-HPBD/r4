"""S-D64-4 T0 lifecycle conformance with a stand-alone fake runtime.

The 2026-11-24 decision record names restart during a step, failure-tail
handling, cancellation, and venue start/stop.  These cases exercise those
transitions without importing UMRS internals or starting a container engine,
network service, credential provider, or live stand-alone stack.

The lifecycle driver is the conformance target and receives the runtime by
injection.  The fake runtime only models external containers and records
primitive effects; it has no lifecycle policy of its own.  A restart leaves
the fake engine's active container and the driver's durable journal in place,
which makes a duplicate submission visible.  This is a hermetic conformance
harness, not a live stand-alone receipt.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

RUN_ID = "run-lifecycle"
STEP = "uploaded-step"
LOG_TAIL_LINES = 3


@dataclass
class _Container:
    name: str
    kind: str
    log: list[str] = field(default_factory=list)


@dataclass
class _Attempt:
    attempt_id: str
    run_id: str
    step: str
    container: str
    state: str = "running"
    exit_code: int | None = None
    failure_tail: str = ""
    terminal_transitions: int = 0


class _Runtime(Protocol):
    """The narrow runtime seam consumed by the lifecycle conformance driver."""

    def start(self, name: str, kind: str) -> None: ...

    def append_log(self, name: str, lines: list[str]) -> None: ...

    def log_lines(self, name: str) -> list[str]: ...

    def finish(self, name: str) -> None: ...

    def stop(self, name: str) -> None: ...

    def running_containers(self) -> list[str]: ...


class _FakeRuntime:
    """External container state; it survives a fake runtime process restart."""

    def __init__(self) -> None:
        self.containers: dict[str, _Container] = {}
        self.start_calls: dict[str, int] = {}
        self.stop_calls: dict[str, int] = {}

    def start(self, name: str, kind: str) -> None:
        if name in self.containers:
            raise AssertionError(f"duplicate container submission: {name}")
        self.containers[name] = _Container(name=name, kind=kind)
        self.start_calls[name] = self.start_calls.get(name, 0) + 1

    def append_log(self, name: str, lines: list[str]) -> None:
        self.containers[name].log.extend(lines)

    def log_lines(self, name: str) -> list[str]:
        return list(self.containers[name].log)

    def finish(self, name: str) -> None:
        # Finishing removes the container, as a --rm step container does.
        del self.containers[name]

    def stop(self, name: str) -> None:
        del self.containers[name]
        self.stop_calls[name] = self.stop_calls.get(name, 0) + 1

    def running_containers(self) -> list[str]:
        return sorted(self.containers)


class _LifecycleDriver:
    """Small lifecycle adapter under test, with durable attempts and idempotence."""

    def __init__(
        self,
        runtime: _Runtime | None = None,
        journal: dict[tuple[str, str], _Attempt] | None = None,
    ) -> None:
        self.runtime = runtime or _FakeRuntime()
        self.journal = journal if journal is not None else {}
        self._venues: dict[str, str] = {}
        self._process_running = True

    def restart(self) -> _LifecycleDriver:
        """Crash this process, preserving the external engine and durable journal."""
        self._process_running = False
        return _LifecycleDriver(runtime=self.runtime, journal=self.journal)

    def _check_process(self) -> None:
        if not self._process_running:
            raise RuntimeError("the old fake runtime process is stopped")

    def start_step(self, run_id: str, step: str) -> _Attempt:
        """Submit once, or resume the existing attempt after rediscovery."""
        self._check_process()
        key = (run_id, step)
        existing = self.journal.get(key)
        if existing is not None:
            return existing
        container = f"step-{run_id}-{step}-1"
        self.runtime.start(container, kind="step")
        attempt = _Attempt(
            attempt_id=f"{run_id}/{step}/attempt-1",
            run_id=run_id,
            step=step,
            container=container,
        )
        self.journal[key] = attempt
        return attempt

    def finish_step(
        self,
        run_id: str,
        step: str,
        *,
        exit_code: int = 0,
        log_lines: list[str] | None = None,
    ) -> _Attempt:
        """Complete an active attempt once; later terminal notifications replay."""
        attempt = self.start_step(run_id, step)
        if attempt.state != "running":
            return attempt
        self.runtime.append_log(attempt.container, log_lines or [])
        tail = self.runtime.log_lines(attempt.container)[-LOG_TAIL_LINES:]
        self.runtime.finish(attempt.container)
        attempt.exit_code = exit_code
        attempt.state = "succeeded" if exit_code == 0 else "failed"
        if exit_code:
            attempt.failure_tail = "\n".join(tail)
        attempt.terminal_transitions += 1
        return attempt

    def cancel(self, run_id: str) -> None:
        """Cancel every active step of a run, without resubmitting or double-stopping."""
        self._check_process()
        for attempt in self.journal.values():
            if attempt.run_id == run_id and attempt.state == "running":
                self.runtime.stop(attempt.container)
                attempt.state = "cancelled"
                attempt.terminal_transitions += 1

    def start_venue(self, name: str) -> str:
        self._check_process()
        existing = self._venues.get(name)
        if existing is not None:
            return existing
        container = f"venue-{name}"
        self.runtime.start(container, kind="venue")
        self._venues[name] = container
        return container

    def stop_venue(self, name: str) -> None:
        self._check_process()
        container = self._venues.pop(name, None)
        if container is not None:
            self.runtime.stop(container)

    def attempts_for(self, run_id: str, step: str) -> list[_Attempt]:
        return [
            attempt
            for (attempt_run, attempt_step), attempt in self.journal.items()
            if (attempt_run, attempt_step) == (run_id, step)
        ]


def _assert_no_orphan_containers(runtime: _FakeRuntime) -> None:
    assert runtime.running_containers() == []


def _assert_no_duplicate_attempt(driver: _LifecycleDriver, runtime: _FakeRuntime) -> None:
    attempts = driver.attempts_for(RUN_ID, STEP)
    assert len(attempts) == 1
    assert attempts[0].attempt_id == f"{RUN_ID}/{STEP}/attempt-1"
    assert runtime.start_calls[attempts[0].container] == 1


def test_restart_mid_step_resumes_original_attempt_exactly_once() -> None:
    runtime = _FakeRuntime()
    driver = _LifecycleDriver(runtime=runtime)
    original = driver.start_step(RUN_ID, STEP)
    assert (original.state, runtime.running_containers()) == (
        "running",
        [original.container],
    )

    restarted = driver.restart()
    resumed = restarted.start_step(RUN_ID, STEP)

    assert resumed is original
    assert (resumed.attempt_id, resumed.state) == (original.attempt_id, "running")
    assert runtime.running_containers() == [original.container]

    completed = restarted.finish_step(RUN_ID, STEP, log_lines=["step finished"])
    replayed = restarted.finish_step(RUN_ID, STEP, log_lines=["duplicate notification"])

    assert completed is replayed is original
    assert (original.state, original.terminal_transitions) == ("succeeded", 1)
    _assert_no_duplicate_attempt(restarted, runtime)
    _assert_no_orphan_containers(runtime)


def test_failure_tail_is_bounded_and_terminal_cleanup_is_idempotent() -> None:
    runtime = _FakeRuntime()
    driver = _LifecycleDriver(runtime=runtime)
    attempt = driver.start_step(RUN_ID, STEP)
    lines = ["setup", "input staged", "ValueError: exploded", "worker exited"]

    failed = driver.finish_step(RUN_ID, STEP, exit_code=23, log_lines=lines)
    replayed = driver.finish_step(RUN_ID, STEP, exit_code=0, log_lines=["overwrite"])

    assert failed is attempt
    assert replayed is attempt
    assert attempt.state == "failed"
    assert attempt.exit_code == 23
    assert attempt.failure_tail == "input staged\nValueError: exploded\nworker exited"
    assert "setup" not in attempt.failure_tail
    assert attempt.terminal_transitions == 1
    _assert_no_duplicate_attempt(driver, runtime)
    _assert_no_orphan_containers(runtime)


def test_cancel_stops_active_step_without_orphan_or_duplicate_attempt() -> None:
    runtime = _FakeRuntime()
    driver = _LifecycleDriver(runtime=runtime)
    attempt = driver.start_step(RUN_ID, STEP)

    driver.cancel(RUN_ID)
    driver.cancel(RUN_ID)
    rediscovered = driver.start_step(RUN_ID, STEP)

    assert rediscovered is attempt
    assert attempt.state == "cancelled"
    assert attempt.terminal_transitions == 1
    assert runtime.stop_calls[attempt.container] == 1
    _assert_no_duplicate_attempt(driver, runtime)
    _assert_no_orphan_containers(runtime)


def test_venue_start_stop_is_idempotent_and_leaves_no_containers() -> None:
    runtime = _FakeRuntime()
    driver = _LifecycleDriver(runtime=runtime)
    venue = driver.start_venue("frontend")
    assert driver.start_venue("frontend") == venue
    assert runtime.start_calls[venue] == 1

    # A completed step does not make venue teardown skip its own cleanup.
    driver.start_step(RUN_ID, STEP)
    driver.finish_step(RUN_ID, STEP, log_lines=["done"])
    driver.stop_venue("frontend")
    driver.stop_venue("frontend")

    assert runtime.stop_calls[venue] == 1
    _assert_no_duplicate_attempt(driver, runtime)
    _assert_no_orphan_containers(runtime)
