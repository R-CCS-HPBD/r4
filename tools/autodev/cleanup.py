"""Old temporary files of the line's own account are removed (ADR-126 D-16).

2026-12-16: the host's ``/tmp`` ran out of inodes (1,006,356 of 1,048,576)
and two changes a reviewer had approved failed at the gate on tests that
could not make a directory. Nothing removed what attempts, gates and test
runs leave behind.

What is removed is named by the host's configuration, never guessed: entries
that match a listed pattern, are owned by the account the line runs as, and
have not changed for longer than the longest attempt can last. A pattern
must lie under a temporary directory or the line's state directory.

2026-12-19 (D-16d): swap is watched, never reclaimed. The host's swap was
16.6 of 18 GB full with 40 GB of memory free, held by long-idle tools of the
same account (one suspended for 33 days). The line reads each process's
``status`` file (name, state, swap held), never its memory, and names the
largest holders; ending or restarting them is the owner's decision.

2026-12-26 (D-16e): one exception, ``ssh-agent``. A shell setting had left
5,126 of them, 4.6 GB of swap in pieces below 1 MB that the watch did not
name. An old one that no running program refers to is ended.
"""

from __future__ import annotations

import glob
import os
import re
import shutil
import signal
import time
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

#: Where a pattern may point: nothing outside these is ever removed.
TEMP_ROOTS = ("/tmp/", "/var/tmp/")


def allowed(pattern: str, state_dir: Path) -> bool:
    """True for an absolute pattern at least one level below a temporary
    directory or the state directory, with no way back up."""
    roots = (*TEMP_ROOTS, str(state_dir).rstrip("/") + "/")
    inside = [pattern[len(root) :] for root in roots if pattern.startswith(root)]
    return bool(inside) and bool(inside[0].strip("/*?")) and ".." not in pattern.split("/")


def _old(path: str, cutoff: float) -> bool:
    """Mine and untouched since ``cutoff``. A link is judged, never followed."""
    try:
        found = os.lstat(path)
    except OSError:
        return False
    return found.st_uid == os.getuid() and max(found.st_mtime, found.st_ctime) < cutoff


def _remove(path: str) -> bool:
    try:
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path)
        else:
            os.unlink(path)
    except OSError:
        return False
    return True


def sweep(patterns: tuple[str, ...], older_than_sec: float, now: float | None = None) -> int:
    """Remove what matches and is old; the number of entries removed."""
    cutoff = (now or time.time()) - older_than_sec
    old = [path for pattern in patterns for path in glob.glob(pattern) if _old(path, cutoff)]
    return sum(1 for path in old if _remove(path))


def swap_used(meminfo: str = "/proc/meminfo") -> int:
    """Percent of swap in use; 0 when there is none or it cannot be read."""
    try:
        with open(meminfo, encoding="ascii") as f:
            found = {
                key: int(rest.split()[0]) for key, _, rest in (x.partition(":") for x in f) if rest
            }
    except (OSError, ValueError):
        return 0
    total = found.get("SwapTotal", 0)
    return round(100 * (total - found.get("SwapFree", total)) / total) if total else 0


