"""The supervisor's configuration: one TOML file, validated before anything runs.

The file names real hosts' paths and repositories, so it lives in the private
operations repository (ADR-107), never here. ``config.example.toml`` beside
this module is the template.
"""

from __future__ import annotations

import os
import re
import shlex
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any

import tomllib

from . import cleanup

#: Repositories whose pull requests this tool never merges, whatever the file
#: says (ADR-126 D-4). Matched on the full slug and on the repository name.
#: The one exception is a pull request into an integration branch (D-24): the
#: maintainer merges that branch into ``main``.
NEVER_MERGE_SLUGS = ("UMRS-org/umrs",)
NEVER_MERGE_NAMES = ("umrs",)
INTEGRATION_BASES = ("devel",)


def may_merge_into(slug: str, base: str) -> bool:
    """False for a pull request of a guarded repository into anything but an
    integration branch. An unknown base counts as a refusal there."""
    guarded = slug in NEVER_MERGE_SLUGS or slug.rsplit("/", 1)[-1] in NEVER_MERGE_NAMES
    return not guarded or base in INTEGRATION_BASES


MERGE_MODES = ("auto", "never")

#: A change that touches one of these is opened as a pull request and left to
#: the maintainer: the rules, the gates and this tool are not self-service.
DEFAULT_PROTECTED = (
    ".github/agents/",
    ".github/copilot-instructions.md",
    ".github/dependabot.yml",
    ".github/instructions/",
    ".github/pull_request_template.md",
    # Publishes outside this repository (AGENTS.md rule 7): a person merges it.
    ".github/workflows/public-export.yaml",
    ".github/workflows/gate-release-integrity.yaml",
    ".r4/",
    "AGENTS.md",
    "CLAUDE.md",
    "CONSTITUTION.md",
    "deploy/",
    "docs/development/autodev-objectives.md",
    "scripts/ci-lint-local.sh",
    "scripts/git-hooks/",
    "tools/autodev/",
    "tools/complexity_baseline",
    "tools/lint_baseline",
    "tools/mypy_baseline",
    "tools/doc_sanity_baseline.json",
)


class ConfigError(Exception):
    """The file cannot be used; the message says which key and why."""


#: The start of an assignment of ``PYTHONPATH`` in a shell command.
_SETS_PYTHONPATH = re.compile(r"(?<![\w$])PYTHONPATH=")


