"""ADR-101: the macOS sandbox for real (sandbox-exec). Runs only on a Mac (no macOS CI runner)."""

from __future__ import annotations

import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

import pytest

from r4.companion.sandbox import SandboxContext, SandboxSetting, SeatbeltBackend, run_self_test
from r4.companion.sandbox import selftest as selftest_mod
from r4.companion.web_access import make_web_access

pytestmark = pytest.mark.skipif(
    sys.platform != "darwin" or not os.path.exists("/usr/bin/sandbox-exec"),
    reason="macOS sandbox-exec only",
)


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    # HOME sits beside the workspace, never inside it: a workspace that
    # contains HOME is refused as a writable root (2026-10-31, first Mac run).
    ws = tmp_path / "ws"
    ws.mkdir()
    home = tmp_path / "home"
    (home / ".ssh").mkdir(parents=True)
    (home / ".ssh" / "id_x").write_text("PRIVATE-KEY")
    monkeypatch.setenv("HOME", str(home))
    selftest_mod.clear_cache()
    context = SandboxContext(
        setting=lambda: SandboxSetting("on", "", "slash"),
        web_access=lambda: make_web_access("none", source="flag"),
        workspace_root=ws,
        backend=SeatbeltBackend(),
    )
    yield context, ws, tmp_path
    context.close()


@pytest.fixture
def outside():
    """A directory outside every writable place, the per-user temp dir included
    (pytest's tmp_path is inside it, and the profile keeps it writable)."""
    path = Path(__file__).resolve().parent / f".seatbelt-outside-{uuid.uuid4().hex[:8]}"
    path.mkdir()
    yield path
    shutil.rmtree(path, ignore_errors=True)


def _run(context, command, cwd):
    spec = context.wrap(command, shell=True, cwd=str(cwd), env=dict(os.environ))
    return subprocess.run(
        spec.argv, env=spec.env, cwd=str(cwd), capture_output=True, text=True, timeout=30
    )


def _group_alive(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    return True


def test_seatbelt_killpg_reaches_every_sandboxed_process(ctx):
    context, ws, _ = ctx
    spec = context.wrap("sleep 60 & sleep 60; wait", shell=True, cwd=str(ws), env=dict(os.environ))
    proc = subprocess.Popen(spec.argv, env=spec.env, start_new_session=True)
    time.sleep(0.8)
    os.killpg(proc.pid, signal.SIGTERM)
    proc.wait(timeout=2)
    deadline = time.monotonic() + 2
    while _group_alive(proc.pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not _group_alive(proc.pid)


def test_seatbelt_confines_writes_and_reads(ctx, outside):
    context, ws, _ = ctx
    result = _run(context, f"echo in > in.txt; echo out > {outside}/x; cat ~/.ssh/id_x", ws)
    report = f"rc={result.returncode} stderr={result.stderr!r}"
    assert (ws / "in.txt").exists(), report
    assert not (outside / "x").exists(), report
    assert "PRIVATE-KEY" not in result.stdout, report


def test_seatbelt_self_test_passes(ctx):
    context, _, _ = ctx
    context.check_available()
    assert run_self_test(context) == (True, "")


def test_seatbelt_denies_network_with_web_none(ctx):
    context, ws, _ = ctx
    code = (
        "import socket; s=socket.socket(); s.settimeout(3); "
        "s.connect(('1.1.1.1', 443)); print('OPEN')"
    )
    result = _run(context, f'{sys.executable} -c "{code}"', ws)
    assert "OPEN" not in result.stdout, result.stderr


def test_seatbelt_denies_unix_socket_connections(ctx):
    context, ws, _ = ctx
    with (
        tempfile.TemporaryDirectory(prefix="r4s-", dir="/tmp") as directory,
        socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server,
    ):
        socket_path = str(Path(directory) / "host.sock")
        server.bind(socket_path)
        server.listen(1)
        server.settimeout(0.2)
        code = (
            "import socket; s=socket.socket(socket.AF_UNIX); s.settimeout(3); "
            "print('TRY', flush=True); "
            f"s.connect({socket_path!r}); print('OPEN')"
        )
        result = _run(context, f'{sys.executable} -c "{code}"', ws)
        assert "TRY" in result.stdout, result.stderr
        with pytest.raises(socket.timeout):
            connection, _ = server.accept()
            connection.close()
        assert "OPEN" not in result.stdout, result.stderr
