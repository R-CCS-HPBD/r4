"""Recognise file deletion and back it up for automatic non-autopilot calls.

ADR-104 amendment 3 (maintainer, 2026-11-09): autopilot asks before every
recognised user-file deletion or worktree removal, even when a backup would
be possible. Amendment 2's backup-and-run remains for other automatic paths.
Before one of those calls deletes files, :func:`protect` makes sure each
target has a full backup:

- the file is tracked by git and committed unchanged (git can restore it), or
- R4 copies it (file or directory tree) into a per-call folder under
  ``~/.local/share/r4/trash/`` first.

When R4 cannot know or cannot copy the targets — a glob or a variable in the
command, ``git clean``, ``find -delete``, a computed path in Python, a target
outside the workspace, more than :data:`MAX_BACKUP_BYTES` — the call asks.

Detection reads the call's own text: ``apply_patch`` ``Delete File`` hunks,
``rm`` / ``rmdir`` / ``unlink`` / ``shred`` / ``git rm`` (also inside
``bash -c``), ``os.remove`` / ``os.unlink`` / ``os.rmdir`` /
``shutil.rmtree`` / ``Path(...).unlink()``. Since 2026-11-23 (harness bug
hunt) also behind prefixes with their own options (``sudo -u me``,
``env -i``, ``timeout 60``, ``nice``, ``ionice``, ``stdbuf``), after git's
global options (``git -C repo clean``), through ``xargs [options] rm``,
in ``python3 -c`` inside a shell, and through an import alias or
from-import (``from shutil import rmtree``). Since the review of that fix
(same day): prefix options whose value is a command (``env -S``,
``flock -c``), ``setsid``/``doas``, combined or attached ``python -Ic`` /
``-c'…'``, ``pypy``, Python fed by a here-document or here-string, and the
``taskset`` / ``chrt`` launchers. (``python3 -m shutil`` deletes nothing:
shutil has no command line.) Since its second review: a value option
inside a flag cluster (``sudo -Eu root``, ``env -iC dir``) and ``-c`` in a
shell's flag cluster or after its options (``bash -lc``,
``bash -o errexit -c``, ``sh -c -- …``). Since 2026-11-24 (follow-up
of that review): the ``unshare``, ``runuser``/``su -c``, ``pkexec``,
``watch``, ``script -c``, ``busybox``/``toybox``, ``eatmydata`` and
``fakeroot`` launchers, ``rsync --delete``/``--remove-source-files``, and
a delete under ``chroot``/``nsenter`` (asked: its paths are in another root).
It is a guard against an agent's mistakes, not a sandbox: a program that
deletes files some other way is not seen (the local tool sandbox, ADR-101,
confines what a process can reach).
"""

from __future__ import annotations

import ast
import functools
import logging
import os
import re
import shlex
import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from r4_contracts.team_engine.plan import GATE_TOOL

from . import agent_workspace

logger = logging.getLogger(__name__)

TRASH_ROOT = "~/.local/share/r4/trash"
MAX_BACKUP_BYTES = 512 * 1024 * 1024

