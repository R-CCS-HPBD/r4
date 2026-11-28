"""The bridge subprocess behind a ``BridgeChannel`` (lane UX-W3; the mount).

``r4 web`` starts ``python -m r4.companion.ui.bridge_server`` the way the
TUI does (``packages/r4-tui-v3/src/bridge/wire.ts`` ``bridgeArgv``), one
process per session. The bridge's own view-op emitter stays off: the link
projects the wire itself.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
from collections.abc import Callable, Mapping

from r4.web_local.hub import ExitSink, LineSink, Spawn

VIEW_OPS_ENV = "R4_BRIDGE_VIEW_OPS"
KILL_GRACE_S = 2.0


def bridge_argv(python: str, fs_root: str) -> list[str]:
    """The bridge command line for workspace ``fs_root``."""
    return [python, "-m", "r4.companion.ui.bridge_server", "--fs-root", fs_root]


def bridge_env(environ: Mapping[str, str]) -> dict[str, str]:
    """``environ`` without ``R4_BRIDGE_VIEW_OPS``: the link projects, so the
    bridge must not write ``view_op`` lines too."""
    return {key: value for key, value in environ.items() if key != VIEW_OPS_ENV}


class BridgeProcess:
    """One bridge process: lines in through :meth:`write_line`, output lines
    to ``on_line`` from a reader thread, ``on_exit(code)`` once at the end."""

    def __init__(
        self, argv: list[str], env: dict[str, str], cwd: str, on_line: LineSink, on_exit: ExitSink
    ) -> None:
        self._proc = subprocess.Popen(  # noqa: S603 - argv is our own interpreter and module
            argv,
            cwd=cwd,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self._write_lock = threading.Lock()
        self._on_line = on_line
        self._on_exit = on_exit
        self._reader = threading.Thread(target=self._read, name="r4-web-bridge", daemon=True)
        self._reader.start()

    def _read(self) -> None:
        stdout = self._proc.stdout
        try:
            for line in stdout or ():
                if line.strip():
                    self._on_line(line)
        finally:
            self._on_exit(self._proc.wait())

    def write_line(self, line: str) -> None:
        stdin = self._proc.stdin
        if stdin is None or self._proc.poll() is not None:
            raise OSError("the bridge has exited")
        with self._write_lock:
            stdin.write(line + "\n")
            stdin.flush()

    def close(self) -> None:
        if self._proc.poll() is not None:
            return
        self._proc.terminate()
        try:
            self._proc.wait(KILL_GRACE_S)
        except subprocess.TimeoutExpired:
            self._proc.kill()


def spawn_bridge(
    fs_root: str,
    *,
    python: str = sys.executable,
    environ: Callable[[], Mapping[str, str]] = lambda: os.environ,
) -> Spawn:
    """The hub's ``spawn``: a :class:`BridgeProcess` per session in ``fs_root``."""

    def spawn(on_line: LineSink, on_exit: ExitSink) -> BridgeProcess:
        return BridgeProcess(
            bridge_argv(python, fs_root), bridge_env(environ()), fs_root, on_line, on_exit
        )

    return spawn
