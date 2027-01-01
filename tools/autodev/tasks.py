"""A task is a GitHub issue. This module reads one and names things after it."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from .config import Config, Limits

LABEL = "autodev"
READY = "autodev:ready"
RUNNING = "autodev:running"
IN_PR = "autodev:pr"
BLOCKED = "autodev:blocked"
PRIORITY = "autodev:priority"
HOLD = "needs-maintainer"
#: The one issue that says the line is stuck and why. Never a task: it does
#: not carry ``LABEL``.
STATUS = "autodev:status"
#: On a pull request of a trusted author: the line merges it when its checks
#: pass (ADR-126 D-11). The label is the maintainer's word for that one change.
LAND = "autodev:land"
#: The one standing issue the line writes its review of itself on (D-12).
REPORT = "autodev:report"
#: A pull request that changes CI and passed the line's screen (ADR-126 D-15).
CI_OK = "autodev:ci-ok"
#: A blocked task that cannot pass as written: the planning agent is asked
#: to write it again (ADR-126 D-17).
REWRITE = "autodev:rewrite"
#: Measured graph escape, and terminal state after two turns could not replace it.
GRAPH = "autodev:graph-replan"
GRAPH_HOLD = "autodev:graph-hold"
#: Complete replacement whose old targets closed; activation can retry safely.
ACTIVATE = "autodev:activate"
ALL_LABELS = (
    LABEL, READY, RUNNING, IN_PR, BLOCKED, PRIORITY, HOLD, STATUS, REPORT, CI_OK, REWRITE,
    GRAPH, GRAPH_HOLD, ACTIVATE,
)  # fmt: skip

START_MARK = "<!-- autodev:start"
RESULT_MARK = "<!-- autodev:result"
NOTE_MARK = "<!-- autodev:note"
#: A graph that failed in execution must be replaced by the planner, not retried
#: unchanged when two planning turns declined to provide a replacement.
GRAPH_REPLAN = f"{NOTE_MARK} graph-replan"
INFRA = "infra"

_BLOCK_RE = re.compile(r"```autodev[ \t]*\n(.*?)```", re.DOTALL)
_OUTCOME_RE = re.compile(r"outcome=([a-z_]+)")
_PR_URL_RE = re.compile(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+")
_ISSUE_IN_BRANCH_RE = re.compile(r"^(\d+)(?:-|$)")


@dataclass(frozen=True)
class Task:
    number: int
    title: str
    repo: str
    body: str
    validate: str
    author: str
    labels: frozenset[str]
    #: The files the task says it will touch ("## Files in scope"); empty
    #: when the issue does not say.
    scope: tuple[str, ...] = ()
    #: Tasks that must be finished (their issues closed) before this one
    #: starts: ``after: 12, 15`` in the settings block.
    after: tuple[int, ...] = ()
    #: The planner's estimate of the changed lines (``lines: 120``); 0: none.
    lines: int = 0
    #: The implementation lane the planner assigned (server, contracts, ...).
    owner: str = ""
    #: The task this one is written again from, or is a piece of; 0: none.
    replaces: int = 0
    #: All replaced ancestors, including the root; durable across generations.
    roots: tuple[int, ...] = ()

    def ancestry(self) -> tuple[int, ...]:
        return self.roots or ((self.replaces,) if self.replaces else ())

    def slug(self) -> str:
        words = re.sub(r"[^a-z0-9]+", "-", self.title.lower()).strip("-")
        return words[:40].rstrip("-") or "task"

    def branch(self, prefix: str, attempt: int) -> str:
        """A branch of its own per attempt: a push is never forced, so a
        fresh attempt cannot reuse the name of an abandoned one."""
        return f"{prefix}{self.number}-a{attempt}-{self.slug()}"


_SCOPE_RE = re.compile(r"^##\s+Files in scope\s*\n(.*?)(?=^##\s|\Z)", re.DOTALL | re.MULTILINE)


def scope_of(body: str) -> tuple[str, ...]:
    """The paths listed under "## Files in scope", without their backticks."""
    found = _SCOPE_RE.search(body or "")
    lines = found.group(1).splitlines() if found else []
    items = (line.strip()[1:].strip().strip("`") for line in lines if line.strip().startswith("-"))
    return tuple(item.split()[0].strip("`") for item in items if item)


def _within(one: str, other: str) -> bool:
    return one == other or one.startswith(other.rstrip("/") + "/")


def overlaps(one: tuple[str, ...], other: tuple[str, ...]) -> bool:
    """True when two tasks name a common file or one names a directory of
    the other. Tasks that name nothing never overlap."""
    return any(_within(a, b) or _within(b, a) for a in one for b in other)


def _fields(body: str) -> dict[str, str]:
    """``key: value`` lines of the first ```autodev block, if any."""
    found = _BLOCK_RE.search(body or "")
    pairs = (line.split(":", 1) for line in (found.group(1) if found else "").splitlines())
    return {pair[0].strip().lower(): pair[1].strip() for pair in pairs if len(pair) == 2}


def _whole_number(text: str) -> int:
    return int(text) if text.isascii() and text.isdigit() else 0


def _number_tuple(text: str) -> tuple[int, ...]:
    return tuple(int(found) for found in re.findall(r"\d+", text))


def from_issue(issue: dict[str, Any], default_repo: str) -> Task:
    body = str(issue.get("body") or "")
    block = _fields(body)
    return Task(
        number=int(issue["number"]),
        title=str(issue.get("title") or "").strip(),
        repo=block.get("repo") or default_repo,
        body=_BLOCK_RE.sub("", body).strip(),
        validate=block.get("validate", ""),
        scope=scope_of(body),
        after=_number_tuple(block.get("after", "")),
        lines=_whole_number(block.get("lines", "")),
        owner=block.get("owner", ""),
        replaces=_whole_number(block.get("replaces", "")),
        roots=_number_tuple(block.get("roots", "")),
        author=str((issue.get("author") or {}).get("login") or ""),
        labels=frozenset(str(label.get("name")) for label in issue.get("labels") or []),
    )


def refusal(task: Task, cfg: Config) -> str:
    """Why this issue is not run as a task; "" when it is acceptable."""
    if task.author not in cfg.trusted_authors:
        return f"author {task.author or '(unknown)'} is not in trusted_authors"
    if task.repo not in cfg.repos:
        return f"unknown repo {task.repo!r} (known: {', '.join(sorted(cfg.repos))})"
    if not task.title or not task.body:
        return "the issue needs a title and a body that states the task"
    return ""


def issue_of_branch(branch: str, prefix: str) -> int | None:
    """The issue number a tool branch was made for, None for any other branch."""
    if not branch.startswith(prefix):
        return None
    found = _ISSUE_IN_BRANCH_RE.match(branch[len(prefix) :])
    return int(found.group(1)) if found else None


def _own(comments: list[dict[str, Any]], mark: str) -> list[str]:
    bodies = (str(item.get("body") or "") for item in comments if item.get("viewerDidAuthor"))
    # The line writes its mark first. Anywhere else it is quoted text: gate
    # output, or what an agent said.
    return [body for body in bodies if body.startswith(mark)]


def _outcome_of(body: str) -> str:
    """The outcome in a result's mark, not one quoted in its text."""
    found = _OUTCOME_RE.search(body.split("-->", 1)[0])
    return found.group(1) if found else ""


def _counted(comments: list[dict[str, Any]]) -> list[str]:
    """The results of attempts that count, oldest first."""
    return [body for body in _own(comments, RESULT_MARK) if _outcome_of(body) != INFRA]


#: A trusted person's comment with this line gives a blocked task its
#: attempts back: only what the line wrote after it counts.
RETRY_WORD = "/autodev retry"


#: The line's own note when it gives a blocked task its attempts back.
AUTO_RETRY = f"{NOTE_MARK} auto-retry"


def _restarts_count(item: dict[str, Any], trusted: tuple[str, ...]) -> bool:
    """True for a comment after which attempts are counted anew: a trusted
    person's retry request, or the line's own automatic retry."""
    said = str(item.get("body") or "")
    if item.get("viewerDidAuthor") and said.startswith(AUTO_RETRY):
        return True
    login = str((item.get("author") or {}).get("login") or "")
    return login in trusted and "<!-- autodev:" not in said and RETRY_WORD in said.lower()


def since_retry(comments: list[dict[str, Any]], trusted: tuple[str, ...]) -> list[dict[str, Any]]:
    """The comments after the last retry: a trusted person's request or the
    line's own automatic one."""
    last = -1
    for index, item in enumerate(comments):
        if _restarts_count(item, trusted):
            last = index
    return comments[last + 1 :]


def auto_retries(comments: list[dict[str, Any]]) -> int:
    return len(_own(comments, AUTO_RETRY))


def retry_pending(comments: list[dict[str, Any]], trusted: tuple[str, ...]) -> bool:
    """True when a trusted person asked for a retry and the line has written
    nothing on the issue since."""
    after = since_retry(comments, trusted)
    asked = len(after) < len(comments) and AUTO_RETRY not in str(
        comments[-len(after) - 1].get("body")
    )
    return asked and not any("<!-- autodev:" in str(item.get("body") or "") for item in after)


def unfinished(comments: list[dict[str, Any]]) -> str:
    """The marker fields of a start that has no result yet ("" when none):
    an attempt that a restart cut off."""
    begun = _own(comments, START_MARK)
    if len(begun) <= len(_own(comments, RESULT_MARK)):
        return ""
    return begun[-1].split(START_MARK, 1)[-1].split("-->", 1)[0].strip()


def starts(comments: list[dict[str, Any]]) -> int:
    """Every attempt ever started on the issue; the next worker id follows it."""
    return len(_own(comments, START_MARK))


def attempts_used(comments: list[dict[str, Any]]) -> int:
    """Attempts that count: every start, less the ones that ended on an
    infrastructure fault (a model endpoint that was down is not a failed try)."""
    results = _own(comments, RESULT_MARK)
    infra = sum(1 for body in results if _outcome_of(body) == INFRA)
    return max(0, len(_own(comments, START_MARK)) - infra)


def outcomes(comments: list[dict[str, Any]]) -> list[str]:
    """How the counted attempts ended, oldest first."""
    return [code for code in map(_outcome_of, _counted(comments)) if code]


#: How the reviewing agent starts the finding that a task cannot be met
#: (prompts/reviewer.md).
CONTRADICTION = "The task contradicts itself:"
#: How it starts the finding that the code already did what the task asks, or
#: that what the task names does not exist. 2026-12-25: #4510 was merged with
#: a branch that repeated a call the code already made; its test counted that
#: call, its check passed, and the review read the change, not the claim.
PREMISE = "The task's premise is false:"

#: The two ends of a task whose check and whose reviewer want opposite things.
_TUG = {"validation_failed", "review_rejected"}
#: Outcomes of an attempt that ran out of time or of tool rounds
#: (2026-12-21: #2945 timed out at 90 minutes, then ran out of rounds and was
#: taken for a false premise). Three in a row mean the task is too large: an
#: attempt goes on where the one before it stopped (2026-12-22, ADR-134; it
#: was two while each attempt read everything again).
_TOO_LARGE, _TOO_LARGE_AFTER = {"timeout", "exhausted"}, 3


#: Failures a machine found: their text says whether anything moved.
_CHECKED = {"validation_failed", "gate_failed", "commit_refused"}
_FAILED_TEST_RE = re.compile(r"(?:FAILED|ERROR)\s+(\S+::\S+)")


def failed_tests(output: str) -> tuple[str, ...]:
    """The tests a pytest output names as failed."""
    return tuple(sorted(set(_FAILED_TEST_RE.findall(output))))


def _text_at_fault(feedback: str) -> bool:
    return CONTRADICTION in feedback or PREMISE in feedback


def false_premise(comments: list[dict[str, Any]]) -> bool:
    """True when the task's own text is the fault: its last attempt found
    nothing to change, or its reviewer a contradiction. Another attempt on
    the same text ends the same way."""
    said = _text_at_fault(last_feedback(comments))
    ended = outcomes(comments)[-1:]
    return ended == ["no_change"] or (ended == ["review_rejected"] and said)


def stuck_tests(comments: list[dict[str, Any]]) -> tuple[str, ...]:
    """The tests the last two counted attempts both failed on; () unless they
    are the same ones. The same kind of failure is not enough: after two
    refused reviews in a row the third attempt was published in four of six
    tasks. Neither is the same last output: the gate ends with the same lines
    whatever failed in it (2026-12-18)."""
    last = _counted(comments)[-2:]
    codes = outcomes(comments)[-2:]
    if len(last) < 2 or codes[0] != codes[1] or codes[0] not in _CHECKED:
        return ()
    before, now = (failed_tests(body.partition("\n```\n")[2]) for body in last)
    return now if now == before else ()