_SHELL_DELETERS = frozenset({"rm", "rmdir", "unlink", "shred"})
#: Command prefixes: the options of each that take a separate value, the
#: positional arguments before the command (``timeout 60 rm``), and the
#: options after which the prefix runs no command (``command -v rm``).
_PREFIX_SPECS: dict[str, tuple[frozenset[str], int, frozenset[str]]] = {
    "sudo": (
        frozenset(
            {"-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U", "-T", "--user", "--group"}
            | {"--host", "--prompt", "--chdir", "--role", "--type", "--other-user"}
            | {"--close-from", "--command-timeout"}
        ),
        0,
        frozenset({"-l", "-v", "-k", "-K", "-e", "--list", "--validate", "--edit"}),
    ),
    "env": (frozenset({"-u", "-C", "-S", "--unset", "--chdir", "--split-string"}), 0, frozenset()),
    "timeout": (frozenset({"-s", "-k", "--signal", "--kill-after"}), 1, frozenset()),
    "nice": (frozenset({"-n", "--adjustment"}), 0, frozenset()),
    "ionice": (frozenset({"-c", "-n", "-p", "-P", "-u", "--class", "--classdata"}), 0, frozenset()),
    "stdbuf": (frozenset({"-i", "-o", "-e", "--input", "--output", "--error"}), 0, frozenset()),
    "nohup": (frozenset(), 0, frozenset()),
    "time": (frozenset({"-f", "-o", "--format", "--output"}), 0, frozenset()),
    "exec": (frozenset({"-a"}), 0, frozenset()),
    "command": (frozenset(), 0, frozenset({"-v", "-V"})),
    # Review 2026-11-23: more launchers an agent puts before a command.
    "setsid": (frozenset(), 0, frozenset()),
    "doas": (frozenset({"-u", "-C"}), 0, frozenset()),
    "flock": (frozenset({"-w", "-E", "--timeout", "--conflict-exit-code"}), 1, frozenset()),
    # ``taskset [-c] mask cmd`` / ``chrt [-f|-r|…] prio cmd``; ``-p`` acts
    # on a running pid and starts no command.
    "taskset": (frozenset(), 1, frozenset({"-p", "--pid"})),
    "chrt": (
        frozenset({"-T", "-P", "-D", "--sched-runtime", "--sched-period", "--sched-deadline"}),
        1,
        frozenset({"-p", "--pid", "-m", "--max"}),
    ),
    # Follow-up 2026-11-24: more launchers. ``su``'s positional is the user
    # (``su bob`` runs no command; ``su -c`` is in _PREFIX_COMMAND_OPTIONS);
    # ``script`` runs a command only through ``-c`` (its word is the log file).
    "unshare": (
        frozenset({"-S", "-G", "-R", "-w", "--setuid", "--setgid", "--root", "--wd"})
        | {"--map-user", "--map-group", "--map-users", "--map-groups"}
        # Review 2026-11-24: these take a separate value too
        # (``unshare --propagation private rm x`` was missed).
        | {"-l", "--load-interp", "--monotonic", "--boottime", "--propagation", "--setgroups"},
        0,
        frozenset({"-h", "--help", "-V", "--version"}),
    ),
    "runuser": (
        frozenset({"-u", "-g", "-G", "-s", "-w", "--user", "--group", "--supp-group"})
        | {"--shell", "--whitelist-environment"},
        0,
        frozenset(),
    ),
    # ``su``: words after the user go to the user's shell as arguments
    # (``su root rm x`` runs ``$SHELL rm x``, a script, not ``rm``), so no
    # word past the options is a command (review 2026-11-24).
    "su": (
        frozenset({"-g", "-G", "-s", "-w", "--group", "--supp-group", "--shell"})
        | {"--whitelist-environment"},
        99,
        frozenset(),
    ),
    "pkexec": (frozenset({"--user"}), 0, frozenset({"--help", "--version"})),
    "watch": (frozenset({"-n", "-q", "--interval", "--equexit"}), 0, frozenset()),
    "script": (
        frozenset({"-E", "-B", "-I", "-O", "-T", "-m", "--echo", "--log-io", "--log-in"})
        | {"--log-out", "--log-timing", "--logging-format", "--output-limit"},
        99,
        frozenset(),
    ),
    "busybox": (frozenset(), 0, frozenset({"--list", "--list-full", "--install", "--help"})),
    "toybox": (frozenset(), 0, frozenset({"--help", "--version"})),
    "eatmydata": (frozenset(), 0, frozenset()),
    "fakeroot": (frozenset({"-l", "-s", "-i", "-b", "--lib", "--faked"}), 0, frozenset()),
}
_SHELL_PREFIXES = frozenset(_PREFIX_SPECS)
#: Prefix options whose value is itself a command line (``env -S 'rm x'``,
#: ``flock lock -c 'rm x'``): that value is scanned as a shell command.
#: Per prefix: the short option letter, its long form, the short flags
#: that take no value and may be combined before it (``env -iS``,
#: ``flock -nc``), and the positional words allowed before it (``flock
#: lock -c``, ``su bob -c``, ``script log -c``).
_PREFIX_COMMAND_OPTIONS: dict[str, tuple[str, str, str, int]] = {
    "env": ("S", "--split-string", "i0v", 0),
    "flock": ("c", "--command", "sxnuoFe", 1),
    "su": ("c", "--command", "lmpfP", 1),
    "runuser": ("c", "--command", "lmpfP", 1),
    "script": ("c", "--command", "aefqk", 1),
}
#: Prefixes whose words after the command option are that command's
#: arguments (``env -S``, ``flock -c``); for ``su``, ``runuser`` and
#: ``script`` they are the user or the log file.
_COMMAND_TAKES_REST = frozenset({"env", "flock"})
#: Prefixes that run their remaining words as one ``sh -c`` line
#: (``watch 'rm -rf x'``: watch joins its arguments with spaces).
_JOINED_PREFIXES = frozenset({"watch"})
#: ``watch -x``/``--exec`` (also in a flag cluster before ``-n``/``-q``)
#: runs its words as argv, not joined (review 2026-11-24).
_WATCH_EXEC_RE = re.compile(r"^(--exec|-[^-nq]*x.*)$")
#: Launchers that run the command in another root (``chroot /srv rm x``,
#: ``nsenter -t 1 -m rm x``): a delete there has no path R4 can back up.
_ROOT_SPECS: dict[str, tuple[frozenset[str], int, frozenset[str]]] = {
    "chroot": (frozenset({"--userspec", "--groups"}), 1, frozenset({"--help", "--version"})),
    "nsenter": (
        frozenset({"-t", "-S", "-G", "--target", "--setuid", "--setgid"}),
        0,
        frozenset({"--help", "--version"}),
    ),
}
_RSYNC_DELETE_RE = re.compile(r"^--(del|delete(-[a-z-]+)?|remove-s(ource|ent)-files)$")
#: xargs options that take a separate value (the command follows them).
_XARGS_VALUE_OPTIONS = frozenset(
    {"-a", "-d", "-E", "-e", "-I", "-i", "-L", "-l", "-n", "-P", "-s", "--arg-file"}
    | {"--delimiter", "--eof", "--replace", "--max-lines", "--max-args", "--max-procs"}
    | {"--max-chars", "--process-slot-var"}
)
#: git options before the subcommand that take a separate value.
_GIT_VALUE_OPTIONS = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace"})
_PYTHON_RE = re.compile(r"^(python|pypy)(\d+(\.\d+)?)?$")
#: ``-c`` alone, after flag letters (``-Ic``) or with the code attached
#: (``-c'code'``): group 1 is the attached code, if any.
_PYTHON_C_RE = re.compile(r"^-[bBdEhiIOPqsSuvx]*c(.*)$", re.S)
#: A Python interpreter reading its program from a here-document
#: (``python3 - <<'EOF'``) or a here-string (``python3 <<< '…'``):
#: group 1 is ``<`` for a here-string, group 2 ``-`` for ``<<-``, group 3
#: the rest of the line (the delimiter or the string).
_PYTHON_STDIN_RE = re.compile(r"\b(?:python|pypy)[\d.]*\b[^\n]*?<<(<?)(-?)[ \t]*([^\n]*)")
_SHELL_WRAPPERS = frozenset({"bash", "sh", "zsh", "dash", "ksh"})
#: A shell's option word, one whose flag cluster includes ``-c``, and one
#: whose value is the next word (``-o errexit``, ``+O extglob``,
#: ``--rcfile f``).
_SHELL_OPTION_RE = re.compile(r"^(--$|--\w|[-+][a-zA-Z])")
_SHELL_C_RE = re.compile(r"^-[a-zA-Z]*c[a-zA-Z]*$")
_SHELL_VALUE_OPTION_RE = re.compile(r"^([-+][a-zA-Z]*[oO]|--rcfile|--init-file)$")
_SHELL_OPERATORS = (";;&", "&&", "||", "|&", ";;", ";&", ";", "|", "&", "\n")
_UNRESOLVED_CHARS = re.compile(r"[*?\[\]$`{}]")