@dataclass(frozen=True)
class RepoConfig:
    """One repository the line works in."""

    name: str
    slug: str
    path: str = "."
    base: str = "main"
    remote: str = "origin"
    merge: str = "never"
    draft: bool = False
    gate: str = ""
    prepare: str = ""
    gate_timeout_sec: int = 3600
    branch_prefix: str = "wave/autodev-"
    allow_no_checks: bool = False
    #: Source directories of the work tree, relative to its top, that the
    #: checks must import from. The line's environment has the packages
    #: installed from its own clone: without this a test run in a work tree
    #: tests the base code, not the change (found 2026-12-15).
    pythonpath: tuple[str, ...] = ()
    #: Also land, without the ``autodev:land`` label, every open pull request
    #: of a trusted author into ``base`` that is ready (not a draft), green and
    #: mergeable, is not the line's own and changes nothing under ``.github/``
    #: or ``label_paths`` (ADR-126 D-26). Only into an integration branch
    #: (``devel``), and only with ``required_checks`` and ``label_paths``.
    land_ready: bool = False
    #: Checks a pull request landed under ``land_ready`` must show, passed, each
    #: as ``"WORKFLOW / CHECK"``: a GitHub Actions check run of that name in the
    #: workflow of that name. "Every check that ran passed" holds too when the
    #: main one never ran, and a name alone is matched by a commit status or a
    #: run of another workflow (UMRS: ``UMRS CI / ci-success``, 2026-12-18).
    required_checks: tuple[str, ...] = ()
    #: Paths whose change needs the label under ``land_ready``: what the
    #: repository's CI or its rules read to decide pass or fail, outside
    #: ``.github/``. An entry ending in ``/`` is a directory; any other is a
    #: file or an ``fnmatch`` pattern (``*`` crosses ``/``), case-sensitive.
    label_paths: tuple[str, ...] = ()
    #: Workflows of the base branch the line watches itself, every few
    #: minutes, whether or not a red pull request asks: a red run is repaired
    #: as the next task (ADR-126 D-21e). Empty: only through red pull requests.
    watch_workflows: tuple[str, ...] = ()
    #: Up to this many ready pull requests are merged together on the current
    #: base and tested as a train before any of them is merged (ADR-130).
    #: 0: off, each is merged when it is ready, as before.
    train_size: int = 0

    def with_sources(self, tree: Path, command: str) -> str:
        """``command`` as a shell line that imports this tree's sources first."""
        if not self.pythonpath or not command:
            return command
        joined = ":".join(shlex.quote(str(tree / part)) for part in self.pythonpath)
        # A command that sets the variable itself replaces the exported one:
        # `PYTHONPATH=src:. pytest` imported an old installed umrs_protocol and
        # failed whatever the change was (task 4051, 2026-12-24).
        command = _SETS_PYTHONPATH.sub(lambda _: f"PYTHONPATH={joined}:", command)
        return f'export PYTHONPATH={joined}"${{PYTHONPATH:+:$PYTHONPATH}}"; {command}'

    def sources_env(self, tree: Path) -> dict[str, str]:
        """``PYTHONPATH`` for a git hook run in ``tree``: the same sources the
        gate used. Without it the pre-commit hook re-ran the gate against the
        clone's installed code and refused a change the gate had passed
        (task 1152, 2026-12-15)."""
        if not self.pythonpath:
            return {}
        parts = [str(tree / part) for part in self.pythonpath]
        inherited = os.environ.get("PYTHONPATH")
        return {"PYTHONPATH": os.pathsep.join([*parts, inherited] if inherited else parts)}

    @property
    def never_merge(self) -> bool:
        return not may_merge_into(self.slug, self.base)


@dataclass(frozen=True)
class CleanupConfig:
    """Temporary files the line removes by itself (ADR-126 D-16). No
    patterns: nothing is removed."""

    #: Absolute glob patterns under a temporary directory or the state
    #: directory. An entry is removed whole, when the line's account owns it.
    patterns: tuple[str, ...] = ()
    #: Longer than the longest attempt: a running turn's files are not old.
    older_than_hours: float = 6
    interval_min: int = 30
    #: The file system whose inode use the line watches and reports.
    watch: str = "/tmp"
    #: Swap use, in percent, at which the line names the largest holders of
    #: its account (D-16d); 0: not watched. It never touches them.
    swap_watch_percent: int = 80
    #: Age from which an ``ssh-agent`` of this account that no running program
    #: refers to is ended (D-16e); 0: never.
    leftover_agents_hours: float = 24


@dataclass(frozen=True)
class OpsConfig:
    """The repository that holds this line's own configuration and installer
    (ADR-107), and how a change of it reaches this host (ADR-126 D-11).
    Empty ``slug``: the line leaves it alone."""

    slug: str = ""
    checkout: str = ""
    path: str = "ops/autodev"
    base: str = "main"
    remote: str = "origin"
    #: Run in the checkout after it moved, before the line restarts.
    apply: str = ""
    apply_timeout_sec: int = 3600
    allow_no_checks: bool = False

    @property
    def dir(self) -> Path:
        return Path(self.checkout).expanduser()


#: What the medic may do itself (ADR-133); ``report`` is always allowed.
MEDIC_ACTIONS = ("resume", "restart", "refresh", "task")


