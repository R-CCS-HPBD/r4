"""Decisions that are rules, not judgement: computed here, never asked of a model."""

from __future__ import annotations

import re
from collections.abc import Iterable
from fnmatch import fnmatchcase
from typing import Any

from .config import Config, RepoConfig, may_merge_into
from .tasks import ALL_LABELS, CI_OK, LAND

#: Shapes of live credentials. A hit on an added line stops the push.
_SECRET_PATTERNS = (
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{36,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{40,}"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{24,}"),
    re.compile(r"\bhf_[A-Za-z0-9]{30,}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{20,}"),
)

_FAILED = frozenset({"FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "ERROR"})
_PASSED = frozenset({"SUCCESS", "NEUTRAL", "SKIPPED"})


def redact(text: str) -> str:
    """``text`` with anything credential-shaped replaced, for comments and prompts."""
    for pattern in _SECRET_PATTERNS:
        text = pattern.sub("[redacted]", text)
    return text


def secret_lines(patch: str) -> list[int]:
    """Line numbers of the patch whose ADDED text looks like a credential."""
    hits = []
    for number, line in enumerate(patch.splitlines(), start=1):
        added = line.startswith("+") and not line.startswith("+++")
        if added and any(pattern.search(line) for pattern in _SECRET_PATTERNS):
            hits.append(number)
    return hits


def is_protected(path: str, patterns: Iterable[str]) -> bool:
    """True when ``path`` is, or lies under, a protected prefix."""
    return any(path == prefix or path.startswith(prefix) for prefix in patterns)


def protected_files(files: Iterable[str], cfg: Config) -> list[str]:
    return sorted(name for name in files if is_protected(name, cfg.protected_paths))


def size_flags(files: int, lines: int, cfg: Config) -> list[str]:
    flags = []
    if files > cfg.limits.max_diff_files:
        flags.append(f"touches {files} files (limit {cfg.limits.max_diff_files})")
    if lines > cfg.limits.max_diff_lines:
        flags.append(f"changes {lines} lines (limit {cfg.limits.max_diff_lines})")
    return flags


def hold_reasons(files: list[str], lines: int, cfg: Config) -> list[str]:
    """Why a change must wait for the maintainer; empty when nothing says so."""
    reasons = size_flags(len(files), lines, cfg)
    protected = protected_files(files, cfg)
    if protected:
        reasons.append("touches protected paths: " + ", ".join(protected[:8]))
    return reasons


#: The files that are CI: what judges every pull request, the line's included.
CI_PATHS = (".github/workflows/", ".github/actions/")
_STEP_RE = re.compile(r"^\s*(?:-\s*)?(?:run|uses):", re.MULTILINE)
_JOBS_RE = re.compile(r"^jobs:\s*\n(.*?)(?=^\S|\Z)", re.DOTALL | re.MULTILINE)
_JOB_RE = re.compile(r"^  ([A-Za-z0-9_-]+):", re.MULTILINE)
_TRIGGER_RE = re.compile(r"\b(pull_request|push|merge_group)\b")
#: An added line that lets a failure pass or leaves tests out.
_LOOSE_RE = re.compile(
    r"continue-on-error:\s*true|\|\|\s*(?:true|:)\s*$|if:\s*(?:\$\{\{\s*)?false"
    r"|--deselect|--ignore|--no-verify|-k\s+['\"]?not\b|exit 0\s*$"
)
#: An added line that gives a workflow more power: a secret, a write
#: permission, or a trigger that runs with the base repository's rights.
_POWER_RE = re.compile(
    r"secrets\.|pull_request_target|workflow_run|permissions:|:\s*write\b|id-token|GITHUB_TOKEN"
)


def ci_files(files: Iterable[str]) -> list[str]:
    return sorted(name for name in files if name.startswith(CI_PATHS))


def _jobs(text: str) -> set[str]:
    found = _JOBS_RE.search(text)
    return set(_JOB_RE.findall(found.group(1))) if found else set()


def _lost(name: str, before: str, after: str) -> list[str]:
    """What one CI file had and no longer has."""
    if not after.strip():
        return [f"{name} is removed"]
    jobs = sorted(_jobs(before) - _jobs(after))
    said = [f"{name} loses the job {job}" for job in jobs]
    if len(_STEP_RE.findall(after)) < len(_STEP_RE.findall(before)):
        said.append(f"{name} has fewer steps")
    gone = sorted(set(_TRIGGER_RE.findall(before)) - set(_TRIGGER_RE.findall(after)))
    return said + [f"{name} no longer runs on {event}" for event in gone]


def _loosened(name: str, before: str, after: str) -> list[str]:
    old = set(before.splitlines())
    added = [line.strip() for line in after.splitlines() if line not in old]
    return [
        f"{name} adds `{line[:80]}`"
        for line in added
        if _LOOSE_RE.search(line) or _POWER_RE.search(line)
    ]


def ci_weakening(before: dict[str, str], after: dict[str, str]) -> list[str]:
    """Why a change to CI must wait for a person: it takes something away
    from what CI checks, lets a failure pass, or gives a workflow a secret or
    a write permission. Rules on the text, no model;
    a change they cannot tell from a weakening (a step moved into a script)
    is held too. Empty: the change only adds or rewrites in place."""
    said: list[str] = []
    for name in sorted(after):
        old, new = before.get(name, ""), after[name]
        said += (_lost(name, old, new) if old.strip() else []) + _loosened(name, old, new)
    return said


_PROSE = (".md", ".rst", ".txt")
#: Prose that is a decision, not a description: always read by the reviewer.
#: Decision records are a target of the line since 2026-12-15 (ADR-126 D-14).
_DECISIONS = ("docs/adr/",)


def light_review(files: list[str], lines: int, cfg: Config) -> str:
    """Why this change needs no reviewing turn ("" when it does): prose only,
    small, and nothing protected. The gate and CI still judge it. A review of
    a 26-line guide section cost 0.75 M tokens (2026-12-15)."""
    limit = cfg.limits.review_skip_docs_lines
    prose = bool(files) and all(name.lower().endswith(_PROSE) for name in files)
    decided = any(name.startswith(_DECISIONS) for name in files)
    if not (limit and prose and lines <= limit) or decided or protected_files(files, cfg):
        return ""
    return f"documentation only, {lines} changed lines, limit {limit}"


#: The address a status points to when its service refused to build because
#: the account used up its day (Vercel). It looked at nothing, so it says
#: nothing about the change; a build that ran and failed points elsewhere.
_NOT_RUN = "upgradeToPro=build-rate-limit"


def _verdict(check: dict[str, Any]) -> str:
    return str(check.get("conclusion") or check.get("state") or "").upper()


def _check_state(check: dict[str, Any]) -> str:
    if _NOT_RUN in str(check.get("targetUrl") or ""):
        return "not run"
    verdict = _verdict(check)
    if verdict in _FAILED:
        return "red"
    if verdict in _PASSED:
        return "green"
    return "pending"


def checks_state(rollup: Any) -> str:
    """``green``, ``red``, ``pending`` or ``none`` for a statusCheckRollup list."""
    states = {_check_state(check) for check in rollup or [] if isinstance(check, dict)}
    for state in ("red", "pending", "green"):
        if state in states:
            return state
    return "none"


def _checks_allow(state: str, repo: RepoConfig) -> bool:
    return state == "green" or (state == "none" and repo.allow_no_checks)


def land_refusal(pr: dict[str, Any], trusted: tuple[str, ...], allow_no_checks: bool) -> str:
    """Why a pull request labelled for landing is not merged now; "" when it
    may be. Size and protected paths are not asked: the label on a trusted
    author's pull request is the decision (ADR-126 D-11)."""
    state = checks_state(pr.get("statusCheckRollup"))
    reasons = (
        (str((pr.get("author") or {}).get("login")) not in trusted, "author is not trusted"),
        (bool(pr.get("isDraft")), "draft"),
        (pr.get("mergeable") != "MERGEABLE", f"mergeable is {pr.get('mergeable')}"),
        (not (state == "green" or (state == "none" and allow_no_checks)), f"checks are {state}"),
        # The merge is pinned to the commit whose checks were read (D-26).
        (not pr.get("headRefOid"), "head commit unknown"),
    )
    return next((text for refused, text in reasons if refused), "")


#: Labels that keep a pull request out of landing when ready (D-26): the
#: line's own (its pull requests keep its review and screens), the hold, and
#: the land label, whose pull requests land by :func:`land_refusal`.
_NOT_READY_LABELS = frozenset({*ALL_LABELS, LAND})
#: A change here is CI or the repository's rules: a person's decision, given
#: with the ``autodev:land`` label. The repository's ``label_paths`` add what
#: its CI reads outside ``.github/`` (ratchets, skip lists, gate scripts).
_PERSON_PATHS = (".github/",)
#: The line's own pull requests: its titles start so (pipeline.py).
_LINE_TITLE = "autodev:"
#: Change types whose path is the whole story. GitHub names only the new path
#: of a rename or copy, so a file moved out of ``.github/`` would pass the
#: path screen (found 2026-12-18): those, and an unknown type, need the label.
_PLAIN_CHANGES = frozenset({"ADDED", "MODIFIED", "CHANGED", "DELETED"})


def _labels(pr: dict[str, Any]) -> set[str]:
    return {str(label.get("name")) for label in pr.get("labels") or []}


def _line_own(pr: dict[str, Any], repo: RepoConfig) -> bool:
    head = str(pr.get("headRefName") or "")
    return head.startswith(repo.branch_prefix) or str(pr.get("title") or "").startswith(_LINE_TITLE)


def _ready_scope(pr: dict[str, Any], repo: RepoConfig, cfg: Config) -> str:
    """Whose and where: the first reason this pull request is not the
    line's to land when ready; "" when it is."""
    base = str(pr.get("baseRefName") or "")
    held = sorted(_labels(pr) & _NOT_READY_LABELS)
    author = str((pr.get("author") or {}).get("login"))
    reasons = (
        (base != repo.base or not may_merge_into(repo.slug, base), f"base is {base or '?'}"),
        (author not in cfg.trusted_authors, "author is not trusted"),
        (_line_own(pr, repo), "the line's own pull request"),
        (bool(held), "labelled " + ", ".join(held)),
    )
    return next((text for refused, text in reasons if refused), "")


def _moved(pr: dict[str, Any]) -> list[str]:
    """Changed files whose old path GitHub does not show."""
    items = [item for item in pr.get("files") or [] if isinstance(item, dict)]
    return sorted(
        str(item.get("path")) for item in items if item.get("changeType") not in _PLAIN_CHANGES
    )


def _label_path(name: str, pattern: str) -> bool:
    """``pattern`` from ``label_paths``: a directory when it ends in ``/``,
    else a file or an ``fnmatch`` pattern whose ``*`` crosses ``/``."""
    return name.startswith(pattern) if pattern.endswith("/") else fnmatchcase(name, pattern)


def _label_files(files: list[str], repo: RepoConfig) -> list[str]:
    return sorted(name for name in files if any(_label_path(name, p) for p in repo.label_paths))


def _person_files(pr: dict[str, Any], repo: RepoConfig, cfg: Config) -> str:
    """Why the changed files need the label; "" when none does. A list
    shorter than the count of changed files is not trusted to show them all."""
    files = _size(pr)[0]
    if len(files) < int(pr.get("changedFiles") or 0):
        return "the list of changed files is incomplete"
    reasons = (
        ("changes .github/", sorted(name for name in files if name.startswith(_PERSON_PATHS))),
        ("changes paths that need the label", _label_files(files, repo)),
        ("changes protected paths", protected_files(files, cfg)),
        ("renames or copies (old path not shown)", _moved(pr)),
    )
    found = next(((what, names) for what, names in reasons if names), None)
    return f"{found[0]} without the label: " + ", ".join(found[1][:6]) if found else ""


def _passed_run(check: dict[str, Any]) -> str:
    """``"WORKFLOW / CHECK"`` of a GitHub Actions check run that succeeded; ""
    for anything else. A commit status (``StatusContext``) or a check run of
    another app (no workflow) of the same name is not the required check
    (2026-12-18); a skipped one has not passed."""
    run = check.get("__typename") == "CheckRun" and check.get("conclusion") == "SUCCESS"
    if not (run and check.get("workflowName")):
        return ""
    return f"{check['workflowName']} / {check.get('name') or ''}"


def _missing_checks(pr: dict[str, Any], repo: RepoConfig) -> str:
    """The required checks that did not pass."""
    passed = {_passed_run(check) for check in _rollup(pr)}
    missing = [name for name in repo.required_checks if name not in passed]
    return "required checks not passed: " + ", ".join(missing) if missing else ""


def _rollup(pr: dict[str, Any]) -> list[dict[str, Any]]:
    return [check for check in pr.get("statusCheckRollup") or [] if isinstance(check, dict)]


def _passed_started(pr: dict[str, Any]) -> dict[str, str]:
    """When the newest passed run of each check started, by
    :func:`_passed_run` name."""
    started: dict[str, str] = {}
    for check in _rollup(pr):
        name = _passed_run(check)
        started[name] = max(started.get(name, ""), str(check.get("startedAt") or ""))
    return started


def _checks_before_retarget(pr: dict[str, Any], repo: RepoConfig) -> str:
    """A required check that last passed before the base was changed: it was
    run against the old base. UMRS CI does not run again when a pull request
    is retargeted (2026-12-18). Only asked where ``baseChangedAt`` was read,
    which the line does just before it merges."""
    changed = str(pr.get("baseChangedAt") or "")
    if not changed:
        return ""
    started = _passed_started(pr)
    stale = [name for name in repo.required_checks if started.get(name, "") <= changed]
    return "base changed after the required checks ran: " + ", ".join(stale) if stale else ""


#: A review decision that keeps a pull request out of landing when ready.
_HOLD_DECISIONS = frozenset({"CHANGES_REQUESTED", "REVIEW_REQUIRED"})
#: Review states that say yes or no; a comment changes neither.
_OPINIONS = frozenset({"APPROVED", "CHANGES_REQUESTED", "DISMISSED"})


def _opinions(pr: dict[str, Any]) -> list[dict[str, Any]]:
    """The reviews that say yes or no, oldest first."""
    every = [*(pr.get("reviews") or []), *(pr.get("latestReviews") or [])]
    said = [item for item in every if isinstance(item, dict) and item.get("state") in _OPINIONS]
    return sorted(said, key=lambda item: str(item.get("submittedAt") or ""))


def _changes_requested(pr: dict[str, Any]) -> list[str]:
    """The reviewers whose latest review that says yes or no asks for changes."""
    latest: dict[str, str] = {}
    for review in _opinions(pr):
        latest[str((review.get("author") or {}).get("login"))] = str(review["state"])
    return sorted(who for who, state in latest.items() if state == "CHANGES_REQUESTED")


def _review_refusal(pr: dict[str, Any]) -> str:
    """A reviewer's change request holds a ready pull request (D-26); reviews
    that were not read hold it too."""
    if "latestReviews" not in pr or "reviews" not in pr:
        return "reviews not read"
    decision = str(pr.get("reviewDecision") or "")
    who = _changes_requested(pr)
    if decision in _HOLD_DECISIONS:
        return f"review decision is {decision}"
    return "changes requested by " + ", ".join(who) if who else ""


def ready_refusal(pr: dict[str, Any], repo: RepoConfig, cfg: Config) -> str:
    """Why an open pull request is not landed without a label under
    ``land_ready`` (ADR-126 D-26); "" when it is. Stricter than the label:
    checks must be green, "none" is never enough."""
    state = checks_state(pr.get("statusCheckRollup"))
    reasons = (
        (not repo.land_ready, "land_ready is off"),
        (bool(pr.get("isDraft")), "draft"),
        (pr.get("mergeable") != "MERGEABLE", f"mergeable is {pr.get('mergeable')}"),
        (state != "green", f"checks are {state}"),
        (not pr.get("headRefOid"), "head commit unknown"),
    )
    found = next((text for refused, text in reasons if refused), "")
    screens = (
        lambda: _missing_checks(pr, repo),
        lambda: _checks_before_retarget(pr, repo),
        lambda: _ready_scope(pr, repo, cfg),
        lambda: _person_files(pr, repo, cfg),
        lambda: _review_refusal(pr),
    )
    return found or next((why for why in (screen() for screen in screens) if why), "")


#: Refusal codes that will not change by waiting: the maintainer is told once.
STANDING = ("maintainer_repo", "hold")


def _size(pr: dict[str, Any]) -> tuple[list[str], int]:
    files = [str(item.get("path")) for item in pr.get("files", [])]
    return files, int(pr.get("additions", 0)) + int(pr.get("deletions", 0))


def _unscreened(pr: dict[str, Any], labels: set[str]) -> list[str]:
    """A change to CI is merged only with the label the line sets when its
    screen found nothing taken away: no label, no merge."""
    changed = ci_files(_size(pr)[0])
    if not changed or CI_OK in labels:
        return []
    return [f"changes CI without the `{CI_OK}` label: " + ", ".join(changed[:6])]


def _maintainer_only(repo: RepoConfig, pr: dict[str, Any]) -> bool:
    """The base is read from the pull request too: one that somebody pointed
    at another branch is not merged there."""
    base = str(pr.get("baseRefName") or "")
    return repo.never_merge or repo.merge != "auto" or not may_merge_into(repo.slug, base)


def merge_refusal(
    pr: dict[str, Any], repo: RepoConfig, cfg: Config, merged_today: int
) -> tuple[str, str]:
    """``(code, why)`` when this pull request is NOT merged now; ``("", "")``
    when it may be.

    The order matters: the repository rule comes first and nothing after it
    can override it.
    """
    labels = {str(label.get("name")) for label in pr.get("labels", [])}
    holds = "; ".join(hold_reasons(*_size(pr), cfg) + _unscreened(pr, labels))
    green = _checks_allow(checks_state(pr.get("statusCheckRollup")), repo)
    reasons = (
        (_maintainer_only(repo, pr), "maintainer_repo", f"{repo.slug} is merged by the maintainer"),
        (bool(pr.get("isDraft")), "draft", "draft"),
        ("needs-maintainer" in labels, "held", "labelled needs-maintainer"),
        (
            pr.get("mergeable") != "MERGEABLE",
            "not_mergeable",
            f"mergeable is {pr.get('mergeable')}",
        ),
        (not green, "checks", "checks not green"),
        (bool(holds), "hold", holds),
        (merged_today >= cfg.limits.max_merges_per_day, "cap", "daily merge cap reached"),
    )
    return next(((code, text) for refused, code, text in reasons if refused), ("", ""))