_PY_LITERAL_DELETE = re.compile(
    r"\b(?:os\.(?:remove|unlink|rmdir|removedirs)|shutil\.rmtree)\(\s*(['\"])([^'\"]+)\1"
)
_PY_PATH_DELETE = re.compile(r"\bPath\(\s*(['\"])([^'\"]+)\1\s*\)\.(?:unlink|rmdir)\(")
_PY_ANY_DELETE = re.compile(
    r"\b(?:os\.(?:remove|unlink|rmdir|removedirs)|shutil\.rmtree)\(|\.(?:unlink|rmdir)\("
)


@dataclass(frozen=True)
class DeleteScan:
    """What a call deletes: known paths, or why the targets are unknown."""

    paths: tuple[str, ...] = ()
    unresolved: str = ""
    cwd: str = ""

    @property
    def deletes(self) -> bool:
        return bool(self.paths or self.unresolved)


@dataclass(frozen=True)
class Protection:
    """``ok``: every target is backed up (``note`` says where); else
    ``reason`` says why the call must ask."""

    ok: bool
    note: str = ""
    reason: str = ""


# ── Detection ───────────────────────────────────────────────────────────────


def scan(tool_name: str, arguments: dict[str, Any]) -> DeleteScan:
    """The files this call would delete (best effort, from its text)."""
    cwd = str(arguments.get("cwd") or arguments.get("workdir") or "")
    scanner = _SCANNERS.get(tool_name)
    return scanner(arguments, cwd) if scanner is not None else DeleteScan()


