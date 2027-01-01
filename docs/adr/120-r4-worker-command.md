# ADR-120: `r4 worker` — one bounded task, one headless session turn in a worktree, a measured report

**Status:** Accepted (2026-11-26, maintainer: "i accept the plan for r4 worker command", the plan being §6 of the worker proposal; decisions D-1…D-6 written by the agent under delegation; slices W1 and W2 implemented the same day on branch `wave/r4-worker-cmd`, see Rollout-status)
**Date:** 2026-11-26
**Relates to:**
- [ADR-108](108-level-hierarchy-worktrees-umrs-scopes.md): work levels and the one worktree mechanism. A worker is a **session in a worktree**; no fifth level. D-2 gains one base form (dated note there).
- [ADR-092](092-team-plans-declarative-orchestration.md): team plans. Several coordinated workers are a team plan; `r4 worker` adds no coordination (dated note there).
- [ADR-104](104-one-mode-one-permission-decision.md): autopilot, deny rules, the delete ask. Used unchanged.
- [ADR-101](101-local-tool-sandbox.md): the local tool sandbox. Default **on** for a worker (ADR-101 D-1's default for every other session stays off).
- [ADR-119](119-console-view-contract-and-web-host.md): the view contract. No new noun or Task kind.
- [ADR-075](075-one-work-engine-venue-is-user-choice.md), CONSTITUTION ownership table: no second engine, job store or scheduler.
- decisions-2026-11-24 §1: both deploy modes.

## Context

Verified 2026-11-26 at parent `4a39371e3`.

**The arrangement** (proposal §1). An orchestrator (a person, Claude Code, later R4 itself) plans, splits work into bounded tasks, reviews and merges. A worker executes one task in its own worktree on a chosen model and never commits or merges. R4 is the model-independent execution layer.

**What exists.**
- **The dev script** `scripts/dev/r4-worker.sh`: `git worktree add` under `.claude/worktrees/r4w-<id>`, then `r4 -p "<task>" --yolo --sandbox on` with `R4_COMPANION_DB` pointed at a scratch file, then a `report.json` it measures itself (git, the validate command's exit code), written to `.r4-workers/<id>/`.
- **The headless turn.** `r4 -p` is `_launch_headless` in `r4/src/r4/companion/ui/__init__.py`: `open_cli_session` (`companion/ui/repl.py`), `_apply_headless_mode` (`apply_mode(session, "autopilot")` with `--yolo`), `apply_local_sandbox` and `apply_local_web_access` (`r4/src/r4/_cli/sandbox_prompt.py`, `web_access_prompt.py`), `session.send(prompt)`, `CompanionSessionStore().save(session)`. With no approval callback an ask is refused, so a recognised deletion is refused in autopilot (ADR-104 amendment 3, `companion/delete_guard.py`).
- **Worktrees.** `r4/src/r4/worktrees.py` (`create`, `find`, `remove`, `is_changed`, `main_repo`) puts a worktree at `<main repo>/.r4/worktrees/<id>` on branch `r4/<id>` and registers it. Every `CompanionSession` owns a `WorktreeController` (`companion/session_worktree.py`): `enter` creates or reuses the worktree, changes directory and rebinds hooks, permission rules and the sandbox write root (`CompanionSession.rebind_workspace`); `guard` confines file-tool writes to it (`companion/agent_workspace.py`); `close` removes it when unchanged and keeps it otherwise.
- **Child agents.** A session's sub-agents are recorded by `SubagentSessionRecorder` (`companion/subagent_sessions.py`) as `session_kind: "subagent"` rows with a required parent lineage; ordinary session listings hide them.
- **Team plans.** `r4/src/r4/teams/plan/` runs a lead-authored plan of agents, each optionally in a worktree or copy (`isolation.py`, `workspace.py`), with a journal, budgets, gates and a human-approved `merge_back`.
- **The sandbox** (ADR-101 D-5). One write root (the session's workspace), the R4 config home unreadable, a linked worktree's `.git` file read-only. A linked worktree's git directory lies in the main repository, outside the write root.

**Two names already taken.** `r4 venue worker` is the venue sandbox loop (ADR-046) and `r4-worker-image` is a dependency-lock extra (ADR-100). Neither is this command; the maintainer's name `r4 worker` is kept.

## Decision

**D-1. `r4 worker run` is one headless session turn in an ADR-108 worktree.** It fronts the companion session, the engine `r4 -p` already uses. It is not a team plan, not a loop, and it starts no process of its own besides the tools the turn runs.

- **Shared turn.** `_launch_headless` is split so that both callers run the same code: a new `run_headless_turn(client, prompt, *, session_id, model, skill, system, allow_all_tools, mode, sandbox=None, before_send=None) -> tuple[str, CompanionSession]` in `r4/src/r4/companion/ui/__init__.py` holds everything up to and including the save; `_launch_headless` becomes `print(run_headless_turn(...)[0])`. `sandbox` is passed to `apply_local_sandbox(session, launch_env={SANDBOX_LAUNCH_ENV: sandbox})` when given. `before_send(session)` is the worker's hook.
- **What the worker adds, in `before_send`:**
  1. `session.worktree.enter(f"w-{task_id}", base=base)` (the session's own `WorktreeController`), so the worktree is `.r4/worktrees/w-<id>` on branch `r4/w-<id>`, owner `session:<session id>`, level `session`. With `--worktree PATH` no worktree is made: the process changes into `PATH` (it must be a git work tree) and calls `session.rebind_workspace()`. *(2026-11-26 review: `PATH` must be a clean linked work tree of this repository, not the checkout that holds `.r4/workers/`, and `--base` is refused with it.)*
  2. `session.permissions.ruleset.add(PermissionRule(...))` for the worker deny rules of D-3, after `enter` (a rebind reloads the rule files).
  3. `session.metadata["worker"] = {"schema_version": 1, "task_id": ...}` and the session name `worker:<id>`.
  4. `session.agent.on_event(recorder)` where the recorder counts tool calls and writes `activity.log`.
- **Timeout.** A `threading.Timer` calls `TurnCancellation.request()` on the token the worker sets as `session._turn_cancel` before `send` (as `companion/acp_session.py` does). If the turn has not returned 30 s later the command writes the report with status `timeout` and exits 124.
- **New code** is two modules: `r4/src/r4/workers.py` (the record, the measurements, validation; no session import at module level) and `r4/src/r4/_cli/worker.py` (`WorkerCommand`, registered with `@command`).
- **`--base`.** `head` (default: the ADR-108 rule, a snapshot of the caller's state on `refs/r4/snap/<id>`), `default` (the default branch), or any commit-ish. The third form is one added branch in `r4.worktrees._base_of` (`git rev-parse --verify <ref>^{commit}`); `WorktreeController.enter` passes it through.

**D-2. The task record is a versioned file contract under the repository's `.r4/workers/`.**

- **Where.** `<main repo>/.r4/workers/<task_id>/`, the main repository found by `r4.worktrees.main_repo`. Chosen over the config home because:
  - the record describes one repository's worktree and is meaningless without it; two repositories never collide on ids;
  - an orchestrator must be able to read `report.json` and `patch.diff` without touching the config home, which holds credentials (agents are forbidden to read it, and the sandbox makes it unreadable);
  - `.r4/` is already the per-repository R4 directory and is already ignored through `.git/info/exclude` (`worktrees._ignore_home`), so nothing new is added to the user's tracked files.
  The script's `.r4-workers/` is not carried over. The **session** of a worker stays where sessions live: the one store under the config home (`R4_CONFIG_HOME`, else `XDG_CONFIG_HOME/r4`, else `~/.config/r4`; `R4_COMPANION_DB` overrides, `companion/config_paths.py`).
- **Files.**

  | File | Written | Content |
  |---|---|---|
  | `task.json` | at start, created exclusively (`O_EXCL`), never rewritten | the inputs |
  | `task.md` | at start | a copy of the task file |
  | `report.json` | when the turn ends; `validation` replaced by each `validate` | the report |
  | `patch.diff` | when the turn ends | `git diff <base_commit>` of the worktree after `git add -A -N` |
  | `answer.txt`, `activity.log` | during the turn | the final answer; one line per tool call and result, the `r4 -p` stderr format |
  | `validate-task.log`, `validate-gate.log` | by validation | command output |

- **`task.json`, `schema_version: 1`:** `task_id`, `created_at`, `task_file`, `task_sha256`, `model` and `source` as asked (`null` when not given), `base`, `timeout_sec`, `validate` (command or `null`), `sandbox` (`on`/`off`), `worktree` (`{"path", "managed"}`), `pid`, `r4_version`.
- **`report.json`, `schema_version: 1`:**

  | Field | Source |
  |---|---|
  | `task_id`, `status` (`completed`, `error`, `timeout`, and since 2026-12-21 `exhausted`: the turn's tool rounds ran out, issue `rounds_exhausted`, exit code 1), `exit_code`, `started_at`, `ended_at`, `seconds` | the command's own clock and control flow |
  | `model`, `source` | `session.agent.model` and the active source after resolution, not the flag |
  | `session_id` | the session |
  | `worktree`: `path`, `branch`, `base_commit`, `managed`, `removed` | `r4.worktrees` and `git rev-parse` |
  | `sandbox`: `mode`, `backend` | `sandbox_state(session)` |
  | `modified_files`, `diff_stat` (`files`, `insertions`, `deletions`), `patch_sha256`, `commits_ahead` | git, against `base_commit` |
  | `tool_calls`, `tool_errors`, `tool_blocked` | counted from the session's events |
  | `usage`: `llm_calls`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `estimated_calls` | `session.usage_summary` |
  | `validation`: a list of `{name: "task"\|"gate", command, ran, passed, exit_code, seconds, log}` | D-4 |
  | `issues`: codes from `turn_error`, `timeout`, `no_files_modified`, `worker_committed`, `validation_failed`, `sandbox_off`, `patch_changed` | computed |
  | `claimed`: `{"summary": …}` | the last 1 200 characters of the agent's answer |
  | `requires_review` | always `true` |

- **Measured, not claimed.** Every field except `claimed.summary` is produced by the command. Nothing the model writes can set a status, a file list or a validation result. `report` and `validate` recompute the patch digest from the worktree and add `patch_changed` when it no longer equals `patch_sha256`.
- **Schemas** live in `contracts/worker/v1/task.schema.json` and `report.schema.json`. A reader refuses a `schema_version` it does not know, by name. Adding an optional field keeps version 1; removing or re-typing one makes version 2.
- **Ids.** `[A-Za-z0-9][A-Za-z0-9._-]{0,59}`; the default is `<UTC yyyymmdd-hhmmss>-<4 hex>`. An id whose directory exists is refused: records are never overwritten, a re-run is a new id.
- **`running`** is not stored in the report. `report` and `list` show `running` while `task.json` has no `report.json` and its `pid` is alive, else `interrupted`.
- **Not a job store.** The directory holds the receipt of a finished local command. Nothing reads it to schedule, resume or retry work.

**D-3. A worker's diff is untrusted until a reviewer has read it.**

- **No path to history.** `r4 worker` has no commit, merge, push or apply verb. The orchestrator takes `patch.diff` or the worktree itself.
- **Mode.** Autopilot (`apply_mode(session, "autopilot")`), as `r4 -p --yolo`: the user's rule files and the checked-in `.r4/permissions.json` are loaded as for any session, denials stay denials, a recognised deletion asks and is therefore refused.
- **Worker deny rules** (source `worker`): `shell_exec(prefix:git commit)`, `git push`, `git merge`, `git rebase`, `git reset`, `git checkout`, `git switch`, `git worktree`, `git stash`, and the tools `worktree_enter`, `worktree_exit`. They are an early, named refusal. The measurement is the backstop: `commits_ahead > 0` raises `worker_committed`.
- **Tools** *(2026-12-25)*. The tools the rules rely on (`RULES_TOOLS`: shell, file read, search and edit, helpers) are in every request, whatever words the task uses; deny rules, the sandbox and a skill's limit apply to them as before.
- **Sandbox on by default.** `--sandbox off` is an explicit flag and raises the issue `sandbox_off`. With the sandbox on and no working backend, `run` refuses with exit 2 (`sandbox.unavailable`); it never falls back to off. Inside the sandbox the write root is the worktree, so the record under `.r4/workers/` and the worktree's git directory are outside it.
- **Web access** follows ADR-099 for a headless session (off unless `R4_WEB_ACCESS` or the remembered choice says otherwise); no worker flag.
- **Sessions: the normal store, tagged.** A worker's session is an ordinary conversation row carrying `metadata.worker`, named `worker:<id>`. It is listed by `r4 sessions`, can be read in the console, and can be resumed for a follow-up. The script's scratch database is dropped as the default: it was a second database in all but name (decisions-2026-11-24 SH-D2 keeps exactly one), and the transcript is the evidence a reviewer needs. `R4_COMPANION_DB` still redirects the store for a caller that wants isolation. No new `session_kind`: that vocabulary is shared with the UMRS journal.
- **View contract (ADR-119).** A worker started from the CLI has no parent session, so it is a **Session** with one Turn, not a Task; the contract does not change. When R4 itself delegates to a worker (deferred, D-5), it goes through the existing child path (`SubagentSessionRecorder.begin`), which already projects as a Task of kind `agent`.

**D-4. `r4 worker validate <id>` runs the task's command, then the repository's gate.**

- **Task command.** The `--validate` string from `task.json`, run with `bash -c` in the worktree; 600 s limit.
- **Gate.** `.r4/worker.json`, read **from the base commit** (`git show <base_commit>:.r4/worker.json`), never from the worktree, so a worker cannot edit its own gate: `{"schema_version": 1, "gate": {"command": "…", "timeout_sec": 1800}}`. `{files}` in the command is replaced by the shell-quoted `modified_files`. No file, no gate. The path joins `_DANGEROUS_PATH_PARTS` in `companion/permission_rules.py`. (`.r4/` is excluded locally, so the file is added with `git add -f`, like `.r4/permissions.json`.)
- **Both run the untrusted diff**, so both are spawned through `wrap_spawn` (`companion/sandbox/context.py`) under the task's sandbox setting.
- **`run` validates too.** After the turn `run` calls the same function unless `--no-validate`.
- **Exit codes.**

  | Code | `run` | `validate` | `report`, `list` |
  |---|---|---|---|
  | 0 | turn completed, validation passed or nothing to run | every command that ran passed | printed |
  | 1 | the turn failed (`error`) | n/a | n/a |
  | 2 | not started: bad id, task file, base or worktree; id exists; sandbox unavailable | unknown id, unknown schema version, worktree gone, nothing to run | unknown id or schema version |
  | 3 | turn completed, validation failed | a command failed or timed out | n/a |
  | 124 | timeout | n/a | n/a |

  Exit 0 from `run` says the turn ended and the checks passed. It does not say the change is correct: `requires_review` stays true.

**D-5. The CLI surface.**

```
r4 worker run --task-file F [--id ID] [--model M] [--source S] [--base REF]
              [--validate CMD] [--no-validate] [--timeout SEC] [--worktree PATH]
              [--sandbox on|off] [--json]
r4 worker report <id> [--json]
r4 worker validate <id> [--json]
r4 worker list [--json]
```

- `run` prints the report (a short table, or the JSON document with `--json`); activity goes to stderr. `--timeout` defaults to 900. `--source` sets `R4_SOURCE` for the process, as `r4 --source` does.
- The prompt is the task file followed by a fixed rules paragraph (work only in this directory; do not commit, push or switch branches; do not install packages; end with one paragraph on what changed and what was checked), kept in `r4/src/r4/workers.py`.
- Removing a worker's worktree is `r4 worktree remove w-<id> [--discard]`; no `worker` verb duplicates it.
- **Both deploy modes.** The command is client-side only and adds no server route. It works against whatever the source names: the hosted gateway, a self-hosted UMRS, or a plain OpenAI-compatible endpoint with no UMRS at all.
- **Deferred, each needing its own decision:**
  - *Several coordinated workers.* That is a team plan (ADR-092: steps with `isolation: worktree`, budgets, `merge_back`). An external orchestrator may start several `r4 worker run` processes itself; R4 does not coordinate them.
  - *R4 as the orchestrator* (a tool that delegates a task to a worker on another model): through the child-agent path, not this CLI.
  - *Remote workers on Slurm through UMRS.* They would be a UMRS job in the one job store, in a session venue, under the uploaded-code rules (ADR-074, ADR-091).
  - *Persistence and recovery.* Beyond the on-disk record there is none: an interrupted run is reported as `interrupted` and re-run under a new id.
  - *A console list of worker runs* beyond the session row.

**D-6. The dev script becomes a shim, then goes.** In the commit that lands `run` (slice W1), `scripts/dev/r4-worker.sh` is reduced to `exec r4 worker run --id "$1" --task-file "$2" "${@:3}"` (`--out` is dropped), so lanes that call it keep working. It is removed, with the `.r4-workers/` line in `.gitignore`, in slice W3 once the proposal's measurements have been repeated with the command.

**Slices.** W1: `workers.py` record and measurements, `run_headless_turn`, `run`, `report`, `list`, the `--base` commit-ish form, schemas, the shim. W2: `validate`, the gate file, sandboxed validation. W3: script removal, measurements repeated, user docs. Tests are hermetic: scratch `HOME`, `XDG_CONFIG_HOME` and `R4_COMPANION_DB`, a temporary git repository, and a stubbed `session.send`.

### Why

- **A session, not a plan.** A worker is one agent, one prompt, one answer. The plan engine brings a lead, a journal, steps, budgets and gates that a single bounded task does not use, and the orchestrator here is outside R4. Reusing the session turn means every worker run exercises the same context, tools, permission ladder and sandbox as a user's own `r4 -p`.
- **A worktree through the session's controller,** not a second `git worktree add`, gives the write guard, the snapshot base, the registry row and the unchanged-is-removed rule without new code.
- **The record beside the worktree** keeps credentials and review material apart.
- **Measured fields** exist because the first trials showed a model's own summary is not evidence (the 2026-11-23 headless re-verification found false success claims).

## Consequences

- One code path for `r4 -p` and workers; a fix to either reaches both.
- An orchestrator gets a stable JSON contract and exit codes instead of scraping stderr.
- Worker sessions appear in the user's session list. A caller that runs many can set `R4_COMPANION_DB`.
- The default sandbox makes `r4 worker run` refuse on a host without a backend until `--sandbox off` is given.
- `r4.worktrees.create` accepts a commit-ish base; `r4 worktree create --base` keeps its two choices.
- NOT in scope: coordination, remote execution, recovery, auto-merge, a server route, a new view-contract kind.

## Alternatives Considered

- **A one-step team plan per task.** One engine as well, but it needs a lead and a plan document for a single prompt, and with no lead session its agents run on a fail-closed permission manager (`teams/agent_broker.py`, ADR-092 D-6), so a writing task would be refused. Kept for the multi-worker case.
- **A child process `r4 -p` per run** (what the script does). Rejected: the report would again be scraped from stderr, and usage and events are only available in process.
- **A fifth work level `worker`.** Rejected: ADR-108 D-1 has four; a worker is a session in a worktree.
- **The record under the config home.** Rejected in D-2 (credentials, unreadable in the sandbox, not tied to the repository).
- **A scratch session database by default.** Rejected in D-3.
- **`session_kind: "worker"`.** Deferred: it changes a contract shared with UMRS for a listing convenience.

## Rollout-status (2026-11-26)

*First entry:* decision only, no code.

*Later the same day:* slices **W1 and W2 are implemented** on branch `wave/r4-worker-cmd` (not merged at the time of writing).

- **Code.** `r4/src/r4/workers.py`, `r4/src/r4/_cli/worker.py`, `run_headless_turn` in `r4/src/r4/companion/ui/__init__.py`, `resolve_commit` and the commit-ish base in `r4/src/r4/worktrees.py`, `.r4/worker.json` in `_DANGEROUS_PATH_PARTS`.
- **Contract.** `contracts/worker/v1/` (`task`, `report` and `gate` schemas).
- **Tests.** `r4/tests/test_worker_command.py` and `test_worker_validate.py`: a stub session, a real scratch git repository, real `bash -c` checks.
- **Script.** `scripts/dev/r4-worker.sh` is the D-6 shim.
- **Manual.** [CLI reference, Workers](../user-manual/13-cli-reference.md#workers-r4-worker).

Where the code differs from the text above:

| Decision | As built | Why |
|---|---|---|
| D-1 timeout: a `threading.Timer` requests the cancel | The turn runs on its own thread; the command's main thread waits `--timeout`, requests the cancel on the same token, waits 30 s more, then reports and ends the process | One place owns both deadlines, and the report is written by the thread that owns the record |
| D-2 `validation` entries | One more optional field, `refused`: why a check could not be started (a gate file this r4 cannot read, no sandbox backend). A refused check counts as failed | Without it a check that never ran could not be told from one that was not asked for. An added optional field keeps version 1 |
| D-4 "`run` validates too" | Only a `completed` turn is validated. After `error`, `timeout` or `exhausted` the checks are listed with `ran: false` | The exit code already says the turn failed; `r4 worker validate <id>` runs them on request |
| D-3 refusal on a host without a sandbox backend | Checked before anything is written, with the same probe and self-test as `r4 config sandbox on` | "Not started" leaves no record and no worktree |
| D-1 worktree name | A worktree `w-<id>` that already exists is refused (exit 2) instead of entered | The controller reuses an existing name, which would hand a worker somebody else's leftovers |

Not done (slice W3): the measurements of the proposal repeated with the command, the removal of the script and of the `.r4-workers/` line in `.gitignore`. Not yet run against a live model: the tests stub the agent.

*2026-12-15:* the external orchestrator D-5 leaves room for is decided in [ADR-126](126-unattended-development-line.md) (Proposed): a supervisor in `tools/autodev/` that starts `r4 worker run --worktree` for a planning, a working and a reviewing seat. Nothing in this ADR changes: the command still has no commit, merge or push verb, and "auto-merge" stays out of its scope; committing, pushing and the merge policy are the supervisor's. The supervisor's pipeline ran against a live model on 2026-12-15 (ADR-126, Rollout-status).

## Related

- Worker proposal and first measurements
- [ADR-092](092-team-plans-declarative-orchestration.md), [ADR-101](101-local-tool-sandbox.md), [ADR-104](104-one-mode-one-permission-decision.md), [ADR-108](108-level-hierarchy-worktrees-umrs-scopes.md), [ADR-119](119-console-view-contract-and-web-host.md)
