# ADR-126: An unattended development line: a supervisor over `r4 worker`, with GitHub as its only state

**Status:** Accepted (2026-12-15, maintainer: merged #1138 and asked for the line to be started; decisions D-1…D-10 written by the agent under delegation; installed nowhere yet)
**Date:** 2026-12-15
**Relates to:**
- [ADR-120](120-r4-worker-command.md): `r4 worker run` is the only way this line reaches a model. ADR-120 D-5 leaves coordination to "an external orchestrator [that] may start several `r4 worker run` processes itself"; this is that orchestrator.
- CONSTITUTION §9.1 (unattended cron loops retired 2026-09-14), §9.2 (the wave contract), §1.3 and §6 (no second job store, scheduler, loop or team engine in the product), §8.9 (no credential operations, host edits or force-pushes).
- [ADR-107](107-code-ops-repository-split.md): the real configuration and the host steps live in the private operations repository.
- [ADR-089](089-ops-watch-issue-reporter.md): scheduled jobs that only read and report. This line is the first scheduled job that writes code; ADR-089's jobs are unchanged.
- [ADR-104](104-one-mode-one-permission-decision.md), [ADR-101](101-local-tool-sandbox.md): autopilot and the local sandbox the worker runs under.
- [docs/onboarding/agent.md](../onboarding/agent.md) §2.1 rule 1 ("It never merges") and §3 ("Scheduled sweeps only read and report"): both gain a dated exception for this line.

## Context

Verified 2026-12-15 at parent `c8c68f6fd`.

**The request** (maintainer, 2026-12-15): a mechanism that keeps development of R4 and UMRS going on the workstation around the clock, as several agents teamed up over `r4 worker`, on `kimi-k3.1-pro` through the RIKYU source; "agents can work on anything without permission, except umrs PR merging".

**What exists.**
- `r4 worker run|report|validate|list` (`r4/src/r4/_cli/worker.py`, `r4/src/r4/workers.py`): one bounded task as one headless turn in a work tree, a measured `report.json` and `patch.diff` under `.r4/workers/<id>/`, deny rules for every git verb that writes history, the sandbox on by default. It has no commit, merge or push verb, and `--worktree PATH` runs the turn in a linked work tree the caller made.
- First measurements (worker proposal §4): `kimi-k3.1-pro` finished small, file-scoped tasks in about a minute with passing checks, and failed a medium, ten-file task (timeout, three failing tests, edits outside its scope). Eight simultaneous requests on one key succeeded.
- No orchestrator. Every worker run so far was started by a person or by a supervising agent in a session.

**What was tried before and retired.** The 2026-06 cron loops (`docs/loop-engineering/`, history) ran fifteen prompt loops from a crontab, kept their state in `STATE.md` rows and a run log, and stopped on 2026-06-17; CONSTITUTION §9.1 retired them on 2026-09-14. Their failure modes shape this decision: state that lived in files the loops themselves edited, no measured result (a loop's own summary was the record), a crontab pointing at a checkout that no longer existed, and no gate between a loop and the tree. The 2026-11-19 work-packet corpus is the second lesson: an orchestration that reported `completed` with zero verified output.

**What forces a decision.** An unattended line that commits and merges contradicts three texts as written: CONSTITUTION §9.1 ("the maintainer reviews and merges"; "unattended cron loops … are retired"), agent.md §2.1 rule 1 and agent.md §3. A contributor who built the line without a decision would either break those rules silently or add a job store and a scheduler to `r4/` to make it durable, which §1.3 forbids.

## Decision

**D-1. The line is a standing wave, run by a supervisor that never writes code.** `tools/autodev/` is development tooling beside `tools/ops_watch.py`: outside `r4/`, `gateway/` and `umrs/`, standard library only, started as `python -m tools.autodev`. It calls three programs: `git`, `gh` and `r4 worker run`. It never calls a model, and nothing a model says is taken as a result: every decision the supervisor makes is computed from a measured report, a file the turn left, an exit code, or GitHub.

**D-2. GitHub and git hold all state; the supervisor keeps no store.**
- A **task** is an issue in the queue repository with the label `autodev`. Its state is one label: `autodev:ready`, `autodev:running`, `autodev:pr`, `autodev:blocked`. `autodev:priority` moves it to the front.
- An **attempt** is two marker comments the supervisor writes on the issue: `<!-- autodev:start n=… id=… -->` and `<!-- autodev:result n=… outcome=… -->` with the failure text. The number of attempts used, the next worker id and the feedback for the next attempt are read from these comments (only the ones the host's own login wrote).
- A **result** is a branch and a pull request. The branch name carries the issue number (`wave/autodev-<issue>-a<attempt>-<slug>`).
- In memory, and lost on a restart without harm: which attempts run now, a consecutive-failure counter, two timers. After a restart every `autodev:running` issue goes back to `autodev:ready` (or `autodev:pr` when it has an open pull request).
- On disk under the state directory: a lock, the `PAUSE` file, the task files it hands to workers, the work trees of running attempts, and the workers' session database. None is read to schedule or resume work.
- This is why the line is not the "second job store, scheduler or retry state machine" of CONSTITUTION §1.3 and §6: those rules bind the product (`r4/`, `gateway/`); and even so, the line's queue and retry state are GitHub's, not its own.

**D-3. Three seats, each one `r4 worker run --worktree`.** The supervisor makes the work tree (`git worktree add -B <branch> <path> <start>`), runs the repository's optional `prepare` command in it, and starts the worker there.

| Seat | Work tree starts at | Leaves | Read by the supervisor |
|---|---|---|---|
| **plan** | the base branch | `autodev-plan.json` | proposals, filtered and deduplicated, filed as `autodev:ready` issues |
| **work** | the base branch, or the pull request's branch for a fix | changed files | `report.json` (status, issues, `modified_files`, `diff_stat`, usage), `patch.diff` |
| **review** | the commit the supervisor made from the work | `autodev-review.json` | `verdict`; anything but a readable `approve` is a rejection |

All seats default to one model (`kimi-k3.1-pro`); `review_model` and `plan_model` may name another. The prompts are files under `tools/autodev/prompts/`.

**D-4. Authority** (maintainer, 2026-12-15), and what stays forbidden.
- The line **may**: take any development task in the scope of the objectives file; commit; push branches under its own prefix; open pull requests; **merge its own pull requests in this repository** when D-5's last step allows it.
- The line **never merges a pull request of `umrs`** (*2026-12-18: into `devel` it may, D-24; never into `main`*). This is code, not configuration: `tools/autodev/config.py` refuses `merge = "auto"` for `UMRS-org/umrs` and for any repository named `umrs`, and `policy.merge_refusal` checks the repository first. Pull requests there are opened as drafts (agent.md §2.1 rule 1) and labelled for the maintainer.
- **Unchanged and not granted**, because they are constitutional rather than a matter of permission to develop: credential operations, host edits and deployments (§8.5, §8.9); force-pushes and pushes to a base branch (there is no code path for either); the public export repository; `gh pr merge --admin` (a branch rule that refuses a merge is obeyed).
- **Held for the maintainer, not forbidden:** a change that touches a protected path (the rules, the gates, workflows, `deploy/`, ADRs, baselines, the objectives file, `tools/autodev/` itself), or that is larger than `max_diff_lines` / `max_diff_files`. Its pull request is opened and labelled `needs-maintainer`; the line does not merge it. "Never relax a gate to pass it" is thereby enforced by who may merge, not by a prompt.

**D-5. A fixed order of checks; a later step never runs after an earlier one stopped.**

1. *Work.* The worker's report must say `completed`, with files changed and none of `worker_committed`, `refs_changed`, `measure_failed`, `patch_changed`, `sandbox_off`. The task's `validate` command runs inside the worker command (sandboxed, ADR-120 D-4).
2. *Screen.* Credential-shaped text on an added line of `patch.diff` stops the task for good (`autodev:blocked`); nothing is committed.
3. *Gate.* The repository's configured gate command runs in the work tree on the changed files.
4. *Commit.* The supervisor stages exactly the measured `modified_files` and makes a plain commit; the repository's hooks run.
5. *Review.* The reviewing seat reads the commit in a work tree of its own.
6. *Publish.* A plain push of the branch, then the pull request (or a comment on the existing one for a fix).
7. *Merge policy*, on a later tick: CI green, mergeable, not a draft, not held, under the daily cap, and the repository's rule. Red CI starts a fix attempt on the same branch with the failed log; a conflict closes the pull request and retries the task from the base.

A failed step uses one attempt and its text is the next attempt's feedback. Three attempts (configurable), then `autodev:blocked` and a person. A run that never reached the model (endpoint down, sandbox unavailable, fetch failed) uses no attempt.

**D-6. Caps, a breaker and two switches.** Per day: pull requests opened, pull requests merged, issues filed by the planner, tokens (summed from the workers' measured reports). At any time: parallel attempts, open pull requests. Five attempts in a row without a pull request pause the line for thirty minutes, after which one more failure pauses it again; this is how the line waits out an endpoint outage without burning attempts. `python -m tools.autodev pause "why"` stops new work until `resume`; stopping the service stops everything it started. A tick that cannot read GitHub does nothing.

**D-7. Trust.** Only issues written by a login in `trusted_authors` are tasks; any other is blocked with a note. Issue text and trusted comments are the worker's instructions. Failure text and CI logs are handed over as records, labelled so, after redaction of credential shapes. The planner's proposals are filed by the host's login and are executed like any task: the implementing prompt tells the worker to verify the premise first and to change nothing when it is false.

**D-8. The maintainer steers through two things:** the objectives file (objective, authority, out of scope: the maintainer's half of the §9.2 contract, read by the planner each turn and itself a protected path), and the queue (file an issue with `autodev:ready`, comment on one, add `autodev:priority`, close one to cancel it, set `planner = false` to run hand-filed tasks only).

**D-9. Records.** An autodev pull request carries its own record in its description: the measured figures, the checks that ran, the reviewer's notes, what is held, and last the worker's claim marked as a claim. It does **not** append to `docs/development/wave-ledger.md`: parallel pull requests appending to one file conflict with each other and with every human wave. The ledger entry for the line is a dated digest of merged pull requests (slice A2). Until A2 lands, the digest is written by the next maintainer-directed wave from `gh pr list --search "autodev in:title is:merged"`.

**D-10. Configuration and installation.** One TOML file, validated before anything runs; the real one lives in the private operations repository (ADR-107) and `tools/autodev/config.example.toml` is the template. The line uses the host's own `gh` login and the host's own r4 configuration; it reads no credential and stores none. The maintainer installs it (a dedicated clone, the configuration, a `systemd --user` unit from `autodev.service.template`, `loginctl enable-linger`); agents name the commands and do not run them (§8.9). The supervisor fast-forwards its own idle clone and ends with exit 75 when `tools/autodev/` changed on the base branch, so the service manager starts the new code; a change to that path only gets there through a pull request the maintainer merged (D-4).

### Why

- **A supervisor that computes, workers that are measured.** Both earlier failures came from trusting a model's account of its own work. Here a model can neither set a status nor choose what is committed (the measured file list is staged, nothing else) nor decide a merge.
- **GitHub as the store** makes the line restartable, visible and steerable with tools the maintainer already uses, and adds no state file for agents to corrupt. It also keeps the product's ownership rule intact without an argument about scope.
- **`r4 worker` as the only execution path** means every task exercises R4's own harness on our own models, which is what the worker proposal wanted measured.
- **Held paths instead of forbidden paths** honour "work on anything" while keeping the one property an unattended line must not lose: it cannot change the rules it is checked by.
- **Small tasks by construction.** The measured boundary of `kimi-k3.1-pro` is between small file-scoped tasks and medium ones. The planner prompt, the size hold and the attempt limit all push work to the side that was measured to succeed, and send the rest to a person.

## Consequences

- Development continues without a session open; the maintainer's work moves to steering (objectives, queue) and to reviewing what is held, `umrs` pull requests and blocked tasks.
- Changes reach `main` of this repository without a person reading them, when they are small, outside protected paths, gated, reviewed by an agent and green in CI. That is a real reduction of review and the reason for every cap above. The reviewing agent shares a model with the author by default; it is a second reading, not an independent one. CI and the gate are the checks that do not share the author's blind spots.
- CI load rises by up to `max_prs_per_day` runs a day, on the same workstation that hosts the runners.
- Issue, pull-request and comment volume rises in the queue repository; the labels keep it filterable.
- NOT in scope: deployment, releases, the public export, credential work, remote workers on Slurm (ADR-120 defers them), a console view of the line, more than one supervisor per queue.

## Alternatives Considered

- **Re-enable the 2026-06 cron loops.** Rejected: prompt loops with self-reported results and file state; the reasons they were retired stand.
- **A team plan (ADR-092) as the orchestrator.** One engine, but a plan needs a lead session, ends when its steps end, and has a human-approved `merge_back`; it is a bounded piece of work, not a service. A task of this line may itself be given to a team plan later.
- **A durable job kind in UMRS for development tasks.** The right home if development tasks were a product feature. They are not: this is how this repository is developed, and it must work when the platform it develops is broken.
- **Claude Code or another vendor agent as the unattended orchestrator.** Rejected for the standing line: the request is our own models through R4, and the orchestrator needs no model at all.
- **Per-task ledger entries.** Rejected in D-9 (append conflicts).
- **Forbid protected paths outright.** Rejected: a proposed gate or workflow change with a ready pull request is useful to the maintainer; merging it unattended is what must not happen.

## Rollout-status (2026-12-15)

Slice **A1** is implemented on branch `wave/autodev-line` (not merged, not installed anywhere).

- **Code.** `tools/autodev/`: `config.py`, `policy.py`, `tasks.py`, `github.py`, `gitops.py`, `agents.py`, `pipeline.py`, `planner.py`, `supervisor.py`, `cli.py`, `prompts/`, `config.example.toml`, `autodev.service.template`.
- **Tests.** `tests/test_autodev.py`, 45 tests: the configuration rules (auto-merge of `umrs` refused by slug and by name), the merge policy in order, attempt accounting from marker comments, and the pipeline on a real scratch repository with a bare remote and a scripted `r4` and `gh` (a gate failure, a rejected or missing review, a credential-shaped line, a worker that committed, a turned-off sandbox, a timeout, an empty change and an endpoint fault each leave the remote untouched).
- **Live.** One task, two attempts, on the real model: the dated note below.
- **Open.** A2: the ledger digest (D-9), a pull request that moves the parent's `umrs` pointer after the maintainer merges a `umrs` pull request of the line, one status issue the line keeps current. A3: measurements of the line itself (tasks filed, attempts per merged pull request, held and blocked shares, review defects found later by people) after two weeks of running, and a decision on a separate review model from them.
- **Maintainer steps** (none done): the real configuration in the operations repository; the host installation of the operator guide; a first supervised `once` run before the service is enabled.

*Live, 2026-12-15 (macOS workstation, r4 0.3.2, source `rikyu`, `kimi-k3.1-pro`, sandbox backend `seatbelt`; a scratch repository with a bare local remote, `gh` replaced by a recorder, so nothing reached GitHub).* The pipeline of D-5 ran twice on one task ("add `slugify` with unittest cases"):

| Attempt | Work seat | Review seat | Outcome |
|---|---|---|---|
| 1 | completed, 105 s, 14 tool calls, 254 274 tokens, task check passed | rejected: the commit carried `__pycache__/*.pyc` (the scratch repository had no ignore file) | `review_rejected`; nothing pushed |
| 2 (the rejection handed over as feedback) | completed, 90 s, 15 tool calls, 259 368 tokens, two source files only | approved, 121 s, 17 tool calls, 192 628 tokens | branch pushed, pull-request body built |

What it shows: `r4 worker run --worktree` works against the live model from a supervisor (ADR-120 had not run live), the reviewing seat stopped a real defect of the working seat, and the feedback path repaired it. What it does not show: the supervisor loop against the real GitHub, a task in this repository, the gate of this repository inside a worker's work tree, the planning seat, or Linux. One attempt cost about 0.45 M tokens here, so the default `max_tokens_per_day` of 20 M allows roughly forty attempts a day. After attempt 1 the working prompt gained a line on generated files and workers run with `PYTHONDONTWRITEBYTECODE=1`.

## Rollout-status (2026-12-15, later)

- **Accepted.** The maintainer merged #1138 (`27c0d06e5`) and asked for the line to be started. The dated notes in CONSTITUTION §9.1, `docs/onboarding/agent.md` and ADR-120 are in effect.
- **Operations.** The real configuration, the unit and an idempotent installer for the workstation are in the operations repository (`ops/autodev/`, r4-ops #34, open). They encode one host fact found there: git over ssh does not work on the workstation, so the dedicated clone uses HTTPS with `gh` as the credential helper.
- **Not done.** The installation itself: it is a host step and the maintainer's (§8.9). Still unverified on the host: the r4 sandbox backend, this repository's gate inside a work tree, `umrs` tasks, the planning seat.

## Rollout-status (2026-12-15, first host run)

- **Installed and started** on the workstation by the maintainer (2026-12-15 00:42 JST, operations `setup.sh --enable`).
- **What happened.** No work was done in the first seven hours. The line's environment had r4 without its `companion` extra, so every worker turn ended `ModuleNotFoundError: No module named 'rich'`. One hand-filed task (#1140) was tried 16 times, each classed as an infrastructure fault (no attempt used, as designed) and each writing two comments on the issue; the planning seat failed the same way and nobody could see it outside the host's journal. `doctor` had passed: `r4 worker --help` imports none of the turn's modules.
- **Changed (D-6 amended).**
  - *A probe before work.* `Seats.probe` imports what a worker turn imports, with the interpreter of the `r4` launcher, and checks that the configured source exists. The supervisor asks it at start and after any failure, before it touches an issue; `doctor` reports it. A host that cannot run a turn now costs no attempt and writes nothing on a task.
  - *The breaker backs off.* The cooldown doubles with each trip in a row (30, 60, 120 … minutes, capped by `breaker_max_cooldown_min`, default 480) and resets when a pull request is published.
  - *One status issue.* When the line stops starting work it opens one issue labelled `autodev:status` and `needs-maintainer` with the reason and the failure text; a new reason adds one comment; the line closes it when it publishes again. This is slice A2's "status issue", brought forward in its minimal form.
  - *Planning failures count.* A planning turn that did not run is logged, counted by the breaker and retried when the pause ends, not two hours later.
- **Operations.** The installer now installs `r4[companion,test]` and checks the turn's imports (r4-ops #35, merged; not yet re-run on the host).
- **Still unverified on the host:** everything after the import: the sandbox backend, the gate inside a work tree, `umrs` tasks, the planning seat.

## Rollout-status (2026-12-15, first complete task; the planning seat)

- **First task done unattended on the workstation.** #1140 → worker turn (458 s, 61 tool calls, 1.24 M tokens) → gate in the work tree → reviewing turn (318 s, 0.75 M tokens, approved) → PR #1142 → CI green → merged by the line 08:59 JST, issue closed. The Linux sandbox and the gate inside a work tree are thereby exercised. About 2 M tokens for one small documentation task: four times the scratch-repository measurement.
- **The planning seat failed, expensively.** Its one turn after the environment fix ran to the 1500 s limit: 257 tool calls, 164 model calls, **15.7 M tokens** (79 % of the day's budget), no plan file. It read across the repository and never wrote. The supervisor logged "0 task(s) filed", the same line as an honest empty plan.
- **Changed (D-5 amended).**
  - The planning prompt gives a hard budget (about 25 tool calls), one area per turn, and "write the file as soon as one task is verified".
  - `plan_timeout_sec` default 1500 → 600; a separate `max_plan_tokens_per_day` (default 4 M) stops planning without stopping work.
  - A planning turn that ends without a plan file is a failure (logged, counted by the breaker), not an empty plan.
  - The reviewing turn's work tree is prepared like the worker's (the reviewer reported it could not run the gate: no `umrs` submodule there).
  - The journal says "paused" once and "pause ended" once, not every minute.
- **Still unverified on the host:** a planning turn that files tasks, a `umrs` task, a retry after rejection, a red-CI fix.

## Rollout-status (2026-12-15, the worker records read for agent faults)

- **Two attempts at once voided each other (D-4 amended).** `r4 worker` reports every ref of the repository that moved during a turn (ADR-120 D-3: "its doing or somebody else's"). With `max_parallel = 2` the somebody else is this supervisor: its fetch moves `refs/remotes/*`, the second attempt gets a branch and a commit, a review or planning tree gets `autodev/*`. The planning record of the first run carries `refs_changed` for exactly that reason; a work attempt with it would have been thrown away. Now `refs_changed` voids an attempt only for refs the line does not move itself: any branch outside the line's prefix, a tag, or `HEAD` (the worker changed branch). In exchange the attempt records the commit it made and refuses to push (`head_moved`) if its branch points elsewhere at publish: what is pushed is the reviewed commit or nothing.
- **r4, given to the line as a task:** `grep_search` has no `glob` parameter (the model sent one and got a Python `TypeError`), and a call naming a parameter a tool does not have is answered with a private function name. The patch is written and tested (67 tests of the three touched files pass); it is filed as a task because the gate's r4 stage cannot pass on the author's macOS machine (11 platform failures, none in the touched files).
- **Measured, not changed:** about 25–30 k prompt tokens per model call before any work (9 calls, 257 k tokens on an empty scratch repository), 59 k per call on a real task. A turn has a time limit and no token limit (`r4 worker run --timeout` only). Both belong to ADR-120. The maintainer's word the same day: the endpoint is free of charge, no token budget for now (operations: both daily token caps set to a ceiling that is never reached).

## Rollout-status (2026-12-15, the first blocked task)

- **#1145 blocked after three tries, none of them the task's fault:** one voided by the line's own refs (fixed in #1144), one cut off by a restart and still counted, one failing its task check with `No module named 'umrs'`.
- **The checks tested the wrong code (D-4 amended).** The line's environment installs r4 from its own clone, so `import r4` in a work tree is the base code: a task check or a gate run there judged the base, not the change, and a new test of new behaviour could not pass. CI on the pull request was the only real check. Now `[repos.<name>] pythonpath` names the source directories of the work tree; the task check and the gate run with them first on `PYTHONPATH`, and both agents are told the same prefix. The variable is set for the checks only, never for the `r4` process that runs the turn (it must not import a worker's edits).
- **Attempts.** A start that a restart cut off gets an `interrupted` result at the next start-up and is not a try; stale work trees are swept then. A trusted author's comment with `/autodev retry` gives a blocked task its tries back.
- **Operations:** the installer adds the `umrs` package; the configuration names the parent's source directories.

## Amendment (2026-12-15): work is kept between attempts; a planned task is bounded

Maintainer, 2026-12-15, after a study of the line's records against published practice and against how Claude Code and Codex are built: "aggressively apply what the others do". The shape stays (one writer per task, a supervisor that calls no model, a tree per task, a fresh-context review after the checks): it is what those systems do. Four parts change.

- **D-4a. A failed attempt keeps its change.** Until now every failure threw the tree away; task 1145 wrote one 80-line change three times, tasks 1146 and 1147 lost 94 and 549 lines to the time limit. The change of an attempt that did not publish is now kept as a patch in the state directory (`carry/`) and put back into the next attempt's tree; the worker is told to continue from it and gets the failure text. A resumed attempt that adds nothing is not a failure (the kept change may already be right). The kept change is dropped when the task publishes, when it is stopped, when the patch no longer applies, and when **the same failure comes back twice running**: then the next attempt starts empty. A change whose measurement was voided (`worker_committed`, `patch_changed`, foreign refs, sandbox off) is never kept.
- **D-4b. How it is kept honest.** `r4 worker` takes only a clean tree, so the kept patch goes back as one scratch commit made with git plumbing (no hook runs). That commit never leaves the machine: before the real commit the branch and the index are put back on the base, and the **whole** change is committed once, plainly, through the hooks, by the supervisor as before. The credential screen, the size rule and the gate run on the whole change, not on the last turn's part of it.
- **D-4c. A rejection is a fix request.** With D-4a a reviewer's findings reach a worker that still has the change in front of it, instead of one that starts over.
- **D-5a. A planned task is bounded and checkable.** A proposal without a check command, or naming more than six files, is dropped; the prompt asks for at most about 150 changed lines. The files a task names ("Files in scope") are compared at dispatch: a task does not start while a running one works on the same files.
- **D-6a. No reviewing turn for a small prose-only change** when `review_skip_docs_lines` is set (default 0: everything is reviewed): the gate and CI still judge it. Protected paths are always reviewed and always held.

Not changed here, because it is r4's agent and not this tool: the size of every model call (about 25–30 thousand prompt tokens before any work; `r4 worker` sends the full prompt and the full tool catalogue). See ADR-127.

## Amendment (2026-12-15, afternoon): labelled pull requests land; the line installs its own configuration

Maintainer, 2026-12-15: "merge the PR on r4-ops/r4 and update r4-ops on rccs-wk and run setup.sh --enable should be automatized." Eight times that day a fix to the line waited for a person to merge it, pull the operations checkout, run the installer and restart; four manual restarts cut running attempts off.

- **D-11a. A label lands a pull request.** A pull request that carries `autodev:land`, whose author is one of `trusted_authors`, is merged by the line when it is not a draft, has no conflict and its checks are green. The size rule and the protected paths are not asked: the label is the maintainer's word for that one change (it is how changes to the line itself, which are protected, get in). It works while the line is paused or waiting to restart. It never applies to `umrs` (D-7 stands: refused in code and in the configuration loader).
- **D-11b. The operations repository.** `[ops]` in the configuration names the operations repository, its checkout on the host and the command that installs it. Labelled pull requests there land the same way (`allow_no_checks` when the repository has no CI). When the installer or configuration on its base branch differs from the checkout, the line starts nothing new, waits until nothing runs, moves the checkout, runs the command and exits 75 so the service manager starts it with the new configuration. A checkout that cannot move is logged and left.
- **What this widens.** Until now nothing an agent wrote reached the host's configuration or the line's own code without the maintainer's merge and the maintainer's hands on the host. With D-11 a session that can push a branch and set a label can change both; the checks are the repository's CI (none in the operations repository) and the trusted-author rule, and a session working through the maintainer's own GitHub login passes that rule. Limits, protected paths and the sandbox setting are configuration and can be changed this way. `[ops]` unset turns D-11b off; removing the label right from sessions is the maintainer's to decide.

## Amendment (2026-12-15, night): the line reviews itself

Maintainer, 2026-12-15: "you need to consider about this kind of analysis / adjustment to maximize the autodev works" and "autodev scheme/parameter review need to be done at least once a day." Every change to the line on its first day came from a person or a session reading the journal and the worker records by hand.

- **D-12a. A log of attempts.** The line appends one line per finished attempt to `outcomes.jsonl` in its state directory: task, attempt, outcome, model, seconds, model calls, tokens, lines. It is a log: nothing is decided from it, and losing it loses no state (GitHub stays the state, D-2).
- **D-12b. A review by rule.** Every `review_interval_min` (default 720; 0 switches it off) the line sums the last 24 hours and states findings by fixed thresholds, without a model call: one outcome that dominates the failures, a task that ended the same way three times, turns cut by the time limit (with the setting's name and value), few attempts published, a model slower than 30 s per call. It posts the review on one standing issue labelled `autodev:report`.
- **D-12c. The planner reads the findings.** The planning seat gets the findings and may spend a proposal on a cause that lives in a file it may change. It is told not to propose changes to the line or to protected paths.
- **What the line still does not do.** It does not change its own settings or its own code. The findings name the setting; a person (or a session, through a pull request the maintainer lands, D-11a) changes it. A line that tuned its own limits would be judging its own checks.

## Amendment (2026-12-15, late night): the gate and the reviewer at once; work in pieces

Maintainer, 2026-12-15: workers and reviewers should run in parallel "for maximize the tasks done/sec", "because it is already realized on Claude code"; asked whether to build review beside the gate and task splitting with dependencies: "yes".

- **D-13a. The reviewer reads while the gate runs.** After the credential screen the line makes a commit of the change beside the work tree (an index of its own; the tree and its branch do not change) and starts the reviewing agent on it while the gate runs. A failed gate is the outcome whatever the reviewer said. After the real commit the line compares its files with the commit the reviewer read; when they differ (a hook changed a file) the real commit is reviewed again. D-5's rule stands: what is pushed is what was reviewed. Cost: a review turn is spent on a change the gate then refuses (no attempt ended `gate_failed` in the first day's 46 outcomes).
- **D-13b. A task may come after others.** `after: 12, 15` in an issue's settings block: the task is not started while one of those issues is open in the queue. A dependency that never closes (a blocked task, a umrs task, whose pull request the line does not merge) holds its dependents until a person acts.
- **D-13c. The planner splits.** A piece of work over the size bound is proposed as several tasks with their own files and checks; a piece names by title the earlier piece it needs, and the line files them in order and writes the issue number into `after`. A piece whose earlier piece was not filed is dropped. Pieces with different files and no `after` run at the same time (D-4b).
- **Not done.** CI still starts after the review (it needs the push). An existing large issue is not split by the line: a person or a planning proposal replaces it. Several reviewers on one change were not built: the endpoint, not the seats, bounds the line.

## Amendment (2026-12-15, 23:00): decision records are a target; size holds nothing on the host

Maintainer, 2026-12-15: "ADR also can be a target of autodev", and on a pull request held for 883 changed lines: "this limit is not necessary for human check".

- **D-14a.** `docs/adr/` leaves the protected paths. A task may write or amend a decision record; its pull request is merged by the line when green. A record is never a "light" change: the reviewing agent always reads it. The objectives ask for the record and what it decides as two tasks, the second `after` the first.
- **D-14b.** The size of a change is a setting, not a rule of this ADR (D-6 named 400 lines and 15 files as defaults); the host's configuration puts both out of reach.
- **What this widens.** With D-14a the line can decide a design change and then build it with no person between the two. What a person still holds: the constitution and its ownership table, `AGENTS.md`, CI and the gates, the baselines, `deploy/`, the line's own code and objectives, and every merge in `umrs`. The maintainer reads records after the fact (the pull request list, and the ADR index).

## Amendment (2026-12-15, midnight): CI is a target, behind a screen

Maintainer, 2026-12-15: "ci update sometimes is important for new feature. and regression test can be more effective by modifying it"; told that CI is what decides whether the line may merge its own work, and that a pull request runs the workflow as the pull request defines it: "please make ci changes fully unprotected, but with extra check."

- **D-15a.** `.github/workflows/` and `.github/actions/` leave the protected paths. Still protected under `.github/`: the rules files (`instructions/`, `agents/`, `copilot-instructions.md`), `dependabot.yml`, the pull request template, and the two workflows that publish outside the repository (`public-export.yaml`, `gate-release-integrity.yaml`; AGENTS.md rule 7).
- **D-15b. The screen.** Before the gate the line compares each changed CI file with the base, by rules on the text and without a model. The pull request is held for the maintainer when a file is removed, a job is gone, a file has fewer `run`/`uses` steps, a trigger (`pull_request`, `push`, `merge_group`) is gone, or an added line lets a failure pass or leaves tests out (`continue-on-error: true`, `|| true`, `if: false`, `--deselect`, `--ignore`, `-k not`, `exit 0`) or gives the workflow power (`secrets.`, `permissions:`, a `write` scope, `pull_request_target`, `workflow_run`). A change the rules cannot tell from a weakening (a step moved into a script, an existing `--ignore` line edited) is held too.
- **D-15c. No label, no merge.** A change that passes gets the label `autodev:ci-ok`. The line merges a pull request that touches CI only with that label, so a pull request that reached the repository another way, or whose screen did not run, waits. A later fix that weakens CI gets `needs-maintainer`, which wins.
- **D-15d. The reviewer.** It is told to read each changed workflow in full, to reject a removal the task does not name, and to state what CI checks after the commit that it did not before.
- **What this widens, and what the screen does not see.** The line can now change the checks that judge its own pull requests. The screen reads workflow text only: it does not see a test deleted from a test file (the reviewer's question 3 and the gate do), a script a workflow calls being emptied (`scripts/ci-lint-local.sh` and the baselines stay protected; other scripts are not), or a job made to do less by rewriting a step in place. Pushing a workflow needs the `workflow` scope on the host's GitHub token; without it the push is refused and the attempt ends `push_refused`.

## Amendment (2026-12-16): the line removes its old temporary files

Maintainer, 2026-12-16: "inodes on rccs-wk tends to be exhausted. frequent cleanup necessary for realizing autodev". That night the host's `/tmp` (a memory file system with 1,048,576 inodes) reached 96 %, then 99 %: two changes a reviewer had approved failed at the gate on twelve tests that could not make a directory. A running attempt's sandbox alone held about 30,000 files.

- **D-16a. A sweep.** Every `interval_min` (30) the line removes, in the background, the entries that match a pattern of `[cleanup]` in the host's configuration, are owned by the account it runs as, and have not changed for `older_than_hours` (6: longer than the longest attempt). A pattern must lie at least one level below `/tmp`, `/var/tmp` or the line's state directory; any other is refused when the configuration is read. A link is removed, never followed. No patterns: nothing is removed.
- **D-16b. A full host is not the task's fault.** A task check, gate or commit hook whose output says the device is full ends the attempt as `host_full`, a fault of the machinery: it does not count against the task, the change is kept, and repeated it trips the breaker, which is the right thing for a line that cannot run its checks.
- **D-16c. It is reported.** At 85 % of the watched file system's inodes the line logs a warning at each sweep and its review of itself (D-12) states it as the first finding.
- **What this widens.** The line now deletes files on the host by itself. The bounds are the three above (named patterns, own account, age) and the place; what the patterns name is the host's choice, kept in the operations repository.

## Amendment (2026-12-16, afternoon): tasks that cannot pass are written again; the breaker counts tasks

Twelve hours after the restart of 02:59 JST: 78 attempts, 29 published. Four tasks took 32 of them. Task 1189 named a class that does not exist and ended `no_change` ten times. Tasks 1254 and 1261 went from a failed check to a refused review and back: each had a check that passed only with a change its own text, and so its reviewer, forbade. Two such tasks paused the working line for 19 minutes. The planning agent filed one task every 30 minutes for six seats.

- **D-17a. Stopped early.** A task whose last two counted attempts changed nothing, or whose last four went failed check, refused review, in turn, is blocked at once with the label `autodev:rewrite`. A person's `/autodev retry` gives it its attempts back, as for any blocked task.
- **D-17b. Written again.** The next planning turn is shown those tasks first. It reads the issue and its attempts and either proposes a corrected task that names the one it `replaces`, or leaves it out. When the turn ran, the line closes each task it was shown, with the number of its replacement or the words that there is none. A turn that did not run closes nothing.
- **D-17c. The breaker asks about the line.** It trips after `breaker_failures` (5) attempts in a row without a pull request when they belong to at least `breaker_tasks` (3) different tasks; failures of fewer tasks trip it after three times as many. A planning turn that did not run counts as a task of its own.
- **D-17d. Planning follows the work.** A planning turn that filed a task is followed by the next one at once while the queue is below its low-water mark; an empty turn waits `plan_interval_min`. The planning agent is told to use its budget for up to the allowed number of tasks, not to stop at the first.
- **What this widens.** The line closes tasks by itself that were not merged. Only ones it stopped under D-17a, only after a planning turn saw them, and reopening with `/autodev retry` undoes it.
- **Not done.** The reviewer is not yet told that a change the task's own check needs is in scope, and a proposed check is not yet run on the unchanged base before the task is filed. (Both done the same evening: D-18.)

## Amendment (2026-12-16, evening): a check is tried before the task is filed; what a check needs is in scope

Maintainer, 2026-12-16: "please also handle the item 4-5". D-17 stops a task that cannot pass after two to four attempts; these two keep such a task from being filed, or let it pass.

- **D-18a. The check is tried first.** After a planning turn, in its throwaway work tree (prepared like an attempt's), the line runs each proposed check on the unchanged base, at most ten minutes each. A check that cannot start (exit 126 or 127) or does not end is not a check: the task is dropped, with the pieces that come after it. Any other result is written into the task under its check: that it passes before any change, or its exit code and last lines. A failing check is the normal case, since the work is not done; the lines are there so the first attempt sees what fails before it starts.
- **D-18b. What the line does not judge.** Whether a failure on the base is the missing work or something the task's files cannot remove is not mechanical. The planning agent is told to run its check itself and to answer that question; the note gives the implementing agent the same evidence.
- **D-18c. Scope follows the check.** The reviewing agent treats a change the task's own check needs, also in a file the task did not list, as part of the task and judges it on its merits. When the task's text forbids exactly that change, the reviewer rejects with a finding that starts "The task contradicts itself:", and that one rejection sends the task to be written again (D-17a) without further attempts.

## Amendment (2026-12-16, night): a red base is not the change's fault

- **D-19.** While a workflow fails on the base branch, the line's pull requests that fail the same workflow wait; when it passes they are brought up to date with the base once. A task that published is stopped, but neither written again nor closed, when its fix attempts change nothing (narrows D-17a and D-17b). A preview service's "rate limited" status is no check result: it is neither red nor green. Every other red check still holds a merge.

## Amendment (2026-12-16, 21:30): no pull request is left over

Maintainer, 2026-12-16: "please resolve the reason why so many PR residuals happens". Eleven pull requests of the line stood open: six finished ones whose tasks had been blocked or closed, and five second versions of merged work. The triggers of that day are D-17 and D-19; these are the gaps that let them pile up.

- **D-20a. One pull request per task.** A ready task that has an open pull request of the line goes to `autodev:pr`; no new attempt starts from the base. Before, a blocked task returned to ready after a restart and made a second one.
- **D-20b. A blocked task's pull request is still tended.** No worker is sent, but a red one waits for its base and is brought up to date once, and when it passes the task goes back to `autodev:pr` and the merge policy decides as always. A task the line must refuse (its author, its settings) stays blocked.
- **D-20c. Second versions are closed.** A pull request whose task is closed is looked at every 30 minutes. When another one the line published for the same task was merged, it is closed with a pointer to that one. When none was, a person closed the task: it stays, and the journal names it.
- **What this widens.** The line closes its own pull requests in one more case (a second version of merged work), and a blocked task can end in a merge without a person.

## Amendment (2026-12-16, midnight): a red base is the line's first task

Maintainer, 2026-12-16: "again multiple RPs are kept without automatic merging. what is the obstacle for this? analyse and resolve for autonomous development". D-19 made pull requests wait for a red base. It did not ask anyone to repair it, so finished work stood still twice in one day until a person looked: once for a baseline that had not been shrunk, once for a required job GitHub refused to start.

- **D-21a. Run again, then repair.** When a pull request waits for the base, the base's failed run is run again once. When it fails again the line files a task `Repair <base>: <workflow> fails` with the error in it, labelled ready and priority; one at a time per workflow.
- **D-21b. It does not wait for what waits for it.** The repair starts when a seat is free, whatever the number of open pull requests, and its own red pull request is fixed, not held for the base. When the base passes before it starts, the line closes it.
- **D-21c. A repair is not a loosening.** The task's text forbids removing, skipping or loosening a check; the screen of CI changes (D-15), the gate and the reviewer apply as to any task. A cause only a person can remove (an account, a machine) ends in a blocked task that says what to do.
- **D-21d. Jobs that never started are read.** They leave no step and no log; the line now takes GitHub's reason from the job's annotations, for repairs and for fix attempts.

## Amendment (2026-12-17): the restart holds up no pull request

Maintainer, 2026-12-17: "no PR is still merged. somehting wrong". The base was green again at 00:02; six pull requests stayed red with the results of the broken base.

- **D-22a. Waiting to restart, the line still refreshes.** It merged green pull requests while it waited for its last workers, but did not bring a red one up to date with the repaired base; a worker may take two hours. It does now. It starts no fix attempt then, and a pause still stops everything but merges.
- **D-22b. Runs are asked by commit.** GitHub's list of runs by branch at times leaves out the last days without an error. The line then took a red base for green and spent fix attempts that could change nothing (tasks 1319, 1320, 1324, 1326, 1327). It asks for the runs of the branch's newest commits instead.

## Amendment (2026-12-17, morning): an open pull request holds its files

Daily review, 2026-12-17 (maintainer: "check the current status and make necessary assecement / upgrade of autonomous logic"). Nine hours after the repairs of the night: 62 pull requests merged by the line, median 7 minutes from opening to merge; 7 closed for a conflict and written again (about 22 worker minutes each); one of those tasks ended blocked, since its neighbour had done the work meanwhile (1405).

- **D-23. A task does not start on files an open pull request holds.** The rule "not on the files of a running task" ended when the neighbour published; the next task then started on the same files and conflicted the second the first merged (tasks 1325 and 1340 both named `r4/src/r4/recipes/__init__.py`). Tasks in `autodev:pr` now hold their files too. A pull request is merged in minutes, so the wait is short; a umrs one, which only a person merges, holds its files until then.
- **Not done: resolving a conflict in place.** With D-23 a conflict needs a file outside both scopes or a merge by a person. Measured again at the next review before anything is built.

## Related

- Operator guide, objectives file
- [ADR-120](120-r4-worker-command.md), worker proposal and first measurements
- [ADR-089](089-ops-watch-issue-reporter.md), [ADR-107](107-code-ops-repository-split.md)


## Amendment (2026-12-18): UMRS work goes through a `devel` branch

Maintainer: "umrs line can be worked on a new branch "devel" on umrs, then
later we can merge with umrs "main"". This amends D-4's rule on `umrs`.

- **D-24. The line may merge its own `umrs` pull requests into `devel`, and
  into nothing else there.** `devel` was made from `main` on 2026-12-18.
  `config.may_merge_into` is the one rule: the configuration refuses
  `merge = "auto"` for `umrs` unless `base = "devel"`, and the merge policy and
  the landing label also read the base of the pull request itself, so one that
  somebody points at `main` is not merged. Green CI and an approving review are
  needed as before; `umrs` CI runs on every pull request, whatever its base.
- **The maintainer merges `devel` into `main`**, as one pull request, when a
  set of steps is complete. Only a commit on `main` becomes the parent's
  `umrs` pointer (AGENTS.md rule 3 is unchanged in that). So a parent task that
  needs new `umrs` code waits for that merge.
- **Not built:** bringing new `main` commits into `devel` by itself. Until then
  it is done by a pull request from `main` into `devel`.

Evidence: `tests/test_autodev.py`: refused by configuration for every other
base, refused by the policy for a pull request into `main` or with an unknown
base, and the label lands `devel` only. Active on the host when the operations
configuration names `base = "devel"`.


## Rollout-status (2026-12-17): retain unresolved blocked tasks

Maintainer: "changing the closure behavior is also necessary", after the
blocked-to-closed issue review. This amends D-17b: a planning turn may close
an original task only when a replacement issue was successfully created
with a positive issue number. The closing comment links that replacement.
An omitted or declined rewrite, or failed issue creation, leaves the original
open and blocked. Repeated planning turns add no reminder comments. This
change neither grants automatic cancellation authority nor changes closure
on verified merged implementation or a maintainer's explicit decision.

Evidence: `tests/test_autodev.py` covers a created replacement, decline,
omission across repeated turns and failed creation. All four new/changed
regression cases fail before the fix; the focused suite passes 225 tests.
Implementation is pending deployment until this repair is reviewed and the
line refreshes its code through the existing idle-restart mechanism.


## Amendment (2026-12-18, night): stop on the same tests, a check that fails first, failures by layer

Maintainer, after comparing the line with the article "Harness, Loop and Graph": "yes please make those 3 changes you suggest". Measured on the result comments of 278 tasks: since 2026-12-17, 112 attempts were published and 63 failed, and 31 of the 63 changed nothing, nearly all because the task was already done or its premise was false.

- **D-25a. Stopped on the same tests.** A task whose last two counted attempts failed the same check, gate or commit hook on exactly the same named tests is stopped. Fewer failed tests than before is progress and is not stopped. Two weaker signals were measured and rejected: the same *kind* of failure (after two refused reviews in a row the next attempt was published in four of six cases), and the same last lines of output (the gate ends with the same lines whatever failed in it).
- **D-25b. Whose fault it is.** When another task failed on one of the same tests in the last day, the cause may be outside the task: it only waits (`autodev:blocked`, tried again when the line restarts) and is not written again. Otherwise the planning agent, which first has to find out why those tests fail, writes it again as in D-17; the original stays open until a replacement is filed. Known weakness: replayed on the history, D-25a stops four tasks (1152, 1163, 1168, 1173), no other task had failed on their tests, and all four were published later under the same issue after repairs outside the task. So the rule saves attempts, but it has not yet been shown to name a task that was really lost; the daily review will show what the planner does with such tasks. The repair of a red base is never written again; it stops, for a person, only after two turns that found nothing to change. A task that has published is not written again, also after a retry.
- **D-25c. A check fails before the work.** This amends D-18a, which filed a task whose check already passed with a note. 187 of the 207 tasks with a recorded trial had such a check: it cannot show that the work was done. The line now files one only when the plan says in `passes_because` why no check can fail first (a move of code, a document), and that sentence stands in the task. The planning agent is told the usual way: name the new test in the check. What was not filed, and why, is given to the next planning turn; when nothing was filed for this reason, that turn follows at once, one time. Limit: the line tries only checks of the repository that holds the queue, so for `umrs` the rule is the planning agent's to keep.
- **D-25d. Failures by layer.** Each failed attempt is logged under who has to change something: `planning` (the task was done already, or its text was wrong), `work` (the change did not pass, or the turn did not finish), `line` (host, endpoint, git, GitHub, a voided attempt). The daily review shows the three counts, names the planning share to the planning agent when it is at least three attempts and 30 % of the failures, and names every test that several tasks failed on.
- **D-25e. Held files and the current base (2026-12-18).** The planner refuses a proposal whose `Files in scope` overlaps an open task, naming that task (for example, `its files are held by task 2011`) in the refusal handed to the next planning turn. Before its first check, the trial fetches the repository's configured remote and base and detaches the plan tree at `FETCH_HEAD`; if that refresh fails, the trial keeps its previous behavior. This closes the two gaps behind 2015, 2016, 2023 and 2039: 2015 overlapped queued 2012, 2016 held the files of queued 2011, 2039 held the file of queued 2029, and 2023's check already passed after PR #2021 merged during its planning turn. D-25c still requires `passes_because` for a check that passes first.

Not shown by the numbers: that a check which fails first lowers the share of attempts that change nothing (20 tasks had one; too few to tell). The daily review will show it.

Evidence: `tests/test_autodev.py`, the cases named `stuck`, `red_base_is_never_written_again`, `open_pull_request_is_not_written_again`, `needs_a_stated_reason`, `not_filed`, `layer` and `its_own_share`. An independent review before merging found eight defects in the first version and three small ones in the repair; they are fixed.


## Amendment (2026-12-18, later): ready `umrs` pull requests land into `devel` without the label

Maintainer, on the open pull requests of `UMRS-org/umrs`: "can we merge them
and make it automatic for up comming prs?". Their standing rule holds: "umrs
development keep using devel till i request to merge into umrs:main". So
this lands into `devel` only; `main` stays the maintainer's (D-24).

- **D-26. `land_ready`: a ready pull request lands when green.** A
  repository option, off by default, set in the operations configuration for
  `umrs` only. Under it the landing pass (`Supervisor.land`, every two
  minutes, also while paused) merges, without the `autodev:land` label, every
  open pull request of that repository that is: into the repository's
  configured `base` and allowed by `config.may_merge_into` (so `devel`, never
  `main`); by a trusted author; not a draft; `MERGEABLE`; green on all checks
  (no checks is never enough here, whatever `allow_no_checks` says) with
  every check named in the repository's `required_checks` present and passed
  (a skipped one has not passed). An entry is `"WORKFLOW / CHECK"` and only a
  GitHub Actions check run of that name in the workflow of that name counts,
  never a commit status or another app's or workflow's check of the same name
  (`umrs`: `UMRS CI / ci-success`); not the
  line's own (head branch under the repository's `branch_prefix`, or a title
  starting `autodev:`: those keep the line's own review and screens); without
  any of the line's labels (`needs-maintainer`, `autodev:ci-ok`, ...) and
  without `autodev:land` (those land by the label); and changing nothing under
  `.github/`, the repository's `label_paths` or the line's `protected_paths`,
  renaming or copying no file (GitHub's `files` names only the new path, so a
  move out of `.github/` would hide), with a file list GitHub gave in full.
  `label_paths` names what the repository's CI or its rules read to decide
  pass or fail outside `.github/` (for `umrs`, set in the operations
  configuration: ratchets and baselines, skip gates and their allow-lists,
  gate scripts, lint, import and pytest settings, `conftest.py` files,
  CODEOWNERS, the rules files). An entry ending in `/` is a directory, any
  other a file or an `fnmatch` pattern (`*` crosses `/`). A change of CI or of
  the repository's rules is a person's decision: it lands only with the
  label, as far as `.github/` and `label_paths` name them. The list guards
  against a gate relaxed by mistake in a trusted author's pull request, not
  against a hostile author: no list of files is complete (a second recheck
  found six more inputs, now listed: the operations configuration lists 32),
  so only trusted authors land without the label. The rule is `policy.ready_refusal`, no model.
- **D-26a. Every landing is pinned to the commit whose checks were read.**
  `gh pr merge --match-head-commit <headRefOid>`, by label or ready: a push
  between the check and the merge is refused by GitHub, never merged
  unchecked. A pull request without a known head commit is not landed. The
  merge cannot pin the base, so just before it the line reads the pull
  request again, with every field the rule reads, and merges only if it is
  still open with the same base and head and the same rule
  (`policy.land_refusal` for the label, `policy.ready_refusal` for ready)
  still lets it through: a retarget to `main`, a hold label, a draft flip or
  a change request added since the list stops it (the window left is one
  `gh` call). The log names the reason: `landed <url> (label)` or `(ready)`;
  a merge GitHub refuses is logged once per pull request and head with gh's
  error (`could not land <url> (ready): <error>`).
- **D-26c. A reviewer's change request holds a ready pull request.**
  `UMRS-org/umrs` has other admins and writers who review, and `devel` has no
  branch protection, so GitHub itself would merge over a change request. The
  line reads `reviews`, `latestReviews` and `reviewDecision` (gh gives all
  three on UMRS pull requests; #224 shows a `CHANGES_REQUESTED` review
  followed by the same reviewer's `APPROVED`) and refuses while any
  reviewer's latest review that approves, requests changes or was dismissed
  is `CHANGES_REQUESTED` (a later comment does not lift it), or while
  `reviewDecision` is `CHANGES_REQUESTED` or `REVIEW_REQUIRED`. Reviews that
  were not read hold it too.
- **D-26d. Checks that ran before a retarget do not count.** UMRS CI runs on
  `opened`, `synchronize` and `reopened`, not on `edited`, so a pull request
  retargeted from `main` to `devel` keeps a `ci-success` computed against
  `main`. Just before the merge the line reads the newest base change
  (GraphQL `BaseRefChangedEvent`; `gh pr view` does not give it) and refuses
  while a required check last started at or before it; a push runs the
  checks again. When the base change cannot be read the pull request is not
  landed.
- **D-26e. The hold exists where the pull requests are.** At start the line
  creates `needs-maintainer` and `autodev:land` in every repository with
  `land_ready`, not only in its queue, so the documented hold can be set on a
  `umrs` pull request (it did not exist there on 2026-12-18).
- **D-26b. The convention for sessions.** Every session and the line push as
  the same account, so authorship cannot tell a finished change from one under
  review: the draft flag does. Keep a `umrs` pull request a draft while it is
  reviewed; marking it ready for review means "merge it when green".
- The configuration refuses `land_ready` where the line may not merge into
  `base`, for a base that is not an integration branch (`devel`; so never a
  `main`, of any repository), without `merge = "auto"`, without
  `required_checks` or `label_paths`, and as anything but `true` or `false`.
  It refuses a `required_checks` entry not of the form `"WORKFLOW / CHECK"`,
  a `label_paths` entry outside the repository, and either key without
  `land_ready = true` (it would read as in force).

Evidence: `tests/test_autodev.py`, the cases named `ready`, `pinned` and
`land_ready`: a ready pull request lands pinned to its head; a draft, an
untrusted author, base `main`, the line's own by branch and by title, a hold
or line label, a `.github/` change without the label, an incomplete file
list, checks none, pending or red, not mergeable and an unknown head are each
refused; a `.github/` change with the label lands; the option is off by
default and refused for a base the line may not merge into. An independent
attack before merging found four holes, each now a refused case: a rename out
of `.github/`, a rollup green without `ci-success`, a retarget to `main`
between the list and the merge, and the option accepted on the parent's
`main` with protected paths unscreened. A recheck the same day found three
more, each now a refused case: a change of UMRS's CI gate inputs outside
`.github/` (ratchets, skip lists, gate scripts, CODEOWNERS) landed without
the label (now `label_paths`); `ci-success` was matched by name, so a commit
status or another workflow's check of that name passed (now pinned to
`UMRS CI`); and `required_checks` without `land_ready` was taken silently.

Review before switching it on (2026-12-18, maintainer: "I approve this",
after an independent review of #1889): seven findings, each fixed with a
case in `tests/test_autodev.py` that fails on the previous version, or
documented: a ready pull request with a reviewer's change request landed
(D-26c; cases `change_request_holds`, `answered_change_request`); the hold
label did not exist in `UMRS-org/umrs` (D-26e;
`land_ready_repository_gets_the_hold_and_land_labels`); the recheck before
the merge read only state, base and head (D-26a;
`changed_after_the_list_is_not_merged`); a retargeted pull request kept the
checks of its old base (D-26d; `ran_before_a_retarget`,
`base_change_is_not_read_as_none`, `base_changes_cannot_be_read`); a refused
merge was logged without gh's error, every two minutes
(`refused_merge_says_why_once_per_head`); the count of `label_paths` was wrong
(32, six from the second recheck); and the session docs (agent.md, AGENTS.md
rule 3, the UMRS branch instructions, the CONSTITUTION note on ADR-126) still
said the line never merges in `umrs` or did not say to keep a pull request a
draft while it is reviewed.

**Rollout order.** Merge this pull request first and let the line restart on
its code: the journal says "own code or configuration changed: restarting"
after the merge. Only then merge the operations change that sets `land_ready`,
`required_checks` and `label_paths` (r4-ops#66). The reverse order makes the
old code refuse the new keys, and the service fails on every restart. The
planned order is safe because `setup.sh` fast-forwards `~/autodev/r4` before
it installs the configuration.

## Amendment (2026-12-19): swap is watched, not reclaimed

Maintainer: "cleanup swap on rccs-wk, and automatize this somehow in autodev".
The host's swap was 91 % full (16.6 of 18 GB) with 40 GB of memory available,
held by long-idle tools of the same account, one of them suspended for 33 days.

- **D-16d. Watched and named, never touched.** `[cleanup] swap_watch_percent` (default 80; 0: off). At each cleanup interval, even without cleanup patterns, the line reads `/proc/meminfo` and each of its account's `/proc/<pid>/status` (name, state, swap held), never a process's memory, and at that percentage logs a warning naming the five largest holders, marking suspended ones. Its review of itself (D-12) states the same as a finding. Ending a suspended process, restarting an idle tool or reclaiming swap stays the maintainer's: the line does not stop processes it did not start, nor read their memory.

Evidence: `tests/test_autodev.py::test_swap_watch_names_the_largest_holders_of_this_account`, `::test_swap_is_reported_in_the_review_and_without_cleanup_patterns` (both fail on the old code); on the host the finding read "Swap is 91% full; the largest holders of this account: `opencode` 4005 MB (pid 2556076), ... `opencode` 601 MB (pid 1452511, suspended), ...".

## Amendment (2026-12-19, morning): the line watches its base and repairs it sooner

Maintainer, 2026-12-19: "this and this kind of situation need to be detected and repaired automatically by a worker of autodev." Two of the line's pull requests, each green on its own branch, merged five minutes apart: one made the workflow client refuse a result manifest without `schema_version` "1.0" (task 2254), the other added download tests whose manifests had none (task 2253). They touched no file in common. Four tests failed on `main`, every open pull request went red, and the line merged nothing. D-21a found it, but 1.5 hours after the second merge: `main`'s failed runs ended "cancelled" (this CI cancels its own run when a job fails) and were read as saying nothing; the base was looked at only while a red pull request was; and its failed run was run again once before the repair was filed, although two commits in a row had failed.

- **D-21e. The base is watched.** A repository's `watch_workflows` (empty: off) lists the base branch's workflows the line looks at every five minutes, whether or not a red pull request asks. A red one goes the D-21a way.
- **D-21f. A failure that repeats is not chance.** A run of the base cancelled after a step of one of its jobs failed is red; one cancelled without a failed step still says nothing. When the two newest runs that say something are two runs and both red, the repair is filed at once, without running the newest again.
- **D-21g. Not prevented, by decision for now.** Two changes that pass alone and fail together are found by D-21e within one run of CI, and repaired by a worker. Preventing them would mean testing each pull request on the current base before it merges (a merge queue), which orders the line's merges one CI run apart; that is the maintainer's choice, not taken here.

Evidence: `tests/test_autodev.py::test_line_watches_its_base_without_a_red_pull_request`, `::test_base_run_cancelled_by_its_own_failed_job_is_red`, `::test_base_run_cancelled_without_a_failed_step_says_nothing`, `::test_base_red_on_two_runs_is_repaired_without_running_it_again`, `::test_unwatched_base_is_left_to_the_red_pull_requests`, `::test_watch_workflows_must_name_workflows`. The real `watch_workflows` value lives in the operations repository (ADR-107); this code reads it after the line restarts on it, so the configuration lands after the code.

## Amendment (2026-12-22): an attempt goes on where the last one stopped

Maintainer, 2026-12-22: "yes" to the plan of ADR-134 and a start on its first four items. Between 2026-12-21 12:29 and 23:55 UTC, 41 % of the line's worker time ended at the 90-minute limit, and each retry read the same files again.

- **D-28. Continued conversations.** A work attempt starts from the conversation of the attempt before it (`r4 worker run --continue`). It starts a new one when that attempt left none, went in circles (the medic's loop statistic), or when the new work tree is not exactly what that attempt left (`left-by/` in the state directory names the attempt), and after three turns in one conversation. The reviewing and planning seats never continue one: a reviewer who read the author's reasoning would no longer be independent.
- **D-28a. The handoff is passed on.** What the worker says it tried, what remains, what it found and what blocks it (`claimed.handoff`, at most eight entries each, redacted) is in the attempt's result comment as code spans, which the next attempt reads. The line reads its own marks only at the start of a comment, so quoted text cannot change its counts. It stays a claim: no decision of the line reads it.
- **D-28b. Unfinished is not wrong.** Work that was cut off (`timeout`, `exhausted`, `stopped`) is kept a second time before an empty start, and three attempts in a row that ran out of time or rounds, not two, mean that the task is too large. A worker that says itself that work remains ends as `work_remains`: kept in the same way, but no sign of a large task.
- **D-28c. Counted as before.** A turn that `r4 worker` closed just before its limit (issue `time_exhausted`) counts as a timeout in the line's figures, and `exhausted` counts as a failure for the medic.
- **D-28d. What counts as remaining (2026-12-23).** The first six attempts that ended as `work_remains` were finished changes: what "remained" was a cache directory, a test that cannot run in the sandbox, or a wrong task check. The worker's instructions now say that `partial` is only for something the task asks for and the files do not do yet; the line's own check, gate and review judge the rest.
- **D-28e. Planning fills the seats (2026-12-23).** From 04:22 to 09:50 JST 23 planning turns filed 23 tasks, for ten seats; after a restart, which first lets the running attempts end, three to five seats were busy for hours. The planner's budget is now about 60 tool calls and 25 minutes (was 25 and ten) for four tasks, with the first one written after 15 calls as before; `plan_timeout_sec` is 1800 in r4-ops. Go back when fewer than 4.2 tasks an hour are filed.

**Landing order.** This change first, then the `r4 worker` part (ADR-134): this one reads old reports as before, while the old line would not see the handoff, which is no longer in the worker's closing text.

Evidence: `tests/test_autodev.py` (`test_next_attempt_continues_the_conversation_of_the_last`, `test_reviewer_never_reads_the_workers_conversation`, `test_attempt_starts_afresh_*`, `test_a_conversation_ends_after_three_turns`, `test_unfinished_work_is_kept_until_the_planner_gets_it`, `test_handoff_goes_to_the_issue_redacted_and_bounded`). The effect is measured as ADR-134's plan says, after a full day.

## Amendment (2026-12-24): sizes are estimated, and a task that does not pass is cut into steps

Maintainer, 2026-12-24: "yes proceed" to four changes proposed after task #3587, which was planned as four files, grew to 890 lines in twelve and failed ten times. Of the 141 tasks since ADR-134, those under 60 changed lines published at the first try in 87 %, those of 300 to 500 lines in 50 %, and none above 500 did.

- **D-29a. An estimate first.** The planner gives `lines` (all changed lines, tests included) and `unsure`. The line does not file a task above 300 lines, or one that changes the code of more than one of `gateway/`, `r4/` and `umrs/` (up to 60 lines it may), and tells the planner to give the steps in order with `after`. A task without an estimate is still filed.
- **D-29b. Split on evidence** (its conditions are replaced by D-29h, 2026-12-25). After three counted attempts without a pull request, or when the kept change is above 300 lines and more than twice its estimate, the task goes to the planner (D-17b). Its change so far is put on the issue, unless it holds something shaped like a credential. The steps name it with `replaces`; they are filed all together or not at all, beside the turn's `count`, and the old task is closed when each of them has its issue. A step is not split again under this rule: it gets every attempt, then a person decides.
- **D-29c. A review keeps the work.** This amends D-28b: a change that a reviewer sent back, or that was cut off, is kept until the third failure hands it to the planner. The seven reviews of #3587 named seven different faults, and its change was thrown away twice as "the same failure".
- **D-29d. Estimates are checked.** The review of the line (D-12) compares the changed lines of each published change with the estimate, and tells the planner when a quarter of them were more than twice as large.
- **D-29e. A check starts at its own repository.** A `umrs` task whose check or files start with `umrs/`, or that begins with `cd umrs`, is not filed. The check is tried first only for tasks of the parent repository (D-18a), so eight such tasks were filed on 2026-12-23; nothing they wrote could pass, and the breaker stopped the line nine times in a day.
- **D-29f. A check imports the changed code, also when it sets `PYTHONPATH` itself.** The line puts the repository's source directories (`pythonpath`) before the value the command gives. Until 2026-12-24 the command's value replaced them: task 4051 imported an old installed `umrs_protocol` and could not pass.
- **D-29g. The planner reads the other repositories at their current base.** Its work tree is the parent's and has no checkout of them. The line fetches each before a planning or diagnosing turn, and the prompt names the command that reads its base branch. On 2026-12-24 the planner asked twice for a package that UMRS `devel` already had (tasks 4170 and 4283).

Evidence: `tests/test_autodev.py` (`test_task_across_components_is_filed_only_when_small`, `test_split_that_lost_a_step_is_not_filed_in_part`, `test_split_task_is_closed_only_when_every_step_was_filed`, `test_change_a_reviewer_sends_back_again_is_kept`, `test_review_compares_sizes_with_the_estimates`, `test_check_of_another_repository_starts_at_its_own_root`). To be measured after a full day: the share of attempts that publish (75 % on 2026-12-23) and the tasks filed per hour (about 8).

## Amendment (2026-12-25): a kept change is finished, not written again

Maintainer, 2026-12-19: "please decide by yourself. the priority is to make autonomous completely, speed, accuracy". Eight tasks were blocked on 2026-12-25. One was done and approved, but its CI run had been cancelled. One needed a function that another open pull request adds. Four needed only the corrections their reviewer or the gate had named. The planner had been asked to write six of them again and passed over all six, while the files they hold made it refuse twelve other proposals in five hours. Of the tasks with a fourth attempt in the line's log, 97 of 111 were published by a later one; of those whose third attempt ended at the review or the gate, 35 of 39.

- **D-29h. Split only what never passes its check.** This replaces D-29b's two conditions. A task goes to the planner after five counted attempts without a pull request, and only when the last one did not pass the task's own check. A change that ended at the review, the gate or the commit is finished by further attempts, within `max_attempts`. Its size is no reason to split it. D-17's other rules (a false premise, a contradiction, the same tests twice, three attempts out of time) stay.
- **D-29i. Findings of the gate keep the work.** This extends D-29c to `gate_failed` and `commit_refused`. The kept change is dropped at the sixth equal outcome in a row; it was the second for the gate and the fourth for a review.
- **D-29j. A task the planner passes over does not wait.** After two planning turns that were shown a task and did not write it again, the line closes it when its premise is false (the planner may propose the work anew), and otherwise gives it its attempts back, within `auto_retries`.
- **D-19 is extended:** checks that were cancelled before any step failed are run again up to three times. No worker is asked to repair them.

Evidence: `tests/test_autodev.py` (`test_task_is_split_only_when_its_change_never_passed_its_check`, `test_size_of_a_kept_change_is_no_reason_to_split`, `test_same_failure_again_and_again_starts_the_next_attempt_empty`, `test_task_the_planner_passes_over_twice_is_closed_or_goes_on`, `test_task_passed_over_after_its_automatic_retries_waits_for_a_person`, `test_checks_that_were_only_cancelled_are_run_again_without_a_worker`). To be measured after a full day: tasks blocked for a person, and attempts per published task. The count of three comes back if tasks use more than twice as many attempts for each one published.

**2026-12-27 — [ADR-140](140-planner-owned-work-graphs.md) supersedes the exceptions, not the ordinary repair path.** D-29h's finding that a bounded review/gate repair or a completed large change should continue is retained. One `exhausted` result, or a `review_rejected` change that escapes the configured size/estimate bounds, instead sends the whole node to the planner's new work graph. D-29j does not resume that old graph unchanged after two planning turns. ADR-140 also extends D-13c with the current open graph, dependencies on existing nodes, replacement-successor inheritance and planner-assigned implementation lanes.

## Amendment (2026-12-26): leftover ssh-agents are ended

Maintainer, 2026-12-26: "swap is almost full on rccs-wk. why autodev auto clean doesn't start", and "yes" to ending such processes automatically. Swap was 100 % full. 5,126 `ssh-agent` processes of the account held 4.6 GB, one for every shell ever opened, each below the 1 MB from which D-16d names a holder. The CI runners' accounts held 3,869 more, and 528 `nginx` processes of gateway tests.

- **D-16e. One exception to D-16d.** At each cleanup interval the line ends (SIGTERM) every `ssh-agent` of its own account that is older than `[cleanup] leftover_agents_hours` (default 24; 0: never), that no running program of the account names in `SSH_AGENT_PID`, and that was not started with a socket of its own (`-a`), which is how all shells share one. To know this it reads that one variable from the environment of the account's processes; nothing of an environment is logged. A key loaded in such an agent has to be added again. Every other process stays the owner's.
- **D-16f. Crowds are named.** The swap warning also names up to three programs with ten or more processes, with the swap they hold together.
- **At the source:** CI used `webfactory/ssh-agent` v0.9.0, whose last step cannot stop the agent ("The \"file\" argument must be of type string"), so each job left one behind with the deploy key loaded; v0.10.0 stops it. The gateway test job removes its containers also when the run was cancelled.

Evidence: `tests/test_autodev.py` (`test_only_old_agents_nobody_refers_to_are_ended`, `test_leftover_agents_are_ended_at_each_cleanup`, `test_swap_watch_names_a_crowd_of_small_processes`).

---

## Amendment (2026-12-29): the supply of tasks is measured, and the breaker weighs whose failure it was

Maintainer, 2026-12-28: "check and review the works efficiency and accuracy, and capability for carrying out an autonomous development of autodev so far, then try to update for improvements." Authority for deciding without asking: the maintainer's words of 2026-12-19 ("please decide by yourself. the priority is to make autonomous completely, speed, accuracy").

**Measured** (rccs-wk `outcomes.jsonl`, `events.jsonl` and the service log, 2026-12-15 to 28; GitHub for the sample):

- 2,804 attempts on 1,542 tasks; 1,520 published; 1,454 tasks published at least once (94 %), 69 % of them at the first attempt. An attempt after the fifth publishes about one time in five and costs 2 hours of work turns for each pull request, against 0.7 at the first; all attempts after the fifth are 8 % of the work-turn hours.
- Published changes a day fell from about 200 (12-17 to 20) to 83, 59 and 39 (12-26 to 28). The work turns of those three days used 101, 52 and 41 of 240 worker-hours. The workers were not the limit: one planning seat ran about 22 hours a day, a median 28 minutes a turn, and filed 74, 46 and 36 tasks.
- 168 planned tasks were refused in those three days because an open task held their files; #4715 (71) and #4714 (32) named whole directories (`r4/src`, `r4/tests`, `src/umrs/server`, `src/umrs/api`) and waited behind other tasks, and a claim issue cost 23. The planner was told of a hold only by the refusal, one turn later. The review of the line (D-12) said nothing of this: it had no figure for idle workers or for planning.
- The breaker stopped the line twelve times in the three days (355 minutes); the diagnosing turn found no cause each time it ran. Replayed over all 2,804 attempts, the rule trips 183 times, 106 of them on a failed change and not on a fault of the line.
- `exhausted` attempts used 1,366 M tokens in four days, more than all published work (1,067 M); #4709 alone used 632 M in twelve attempts and published nothing.
- Accuracy, by an independent reading of 14 changes merged 12-25 to 28 (every fourteenth in the parent, four in UMRS; nothing was run): 13 do what their task's Acceptance says, 11 carry a test that fails on the old code, one (#4510) changes nothing real because the planner's premise was false and the review did not check it, and three have a small confirmed defect. In the same days 146 line pull requests merged in the parent and 110 were closed unmerged; five tasks repaired a red base.

**Decided:**

- **D-30a. The planner is told the holds before it plans.** The planning turn's text lists each open task that names files, with the files (at most 80 tasks, twelve paths each), except the tasks it is asked to write again. A refusal for a held file should now be rare; D-30b counts it.
- **D-30b. Planning is logged and reviewed.** Each planning turn that ran writes one event: tasks filed, proposals refused, the refusals for each holding task, and which holders are in no lane. The review (D-12) always states the worker-hours used of those available and the planning yield. Its findings name: workers busy less than half the time; a task whose hold refused five or more proposals, and whether anything will finish it; a task that used 50 M tokens or more and published nothing. These go to the review, not to the planning seat.
- **D-30c. A hold that starves planning is said, not lifted.** When an issue in no lane has cost ten refusals in 24 hours, the line writes that once on the issue, with what to do (name single files, or close it or remove the `autodev` label). The hold stays: only its owner knows whether work on the files is under way elsewhere, and two changes to one file cost more than idle workers. *Not chosen:* ignoring a directory hold above some size; the claim issues of local sessions name directories on purpose.
- **D-30d. The breaker weighs whose failure it was.** A fault of the line (D-18c's layer `line`: the host, the endpoint, git, GitHub, a planning turn that did not run) counts whole; a failure of the work or of the task's text counts a third. `breaker_failures` and `breaker_tasks` keep their meaning for faults of the line. Replayed over the same attempts this trips 30 times, 29 on a fault of the line. A broken host that shows only as failed checks still trips, after 15 attempts and not five; D-17's rule for the same tests in several tasks and the medic's `failing` symptom see it sooner. Go back to equal weights if a day's attempts publish under 20 % for a cause the breaker would have stopped.
- **Not changed, by the figures:** `max_attempts` stays 10 (cutting it at five saves 8 % of work-turn hours the line does not lack and loses 3.5 % of the published changes); `max_parallel` stays 10 until planning fills it.

**Open, in order of what they would gain:**

1. *More than one planning seat.* Supply is the limit: 2.3 proposals a turn, 28 minutes a turn. Two seats on different areas need the proposals checked against the queue as it is when they are filed, not as it was when the turn began. Design note #4923, not a task for the line: it changes the scheduler's own state. Build it if, on two reviews in a row with fewer than ten refused proposals each, work turns still ran under half of the worker-hours (D-30b gives both figures).
2. *Premises checked by the reviewer.* #4510 passed a review that read the change and not the claim it rested on. The review seat could be asked to confirm the task's "Verify first" in the code before it reads the diff.
3. *A token sink ends sooner.* D-30b names it after the fact; a limit for one task's tokens without a publication would stop it. The maintainer set no token limits (2026-12-15), so this stays a finding.

Evidence: `tests/test_autodev.py` (`test_planning_turn_is_told_the_held_files_before_it_plans`, `test_planning_turn_logs_its_yield_and_what_each_hold_cost`, `test_issue_in_no_lane_that_starves_planning_is_told_once`, `test_review_says_that_the_workers_wait_for_tasks_and_which_hold_is_why`, `test_review_names_a_task_that_used_many_tokens_and_published_nothing`, `test_failures_of_the_work_trip_the_breaker_a_third_as_fast`, `test_faults_of_the_line_and_failures_of_the_work_add_up`).

---

## Amendment (2026-12-29, later): the three open points of the review are built

Maintainer, 2026-12-29, on the open list of the amendment above: "keep working for the openning works".

- **D-31a. The reviewer checks the premise first.** Before it judges the change, the review seat checks the task's main claim about the code as it was before the task's commits. When the code already did what the task asks, or what the task names does not exist, it rejects with a finding that starts "The task's premise is false:". The line treats that as it treats a contradiction (D-17): the task goes to the planner at once, is closed when the planner does not write it again, and the failure is counted for the layer `planning`. The reviewer is also told that a test which only observes the change itself (it counts calls of a new private function) shows nothing. Reason: #4510 was merged with a branch that repeated a call the code already made.
- **D-31b. A task that only uses tokens is cut into steps.** `task_tokens_m` (default 200; 0: off): when the attempts of a task since its last pull request have used that many million tokens, the planner writes it again in smaller steps (D-29h's way, with the change so far). Not a step of a task written again, and not the fix of an open pull request. It is no budget of the line: the maintainer set none (2026-12-15), and none is added. Of 1,454 tasks that published in the first two weeks, three had used 200 M tokens before; the three tasks that never published and passed it used 498 M more than it.
- **D-31c. More than one planning seat.** `plan_seats` (default 1). Each seat after the first plans one repository other than the queue's (in the order of their names) and nothing else: it writes no task again and rebuilds no graph. The first seat is told to leave those repositories to them, except for a task it is asked to write again. A proposal outside a seat's area is dropped and said to that seat at its next turn. Each seat has its own interval, its own record of refusals and its own turn names (`ad-plan-<repository>-…`); the planning token limit counts them all; a restart waits for all of them. Two turns side by side therefore never propose the same files, and nothing has to be checked again when a plan is filed. *Not chosen:* several seats on one repository, which need that second check and a rule for who writes a task again.
- **Setting it:** `plan_seats = 2` in the operations configuration gives UMRS a seat of its own. Go back to 1 if, over two days, the second seat files fewer than five tasks a day, or if its tasks publish at under half the rate of the first seat's.

This closes the open points 1 to 3 of the amendment above; design note #4923 is closed with it.

Evidence: `tests/test_autodev.py` (`test_reviewer_naming_a_false_premise_stops_the_task_at_once`, `test_reviewer_checks_the_premise_before_the_change`, `test_task_that_used_its_tokens_without_a_pull_request_is_cut_into_steps`, `test_token_stop_spares_steps_published_tasks_and_a_line_without_the_limit`, `test_each_planning_seat_keeps_to_its_own_repositories`, `test_each_planning_seat_has_its_own_names_and_is_told_its_area`, `test_second_planning_seat_runs_beside_the_first_and_plans_the_other_repository`, `test_one_planning_seat_starts_no_second_turn`, `test_second_seat_that_did_not_run_counts_for_the_breaker_and_is_tried_again`).

- **D-31d. The worker writes early (2026-12-29).** Its instructions now say: read what the task names (about 15 tool calls), write a first version of the change and its test, run the check, correct from what it reports; search a large file for the task's names instead of reading it whole. In the first two weeks 51 of the 142 turns that ran out of time or tool rounds had written nothing, for 2,203 M tokens; the first turn on #4922 (two new files) read for 45 minutes and 245 tool calls until the no-change stop ended it. The planner has had the same rule since D-28e. Look again if the share of first attempts that publish (69 %) falls: a worker that writes before it understands fails its check more often. Evidence: `test_worker_is_told_to_write_early`.

- **D-31e. The reviewer is told where the task began (2026-12-29).** D-31a named `HEAD~1` as the code before the task. That holds for a first attempt and for one that starts again from the base with its kept change. An attempt that continues an open pull request starts at that branch: `HEAD~1` then holds the task's own published commits, and the reviewer found the work "already done". Measured on 2026-12-28: #4883 (attempt 9) and #4932 (attempt 3) were refused for a premise that was true and blocked; the fixes of their red checks (the regenerated agent contract of UMRS #513, the legacy logs test of UMRS #517) were kept on the host and never pushed. Now the line names the commit itself: the merge base of the reviewed commit and the remote base branch, in a section "The code before this task" of the review text; when commits of the task lie between the two, the text says that they are the task's own work, that `git diff <commit> HEAD` is the whole change to judge, and that a test an earlier commit holds is not missing. *Not chosen:* dropping the premise check for such attempts; a task whose work another pull request merged meanwhile is still found, since the merge base then holds it. Evidence: `test_reviewer_of_a_continued_pull_request_is_told_where_the_task_began` (fails on the old code), `test_reviewer_without_a_known_start_is_told_nothing_about_it`.

- **D-31f. A turn is given the record of a stopped task; it does not read GitHub (2026-12-29).** A planning turn was told to read each task it writes again with `gh issue view <number> --comments`, and the worker of a replacement step was told that the replaced issue "holds the reviews and the change so far". Both run in the worker sandbox, which hides the GitHub login on purpose (`r4/src/r4/companion/sandbox/policy.py`, `.config/gh`). Checked on rccs-wk: `gh auth status` is logged in for the line's user, and in the planning turn `ad-plan-20261229-072110` three `gh issue view` calls each ended with "To get started with GitHub CLI, please run: gh auth login" (exit 4); the tasks #4940 and #4932 were written again with "gh is unauthenticated" under "The planner is unsure about". The login stays out of the sandbox: a turn reads issue text that anyone with write access, and every earlier agent, has shaped. Instead the supervisor, which reads the issues anyway, puts the record into the turn's text (`tasks.record`): the last result with its findings whole, why the task was stopped, what a person wrote, the change so far (the `kept-work` note), each bounded and redacted, named a record and not instructions. The planner gets it with the task's own text for up to six tasks to write again; the worker of a task with `replaces` gets the record of that task. A comment with which the line closed an issue is no longer a maintainer's note (the line and its maintainer share a login here). *Not chosen:* a read-only token in the sandbox, or `.config/gh` taken off the policy's list. Evidence: `test_record_of_a_stopped_task_holds_its_review_its_stop_its_notes_and_its_change`, `test_record_cuts_a_long_change_and_closes_its_fence`, `test_record_keeps_the_findings_of_a_result_with_a_long_list_of_files`, `test_worker_of_a_replacement_step_is_given_the_record_of_the_task_it_replaces`, `test_replacement_task_does_not_send_its_worker_to_github`, `test_what_the_line_wrote_when_it_closed_an_issue_is_not_a_persons_note`, `test_first_no_change_is_rewritten_without_a_second_attempt`.
  - *After an independent review of the change (same day):* a planning turn is asked to write again only the six oldest such tasks, the ones whose record it is shown, and the others wait for the next turn instead of counting as passed over; a text that is cut ends at a line and closes the code block it was cut in, whatever its fence; a cut change names all its files first, and the worker of one step is shown 40,000 characters of it against the planner's 10,000 for each task; a change kept before the last attempt is not shown as the change so far; a worker whose predecessor's record could not be read is told so. Evidence: `test_planning_turn_is_asked_only_for_tasks_whose_record_it_is_shown`, `test_cut_closes_the_code_block_it_cuts_whatever_its_fence`, `test_record_of_a_long_change_names_all_its_files`, `test_record_shows_no_change_that_was_kept_before_the_last_attempt`, `test_worker_of_a_replacement_step_is_told_when_no_record_could_be_read`.

- **D-31g. The agent's scratch in the work tree is not part of the change (2026-12-29).** The pipeline took the files of a change from the worker's report as they came; only the kept-work code left out the agent's own records (names beginning `.r4` or `autodev-`). The worker of #5096 pointed pytest's temporary directory at `.r4-tmp-5096/` in its work tree: 306 files were counted (2,121 lines), committed for the review, refused as leftovers, and the size rule then sent the task to be cut into steps. One rule now (`carry.scratch`) for both places; the size and the screen of such a change are taken from the tree, not from the worker's patch. No tracked file of either repository begins that way. Evidence: `test_scratch_of_the_agent_in_the_work_tree_is_not_part_of_the_change`.

- **D-31h. A plan does not write again a task that stopped waiting (2026-12-29).** A planning turn takes about half an hour; what it was asked to write again is fixed when it starts. #5007 was retried by a person at 03:55Z and its attempt ran from 04:10Z; a turn begun before that filed #5071 to #5073 at 04:17Z and closed #5007 as written again. The attempt published UMRS #583, which then belonged to no open task (the line calls such a pull request left over and leaves it to a person), while the steps began the same work a second time. When a plan is filed, the replacements of a task that no longer carries the rewrite label in the tick's snapshot are dropped, and that task is neither closed nor counted as passed over. Evidence: `test_task_retried_while_the_planning_turn_ran_is_not_written_again`.

- **D-31i. A change whose review did not run is kept (2026-12-29).** The kept change of a task is thrown away when the same failure comes twice running, on the reading that the change is then the problem; failures that say nothing against the work (out of time, sent back by a review, findings of the gate) are exempt up to six. "The review did not run" was not among them. #4883: the change of attempt 13 had passed its check and the gate; its review ended in a gateway error (502), the review of attempt 14 used 57 minutes without a verdict, and the change was dropped, so that attempt 15 began from the pull request's older state. `reviewer_not_run` is now kept like the others. Evidence: `test_change_whose_review_did_not_run_twice_is_kept`.

- **D-31j. A wrong detail in a task's text is not a false premise (2026-12-29).** A reviewer finding that starts "The task's premise is false:" stops a task at once (2026-12-25, after #4510 repeated a call the code already made). On 2026-12-29 nine tasks were stopped that way while the fault their Goal names was real and, in most, the change was written: the text named a function or a test that has another name (#5096, #5238, #5223), a parameter that does not exist (#5219), a wrong number (#5240), a wrong statement about nearby code (#5234), or one of two halves was done already (#5223). Each cost a planning turn or a person. The reviewer's first step now separates the two: the premise is false only when everything the Goal asks for is done, or the code it wants changed does not exist under any name, and only with the file and line seen; otherwise the task stands, each wrong detail is named in a finding that starts "The task's text is wrong:" and rejects nothing by itself, a line of Acceptance the real code cannot meet does not bind (a change that fakes it is rejected), a done part is not done again (only its existing test may get the name the task's check runs), and a Goal that needs what "Must not change" forbids is a contradiction. The worker is told the same and to report `done` with the details under its findings; the planning agent is told that such a finding names what to correct when it writes a task again. A missing test is not a missing behaviour unless the Goal asks for the test, so done work is still not done twice. After an independent review (two reviewers and a verifier; today's ten cases replayed against the text): the first wording left #5219 and #5223 worse off and is replaced. Evidence: `test_wrong_detail_in_a_tasks_text_is_not_a_false_premise`. What it does to real reviews is to be read from the line's next days, not from the test.

---

## Amendment (2027-01-01): the planner is held to what the alpha lacks

The maintainer, 2027-01-01: "please proceed with your recommendation for achieving the alpha version much quicker."

**Measured.** From 2026-12-19 to 2027-01-01 the line merged about 1,800 pull requests and no gap row became Implemented. Of those opened since 2026-12-25, 119 named a row that was already Implemented and 309 a catalogue feature (`F-nn`) the alpha does not count. In a random sample of 28 merged pull requests, 5 were substantial, 13 minor and 10 negligible (the reviewers' judgement). Two live defects came from a validator tested only with fixtures written by hand: r4 refused every UMRS export that names a contributor or an embedding model.

- **D-32a. The missing pieces are a list, and the line enforces it.** `docs/development/alpha-remaining.json` has one entry for each row that is not Implemented: what it waits for (`code`, `decision`, `live`) and, for code, slices with an id, a repository and a "done when". A planning turn may file tasks that name a slice, and one other task (`tools/autodev/course.py`). A task may carry the id of a row that waits for no code only when it names, in `defect`, who hits the problem today. Tasks written again are exempt. An absent or unreadable list switches the rule off. This replaces "at least half of the tasks carry a row id" (the objectives file, "Keep the mix"), which was a sentence in a prompt. A test holds the list to the gap analysis: a row that changes status changes its entry in the same commit.
- **D-32b. The progress report says what the open rows wait for:** code, a decision or live steps, by name.
- **D-32c. Complexity is measured before the reviewer starts.** Of 67 gate failures in the day before, 31 were the complexity ratchet. The worker is given the command, and the pipeline runs it on the changed files before it spends a reviewing turn. Only the check's own "no" stops the attempt there; the full gate is unchanged.
- **D-32d. Real producers, real callers.** The worker builds test input from the program that writes it and names the caller of new code; the reviewer compares the shape with that program.

**Judge it by:** slices merged and rows that change status in a week, and the share of `gate_failed`. If the queue stays under `queue_low_water` for a day while slices are open, raise `OTHERS` in `course.py` before adding anything else.