def _with_cwd(found: DeleteScan, cwd: str) -> DeleteScan:
    return DeleteScan(found.paths, found.unresolved, cwd)


def _scan_patch(arguments: dict[str, Any], cwd: str) -> DeleteScan:
    from .apply_patch import parse_patch

    text = arguments.get("patch_text")
    if not isinstance(text, str) or not text:
        return DeleteScan()
    try:
        patches = parse_patch(text)
    except Exception:  # noqa: BLE001 - a malformed patch fails in the tool
        return DeleteScan()
    deleted = tuple(
        fp.old_path for fp in patches if fp.action in {"delete", "rename"} and fp.old_path
    )
    return DeleteScan(deleted, "", cwd)


def _scan_shell(command: str) -> DeleteScan:
    stdin = _scan_python_stdin(command)
    if stdin.unresolved:
        return stdin
    paths: list[str] = list(stdin.paths)
    for segment in _shell_segments(command):
        try:
            tokens = shlex.split(segment)
        except ValueError:
            return DeleteScan((), "the command cannot be parsed")
        stripped = _strip_prefixes(tokens)
        if not stripped:
            continue
        found = _scan_tokens(stripped)
        if found.unresolved:
            return found
        paths.extend(found.paths)
    return DeleteScan(tuple(paths))


def _scan_python_stdin(command: str) -> DeleteScan:
    """Python fed on stdin (``python3 - <<'EOF'`` … ``EOF``, ``python3 <<<
    '…'``), scanned as ``python_exec`` code; the shell segments see its lines
    only as unknown commands (review 2026-11-23)."""
    paths: list[str] = []
    for match in _PYTHON_STDIN_RE.finditer(command):
        found = _scan_python(_stdin_code(command, match))
        if found.unresolved:
            return found
        paths.extend(found.paths)
    return DeleteScan(tuple(paths))


def _stdin_code(command: str, match: re.Match[str]) -> str:
    """The program a here-string carries, or a here-document's body (the
    lines after ``match``'s line, up to the delimiter line)."""
    word = _first_word(match.group(3))
    if match.group(1):
        return word
    lines = command[match.end() :].split("\n")[1:]
    if match.group(2):
        lines = [line.lstrip("\t") for line in lines]
    end = lines.index(word) if word in lines else len(lines)
    return "\n".join(lines[:end])


def _first_word(text: str) -> str:
    """The first shell word of ``text`` with its quotes removed."""
    try:
        words = shlex.split(text)
    except ValueError:
        words = text.split()
    return words[0] if words else ""


def _shell_segments(command: str) -> list[str]:
    """Raw command pieces on unquoted, unescaped shell control operators.

    Quote state is evaluated before ``shlex.split`` removes quote information.
    That keeps a remote script or a literal ``';'`` harmless while a real
    newline, ``|&``, ``&&``, ``||`` or ``;`` separates the next command.
    """
    command = _without_shell_comments(command)
    segments: list[str] = []
    start = index = 0
    quote = ""
    escaped = False
    while index < len(command):
        width = _separator_at(command, index, quote, escaped)
        if width:
            segments.append(command[start:index])
            index += width
            start = index
            continue
        quote, escaped = _shell_state(command[index], quote, escaped)
        index += 1
    segments.append(command[start:])
    return segments


def _without_shell_comments(command: str) -> str:
    """Drop comments outside quotes while keeping their command newlines.

    Apostrophes in comments are prose, not quote delimiters. Removing them
    before segmentation prevents a comment such as ``# user's`` from hiding a
    deletion on the following line or quoting a real operator on its own line.
    """
    out: list[str] = []
    quote = ""
    escaped = False
    commented = False
    for index, char in enumerate(command):
        if commented:
            if char != "\n":
                continue
            commented = False
        elif _comment_at(command, index, quote, escaped):
            commented = True
            out.append(" ")
            continue
        out.append(char)
        quote, escaped = _shell_state(char, quote, escaped)
    return "".join(out)


def _comment_at(command: str, index: int, quote: str, escaped: bool) -> bool:
    """Whether ``#`` starts a shell comment (at a word boundary) here."""
    if quote or escaped or command[index] != "#":
        return False
    return index == 0 or command[index - 1].isspace() or command[index - 1] in ";|&"