@dataclass(frozen=True)
class Medic:
    """The line's medic (ADR-133): one pass from a systemd timer, outside
    the line's process, that checks, diagnoses and repairs within bounds."""

    enabled: bool = True
    #: The actions it may take; any other one the model names is reported only.
    actions: tuple[str, ...] = MEDIC_ACTIONS
    #: Each action at most this many times a UTC day.
    resume_per_day: int = 6
    restart_per_day: int = 4
    refresh_per_day: int = 4
    #: Repair tasks filed in a day.
    task_per_day: int = 4
    #: A restart at most once in this many minutes.
    restart_every_min: int = 120
    #: A symptom still there after this many passes that acted on it within
    #: ``escalate_within_hours`` goes to the maintainer ...
    escalate_after: int = 2
    escalate_within_hours: int = 6
    #: ... and gets no action for this many hours.
    hold_hours: int = 12
    #: Diagnosing turns in a UTC day; past it, the pass works without the model.
    turns_per_day: int = 12
    #: The same set of symptoms is diagnosed again after this many minutes.
    diagnose_every_min: int = 60
    #: The systemd user unit of the line.
    service: str = "autodev"


@dataclass(frozen=True)
class Limits:
    """Caps. Every one of them stops work; none of them is advisory."""

    max_parallel: int = 2
    #: Tries a task gets before it is blocked. Three was too few (2026-12-15):
    #: most failures that day were the line's own or the host's, and each
    #: block waited for a person.
    max_attempts: int = 10
    #: Million tokens a task's attempts may use without a pull request before
    #: the planner cuts it into steps (0: no such stop). Not a budget of the
    #: line: 2026-12-15 to 28, #4709 used 632 M in twelve attempts and
    #: published nothing; of 1,454 tasks that published, three had used 200 M.
    task_tokens_m: int = 200
    #: Times the line gives a blocked task its attempts back by itself, when
    #: it starts on new code or configuration.
    auto_retries: int = 2
    #: Minutes between two reviews of the line by itself (0: none). The
    #: maintainer asked for at least one a day (2026-12-15).
    review_interval_min: int = 720
    #: Minutes between two progress reports toward the alpha (0: none). The
    #: maintainer asked for them in issues, twice a day at least (2026-12-20).
    progress_interval_min: int = 720
    #: Minutes between two checks of the line's symptoms (0: none; ADR-132).
    health_interval_min: int = 15
    #: Minutes between two moves of the line's own checkout to the base
    #: branch while it runs (0: none). The workers run r4 from that checkout;
    #: without this, a fix to r4 reached them only when this tool's code
    #: changed (2026-12-21). Not done while this tool's own code differs on
    #: the base: then the line drains and restarts as before. Was once a day
    #: until a move stopped voiding the running attempts (2026-12-22: the
    #: maintainer asked for frequent updates).
    runtime_refresh_min: int = 15
    #: Minutes the line waits for running attempts after its own code changed
    #: on the base, then restarts anyway and keeps their work (2026-12-28: nine
    #: drains took 3 to 161 min, median 70, with most seats idle). 0: wait for
    #: them however long they take.
    drain_max_min: int = 60
    max_open_prs: int = 6
    max_prs_per_day: int = 12
    max_merges_per_day: int = 8
    max_new_issues_per_day: int = 10
    max_tokens_per_day: int = 20_000_000
    max_plan_tokens_per_day: int = 4_000_000
    max_diff_lines: int = 400
    max_diff_files: int = 15
    #: A prose-only change of at most this many lines gets no reviewing turn
    #: (0: every change is reviewed).
    review_skip_docs_lines: int = 0
    breaker_failures: int = 5
    #: Failures of fewer different tasks than this trip the breaker three times later.
    breaker_tasks: int = 3
    breaker_cooldown_min: int = 30
    breaker_max_cooldown_min: int = 480
    worker_timeout_sec: int = 1500
    #: Stop a work turn that has left no task-file change after this long.
    #: Zero keeps the ordinary worker timeout as the only bound.
    #: 2026-12-28: at 900 s it ended four turns in one hour that were still reading
    #: (94 tool calls, no edit yet); the turns it is for run for 100 minutes and more.
    no_change_grace_sec: int = 2700
    review_timeout_sec: int = 900
    plan_timeout_sec: int = 600
    queue_low_water: int = 3
    plan_max_new: int = 5
    #: Planning turns that may run side by side. Above one, each further seat
    #: plans one repository other than the queue's, and the first seat leaves
    #: those to them (D-31c). 2026-12-26 to 28: one seat filed 36 to 74 tasks
    #: a day for ten workers that can finish about 280.
    plan_seats: int = 1
    plan_interval_min: int = 120
    #: A reviewer-rejected change at this size asks the planner to rebuild its
    #: work graph, rather than spending another attempt on the old one (ADR-140).
    rescue_diff_lines: int = 300
    #: It also does so at this multiple of the planner's estimate. Small review
    #: fixes continue normally, and infrastructure turns never trigger either.
    rescue_growth_factor: int = 2


