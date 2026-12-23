"""A red base branch becomes the line's first task (ADR-126 D-21).

2026-12-16: twice in one day a workflow failed on the base branch. The
line's pull requests waited for it, as they should (D-19), and nobody was
asked to repair it: finished work stood still until a person looked.
"""

from __future__ import annotations

import re

from .policy import redact

_TITLE_RE = re.compile(r"^Repair (?P<base>\S+): (?P<workflow>.+) fails$")


def title(base: str, workflow: str) -> str:
    return f"Repair {base}: {workflow} fails"


def workflow_of(text: str) -> str:
    """The workflow a repair task is about; "" for any other title."""
    found = _TITLE_RE.match(text)
    return found.group("workflow") if found else ""


def body(repo: str, base: str, workflow: str, url: str, errors: str) -> str:
    said = redact(errors.strip()) or "(no error line was found; read the run)"
    return (
        f"## Goal\n\nThe workflow `{workflow}` fails on `{base}`, also when it is run again. "
        "Every pull request fails with it and none is merged. Find the cause and remove it.\n\n"
        f"## What failed\n\n{url}\n\n```\n{said}\n```\n\n"
        "## Verify first\n\n"
        f"- The error is there on the current `{base}`; reproduce it when it can be run here.\n"
        "- Which merge brought it: `git log` of the files the error names.\n\n"
        "## Must not change\n\n"
        "- No check, test, rule or baseline is removed, skipped or loosened to make it pass. "
        "A baseline that only shrinks is shrunk with its own command.\n"
        "- A test that fails by chance is made certain, not repeated until it passes.\n"
        '- "The job was not started" is about the place it runs in, not the code: move the job '
        "to the runners the other required jobs use. When only a person can repair the cause "
        "(an account, a machine), change nothing and say exactly what they have to do.\n\n"
        f"## Acceptance\n\n- `{workflow}` passes on the pull request.\n\n---\n\n"
        "*Filed by the line itself (ADR-126 D-21).*\n\n"
        "<details><summary>Settings the line reads</summary>\n\n"
        f"```autodev\nrepo: {repo}\n```\n\n</details>"
    )
