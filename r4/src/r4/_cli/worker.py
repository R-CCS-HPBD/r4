"""``r4 worker`` — one bounded task on a chosen model, in its own worktree (ADR-120).

``run`` executes a task file as one headless session turn in an ADR-108
worktree (``.r4/worktrees/w-<id>``, branch ``r4/w-<id>``) and writes a
measured record to ``.r4/workers/<id>/``. ``report`` prints it, ``validate``
runs the task's command and the repository's gate again, ``list`` shows every
task of the repository. ``watch``, ``tell`` and ``stop`` reach a task that is
running, ``run --continue`` picks up one that ended (ADR-134). There is no
commit, merge or apply verb: the caller reads ``patch.diff`` and decides. The
logic is :mod:`r4.workers`.

Exit codes of ``run``: 0 the turn completed and the checks passed (or none
ran), 1 the turn failed, was stopped, left work unfinished or its change could
not be measured, 2 not started,
3 validation failed, 124 timeout.
Exit 0 never says the change is correct: ``requires_review`` stays true.
"""

from __future__ import annotations

import json
import os
import sys
import time
from argparse import ArgumentParser, Namespace, RawDescriptionHelpFormatter, _SubParsersAction
from pathlib import Path
from typing import Any

from .base import CommandHandler
from .registry import command

_DESCRIPTION = (
    "Run ONE bounded task as a headless agent turn on a chosen model, in its own\n"
    "git worktree, and get a measured report. The command never commits, merges or\n"
    "pushes: read .r4/workers/<id>/patch.diff, then take or drop the change. The\n"
    "sandbox keeps the worker from git history and the network; --sandbox off does not.\n\n"
    "  r4 worker run --task-file task.md --model M --validate 'pytest -q tests/x'\n"
    "  r4 worker report <id> --json\n"
    "  r4 worker validate <id>\n"
    "  r4 worker watch <id>\n"
    "  r4 worker tell <id> 'use the helper in x.py'\n"
    "  r4 worker stop <id>\n"
    "  r4 worker run --continue <id> --task-file review.md\n"
    "  r4 worker list\n\n"
    "run exits 0 (completed, checks passed), 1 (turn failed, stopped or left work\n"
    "unfinished, or the change could not be measured), 2 (not started),\n"
    "3 (validation failed) or 124 (timeout). Remove a worker's worktree with\n"
    "`r4 worktree remove w-<id> [--discard]`."
)


@command
class WorkerCommand(CommandHandler):
    """``r4 worker run|report|validate|list|watch|tell|stop``."""

    name = "worker"
    help = "Run one bounded task in its own worktree and get a measured report (ADR-120)"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description=_DESCRIPTION,
            formatter_class=RawDescriptionHelpFormatter,
        )
        sub = parser.add_subparsers(dest="worker_action", metavar="action")
        _add_run(sub)
        for verb, text in (
            ("report", "Print a task's report (running / interrupted while it has none)"),
            ("validate", "Run the task's validate command and the repository gate again"),
        ):
            one = sub.add_parser(verb, help=text)
            one.add_argument("task_id")
            _add_json(one)
        _add_json(sub.add_parser("list", help="List this repository's worker tasks"))
        _add_reach(sub)
        return parser

    def handle(self, args: Namespace) -> int:
        from r4.workers import EXIT_REFUSED, WorkerError

        handler = _HANDLERS.get(getattr(args, "worker_action", None) or "")
        if handler is None:
            print(f"Usage: r4 worker {'|'.join(_HANDLERS)}", file=sys.stderr)
            return EXIT_REFUSED
        try:
            return handler(args)
        except WorkerError as exc:
            print(f"✗ worker: {exc.detail} ({exc.code})", file=sys.stderr)
            return exc.exit_code


def _add_json(parser: ArgumentParser) -> None:
    parser.add_argument("--json", "-j", action="store_true", dest="as_json")