def _separator_at(command: str, index: int, quote: str, escaped: bool) -> int:
    """Length of a control operator at this raw position, or zero."""
    if quote or escaped:
        return 0
    if command[index] == "&" and command[index + 1 : index + 2] == ">":
        return 0  # ``&>`` / ``&>>`` are redirections, not a background marker
    tail = command[index:]
    return next((len(op) for op in _SHELL_OPERATORS if tail.startswith(op)), 0)


def _shell_state(char: str, quote: str, escaped: bool) -> tuple[str, bool]:
    """POSIX single/double-quote and backslash state for one character."""
    if escaped:
        return quote, False
    if char == "\\" and quote != "'":
        return quote, True
    if quote:
        return ("" if char == quote else quote), False
    if char in {'"', "'"}:
        return char, False
    return "", False


def _strip_prefixes(tokens: list[str]) -> list[str]:
    """Drop ``sudo``-style prefixes (with their own options and arguments:
    ``sudo -u me``, ``env -i``, ``timeout 60``) and ``VAR=value``
    assignments; empty when the prefix runs no command (``command -v``)."""
    while tokens and (tokens[0] in _SHELL_PREFIXES or re.match(r"^\w+=", tokens[0])):
        prefix, spec = tokens[0], _PREFIX_SPECS.get(tokens[0])
        inline = _prefix_command(prefix, tokens[1:])
        if inline:
            return inline
        rest = tokens[1:] if spec is None else _skip_prefix(tokens[1:], spec)
        if rest and prefix in _JOINED_PREFIXES:
            return _joined_line(tokens[1 : len(tokens) - len(rest)], rest)
        tokens = rest
    return tokens


def _joined_line(options: list[str], command: list[str]) -> list[str]:
    """``watch``'s command: its words joined into one ``sh -c`` line, or
    the words themselves with ``-x``/``--exec`` (``watch -x rm 'a b'``
    deletes ``a b``, not ``a`` and ``b``; review 2026-11-24)."""
    if any(_WATCH_EXEC_RE.match(option) for option in options):
        return command
    return ["sh", "-c", " ".join(command)]


def _prefix_command(prefix: str, args: list[str]) -> list[str]:
    """``env -S 'rm -rf x'`` / ``flock lock -c 'rm x'`` as ``sh -c '…'``
    (the option's value plus the words after it). Only the prefix's own
    words are read: they end at the first word past its positional
    arguments (the command). Empty when there is no such option."""
    spec = _PREFIX_COMMAND_OPTIONS.get(prefix)
    value_options = _PREFIX_SPECS.get(prefix, (frozenset(), 0, frozenset()))[0]
    positionals = spec[3] if spec else 0
    skip = False
    for index, arg in enumerate(args if spec else []):
        if skip:
            skip = False
            continue
        found = _command_option_value(spec, arg, args[index + 1 : index + 2])
        if found is not None:
            rest = args[index + found[1] :] if prefix in _COMMAND_TAKES_REST else []
            return ["sh", "-c", " ".join([found[0], shlex.join(rest)])]
        if not arg.startswith("-"):
            positionals -= 1
            if positionals < 0:
                return []
        skip = _takes_value(arg, value_options)
    return []


def _command_option_value(
    spec: tuple[str, str, str, int] | None, arg: str, following: list[str]
) -> tuple[str, int] | None:
    """The command line ``arg`` carries and the words it takes (1, or 2 with
    a separate value), else None: ``-S cmd``, ``-Scmd``, ``-iS cmd``,
    ``--split-string cmd``, ``--split-string=cmd``."""
    short, long, flags, _ = spec or ("", "", "", 0)
    separate = (following[0], 2) if following else ("", 1)
    if arg.startswith(long + "="):
        return arg[len(long) + 1 :], 1
    if arg == long:
        return separate
    match = re.match(rf"^-[{flags}]*{short}(.*)$", arg, re.S)
    if match is None:
        return None
    return (match.group(1), 1) if match.group(1) else separate


def _skip_prefix(args: list[str], spec: tuple[frozenset[str], int, frozenset[str]]) -> list[str]:
    """``args`` after one prefix's options and positional arguments."""
    value_options, positionals, no_command = spec
    if any(arg in no_command for arg in _leading_options(args, value_options)):
        return []
    return args[len(_leading_options(args, value_options)) :][positionals:]


