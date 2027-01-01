"""Sandbox session lifetime for detached shells (ADR-101 D-12, D-65)."""

from __future__ import annotations

import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

import pytest

from r4.companion import shell_detach
from r4.companion.sandbox import SandboxContext, SandboxSetting, SpawnSpec, set_current_sandbox
from r4.companion.web_access import make_web_access


class _FakeProcess:
    _next_pid = 41000

    def __init__(self, *_args: Any, **_kwargs: Any) -> None:
        type(self)._next_pid += 1
        self.pid = type(self)._next_pid
        self.returncode: int | None = None

    def wait(self, timeout: float | None = None) -> int:
        if self.returncode is None:
            raise subprocess.TimeoutExpired("fake", timeout or 0)
        return self.returncode

    def poll(self) -> int | None:
        return self.returncode


class _FakeProxy:
    def __init__(self) -> None:
        self.stops = 0

    def stop(self) -> None:
        self.stops += 1


class _ReadGate:
    def __init__(self, read_text: Any, session: Path) -> None:
        self.read_text = read_text
        self.session = session
        self.reading = threading.Event()
        self.finish_read = threading.Event()
        self.reads: list[str] = []

    def __call__(self, path: Path, tail_chars: int) -> str:
        self.reading.set()
        assert self.finish_read.wait(timeout=5)
        assert self.session.exists()
        text = self.read_text(path, tail_chars)
        self.reads.append(text)
        return text


class _InitialReadRace:
    """Thread callbacks for the initial-detach/read-versus-reap regression."""

    def __init__(
        self,
        context: SandboxContext,
        proc: _FakeProcess,
        stdout_path: Path,
        stderr_path: Path,
        spec: SpawnSpec,
        lease: Any,
    ) -> None:
        self.context = context
        self.proc = proc
        self.stdout_path = stdout_path
        self.stderr_path = stderr_path
        self.spec = spec
        self.lease = lease
        self.first_read = threading.Event()
        self.release_read = threading.Event()
        self.reaper_probe = threading.Event()
        self.reaper_blocked = threading.Event()
        self.reaper_done = threading.Event()
        self.close_done = threading.Event()
        self.original_read = shell_detach._read_text
        self.reap_one = shell_detach._reap_one
        self.runs: list[shell_detach.FileRun] = []

    def read(self, path: Path, tail_chars: int | None = None) -> str:
        if path == self.stdout_path and not self.first_read.is_set():
            self.first_read.set()
            assert self.release_read.wait(timeout=5)
        return self.original_read(path, tail_chars)

    def probe_reap(self, handle: shell_detach.DetachedShell, active_lease: Any) -> None:
        # On fixed code the initial read owns this lock. On the old code the
        # probe succeeds, allowing the reaper and close to finish first.
        if active_lease._lock.acquire(blocking=False):
            active_lease._lock.release()
        else:
            self.reaper_blocked.set()
        self.reaper_probe.set()
        self.reap_one(handle, active_lease)

    def reap(self) -> None:
        try:
            shell_detach.reap_finished()
        finally:
            self.reaper_done.set()

    def close(self) -> None:
        try:
            self.context.close()
        finally:
            self.close_done.set()

    def detach(self) -> None:
        self.runs.append(
            shell_detach._detach(
                self.proc,
                self.stdout_path,
                self.stderr_path,
                100,
                spec=self.spec,
                lease=self.lease,
            )
        )


@pytest.fixture(autouse=True)
def _clean_detached_state() -> Any:
    shell_detach._DETACHED.clear()
    shell_detach._SANDBOX_LEASES.clear()
    set_current_sandbox(None)
    yield
    for handle in list(shell_detach._DETACHED.values()):
        handle.proc.returncode = 0
    shell_detach.reap_finished()
    shell_detach._DETACHED.clear()
    shell_detach._SANDBOX_LEASES.clear()
    set_current_sandbox(None)