def _reviewer_said(ended: list[str], feedback: str) -> str:
    """What the last review found wrong with the task's own text."""
    if ended[-1:] != ["review_rejected"]:
        return ""
    if CONTRADICTION in feedback:
        return "its reviewer found that its text forbids what its check needs"
    return "its reviewer found that its premise does not hold" if PREMISE in feedback else ""


def unwinnable(comments: list[dict[str, Any]]) -> str:
    """Why more attempts on the task as written are wasted; "" when they are
    not. 2026-12-16: four such tasks took 32 of 78 attempts. One named a
    class that does not exist (ten attempts changed nothing); two had a check
    that passed only with a change the reviewer had to refuse."""
    ended = outcomes(comments)
    said = _reviewer_said(ended, last_feedback(comments))
    if said:
        return said
    if ended[-1:] == ["no_change"]:
        return "the last attempt changed nothing: its premise does not hold"
    if _too_large(ended):
        return (
            "three attempts in a row ran out of time or tool rounds: it is too large for one task"
        )
    last = ended[-4:]
    turns = all(one != other for one, other in zip(last, last[1:], strict=False))
    if len(last) == 4 and set(last) == _TUG and turns:
        return "its check failed and its reviewer refused, in turn, twice: both cannot be met"
    return ""


#: Failed attempts after which a task whose change never passed its own check is
#: split instead of tried again (2026-12-25; it was three, whatever failed).
SPLIT_AFTER = 5
#: Outcomes of a change that did pass its task's check. What is left is a list
#: of findings, and the change is kept: the next attempt has only those to do.
#: Up to 2026-12-25, of 39 tasks whose third attempt ended so 35 were published
#: by a later one, and of the other 72 tasks with a fourth attempt 62.
_FINDINGS = {"review_rejected", "gate_failed", "commit_refused"}