def _status(path: str) -> dict[str, str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return {key: rest.strip() for key, _, rest in (x.partition(":") for x in f)}
    except OSError:
        return {}


def _holder(status: dict[str, str], uid: int) -> tuple[int, str, bool] | None:
    """(MB of swap, name, suspended) of a process of ``uid`` holding swap."""
    owner = status.get("Uid", "").split()
    held = int((status.get("VmSwap") or "0 kB").split()[0]) // 1024
    if not owner or int(owner[0]) != uid or held <= 0:
        return None
    return held, status.get("Name", "?"), status.get("State", "").startswith("T")


def _mine(proc: str) -> Iterator[tuple[int, dict[str, str]]]:
    """(pid, status) of each process of this account."""
    try:
        names = [name for name in os.listdir(proc) if name.isdigit()]
    except OSError:
        return
    for pid in names:
        status = _status(f"{proc}/{pid}/status")
        if status.get("Uid", "-").split()[0] == str(os.getuid()):
            yield int(pid), status


def _held_together(proc: str) -> tuple[Counter[str], Counter[str]]:
    """kB of swap, and processes, by program name."""
    held, count = Counter(), Counter()
    for _pid, status in _mine(proc):
        name = status.get("Name", "?")
        held[name] += int((status.get("VmSwap") or "0 kB").split()[0])
        count[name] += 1
    return held, count


def swap_crowds(proc: str = "/proc", least: int = 10, top: int = 3) -> list[tuple[int, int, str]]:
    """Programs of this account with at least ``least`` processes, by the
    swap they hold together: (MB, processes, name). Each one may hold less
    than the MB from which :func:`swap_holders` names it."""
    held, count = _held_together(proc)
    crowds = [(held[name] // 1024, n, name) for name, n in count.items() if n >= least]
    return sorted((found for found in crowds if found[0]), reverse=True)[:top]


#: What a shell that started an agent hands to its children. Nothing else of
#: an environment is looked at, and none of it is logged.
_AGENT_PID_RE = re.compile(rb"(?:^|\0)SSH_AGENT_PID=(\d+)")


def _read(path: str) -> bytes | None:
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError:
        return None


def _age(proc: str, pid: int, uptime: float) -> float:
    """Seconds since the process started; 0 when that cannot be read."""
    fields = (_read(f"{proc}/{pid}/stat") or b"").rpartition(b")")[2].split()
    if len(fields) < 20:
        return 0
    return uptime - int(fields[19]) / os.sysconf("SC_CLK_TCK")


def _own_socket(proc: str, pid: int) -> bool:
    """True for an agent started with a socket of its own (``-a``), which is
    how one is shared by all shells, or whose arguments cannot be read."""
    args = _read(f"{proc}/{pid}/cmdline")
    return args is None or b"-a" in args.split(b"\0")


def _agents(proc: str) -> tuple[list[int], set[int]]:
    """This account's ``ssh-agent`` processes, and the ones its other
    programs refer to."""
    agents, used = [], set()
    for pid, status in _mine(proc):
        if status.get("Name") == "ssh-agent":
            agents.append(pid)
        else:
            environ = _read(f"{proc}/{pid}/environ") or b""
            used.update(int(found) for found in _AGENT_PID_RE.findall(environ))
    return agents, used


def leftover_agents(older_than_sec: float, proc: str = "/proc") -> list[int]:
    """Old ``ssh-agent`` processes of this account that no running program
    refers to. A program whose environment is closed to its own account (a
    privileged helper) cannot be asked; none of those is a shell."""
    agents, used = _agents(proc)
    uptime = float((_read(f"{proc}/uptime") or b"0").split()[0])
    old = [pid for pid in agents if _age(proc, pid, uptime) > older_than_sec]
    return [pid for pid in old if pid not in used and not _own_socket(proc, pid)]


def end_agents(older_than_sec: float, proc: str = "/proc") -> int:
    """End the leftover agents (SIGTERM); how many. 0 hours: none."""
    ended = 0
    for pid in leftover_agents(older_than_sec, proc) if older_than_sec > 0 else ():
        try:
            os.kill(pid, signal.SIGTERM)
            ended += 1
        except OSError:
            continue
    return ended


def swap_holders(proc: str = "/proc", top: int = 5) -> list[tuple[int, int, str, bool]]:
    """The processes of this account holding the most swap, largest first:
    (MB, pid, name, suspended). Reads ``status`` files only."""
    uid, found = os.getuid(), []
    try:
        names = os.listdir(proc)
    except OSError:
        return []  # no /proc here: nothing to name, and the line goes on
    for pid in (name for name in names if name.isdigit()):
        held = _holder(_status(f"{proc}/{pid}/status"), uid)
        if held:
            found.append((held[0], int(pid), held[1], held[2]))
    return sorted(found, reverse=True)[:top]


def swap_finding(percent: int, meminfo: str = "/proc/meminfo", proc: str = "/proc") -> str:
    """What to say when swap is at least ``percent`` full ("" otherwise, or
    when ``percent`` is 0): its use and its largest holders."""
    used = swap_used(meminfo)
    if percent <= 0 or used < percent:
        return ""
    named = ", ".join(
        f"`{name}` {mb} MB (pid {pid}{', suspended' if stopped else ''})"
        for mb, pid, name, stopped in swap_holders(proc)
    )
    crowds = "".join(
        f" {count} processes `{name}` hold {mb} MB together."
        for mb, count, name in swap_crowds(proc)
    )
    return f"Swap is {used}% full; the largest holders of this account: {named or 'none'}.{crowds}"


def inodes_used(path: str) -> int:
    """Percent of the file system's inodes in use; 0 when it does not say."""
    try:
        found = os.statvfs(path)
    except OSError:
        return 0
    return round(100 * (found.f_files - found.f_ffree) / found.f_files) if found.f_files else 0