def _add_reach(sub: Any) -> None:
    """The verbs for a task that is running (ADR-134)."""
    watch = sub.add_parser("watch", help="Follow a running task, then print its report")
    watch.add_argument("task_id")
    _add_json(watch)
    tell = sub.add_parser("tell", help="Send a running task a message (read between model calls)")
    tell.add_argument("task_id")
    tell.add_argument("text", metavar="MESSAGE")
    stop = sub.add_parser("stop", help="Ask a running task to hand over and end")
    stop.add_argument("task_id")
    stop.add_argument("--reason", default="", metavar="TEXT", help="Told to the worker")
    stop.add_argument("--now", action="store_true", help="Cancel at once, without a handoff")


def _add_run(sub: Any) -> None:
    run = sub.add_parser("run", help="Run one task file in a new worktree")
    run.add_argument("--task-file", required=True, metavar="F", help="The task, as text")
    run.add_argument("--id", dest="task_id", metavar="ID", help="Task id (default: generated)")
    run.add_argument("--model", "-m", dest="worker_model", metavar="M", help="Model to run on")
    run.add_argument("--source", "-s", dest="worker_source", metavar="S", help="Source to use")
    run.add_argument(
        "--effort",
        metavar="LEVEL",
        help="The model's reasoning effort, as its catalog names it; 'default' sends none. "
        "With --continue: the value task ID recorded is kept unless one is given "
        "(a configured default only on the same model)",
    )
    run.add_argument(
        "--base",
        metavar="REF",
        help="head (default: your current state), default (the default branch) or a commit; "
        "not with --worktree",
    )
    run.add_argument(
        "--continue",
        dest="continues",
        metavar="ID",
        help="Start from what task ID read and did (its conversation), in its worktree or "
        "in --worktree; the task file says what to do now",
    )
    run.add_argument("--validate", metavar="CMD", help="Command that checks the result")
    run.add_argument("--no-validate", action="store_true", help="Do not run the checks now")
    run.add_argument(
        "--timeout", type=float, metavar="SEC", help="Stop the turn after SEC seconds (default 900)"
    )
    run.add_argument(
        "--worktree",
        metavar="PATH",
        help="Work in this existing linked work tree of the repository (clean, not the "
        "main checkout); its HEAD is the base",
    )
    run.add_argument(
        "--sandbox",
        choices=["on", "off"],
        default="on",
        dest="worker_sandbox",
        help="The local tool sandbox (default on; never falls back to off)",
    )
    _add_json(run)


# ── run ────────────────────────────────────────────────────────────────────


def _task_text(path: Path) -> str:
    from r4.workers import WorkerError

    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, ValueError) as exc:
        raise WorkerError("bad_task_file", f"task file {path} cannot be read: {exc}") from exc
    if not text.strip():
        raise WorkerError("bad_task_file", f"task file {path} is empty")
    return text


def _refuse_base(args: Namespace) -> None:
    from r4.workers import WorkerError

    if args.base is None:
        return
    if args.worktree:
        raise WorkerError("bad_base", "--base has no effect with --worktree: its HEAD is the base")
    if args.continues:
        raise WorkerError("bad_base", "--base has no effect with --continue: the base stays")


def _options(args: Namespace) -> Any:
    from r4.workers import DEFAULT_TIMEOUT_SEC, RunOptions, WorkerError, check_id, new_id

    path = Path(args.task_file)
    text = _task_text(path)
    timeout = DEFAULT_TIMEOUT_SEC if args.timeout is None else args.timeout
    if timeout <= 0:
        raise WorkerError("bad_timeout", "--timeout must be positive")
    _refuse_base(args)
    return RunOptions(
        task_id=check_id(args.task_id) if args.task_id else new_id(),
        task_file=str(path.resolve()),
        task_text=text,
        model=args.worker_model,
        source=args.worker_source,
        effort=args.effort,
        base=args.base or "head",
        timeout_sec=timeout,
        validate=args.validate,
        no_validate=bool(args.no_validate),
        sandbox=args.worker_sandbox,
        worktree=str(Path(args.worktree).resolve()) if args.worktree else None,
        continues=args.continues,
    )


def _client(source: str | None) -> Any:
    """The client of the turn; ``--source`` is applied as ``r4 --source`` is."""
    from ..client import Client

    if source:
        from ..cli import _apply_tui_source_override

        _apply_tui_source_override(source)
        os.environ["R4_SOURCE"] = source
    return Client()