@dataclass(frozen=True)
class Config:
    checkout: Path
    state_dir: Path
    queue: str
    source: str
    repos: dict[str, RepoConfig]
    trusted_authors: tuple[str, ...]
    model: str = "kimi-k3.1-pro"
    review_model: str = ""
    #: More than one model for the work seat (2026-12-15: one endpoint model
    #: answered in 24 to 54 s with six turns on it). Empty: ``model`` alone.
    work_models: tuple[str, ...] = ()
    plan_model: str = ""
    r4_bin: str = "r4"
    sandbox: str = "on"
    #: ``R4_AGENT_PROFILE`` for every worker turn ("" leaves r4's default).
    #: ``terminal``: r4's short prompt and coding tools only, instead of the
    #: full prompt and the whole tool catalogue on every model call.
    agent_profile: str = ""
    tick_sec: int = 60
    planner: bool = True
    objectives: str = "docs/development/autodev-objectives.md"
    protected_paths: tuple[str, ...] = DEFAULT_PROTECTED
    limits: Limits = field(default_factory=Limits)
    ops: OpsConfig = field(default_factory=OpsConfig)
    cleanup: CleanupConfig = field(default_factory=CleanupConfig)
    medic: Medic = field(default_factory=Medic)

    def repo_dir(self, repo: RepoConfig) -> Path:
        return (self.checkout / repo.path).resolve()

    @property
    def pause_file(self) -> Path:
        return self.state_dir / "PAUSE"

    def seat_model(self, seat: str, turn: int = 0) -> str:
        """The model of a seat (``work``, ``review``, ``plan``). With several
        ``work_models`` the work seat takes them in turn (``turn`` is the task
        number plus the attempt: tasks spread over the models, and a retry
        goes to the next one), and the review seat takes the model after the
        worker's unless ``review_model`` names one."""
        pool = self.work_models or (self.model,)
        if seat == "work":
            return pool[turn % len(pool)]
        if seat == "review":
            return self.review_model or pool[(turn + 1) % len(pool)]
        return self.plan_model or self.model


def _known(cls: type, table: dict[str, Any], where: str) -> dict[str, Any]:
    names = {item.name for item in fields(cls)}
    unknown = sorted(set(table) - names)
    if unknown:
        raise ConfigError(f"{where}: unknown key(s) {', '.join(unknown)}")
    return table


def _outside(part: Any) -> bool:
    return not isinstance(part, str) or not part or part.startswith("/") or ".." in part.split("/")


def _source_dirs(paths: Any, where: str) -> tuple[str, ...]:
    if not isinstance(paths, list) or any(_outside(part) for part in paths):
        raise ConfigError(f"{where}: pythonpath must list directories inside the repository")
    return tuple(paths)


def _workflow_check(name: Any) -> bool:
    """``"WORKFLOW / CHECK"`` with both parts given."""
    workflow, _, check = name.partition(" / ") if isinstance(name, str) else ("", "", "")
    return bool(workflow.strip() and check.strip())


def _check_names(names: Any, where: str) -> tuple[str, ...]:
    if not isinstance(names, list) or not all(isinstance(n, str) and n for n in names):
        raise ConfigError(f"{where}: required_checks must list check names")
    if not all(_workflow_check(name) for name in names):
        raise ConfigError(f'{where}: required_checks entries are "WORKFLOW / CHECK"')
    return tuple(names)


def _label_paths(paths: Any, where: str) -> tuple[str, ...]:
    if not isinstance(paths, list) or any(_outside(part) for part in paths):
        raise ConfigError(f"{where}: label_paths must list paths inside the repository")
    return tuple(paths)