def _leading_options(args: list[str], value_options: frozenset[str]) -> list[str]:
    """The option words at the head of ``args`` (an option's separate value
    included; ``--`` ends them and is counted)."""
    taken: list[str] = []
    while len(taken) < len(args) and args[len(taken)].startswith("-"):
        option = args[len(taken)]
        taken.append(option)
        if option == "--":
            break
        if _takes_value(option, value_options) and len(taken) < len(args):
            taken.append(args[len(taken)])
    return taken


def _takes_value(option: str, value_options: frozenset[str]) -> bool:
    """Whether ``option``'s value is the next word: an exact value option,
    or a short-flag cluster that getopt reads as ending on a value option
    with nothing attached (``sudo -Eu root``, ``env -iC dir``; but
    ``sudo -uroot`` carries its value). Review of the hunt fix, 2026-11-23."""
    if option in value_options:
        return True
    if option.startswith("--") or len(option) < 3:
        return False
    for index, letter in enumerate(option[1:], start=1):
        if "-" + letter in value_options:
            return index == len(option) - 1
    return False


def _scan_tokens(tokens: list[str]) -> DeleteScan:
    verb = os.path.basename(tokens[0])
    if verb in _SHELL_DELETERS:
        return _operands(tokens[1:])
    if verb in _SHELL_WRAPPERS:
        return _scan_wrapper(tokens[1:])
    if _PYTHON_RE.match(verb):
        return _scan_python_c(tokens[1:])
    scanner = _VERB_SCANNERS.get(verb)
    return scanner(tokens[1:]) if scanner else DeleteScan()


def _scan_wrapper(args: list[str]) -> DeleteScan:
    """``bash -c '<command>'``: scan the inner command. ``-c`` may sit in a
    flag cluster or after other options (``bash -lc``, ``bash -ec``,
    ``bash -o errexit -c``, ``sh -c -- …``): the command is then the first
    word after the options (review of the hunt fix, 2026-11-23)."""
    options = _shell_options(args)
    rest = args[len(options) :]
    if rest and any(_SHELL_C_RE.match(option) for option in options):
        return _scan_shell(rest[0])
    return DeleteScan()


def _shell_options(args: list[str]) -> list[str]:
    """The option words at the head of a shell's arguments (``-o``/``+o``
    values and ``--`` included)."""
    taken: list[str] = []
    while len(taken) < len(args) and _SHELL_OPTION_RE.match(args[len(taken)]):
        option = args[len(taken)]
        taken.append(option)
        if option == "--":
            break
        if _SHELL_VALUE_OPTION_RE.match(option) and len(taken) < len(args):
            taken.append(args[len(taken)])
    return taken


def _scan_python_c(args: list[str]) -> DeleteScan:
    """``python3 -c '<code>'`` (also ``-Ic '<code>'``, ``-c'<code>'``): scan
    the code as ``python_exec`` does."""
    for index, arg in enumerate(args):
        match = _PYTHON_C_RE.match(arg)
        if match and (match.group(1) or index + 1 < len(args)):
            return _scan_python(match.group(1) or args[index + 1])
    return DeleteScan()


def _scan_find(args: list[str]) -> DeleteScan:
    if any(a in ("-delete", "-exec", "-execdir") for a in args):
        return DeleteScan((), "find may delete files it matches")
    return DeleteScan()


def _scan_xargs(args: list[str]) -> DeleteScan:
    """``xargs [options] rm``: the command after xargs's own options."""
    command = _strip_prefixes(args[len(_leading_options(args, _XARGS_VALUE_OPTIONS)) :])
    if not command:
        return DeleteScan()
    if os.path.basename(command[0]) in _SHELL_DELETERS or _scan_tokens(command).deletes:
        return DeleteScan((), "xargs deletes paths it reads at run time")
    return DeleteScan()


def _scan_rsync(args: list[str]) -> DeleteScan:
    """``rsync --delete…`` / ``--remove-source-files``: which files go is
    known only at run time (follow-up 2026-11-24)."""
    if any(_RSYNC_DELETE_RE.match(arg) for arg in args):
        return DeleteScan((), "rsync deletes files it decides on at run time")
    return DeleteScan()


def _scan_rooted(spec: tuple[frozenset[str], int, frozenset[str]], args: list[str]) -> DeleteScan:
    """``chroot root cmd`` / ``nsenter … cmd``: a delete inside another
    root (or mount namespace) asks, since its paths are not this one's."""
    inner = _strip_prefixes(_skip_prefix(args, spec))
    if inner and _scan_tokens(inner).deletes:
        return DeleteScan((), "the command deletes paths inside another root")
    return DeleteScan()