def size_note(lines: int, files: int) -> str:
    return f"- The whole change so far: {lines} lines in {files} file(s)."


_WHOLE_RE = re.compile(r"^- The whole change so far: (\d+) lines in \d+ file\(s\)\.$", re.MULTILINE)


def _beyond_graph_budget(task: Task, comments: list[dict[str, Any]], limits: Limits) -> int:
    """The change size when it escaped the graph's bounds, otherwise zero."""
    results = _counted(comments)
    found = _WHOLE_RE.search(results[-1]) if results else None
    whole = int(found.group(1)) if found else 0
    absolute = limits.rescue_diff_lines > 0 and whole >= limits.rescue_diff_lines
    factor = limits.rescue_growth_factor > 0 and whole >= limits.rescue_growth_factor * task.lines
    return whole if whole and (absolute or (task.lines > 0 and factor)) else 0


def _graph_escape(
    task: Task, comments: list[dict[str, Any]], ended: list[str], limits: Limits
) -> str:
    if ended[-1:] == ["exhausted"]:
        return "the attempt exhausted its turn: the work graph needs smaller nodes"
    over = _beyond_graph_budget(task, comments, limits)
    if ended[-1:] == ["review_rejected"] and over:
        return f"review rejected an overgrown change of {over} lines: rebuild its work graph"
    return ""