def _sandbox_refusal(client: Any) -> str:
    """ "" when the sandbox can run here, else why not (D-3: never a fallback to off)."""
    from ..companion.sandbox import profile_of
    from .sandbox_prompt import sandbox_unusable

    return sandbox_unusable(profile_of(getattr(client, "config", None)))


def _hard_exit(code: int) -> None:
    """End the process although the turn's thread still runs (hard deadline)."""
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)


def _run(args: Namespace) -> int:
    from r4 import workers

    opts = _options(args)
    repo = workers.repo_of(os.getcwd())
    workers.refuse_unstartable(repo, opts)
    client = _client(opts.source)
    reason = _sandbox_refusal(client) if opts.sandbox == "on" else ""
    if reason:
        raise workers.WorkerError(
            "sandbox.unavailable", f"{reason} (--sandbox off runs without it)"
        )
    report, hard = workers.run_task(client, repo, opts)
    _print_report(report, repo, as_json=args.as_json)
    if hard:
        _hard_exit(int(report["exit_code"]))
    return int(report["exit_code"])


# ── report / validate / list ───────────────────────────────────────────────


def _report(args: Namespace) -> int:
    from r4 import workers

    repo = workers.repo_of(os.getcwd())
    _print_report(workers.current_report(repo, args.task_id), repo, as_json=args.as_json)
    return workers.EXIT_OK


def _validate(args: Namespace) -> int:
    from r4 import workers

    repo = workers.repo_of(os.getcwd())
    report = workers.validate_task(repo, args.task_id)
    _print_report(report, repo, as_json=args.as_json)
    code = workers.validate_exit_code(report)
    if code == workers.EXIT_REFUSED:
        print("✗ worker: nothing to run (no --validate command, no gate file)", file=sys.stderr)
    return code


def _list(args: Namespace) -> int:
    from r4 import workers

    rows = workers.list_tasks(workers.repo_of(os.getcwd()))
    if args.as_json:
        print(json.dumps({"schema_version": workers.SCHEMA_VERSION, "tasks": rows}, indent=1))
        return workers.EXIT_OK
    if not rows:
        print("no worker tasks (r4 worker run --task-file F)")
    for row in rows:
        print(_list_line(row))
    return workers.EXIT_OK


# ── watch / tell / stop (ADR-134) ──────────────────────────────────────────

_WATCH_SEC = 1.0


def _new_lines(path: Path, seen: int) -> tuple[list[str], int]:
    """The complete lines written to ``path`` after byte ``seen``."""
    try:
        data = path.read_bytes()
    except OSError:
        return [], seen
    end = data.rfind(b"\n") + 1
    return data[seen:end].decode("utf-8", errors="replace").splitlines(), max(seen, end)


def _watch(args: Namespace) -> int:
    from r4 import workers

    repo = workers.repo_of(os.getcwd())
    log, seen = workers.record_dir(repo, args.task_id) / "activity.log", 0
    while True:
        report = workers.current_report(repo, args.task_id)
        lines, seen = _new_lines(log, seen)
        for line in lines:
            print(_plain(line), file=sys.stderr, flush=True)
        if report["status"] != "running":
            break
        time.sleep(_WATCH_SEC)
    _print_report(report, repo, as_json=args.as_json)
    return int(report.get("exit_code", workers.EXIT_ERROR))


def _tell(args: Namespace) -> int:
    from r4 import workers

    if not args.text.strip():
        raise workers.WorkerError("empty", "the message is empty")
    workers.send(workers.repo_of(os.getcwd()), args.task_id, "tell", args.text)
    print(f"sent to {args.task_id}: it is read before the next model call")
    return workers.EXIT_OK


def _stop(args: Namespace) -> int:
    from r4 import workers

    kind = "stop_now" if args.now else "stop"
    workers.send(workers.repo_of(os.getcwd()), args.task_id, kind, args.reason)
    how = "is cancelled" if args.now else "is asked to hand over; it ends within 5 minutes"
    print(f"{args.task_id} {how} (r4 worker watch {args.task_id})")
    return workers.EXIT_OK


_HANDLERS = {
    "run": _run,
    "report": _report,
    "validate": _validate,
    "list": _list,
    "watch": _watch,
    "tell": _tell,
    "stop": _stop,
}