def _scan_git(args: list[str]) -> DeleteScan:
    """``git [-C dir] [-c k=v] … clean|rm``: global options skipped; ``rm``
    operands are taken relative to the ``-C`` directories."""
    options = _leading_options(args, _GIT_VALUE_OPTIONS)
    rest = args[len(options) :]
    if not rest:
        return DeleteScan()
    if rest[0] == "clean" and not any(a in ("-n", "--dry-run") for a in rest):
        return DeleteScan((), "git clean deletes untracked files")
    if rest[0] != "rm":
        return DeleteScan()
    found = _operands(rest[1:])
    base = _git_chdir(options)
    return DeleteScan(tuple(os.path.join(base, p) for p in found.paths), found.unresolved)


def _git_chdir(options: list[str]) -> str:
    """The directory git's ``-C`` options move to (``""`` for none)."""
    base = ""
    for option, value in zip(options, options[1:]):
        if option == "-C":
            base = os.path.join(base, value)
    return base


_VERB_SCANNERS: dict[str, Callable[[list[str]], DeleteScan]] = {
    "git": _scan_git,
    "find": _scan_find,
    "xargs": _scan_xargs,
    "rsync": _scan_rsync,
    **{verb: functools.partial(_scan_rooted, spec) for verb, spec in _ROOT_SPECS.items()},
}


def _operands(args: list[str]) -> DeleteScan:
    """The non-option operands of a delete command; unknown when any is a
    glob, a variable or a substitution."""
    operands = [a for a in args if a != "--" and not a.startswith("-")]
    if any(_UNRESOLVED_CHARS.search(a) for a in operands):
        return DeleteScan((), "the targets use a glob or a variable")
    return DeleteScan(tuple(operands))


def _scan_python(code: str) -> DeleteScan:
    aliased = _aliased_deletes(code)
    if not _PY_ANY_DELETE.search(code) and not aliased:
        return DeleteScan()
    literal = [m.group(2) for m in _PY_LITERAL_DELETE.finditer(code)]
    literal += [m.group(2) for m in _PY_PATH_DELETE.finditer(code)]
    calls = len(_PY_ANY_DELETE.findall(code))
    if len(literal) < calls or None in aliased:
        return DeleteScan((), "the code deletes a path computed at run time")
    return DeleteScan(tuple(literal) + tuple(p for p in aliased if p is not None))


#: Delete functions per module, for calls through an import alias.
_PY_DELETERS = {
    "os": frozenset({"remove", "unlink", "rmdir", "removedirs"}),
    "shutil": frozenset({"rmtree"}),
}


def _aliased_deletes(code: str) -> list[str | None]:
    """Delete calls the literal patterns cannot see, made through an import
    alias (``import shutil as sh; sh.rmtree(…)``) or a from-import
    (``from shutil import rmtree; rmtree(…)``): each call's literal path,
    or None when the path is computed. Empty when the code does not parse."""
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError):
        return []
    finder = _AliasFinder()
    finder.visit(tree)
    return [_literal_arg(call) for call in finder.calls]


class _AliasFinder(ast.NodeVisitor):
    """Collect import aliases of the delete functions, then their calls."""

    def __init__(self) -> None:
        self.modules: dict[str, str] = {}  # local name -> module, renamed only
        self.functions: set[str] = set()  # local names bound to a delete function
        self.calls: list[ast.Call] = []

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            if alias.name in _PY_DELETERS and alias.asname:
                self.modules[alias.asname] = alias.name

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        deleters = _PY_DELETERS.get(node.module or "", frozenset())
        for alias in node.names:
            if alias.name in deleters:
                self.functions.add(alias.asname or alias.name)

    def visit_Call(self, node: ast.Call) -> None:
        if self._deletes(node.func):
            self.calls.append(node)
        self.generic_visit(node)

    def _deletes(self, func: ast.expr) -> bool:
        if isinstance(func, ast.Name):
            return func.id in self.functions
        if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
            module = self.modules.get(func.value.id, "")
            return func.attr in _PY_DELETERS.get(module, frozenset())
        return False


def _literal_arg(call: ast.Call) -> str | None:
    """The call's first argument when it is a string literal."""
    first = call.args[0] if call.args else None
    if isinstance(first, ast.Constant) and isinstance(first.value, str):
        return first.value
    return None


def _scan_worktree(arguments: dict[str, Any], cwd: str) -> DeleteScan:
    if arguments.get("action") != "remove":
        return DeleteScan()
    return DeleteScan((), "removing the session worktree may discard its files", cwd)