#: More members than this make a red train costly to take apart.
_MAX_TRAIN = 8


def _workflow_names(names: Any, where: str) -> tuple[str, ...]:
    if not isinstance(names, list) or not all(isinstance(n, str) and n.strip() for n in names):
        raise ConfigError(f"{where}: watch_workflows must list workflow names")
    return tuple(names)


def _land_ready_rules(repo: RepoConfig, where: str) -> None:
    """``land_ready`` lands without a person's label: only into an
    integration branch, never a main, only on named checks, and with the
    paths named that still need the label."""
    if repo.merge != "auto":
        raise ConfigError(f'{where}: land_ready needs merge = "auto"')
    if repo.base not in INTEGRATION_BASES:
        raise ConfigError(f"{where}: land_ready needs base to be an integration branch")
    missing = [key for key in ("required_checks", "label_paths") if not getattr(repo, key)]
    if missing:
        raise ConfigError(f"{where}: land_ready needs {' and '.join(missing)}")


def _ready_keys_unused(repo: RepoConfig, where: str) -> None:
    """Keys that act only under ``land_ready`` are not taken without it: a
    reader would think them in force (2026-12-18)."""
    given = [key for key in ("required_checks", "label_paths") if getattr(repo, key)]
    if given:
        raise ConfigError(f"{where}: {' and '.join(given)}: only with land_ready = true")


def _merge_rules(repo: RepoConfig, where: str) -> None:
    """``merge`` and ``land_ready`` as the guarded repositories allow them."""
    if repo.merge not in MERGE_MODES:
        raise ConfigError(f"{where}: merge must be one of {', '.join(MERGE_MODES)}")
    if not isinstance(repo.land_ready, bool):
        raise ConfigError(f"{where}: land_ready must be true or false")
    if (repo.merge == "auto" or repo.land_ready) and repo.never_merge:
        raise ConfigError(
            f"{where}: pull requests of {repo.slug} into {repo.base} are never merged by this tool"
        )
    if repo.land_ready:
        _land_ready_rules(repo, where)
    else:
        _ready_keys_unused(repo, where)


def _repo(name: str, table: dict[str, Any]) -> RepoConfig:
    where = f"[repos.{name}]"
    if not isinstance(table.get("slug"), str) or "/" not in table["slug"]:
        raise ConfigError(f"{where}: slug must be OWNER/NAME")
    known = _known(RepoConfig, dict(table), where)
    paths = _source_dirs(known.pop("pythonpath", []), where)
    checks = _check_names(known.pop("required_checks", []), where)
    labelled = _label_paths(known.pop("label_paths", []), where)
    watched = _workflow_names(known.pop("watch_workflows", []), where)
    repo = RepoConfig(
        name=name,
        pythonpath=paths,
        required_checks=checks,
        label_paths=labelled,
        watch_workflows=watched,
        **known,
    )
    _merge_rules(repo, where)
    if not isinstance(repo.train_size, int) or not 0 <= repo.train_size <= _MAX_TRAIN:
        raise ConfigError(f"{where}: train_size must be 0 (off) to {_MAX_TRAIN}")
    if not repo.branch_prefix or repo.branch_prefix in ("main", "master"):
        raise ConfigError(f"{where}: branch_prefix must name the tool's own branches")
    return repo


def _repos(raw: Any) -> dict[str, RepoConfig]:
    if not isinstance(raw, dict) or not raw:
        raise ConfigError("[repos]: at least one repository is required")
    return {name: _repo(name, table) for name, table in raw.items()}


def _limits(raw: Any) -> Limits:
    table = _known(Limits, dict(raw or {}), "[limits]")
    bad = sorted(key for key, value in table.items() if not isinstance(value, int) or value < 0)
    if bad:
        raise ConfigError(f"[limits]: {', '.join(bad)} must be non-negative integers")
    return Limits(**table)