def to_split(task: Task, comments: list[dict[str, Any]], limits: Limits | None = None) -> str:
    """Measured evidence that the planner must rebuild the node and its edges.

    Small review fixes continue on their kept change. A replacement step is not
    split again, nor is a published PR's fix. A trailing infrastructure turn is
    a free retry, never graph evidence (ADR-140).
    """
    ended = outcomes(comments)
    if task.replaces or last_outcome(comments) == INFRA or "published" in ended:
        return ""
    escaped = _graph_escape(task, comments, ended, limits or Limits())
    if escaped:
        return escaped
    if ended[-1:] and ended[-1] in _FINDINGS:
        return ""
    if len(ended) >= SPLIT_AFTER:
        return f"{len(ended)} attempts did not pass: it needs smaller steps"
    return ""


def graph_replan_pending(comments: list[dict[str, Any]]) -> bool:
    return bool(_own(comments, GRAPH_REPLAN))


def _too_large(ended: list[str]) -> bool:
    last = ended[-_TOO_LARGE_AFTER:]
    return len(last) == _TOO_LARGE_AFTER and set(last) <= _TOO_LARGE


def last_feedback(comments: list[dict[str, Any]]) -> str:
    """The text of the last counted result, to hand to the next attempt."""
    results = _counted(comments)
    return results[-1].split("-->", 1)[-1].strip() if results else ""


