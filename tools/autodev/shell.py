"""One way to start a process: a result, never an exception."""

from __future__ import annotations

import os
import signal
import subprocess
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

EXIT_TIMEOUT = 124
EXIT_NOT_STARTED = 127


@dataclass(frozen=True)
class Result:
    """What a command did. ``code`` 124 is a timeout, 127 a command that did not start."""

    code: int
    out: str = ""
    err: str = ""

    @property
    def ok(self) -> bool:
        return self.code == 0

    def tail(self, chars: int = 3000) -> str:
        """The end of stdout and stderr together, for a log or a prompt."""
        text = "\n".join(part.strip() for part in (self.out, self.err) if part.strip())
        return text[-chars:]


def _kill_group(process: subprocess.Popen[str]) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        process.kill()


class Runner:
    """Runs commands. Tests replace it with a recording fake."""

    def run(
        self,
        argv: Sequence[str],
        *,
        cwd: Path | str | None = None,
        stdin: str | None = None,
        timeout: float = 600.0,
        env: Mapping[str, str] | None = None,
    ) -> Result:
        try:
            process = subprocess.Popen(
                list(argv),
                cwd=cwd,
                env={**os.environ, **(env or {})},
                text=True,
                stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
        except OSError as exc:
            return Result(EXIT_NOT_STARTED, "", str(exc))
        try:
            out, err = process.communicate(stdin, timeout=timeout)
        except subprocess.TimeoutExpired:
            _kill_group(process)
            out, err = process.communicate()
            return Result(
                EXIT_TIMEOUT, out or "", f"{err or ''}\n[timed out after {timeout:.0f} s]"
            )
        return Result(process.returncode, out, err)
