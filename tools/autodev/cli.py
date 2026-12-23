"""``python -m tools.autodev`` — run, look at, pause and check the development line.

    python -m tools.autodev --config FILE doctor [--fix-labels]
    python -m tools.autodev --config FILE run        # the service: never returns
    python -m tools.autodev --config FILE once       # one tick, then wait for its attempts
    python -m tools.autodev --config FILE status
    python -m tools.autodev --config FILE pause "why" | resume
    python -m tools.autodev --config FILE medic [--dry-run [--diagnose]]   # ADR-133

``run`` ends with 75 when its own code changed on the base branch; the service
manager starts it again (``Restart=always``).
"""

from __future__ import annotations

import argparse
import fcntl
import logging
import os
import sys
import time
from collections.abc import Callable

from . import medic, policy, progress, retro, tasks
from .config import Config, ConfigError, load
from .supervisor import Supervisor

EXIT_OK, EXIT_FAILED, EXIT_USAGE = 0, 1, 2
_LABEL_TEXT = "autodev (ADR-126)"


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m tools.autodev", description=__doc__.split("\n\n")[0]
    )
    parser.add_argument(
        "--config",
        default=os.environ.get("AUTODEV_CONFIG", ""),
        help="TOML file (or AUTODEV_CONFIG)",
    )
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("run", help="Run the line until stopped")
    sub.add_parser("once", help="One tick, then wait for the attempts it started")
    sub.add_parser("status", help="What the line is doing")
    sub.add_parser("resume", help="Remove the pause")
    sub.add_parser("report", help="The line's review of its last day")
    sub.add_parser("progress", help="The progress toward the alpha, printed, not posted")
    sub.add_parser("pause", help="Stop starting work").add_argument(
        "reason", nargs="?", default="paused by hand"
    )
    doctor = sub.add_parser("doctor", help="Check the host before the first run")
    doctor.add_argument("--fix-labels", action="store_true", help="Create the queue's labels")
    cure = sub.add_parser("medic", help="One pass of the line's medic (ADR-133), then exit")
    cure.add_argument(
        "--dry-run", action="store_true", help="Change nothing; print what it would do"
    )
    cure.add_argument("--diagnose", action="store_true", help="With --dry-run: run the model turn")
    return parser


def _lock(cfg: Config):
    """One supervisor per state directory; the handle keeps the lock."""
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    handle = open(cfg.state_dir / "lock", "w")  # noqa: SIM115 - held for the process lifetime
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def _run(sup: Supervisor) -> int:
    held = _lock(sup.cfg)
    if held is None:
        print("another supervisor holds the lock of this state directory", file=sys.stderr)
        return EXIT_FAILED
    return sup.run_forever()


def _once(sup: Supervisor) -> int:
    held = _lock(sup.cfg)
    if held is None:
        print("another supervisor holds the lock of this state directory", file=sys.stderr)
        return EXIT_FAILED
    sup.tick()
    while sup.mem.active or sup.mem.plan is not None:
        time.sleep(5)
        sup.reap()
        sup._file_plan()
    return EXIT_OK


def _status(sup: Supervisor) -> int:
    print(f"paused: {sup.paused() or 'no'}")
    snap = sup.snapshot()
    if snap is None:
        print("GitHub could not be read")
        return EXIT_FAILED
    limits = sup.cfg.limits
    for label in (tasks.READY, tasks.RUNNING, tasks.IN_PR, tasks.BLOCKED):
        print(f"{label:18} {sum(1 for task in snap.tasks.values() if label in task.labels)}")
    print(f"today: {snap.prs_today}/{limits.max_prs_per_day} pull requests, "
          f"{snap.merged_today}/{limits.max_merges_per_day} merged, "
          f"{snap.issues_today}/{limits.max_new_issues_per_day} issues, "
          f"{snap.tokens_today}/{limits.max_tokens_per_day} tokens "
          f"(planning {snap.plan_tokens_today}/{limits.max_plan_tokens_per_day})")  # fmt: skip
    for name, found in snap.prs.items():
        for pr in found:
            checks = policy.checks_state(pr.get("statusCheckRollup"))
            print(f"  [{name}] {pr.get('url')}  checks {checks}  {pr.get('mergeable')}")
    return EXIT_OK


