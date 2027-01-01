"""The person's yes before a saved plan is committed (ADR-139 D-4).

``r4 job commit`` and ``r4 workflow commit`` send a person's approval of a
plan that may have come from the assistant, so both show what UMRS signed and
ask before anything is sent. The question is the same; the lines differ.
"""

from __future__ import annotations

from typing import Any


def plan_approved(lines: list[str], yes: bool, question: str, stdin: Any, stderr: Any) -> bool:
    """Show ``lines`` on ``stderr``; True with ``--yes`` or a typed yes.

    The streams are the caller's, so stdout stays the command's own output and
    a test can replace them by the calling module's name. Without a terminal
    there is nobody to ask: nothing is started unless ``--yes`` was passed.
    """
    print(*lines, sep="\n", file=stderr)
    if yes:
        return True
    if not stdin.isatty():
        print("Error: not started; pass --yes when not at a terminal.", file=stderr)
        return False
    print(f"{question} [y/N] ", end="", file=stderr, flush=True)
    if stdin.readline().strip().lower() in ("y", "yes"):
        return True
    print("Not started.", file=stderr)
    return False
