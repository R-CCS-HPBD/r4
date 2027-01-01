"""Read named MCP registration credentials without exposing their values."""

from __future__ import annotations

import os
import re
import stat
import sys
from typing import TextIO

_CREDENTIAL_KEY = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,62}")
_MAX_CREDENTIAL_BYTES = 65536


class CredentialFileError(ValueError):
    """A credential entry or its value is unusable; values are never included."""


def load_credential_files(
    entries: list[str] | None, *, stdin: TextIO | None = None
) -> dict[str, str]:
    """Return the values named by repeatable ``KEY=PATH`` entries.

    ``PATH`` is a regular file, or ``-`` for standard input. All entries are
    parsed and checked for duplicates before any value is read.
    """
    parsed = [_parse_entry(entry) for entry in entries or []]
    _check_unique(parsed)
    input_stream = sys.stdin if stdin is None else stdin
    return {key: _read_credential(key, path, input_stream) for key, path in parsed}


def _parse_entry(entry: str) -> tuple[str, str]:
    if "=" not in entry:
        raise _error(entry, "<no path>", "expected KEY=PATH")
    key, path = entry.split("=", 1)
    if not _CREDENTIAL_KEY.fullmatch(key):
        raise _error(key, path, "key must match [A-Za-z][A-Za-z0-9_-]{0,62}")
    if not path:
        raise _error(key, path, "path is empty")
    return key, path


def _check_unique(entries: list[tuple[str, str]]) -> None:
    seen: dict[str, str] = {}
    stdin_keys: list[str] = []
    for key, path in entries:
        if key in seen:
            raise _error(key, path, f"duplicate key (first path {seen[key]!r})")
        seen[key] = path
        if path == "-":
            stdin_keys.append(key)
    if len(stdin_keys) > 1:
        names = ", ".join(repr(key) for key in stdin_keys)
        raise CredentialFileError(
            f"credential keys {names} at '-': at most one key may read standard input"
        )


def _read_credential(key: str, path: str, stdin: TextIO) -> str:
    try:
        data = _read_stdin(key, stdin) if path == "-" else _read_file(key, path)
    except UnicodeError:
        raise _error(key, path, "value is not valid UTF-8") from None
    except OSError as exc:
        reason = exc.strerror or "could not be read"
        raise _error(key, path, reason) from None
    return _decode_value(key, path, data)


def _read_stdin(key: str, stdin: TextIO) -> bytes:
    if stdin.isatty():
        raise _error(key, "-", "standard input is a terminal; pipe the value in")
    stream = getattr(stdin, "buffer", stdin)
    data = stream.read(_MAX_CREDENTIAL_BYTES + 1)
    return data.encode("utf-8") if isinstance(data, str) else data


def _read_file(key: str, path: str) -> bytes:
    if not hasattr(os, "O_NOFOLLOW") and os.path.islink(path):
        raise _error(key, path, "symbolic links are not allowed")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = -1
    try:
        descriptor = os.open(path, flags)
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise _error(key, path, "not a regular file")
        with os.fdopen(descriptor, "rb") as stream:
            descriptor = -1
            return stream.read(_MAX_CREDENTIAL_BYTES + 1)
    except OSError as exc:
        raise _error(key, path, f"could not read file: {exc.strerror or exc}") from None
    finally:
        if descriptor >= 0:
            os.close(descriptor)


def _decode_value(key: str, path: str, data: bytes) -> str:
    if len(data) > _MAX_CREDENTIAL_BYTES:
        raise _error(key, path, "value exceeds 65536 bytes")
    try:
        value = data.decode("utf-8")
    except UnicodeDecodeError:
        raise _error(key, path, "value is not valid UTF-8") from None
    if value.endswith("\r\n"):
        value = value[:-2]
    elif value.endswith("\n"):
        value = value[:-1]
    if not value:
        raise _error(key, path, "value is empty")
    return value


def _error(key: str, path: str, reason: str) -> CredentialFileError:
    return CredentialFileError(f"credential {key!r} at {path!r}: {reason}")