def _pause(sup: Supervisor, reason: str) -> int:
    sup.pause(reason)
    return EXIT_OK


def _resume(sup: Supervisor) -> int:
    sup.cfg.pause_file.unlink(missing_ok=True)
    return EXIT_OK


def _checks(sup: Supervisor) -> list[tuple[str, bool, str]]:
    cfg, run = sup.cfg, sup.runner.run
    login = sup.gh.login()
    rows = [
        ("gh is logged in", bool(login), login or "run `gh auth login` on this host"),
        (
            "the gh login may file tasks",
            login in cfg.trusted_authors,
            "add it to trusted_authors for the planner",
        ),
        ("r4 worker is available", run([cfg.r4_bin, "worker", "--help"]).ok, cfg.r4_bin),
        (
            "this host can run a worker turn",
            not sup.seats.probe(),
            sup.seats.probe() or "imports and source ok",
        ),
        ("state directory is writable", os.access(cfg.state_dir, os.W_OK), str(cfg.state_dir)),
        ("objectives file exists", (cfg.checkout / cfg.objectives).is_file(), cfg.objectives),
    ]
    for repo in cfg.repos.values():
        inside = sup.git.run(cfg.repo_dir(repo), "rev-parse", "--is-inside-work-tree").ok
        rows.append((f"[{repo.name}] is a git work tree", inside, str(cfg.repo_dir(repo))))
        rows.append(
            (
                f"[{repo.name}] has a gate",
                bool(repo.gate),
                'set gate = "..." (CI is then the only check)',
            )
        )
    return rows


def _doctor(sup: Supervisor, fix_labels: bool) -> int:
    sup.cfg.state_dir.mkdir(parents=True, exist_ok=True)
    if fix_labels:
        for name in tasks.ALL_LABELS:
            sup.gh.ensure_label(sup.cfg.queue, name, _LABEL_TEXT)
    rows = _checks(sup)
    for name, passed, detail in rows:
        print(f"{'ok  ' if passed else 'FAIL'} {name}: {detail}")
    return EXIT_OK if all(passed for _, passed, _ in rows) else EXIT_FAILED


def _report(sup: Supervisor) -> int:
    print(retro.render(retro.summarize(sup.cfg), sup.cfg))
    return EXIT_OK


def _progress(sup: Supervisor) -> int:
    text = sup.progress_report(sup.gh.issues(sup.cfg.queue, progress.LABEL) or [])
    print(text or "the gap rows could not be read")
    return EXIT_OK if text else EXIT_FAILED


def _handlers(args: argparse.Namespace) -> dict[str, Callable[[Supervisor], int]]:
    return {
        "run": _run,
        "once": _once,
        "status": _status,
        "resume": _resume,
        "report": _report,
        "progress": _progress,
        "pause": lambda sup: _pause(sup, getattr(args, "reason", "")),
        "doctor": lambda sup: _doctor(sup, bool(getattr(args, "fix_labels", False))),
        "medic": lambda sup: medic.main(
            sup.cfg,
            sup.runner,
            dry_run=bool(getattr(args, "dry_run", False)),
            diagnose=bool(getattr(args, "diagnose", False)),
        ),
    }


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if not args.config:
        print("--config FILE (or AUTODEV_CONFIG) is required", file=sys.stderr)
        return EXIT_USAGE
    try:
        cfg = load(args.config)
    except ConfigError as exc:
        print(f"configuration: {exc}", file=sys.stderr)
        return EXIT_USAGE
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stderr
    )
    return _handlers(args)[args.action](Supervisor(cfg))