def last_outcome(comments: list[dict[str, Any]]) -> str:
    results = _own(comments, RESULT_MARK)
    return _outcome_of(results[-1]) if results else ""


def pr_urls(comments: list[dict[str, Any]]) -> list[str]:
    """Every pull request the line published for the issue, oldest first."""
    results = [body for body in _own(comments, RESULT_MARK) if _outcome_of(body) == "published"]
    found = (_PR_URL_RE.search(body) for body in results)
    return list(dict.fromkeys(match.group(0) for match in found if match))


def last_pr_url(comments: list[dict[str, Any]]) -> str:
    """The pull request the line last published for the issue; "" when none."""
    for body in reversed(_own(comments, RESULT_MARK)):
        found = _PR_URL_RE.search(body) if _outcome_of(body) == "published" else None
        if found:
            return found.group(0)
    return ""


#: How much of a stopped task a later turn is shown: of its last result and
#: of what people wrote, and of its kept change.
RECORD_TEXT, RECORD_DIFF = 4_000, 10_000
#: The worker of one step reads one record: more of the change fits.
RECORD_DIFF_ONE = 40_000


_FENCE_RE = re.compile(r"^(`{3,}|~{3,})")


def _open_fence(text: str) -> str:
    """The fence a code block of ``text`` was opened with and not closed; ""
    when none is open. A fence closes with its own character, at least as long."""
    opened = ""
    for line in text.splitlines():
        found = _FENCE_RE.match(line)
        if not found:
            continue
        mark = found.group(1)
        if not opened:
            opened = mark
        elif mark[0] == opened[0] and len(mark) >= len(opened) and line.strip() == mark:
            opened = ""
    return opened


def cut(text: str, limit: int) -> str:
    """``text`` within ``limit`` characters; a cut one says so, ends at a line
    and closes the code block it was cut in: what follows it in a turn's text
    must not read as part of that block."""
    if len(text) <= limit:
        return text
    kept = text[:limit].rpartition("\n")[0] or text[:limit]
    opened = _open_fence(kept)
    return f"{kept.rstrip()}\n{opened}\n[cut here]" if opened else f"{kept.rstrip()}\n[cut here]"