def _ops(raw: Any) -> OpsConfig:
    ops = OpsConfig(**_known(OpsConfig, dict(raw or {}), "[ops]"))
    if ops.slug and not (ops.checkout and ops.apply):
        raise ConfigError("[ops]: checkout and apply are required with slug")
    if ops.slug.rsplit("/", 1)[-1] in NEVER_MERGE_NAMES or ops.slug in NEVER_MERGE_SLUGS:
        raise ConfigError(f"[ops]: pull requests of {ops.slug} are never merged by this tool")
    return ops


def _cleanup(raw: Any, state_dir: Path) -> CleanupConfig:
    table = _known(CleanupConfig, dict(raw or {}), "[cleanup]")
    patterns = tuple(str(Path(str(p)).expanduser()) for p in table.get("patterns") or ())
    refused = [p for p in patterns if not cleanup.allowed(p, state_dir)]
    if refused:
        raise ConfigError(
            "[cleanup]: only patterns below /tmp, /var/tmp or the state directory: "
            + ", ".join(refused)
        )
    return CleanupConfig(**{**table, "patterns": patterns})


def _medic_numbers(table: dict[str, Any]) -> None:
    numbers = [key for key, value in table.items() if key not in ("enabled", "actions", "service")]
    bad = sorted(k for k in numbers if not isinstance(table[k], int) or table[k] < 0)
    if bad:
        raise ConfigError(f"[medic]: {', '.join(bad)} must be non-negative integers")


def _medic(raw: Any) -> Medic:
    table = _known(Medic, dict(raw or {}), "[medic]")
    actions = table.get("actions", list(MEDIC_ACTIONS))
    if not isinstance(actions, list) or not set(actions) <= set(MEDIC_ACTIONS):
        raise ConfigError(f"[medic]: actions are some of {', '.join(MEDIC_ACTIONS)}")
    if not isinstance(table.get("enabled", True), bool):
        raise ConfigError("[medic]: enabled must be true or false")
    _medic_numbers(table)
    return Medic(**{**table, "actions": tuple(actions)})


def _models(raw: Any) -> tuple[str, ...]:
    names = raw or []
    if not isinstance(names, list) or not all(isinstance(n, str) and n.strip() for n in names):
        raise ConfigError("work_models: a list of model names")
    return tuple(names)


def _required(raw: dict[str, Any], key: str) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{key}: required")
    return value


def _authors(raw: dict[str, Any]) -> tuple[str, ...]:
    authors = raw.get("trusted_authors")
    if not isinstance(authors, list) or not authors:
        raise ConfigError("trusted_authors: name at least one GitHub login whose issues are tasks")
    return tuple(str(name) for name in authors)


def from_dict(raw: dict[str, Any]) -> Config:
    """A validated configuration, or :class:`ConfigError`."""
    top = {key: value for key, value in raw.items() if key not in ("repos", "limits", "ops")}
    _known(Config, top, "top level")
    plain = {key: value for key, value in top.items() if key not in _CONVERTED}
    if plain.get("sandbox", "on") not in ("on", "off"):
        raise ConfigError("sandbox: on or off")
    return Config(
        checkout=Path(_required(raw, "checkout")).expanduser(),
        state_dir=Path(_required(raw, "state_dir")).expanduser(),
        queue=_required(raw, "queue"),
        source=_required(raw, "source"),
        repos=_repos(raw.get("repos")),
        trusted_authors=_authors(raw),
        protected_paths=tuple(raw.get("protected_paths") or DEFAULT_PROTECTED),
        limits=_limits(raw.get("limits")),
        work_models=_models(raw.get("work_models")),
        ops=_ops(raw.get("ops")),
        cleanup=_cleanup(raw.get("cleanup"), Path(str(raw.get("state_dir") or "")).expanduser()),
        medic=_medic(raw.get("medic")),
        **plain,
    )


_CONVERTED = (
    "checkout",
    "state_dir",
    "queue",
    "source",
    "trusted_authors",
    "protected_paths",
    "work_models",
    "cleanup",
    "medic",
)


def load(path: Path | str) -> Config:
    try:
        raw = tomllib.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as exc:
        raise ConfigError(f"{path}: {exc}") from exc
    return from_dict(raw)