def _scan_gate(arguments: dict[str, Any], cwd: str) -> DeleteScan:
    deleted = arguments.get("deletions")
    paths = tuple(str(path) for path in deleted or () if str(path))
    return DeleteScan(paths, "", cwd)


_SCANNERS: dict[str, Callable[[dict[str, Any], str], DeleteScan]] = {
    "apply_patch": _scan_patch,
    "shell_exec": lambda args, cwd: _with_cwd(_scan_shell(str(args.get("command") or "")), cwd),
    "python_exec": lambda args, cwd: _with_cwd(_scan_python(str(args.get("code") or "")), cwd),
    "worktree_exit": _scan_worktree,
    GATE_TOOL: _scan_gate,
}


# ── Backup ──────────────────────────────────────────────────────────────────


def protect(found: DeleteScan) -> Protection:
    """Back up every target, or say why the call must ask."""
    if found.unresolved:
        return Protection(
            False, reason=f"deletes files R4 cannot back up first ({found.unresolved})"
        )
    targets: list[Path] = []
    for raw in found.paths:
        target, why = _target(raw, found.cwd)
        if why:
            return Protection(False, reason=why)
        if target is not None:
            targets.append(target)
    return _backup(targets)


def _target(raw: str, cwd: str) -> tuple[Path | None, str]:
    """The real path of one target (None when it does not exist), or why
    it cannot be backed up."""
    joined = os.path.join(cwd, os.path.expanduser(raw)) if cwd else os.path.expanduser(raw)
    try:
        named = Path(agent_workspace.resolve(joined, write=False)).absolute()
    except (OSError, ValueError, RuntimeError):
        return None, f"deletes {raw}, outside the workspace"
    # ``rm link`` deletes the link, not what it points at.
    real = named if named.is_symlink() else Path(os.path.realpath(named))
    if not real.exists() and not real.is_symlink():
        return None, ""
    root = Path(os.path.realpath(os.getcwd()))
    if real != root and root not in real.parents:
        return None, f"deletes {raw}, outside the workspace"
    if real == root:
        return None, "deletes the whole workspace"
    return real, ""


def _backup(targets: list[Path]) -> Protection:
    to_copy = [t for t in targets if not _committed_clean(t)]
    if not to_copy:
        return Protection(True, note=_note(len(targets), "") if targets else "")
    size = sum(_size(t) for t in to_copy)
    if size > MAX_BACKUP_BYTES:
        return Protection(
            False, reason=f"deletes {size // (1024 * 1024)} MiB, too much to back up first"
        )
    folder = _trash_folder()
    try:
        for target in to_copy:
            _copy(target, folder)
    except OSError as exc:
        logger.warning("delete backup into %s failed: %s", folder, exc)
        return Protection(False, reason=f"the backup before the delete failed ({exc})")
    return Protection(True, note=_note(len(to_copy), str(folder)))


def _note(count: int, folder: str) -> str:
    if not folder:
        return f"delete of {count} git-committed path(s): git can restore them"
    return f"backed up {count} path(s) to {folder} before the delete"


def _committed_clean(target: Path) -> bool:
    """True when git tracks ``target`` and it has no change since the last
    commit (for a directory: no untracked or changed file inside)."""
    from r4.safe_git import git_argv, git_env

    folder = target if target.is_dir() else target.parent
    status = _git(
        git_argv("-C", str(folder), "status", "--porcelain", "--ignored", "--", str(target)),
        git_env(),
    )
    tracked = _git(git_argv("-C", str(folder), "ls-files", "--", str(target)), git_env())
    return status == "" and bool(tracked)


def _git(argv: list[str], env: dict[str, str]) -> str | None:
    try:
        done = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() if done.returncode == 0 else None


def _size(target: Path) -> int:
    if target.is_file() or target.is_symlink():
        return target.lstat().st_size
    return sum(p.lstat().st_size for p in target.rglob("*") if p.is_file() or p.is_symlink())


def _trash_folder() -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    return Path(os.path.expanduser(TRASH_ROOT)) / f"{stamp}-{uuid.uuid4().hex[:8]}"


def _copy(target: Path, folder: Path) -> None:
    root = Path(os.path.realpath(os.getcwd()))
    dest = folder / root.name / target.relative_to(root)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if target.is_dir() and not target.is_symlink():
        shutil.copytree(target, dest, symlinks=True)
    else:
        shutil.copy2(target, dest, follow_symlinks=False)


__all__ = ["MAX_BACKUP_BYTES", "TRASH_ROOT", "DeleteScan", "Protection", "protect", "scan"]