def _result_digest(result: str) -> str:
    """A result with its findings whole: they are its last fenced block, and
    the list of changed files before them can be thousands of characters
    (2026-12-29, #5096: 308 files)."""
    head, fence, findings = result.partition("\n```\n")
    return cut(head, RECORD_TEXT // 3) + (f"{fence}{cut(findings, RECORD_TEXT)}" if fence else "")


def _stop_notes(comments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The comments from the last counted result on: the notes of this stop,
    not those of an earlier one whose change was dropped since."""
    last = max(
        (
            index
            for index, item in enumerate(comments)
            if item.get("viewerDidAuthor") and str(item.get("body") or "").startswith(RESULT_MARK)
        ),
        default=0,
    )
    return comments[last:]


def _last_note(comments: list[dict[str, Any]], kind: str) -> str:
    found = _own(_stop_notes(comments), f"{NOTE_MARK} {kind}")
    return found[-1].split("-->", 1)[-1].strip() if found else ""


_DIFF_FILE_RE = re.compile(r"^diff --git a/(\S+) ", re.M)


def _change_digest(note: str, limit: int) -> str:
    """The kept change within ``limit`` characters. A cut one names every
    file of the whole change first: the change of a task that is cut into
    steps is a large one, and a step may be about its last file."""
    if len(note) <= limit:
        return note
    names = ", ".join(f"`{name}`" for name in dict.fromkeys(_DIFF_FILE_RE.findall(note)))
    listed = f"Files of the whole change, of which only the first part follows: {names}\n\n"
    return (listed if names else "") + cut(note, limit)


def record(comments: list[dict[str, Any]], cfg: Config, diff: int = RECORD_DIFF) -> str:
    """What a stopped task's issue holds for the turn that writes it again or
    takes over one of its steps: its last result, why it was stopped, what a
    person wrote, the change so far (``diff`` characters of it). The line
    reads it and puts it into the turn's text: a turn runs in the sandbox,
    which has no GitHub login (2026-12-29: every ``gh issue view`` of a
    planning turn ended with "gh auth login", and tasks were written again
    without their reviews)."""
    parts = (
        ("Its last attempt", _result_digest(last_feedback(comments))),
        ("Why it was stopped", _last_note(comments, "blocked")),
        (
            "What a person wrote on it",
            cut("\n\n".join(maintainer_notes(comments, cfg)[-3:]), RECORD_TEXT),
        ),
        ("Its change so far", _change_digest(_last_note(comments, "kept-work"), diff)),
    )
    return "\n\n".join(f"**{name}:**\n\n{text}" for name, text in parts if text)


def maintainer_notes(comments: list[dict[str, Any]], cfg: Config) -> list[str]:
    """Comments a trusted person wrote on the issue: guidance for the worker."""
    notes = []
    for item in comments:
        body = str(item.get("body") or "").strip()
        login = str((item.get("author") or {}).get("login") or "")
        if body and login in cfg.trusted_authors and not _line_wrote(body):
            notes.append(body)
    return notes


#: How the line's comments without a mark begin (it closes an issue with
#: one). The line and its maintainer may share a GitHub login: found
#: 2026-12-29, when "Closed: its premise does not hold" was a maintainer note.
_LINE_SAYS = (
    "Closed: its premise does not hold",
    "Done: merged with ",
    "Merged: ",
    "Superseded by #",
    "Written again as ",
    "The line published a pull request again.",
)


def _line_wrote(body: str) -> bool:
    return "<!-- autodev:" in body or body.startswith(_LINE_SAYS)


def by_priority(tasks: list[Task]) -> list[Task]:
    return sorted(tasks, key=lambda task: (PRIORITY not in task.labels, task.number))