def _list_line(row: dict[str, Any]) -> str:
    issues = ",".join(row.get("issues") or []) or "-"
    return (
        f"  {row['task_id']}  {row['state']}  {row.get('model') or '-'}  "
        f"{row.get('modified_files', 0)} file(s)  issues: {issues}"
    )


# ── printing ───────────────────────────────────────────────────────────────


def _print_report(report: dict[str, Any], repo: Path, *, as_json: bool) -> None:
    if as_json:
        text = json.dumps(report, indent=1, ensure_ascii=False)
        # Half a surrogate pair in the answer must not cost the caller the report.
        print(text.encode("utf-8", "replace").decode("utf-8"))
        return
    for line in _report_lines(report, repo):
        print(line)


def _check_line(entry: dict[str, Any]) -> str:
    if entry.get("refused"):
        outcome = f"not run: {entry['refused']}"
    elif not entry.get("ran"):
        outcome = "not run"
    else:
        outcome = "passed" if entry.get("passed") else f"FAILED (exit {entry.get('exit_code')})"
    return f"  validate  {entry.get('name')}: {outcome}  [{entry.get('command')}]"


def _tree_line(tree: dict[str, Any]) -> str:
    where = "removed (unchanged)" if tree.get("removed") else tree.get("path") or "-"
    base = str(tree.get("base_commit") or "")[:12] or "-"
    return f"  worktree  {where}  branch {tree.get('branch') or '-'}  base {base}"


def _measure_lines(report: dict[str, Any]) -> list[str]:
    """What the measurement could not say, and the refs that moved."""
    lines = []
    if report.get("measure_error"):
        lines.append(f"  measure   FAILED, the change is NOT measured: {report['measure_error']}")
    if report.get("refs_changed"):
        lines.append(f"  refs      changed during the turn: {', '.join(report['refs_changed'])}")
    return lines


def _plain(text: str) -> str:
    """Model or tool text without control characters: a report line cannot be
    forged, nor the terminal driven, by what a worker wrote."""
    return "".join(char if char.isprintable() else "?" for char in text)


def _progress_lines(report: dict[str, Any]) -> list[str]:
    now = report.get("progress")
    if not now:
        return []
    age, limit, idle = now["seconds"], now["timeout_sec"], now["idle_sec"]
    head = f"  running   {age} s of {limit} s, last event {idle} s ago"
    if now.get("phase") == "checks":
        head += "; the turn ended, its checks run"
    return [head, *[f"    {_plain(line)}" for line in now["last"]]]


def _handoff_lines(report: dict[str, Any]) -> list[str]:
    """What the worker says it leaves behind (a claim)."""
    handoff = (report.get("claimed") or {}).get("handoff")
    if not handoff:
        return []
    names = ("failed", "remaining", "findings", "blockers")
    rows = [f"    {name}: {_plain(text)}" for name in names for text in handoff.get(name) or []]
    return [f"  handoff   {handoff['state']} (claimed)", *rows]


def _report_lines(report: dict[str, Any], repo: Path) -> list[str]:
    from r4.workers import record_dir

    head = f"worker {report['task_id']}: {report['status']}"
    if "worktree" not in report:
        return [head + " (no report yet)", *_progress_lines(report)]
    stat, usage = report["diff_stat"], report["usage"]
    return [
        f"{head} (exit {report['exit_code']})  model {report.get('model') or '-'}  "
        f"{report['seconds']} s",
        _tree_line(report["worktree"]),
        f"  changed   {stat['files']} file(s), +{stat['insertions']} -{stat['deletions']}, "
        f"{report['commits_ahead']} commit(s) ahead",
        *_measure_lines(report),
        f"  tools     {report['tool_calls']} call(s), {report['tool_errors']} error(s), "
        f"{report['tool_blocked']} blocked; {usage['llm_calls']} model call(s), "
        f"{usage['total_tokens']} tokens",
        *[_check_line(entry) for entry in report.get("validation") or []],
        f"  issues    {', '.join(report.get('issues') or []) or 'none'}",
        *_handoff_lines(report),
        f"  record    {record_dir(repo, report['task_id'])}",
        "  review required: the summary is the model's claim; read patch.diff",
    ]