def _context(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[SandboxContext, _FakeProxy]:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    web = make_web_access("none", source="flag")
    context = SandboxContext(
        setting=lambda: SandboxSetting("on", "", "test"), web_access=lambda: web
    )
    proxy = _FakeProxy()
    context._proxy = proxy  # type: ignore[assignment]
    set_current_sandbox(context)
    return context, proxy


def _detach_fake(
    context: SandboxContext,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    wrap_hook: Any = None,
) -> tuple[_FakeProcess, Path, Path]:
    def wrapped(*_args: Any, **_kwargs: Any) -> SpawnSpec:
        spec = SpawnSpec(
            ["fake-shell"],
            False,
            {"TMPDIR": context.session_dirs().tmp},
            True,
            "bwrap",
            wrapped=True,
        )
        if wrap_hook is not None:
            wrap_hook()
        return spec

    monkeypatch.setattr(shell_detach, "wrap_spawn", wrapped)
    monkeypatch.setattr(shell_detach.subprocess, "Popen", _FakeProcess)
    result = shell_detach.run_to_files("fake", cwd=str(tmp_path), timeout=1, env={}, tail_chars=100)
    assert result.detached is not None
    handle = result.detached
    return handle.proc, handle.stdout_path, handle.stderr_path  # type: ignore[return-value]


def _assert_torn_down(
    session: Path, stdout_path: Path, stderr_path: Path, proxy: _FakeProxy
) -> None:
    assert not session.exists()
    assert not stdout_path.exists()
    assert not stderr_path.exists()
    assert proxy.stops == 1


def test_close_defers_session_teardown_until_detached_child_exits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, stdout_path, stderr_path = _detach_fake(context, tmp_path, monkeypatch)
    session = Path(context.session_dirs().session)

    context.close()
    context.close()
    assert proc.poll() is None
    assert session.is_dir()
    assert stdout_path.is_file()
    assert stderr_path.is_file()
    assert proxy.stops == 0

    proc.returncode = 0
    shell_detach.reap_finished()
    assert not session.exists()
    assert proxy.stops == 1
    context.close()
    shell_detach.reap_finished()
    assert proxy.stops == 1


def test_close_does_not_wait_for_an_already_exited_child(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, _stdout_path, _stderr_path = _detach_fake(context, tmp_path, monkeypatch)
    session = Path(context.session_dirs().session)
    proc.returncode = 0

    context.close()
    assert not session.exists()
    assert proxy.stops == 1


def test_spill_read_failure_keeps_live_child_and_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    spec = SpawnSpec(
        ["fake-shell"],
        False,
        {"TMPDIR": context.session_dirs().tmp},
        True,
        "bwrap",
        wrapped=True,
    )
    monkeypatch.setattr(shell_detach, "wrap_spawn", lambda *_a, **_kw: spec)
    processes: list[_FakeProcess] = []

    def popen(*args: Any, **kwargs: Any) -> _FakeProcess:
        proc = _FakeProcess(*args, **kwargs)
        processes.append(proc)
        return proc

    monkeypatch.setattr(shell_detach.subprocess, "Popen", popen)
    read_text = shell_detach._read_text

    def fail_read(_path: Path, _tail_chars: int) -> str:
        raise OSError("spill read failed")

    monkeypatch.setattr(shell_detach, "_read_text", fail_read)
    with pytest.raises(OSError, match="spill read failed"):
        shell_detach.run_to_files("fake", cwd=str(tmp_path), timeout=1, env={}, tail_chars=100)

    proc = processes[0]
    session = Path(context.session_dirs().session)
    spills = sorted(Path(spec.env["TMPDIR"]).glob("shell-*"))
    assert len(spills) == 2
    context.close()
    assert session.is_dir()
    assert all(path.exists() for path in spills)
    assert proc.pid in shell_detach._DETACHED
    assert proc.pid in shell_detach._SANDBOX_LEASES

    monkeypatch.setattr(shell_detach, "_read_text", read_text)
    proc.returncode = 0
    shell_detach.reap_finished()
    assert not session.exists()
    assert proxy.stops == 1


def test_spill_read_failure_keeps_live_unconfined_child_registered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Off-mode children stay owned by the existing registry after read errors."""
    off = SandboxContext(
        setting=lambda: SandboxSetting("off", "", "default_off"),
        web_access=lambda: make_web_access("none", source="flag"),
    )
    set_current_sandbox(off)
    spec = SpawnSpec(["fake"], False, {}, sandboxed=False, backend="", wrapped=False)
    monkeypatch.setattr(shell_detach, "wrap_spawn", lambda *_args, **_kwargs: spec)
    monkeypatch.setattr(shell_detach.subprocess, "Popen", _FakeProcess)
    original_read = shell_detach._read_text

    def fail_read(_path: Path, _tail_chars: int) -> str:
        raise OSError("spill read failed")

    monkeypatch.setattr(shell_detach, "_read_text", fail_read)
    with pytest.raises(OSError, match="spill read failed"):
        shell_detach.run_to_files("fake", cwd=str(tmp_path), timeout=0, env={}, tail_chars=100)
    proc = next(iter(shell_detach._DETACHED.values())).proc
    assert shell_detach.detached_pids() == [proc.pid]

    proc.returncode = 0
    monkeypatch.setattr(shell_detach, "_read_text", original_read)
    shell_detach.reap_finished()
    assert shell_detach.detached_pids() == []


def test_last_detached_child_releases_the_session_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    first, _out, _err = _detach_fake(context, tmp_path, monkeypatch)
    second, _out, _err = _detach_fake(context, tmp_path, monkeypatch)
    session = Path(context.session_dirs().session)
    context.close()

    first.returncode = 0
    shell_detach.reap_finished()
    assert session.is_dir()
    assert proxy.stops == 0

    second.returncode = 0
    shell_detach.reap_finished()
    assert not session.exists()
    assert proxy.stops == 1


def test_close_during_wrap_keeps_the_session_until_the_detached_child_exits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, stdout_path, stderr_path = _detach_fake(
        context, tmp_path, monkeypatch, wrap_hook=context.close
    )
    session = Path(context.session_dirs().session)
    assert session.exists() and stdout_path.exists() and stderr_path.exists()

    proc.returncode = 0
    shell_detach.reap_finished()
    assert not session.exists()
    assert proxy.stops == 1


def test_termination_survivor_keeps_its_session_until_reaped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, _stdout_path, _stderr_path = _detach_fake(context, tmp_path, monkeypatch)
    session = Path(context.session_dirs().session)
    monkeypatch.setattr(shell_detach, "_kill_group", lambda *_args: None)
    context.close()

    assert shell_detach.terminate_detached(grace=0.0) == [proc.pid]
    assert session.exists()
    assert shell_detach.detached_pids() == [proc.pid]

    proc.returncode = 0
    shell_detach.reap_finished()
    assert not session.exists()
    assert proxy.stops == 1


def test_reap_reads_spills_before_a_concurrent_close_cleans_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, stdout_path, stderr_path = _detach_fake(context, tmp_path, monkeypatch)
    stdout_path.write_text("out")
    stderr_path.write_text("err")
    session = Path(context.session_dirs().session)
    context.close()
    proc.returncode = 0
    read_text = shell_detach._read_text
    gate = _ReadGate(read_text, session)
    monkeypatch.setattr(shell_detach, "_read_text", gate)
    reaper = threading.Thread(target=shell_detach.reap_finished)
    reaper.start()
    closer = threading.Thread(target=context.close)
    try:
        assert gate.reading.wait(timeout=5)
        closer.start()
        assert session.exists()
        assert closer.is_alive()
    finally:
        gate.finish_read.set()
        reaper.join(timeout=5)
        closer.join(timeout=5)

    assert not reaper.is_alive()
    assert not closer.is_alive()
    assert gate.reads == ["out", "err"]
    _assert_torn_down(session, stdout_path, stderr_path, proxy)


def test_initial_detach_reads_survive_a_concurrent_reap_and_close(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first detach reads must hold the lease before a reaper can release it."""
    context, proxy = _context(tmp_path, monkeypatch)
    proc = _FakeProcess()
    proc.returncode = 0
    session = Path(context.session_dirs().session)
    stdout_path = session / "initial.out"
    stderr_path = session / "initial.err"
    stdout_path.write_text("out")
    stderr_path.write_text("err")
    spec = SpawnSpec(
        ["fake"], False, {"TMPDIR": context.session_dirs().tmp}, True, "bwrap", wrapped=True
    )
    lease = context.reserve_detached()
    race = _InitialReadRace(context, proc, stdout_path, stderr_path, spec, lease)
    monkeypatch.setattr(shell_detach, "_read_text", race.read)
    detach_thread = threading.Thread(target=race.detach)
    detach_thread.start()
    assert race.first_read.wait(timeout=5)

    monkeypatch.setattr(shell_detach, "_reap_one", race.probe_reap)
    reaper = threading.Thread(target=race.reap)
    reaper.start()
    assert race.reaper_probe.wait(timeout=5)
    closer = threading.Thread(target=race.close)
    closer.start()
    try:
        if race.reaper_blocked.is_set():
            race.release_read.set()
        else:
            assert race.reaper_done.wait(timeout=5)
            assert race.close_done.wait(timeout=5)
            race.release_read.set()
    finally:
        race.release_read.set()
        detach_thread.join(timeout=5)
        reaper.join(timeout=5)
        closer.join(timeout=5)

    assert (detach_thread.is_alive(), reaper.is_alive(), closer.is_alive()) == (False, False, False)
    assert (len(race.runs), race.runs[0].stdout, race.runs[0].stderr) == (1, "out", "err")
    _assert_torn_down(session, stdout_path, stderr_path, proxy)


def test_unconfined_termination_preserves_spill_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proc = _FakeProcess()
    stdout_path = tmp_path / "unconfined.out"
    stderr_path = tmp_path / "unconfined.err"
    stdout_path.write_text("out")
    stderr_path.write_text("err")
    handle = shell_detach.DetachedShell(proc, stdout_path, stderr_path)
    shell_detach._register(handle)
    proc.returncode = 0

    assert shell_detach.terminate_detached(grace=0.0) == []
    assert stdout_path.read_text() == "out"
    assert stderr_path.read_text() == "err"


def test_close_claims_an_exited_lease_before_reaping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    context, proxy = _context(tmp_path, monkeypatch)
    proc, stdout_path, stderr_path = _detach_fake(context, tmp_path, monkeypatch)
    stdout_path.write_text("out")
    stderr_path.write_text("err")
    session = Path(context.session_dirs().session)
    proc.returncode = 0
    gate = _ReadGate(shell_detach._read_text, session)
    gate.finish_read.set()
    monkeypatch.setattr(shell_detach, "_read_text", gate)
    entered = threading.Event()
    proceed = threading.Event()
    reap_one = shell_detach._reap_one

    def pause_before_reaping(handle: shell_detach.DetachedShell, lease: Any) -> None:
        entered.set()
        assert proceed.wait(timeout=5)
        reap_one(handle, lease)

    monkeypatch.setattr(shell_detach, "_reap_one", pause_before_reaping)
    reaper = threading.Thread(target=shell_detach.reap_finished)
    reaper.start()
    try:
        assert entered.wait(timeout=5)
        context.close()
        assert not session.exists()
        assert not stdout_path.exists()
        assert not stderr_path.exists()
    finally:
        proceed.set()
        reaper.join(timeout=5)

    assert not reaper.is_alive()
    assert gate.reads == ["out", "err"]
    _assert_torn_down(session, stdout_path, stderr_path, proxy)
