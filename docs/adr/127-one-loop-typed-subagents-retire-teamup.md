# ADR-127: One loop with typed sub-agents; the VibeCodeHPC team session retires

**Status:** Accepted (2026-12-15, maintainer merged pull request 1160; written by the agent on the maintainer's request; S1 configured on the host, S2 filed as task 1162, nothing else built; S2 and S3 built since, see the note before Slices)
**Date:** 2026-12-15
**Relates to:**
- [ADR-092](092-team-plans-declarative-orchestration.md): team plans. Kept, and made the only way to run a team (D-5).
- [ADR-072](072-one-team-seam-research-roles.md), [ADR-020](020-team-engine-spi.md): one team seam; the native engine over `teamup` is today's default. D-5 changes what the `hpc` crew compiles into.
- [ADR-120](120-r4-worker-command.md): `r4 worker`. D-3 and D-4 change what one worker turn sends to the model.
- [ADR-108](108-level-hierarchy-worktrees-umrs-scopes.md): the one worktree mechanism. D-2 uses it for a writing sub-agent.
- [ADR-126](126-unattended-development-line.md): the development line, whose records supplied the measurements below.
- Gap rows D-29 (multi-agent team-up) and D-28 (context control).

## Context

Verified 2026-12-15 at parent `fb0c5e476`.

**The request** (maintainer, 2026-12-15): "our current teamup logic in r4 is coming from VibeCodeHPC project, which is one generation older. please aggressively apply what the others do into r4 teamup logic."

**What "the others" do** (Claude Code, Codex, and the published accounts of multi-agent coding systems, read the same day):
1. One main loop does the work. It is not a cast of standing roles.
2. A sub-agent exists to keep something out of the main loop's context (a search, a review) or to run in parallel. It starts with an empty context and a written brief, has a named type with its own tools and model, and returns a short result. Agents do not talk to each other.
3. Two agents that write at the same time each get their own work tree.
4. A review runs in a fresh context, after the mechanical checks, and reports only what it would block on.
5. Tools and skills are loaded when needed. The start of every prompt is stable so the server can reuse it; long sessions are compacted.
6. A fan-out over many items is a script or a declared plan, not a conversation.

**What r4 has.**

| Mechanism | Where | Against the list above |
|---|---|---|
| Team plans | `r4/src/r4/teams/plan/`, `r4-contracts/.../team_engine/plan.py` | Matches 6. Agents pass data, never messages; reducers are code; every turn goes through one governed broker; optional work tree per agent with approved merge-back. |
| Background sub-agents | `companion/agent.py` (`async_agent_spawn`, `_new_subagent`), `async_agents.py`, `subagent_budget.py` | Half of 2: fresh context, result returned as a notification, depth 2, at most 4 running. But **the child gets no tools** (`_async_agent_spawn_exec` passes none), one fixed prompt ("You are a sub-agent. Be concise. Return only results."), always the `fast` model role unless the caller names a model, and no work tree. |
| Contract review | `companion/sprint_review.py` | Matches 4 in shape (fresh context, read and run tools only). Runs on the sub-agent model, not a chosen reviewing model. |
| `r4 worker` | `r4/src/r4/workers.py` | One headless turn in a work tree, measured. Sends the full companion prompt (about 14 thousand characters) and the whole tool catalogue. |
| **Teamup session** | `r4/src/r4/teamup/` (about 3,500 lines) | **The older generation.** Four standing roles PM, SE, PG, CD (`roles.py`); every role speaks every round (`session.py`); hand-offs through a shared `ChangeLog.md` that each role is told to read (`comms.py`); one extra model call rewrites the role prompts (`prompt_tailor.py`). Still the `hpc` crew (`teams/crews.py`: "the teamup session, not a template") and what `r4 teamup` / `r4 team` start. |

**What every model call carries.** `tool_selection.py` sends the whole catalogue ("~125 schemas, ~19k tokens") unless the model's window is 32 thousand tokens or less. No request carries a caching hint (`cache_control`, `prompt_cache_key`: no match in `r4/src`, `r4-contracts/src`, `packages/`). r4 has a short profile for unattended terminal work (`R4_AGENT_PROFILE=terminal`, `agent_profile.py`: a short prompt and 14 tools), documented as an ablation and used by nothing.

**Measured on the development line, 2026-12-15** (`r4 worker` on `kimi-k3.1-pro`, records on the workstation): 62 to 84 thousand prompt tokens per model call, of which about 25 to 30 thousand are there before any work; 99% of all tokens are prompt re-sent. A 26-line change cost 0.75 million tokens to review.

## Decision

**D-1. One loop is the default; a team is a declared plan.** The lead session does the work itself. It delegates for two reasons only: to keep bulk out of its context, or to run independent pieces at once. There are no standing roles and no agent-to-agent messages anywhere in r4.

**D-2. Sub-agents have types.** A type is data: a name, a brief the lead must fill in, a tool set, a model role, a result limit. Three ship first.

| Type | Tools | Model role | For |
|---|---|---|---|
| `explore` | read, search, list | `fast` | finding and reading; returns findings with paths |
| `review` | read, search, run | `review` (new role; falls back to the session's model) | judging a change against a contract; returns only blocking findings, each with a file and line |
| `work` | the worker's tools | the session's model | one bounded change, **in a work tree of its own** (ADR-108), returned as a measured patch like `r4 worker`'s report |

`async_agent_spawn` gains `type` (default `explore`). A sub-agent without tools, as today, is no longer a case. The limits stay (depth 2, 32 in total, 4 running). `build_contract_review` becomes a `review` sub-agent.

**D-3. `r4 worker` and every sub-agent use a short prompt and only their tools.** The terminal profile stops being an ablation: it is what a headless coding turn gets (`r4 worker run`, type `work`). Interactive sessions keep the full prompt.

**D-4. The catalogue is not sent whole.** For any window size the model gets the core tools plus the families the turn needs (today's `family` strategy), and one tool to ask for more by name. The order of the prompt is fixed so that its start is identical from call to call, and the endpoint's reuse of it is measured and reported in the usage record. A provider hint is sent where the provider has one.

*Amended 2026-12-25.* A family matches words of the task, and a run's standing instructions are not in the task's words: a worker is told to check its change, and `shell_exec` was sent only when the task said "shell". The code that writes such instructions now declares the tools they rely on (`ResearchCompanion.needed_tools`), and selection keeps those: `workers.RULES_TOOLS` for `r4 worker`, `CODING_TOOLS` for `r4 -p` in autopilot (`--yolo` or `--mode autopilot`) and team roles, the tools named by the plan or the recipe for their agents. The declaration only selects: a denied, refused or absent tool stays that. Measured on four tasks (fix, test, document, refactor), it adds 2 schemas (`shell_exec`, `apply_patch`; about 480 tokens at 4 characters each) to a worker's request and 4 (also `file_edit`, `file_write`; about 770) to that of an autopilot `r4 -p`.

**D-5. The teamup session retires.** `hpc` becomes a plan template like the other crews: explore the code and the machine, propose candidates, build and measure each in its own work tree, a reducer in code picks by the measured number, the lead reports. What is domain knowledge stays and becomes tools or data for that template: the hardware profiles (`hardware.py`) and the record of the best result (`sota.py`). What is machinery goes: the four roles, the all-roles-every-round loop, `ChangeLog.md` hand-offs and the generated scaffold, `prompt_tailor`. `r4 teamup start` runs the template; `r4 team` stops being an alias for an HPC session. The engine plugin interface (ADR-020) is unchanged; the native engine loses its teamup adapter (`teams/native.py`) last.

**D-6. Nothing here adds a scheduler, a job store or a second engine.** Types are prompt and tool data on the existing sub-agent path; the plan engine is the only orchestrator.

**Note 2026-12-25 (S3 built).** One review mechanism: `build_contract_review` starts a `review` sub-agent with that type's prompt, tools and model. Its own tool list was the same five tools as the type's and is gone; the contract rubric stays its task text.

- *Model.* A model named in the call, else `R4_REVIEW_MODEL`, else the model of the session that leads (also for a review started by an `explore` child on the `fast` role). Never `fast`. The role is the client's own and is not in `service_roles.ROLES`, which lists what a front advertises.
- *Findings.* Each carries `file` and `line`; both are null where there is no place to name, as for a check that does not run.
- *A `fail` without a located finding stays `fail`.* It is recorded as such, and the author is told that nothing names a file and to reproduce the failure first. A `pass` that lists a blocking finding is read as `fail`; any other verdict is `error`, never a pass. A placeholder (`none`, `n/a`) is no finding.
- *Tools.* A typed child takes its tools from what the lead's turn may use, before family selection, and family selection does not run on the child: its type is the selection. Before this, `shell_exec` was dropped unless a task said `shell`, so a review could run no check. A tool the turn refuses (plan mode, a skill's limit) is not handed on.

Not done: the live review (the maintainer's step).

## Slices

| Slice | What | Design change | Proof |
|---|---|---|---|
| S1 | The line asks for the terminal profile (configuration only, off by default; `agent_profile` in pull request 1159) | none | prompt tokens per call and tasks completed, before and after, from the line's records |
| S2 | Sub-agent types; `explore` gets read tools; `async_agent_spawn(type=…)` | D-2 | a child can read a file; the tests that pin "no tools" change with a dated note |
| S3 | `review` type and role; `build_contract_review` on it; findings need a file and line | D-2 | review tests; one live review. **Built 2026-12-25, live review open** |
| S4 | `r4 worker run` on the short profile by default (`--profile full` to opt out) | D-3 | worker tests; S1's measurement decides whether this slice runs |
| S5 | Catalogue by family for every window, a tool to ask for more; prefix reuse measured | D-4 | tokens per call in the usage record; no loss on the agent benchmark |
| S6 | `work` type in a work tree | D-2 | patch report equals `r4 worker`'s for the same task |
| S7 | `hpc` as a plan template; hardware and best-result as tools | D-5 | the HPC walkthrough on the template |
| S8 | Remove `r4/src/r4/teamup/` session, roles, comms, tailor; CLI and docs follow | D-5 | no import of the removed modules; D-29 row updated |

S2 to S6 are small enough for the development line; S7 and S8 want a maintainer-led wave. Nothing after S1 starts before this ADR is accepted.

## What the development line's first day showed (2026-12-15)

Maintainer, 2026-12-15: "this autodev setup experience will be reflected to r4's research loop/teamup implementation as well." The line (ADR-126) ran about 120 worker and reviewer turns that day. What follows was measured there. Whether r4's loop and team plans already do each item has **not** been checked against the code: each is a question for the slice that touches it, not a claim about r4.

| Seen on the line | What it asks of the loop and of team plans |
|---|---|
| 23 of 46 attempts failed their check while the agent ran it inside its own turn (nested sandbox, a second gate run). With the host running it, a task that had failed its check seven times was published on the next attempt; only two attempts had ended on that code when this was written | The check that decides "done" is run by the host of the turn, outside the agent's sandbox, with the same command every time |
| Turns cut by a time limit or a dropped connection lost up to 850 written lines until work was kept | A stopped child's work tree survives and the next child continues from it; a failure that repeats on kept work drops it |
| A dropped endpoint, a moved base branch and a reviewer that did not finish were counted as the task's failures and blocked tasks | Faults of the machinery and faults of the work are different outcomes, and only the second counts against a task |
| A retry with only "it failed" repeated the failure; with the check's output and the reviewer's file-and-line findings it usually passed next | A retry gets the failing output and the findings, not a summary of them |
| The terminal profile roughly halved tokens per tool call (estimate, S1) | S4 stands; measure before changing the default |
| One model took 24 to 54 s per call with six turns on it | Children can be spread over models; the reviewer need not be the author's model |
| Tasks over about 150 lines or 6 files were the ones that timed out or were rejected for scope | A plan's steps are bounded in size before they start, and a step names its files |
| Nobody saw what an attempt did until each ended with a short account of the steps passed | Every child ends with the same short account: steps passed, where it stopped, what is kept |
| Each fix to the line came from someone reading the records by hand | A long loop keeps a log of its children's outcomes and states what dominates (ADR-126 D-12) |
| *(2026-12-21)* Told only how large a task may be, the planner cut naming work into one task per phrase: 24 of 200 merged changes were at most ten lines, each with a full work turn, review and CI run | A child's work unit has a floor as well as a ceiling: edits of one kind are one unit, and the loop's review says when its published changes are mostly slivers |

These do not add slices yet. S3 (review type) and S6 (`work` type in a work tree) are the slices where the first four rows are decided; whoever takes them reads this table first.

## What two weeks of the development line showed (2026-12-29)

Maintainer, 2026-12-28, asking for a review of the line: "this will be reflected for r4's research loop (i.e. user's research need to be carried out autonomously in teamming up manner like this but without github)". The figures are in ADR-126's amendment of 2026-12-29. The right column was checked against r4's code on 2026-12-29 by search (`r4/src/r4/`), not by running it; "not found" means the search found no code for it.

| Seen on the line (2,804 attempts, 1,542 tasks, 14 days) | What it asks of the loop | In r4 today |
|---|---|---|
| The workers were a fifth busy for three days: one planning seat filed 36 to 74 tasks a day for ten workers. Nothing reported it | The loop measures the supply of steps, not only their outcomes: workers idle, steps planned an hour, proposals refused and why | Not found. Plan budgets exist (`max_agents`, `max_wallclock_sec`, `max_tokens`); no figure for waiting workers |
| 168 planned tasks were refused for files another task held; the planner learned of a hold only from the refusal | Whoever plans is shown what is held before planning. A hold that nothing will finish is said to its owner | Partly: a step can run in its own work tree or copy (`teams/plan/run.py`); steps name no files, so nothing can be shown |
| The breaker stopped a working line 106 times on failed changes; weighted by whose failure it was, 30 stops remain, 29 for the machinery | A stop for repeated failure asks whose failure it was: the machinery's counts whole, the work's much less | A count of failures in a row ends a loop (`research_loop/state.py`, `is_exhausted`); the code under `runtime/` that runs `r4 project loop` does not read it, and no code sorts a failure by layer |
| 94 % of tasks published, 69 % at the first attempt; after the fifth attempt one in five. A task cut into smaller steps starts again at the first-attempt rate | A step has an attempt limit, and a step that keeps failing its own check goes back to planning to be cut smaller, with its work so far | Partly: `r4 worker run --continue` goes on from kept work; plan steps have no attempt limit and are not cut again (`teams/plan/journal.py` keeps no retry state) |
| One change in 14 read independently did nothing real: the planner's premise was false, the test spied on a private method, the review passed it | The reviewer checks the step's premise in the material before it reads the result; "the check passed" is not "the claim is true". In research the premise is a claim about data or literature, so this matters more there | Partly: a `review` sub-agent type on its own model exists (`companion/subagent_types.py`), and the loop's decision is made by code from the reviewer's verdict; what the reviewer must check first is not fixed |
| One task used 632 M tokens in twelve attempts and published nothing; `exhausted` turns used more tokens than all published work | A step's cost without a result is counted across its attempts, and a limit ends it; a limit for one turn does not see this | Not found across attempts; limits for one turn and one plan exist |
| Every improvement of these two weeks came from a record of each attempt (`outcomes.jsonl`: task, attempt, outcome, layer, seconds, calls, tokens, lines) and a review by fixed rules twice a day | The loop writes one such record for each child turn and states its findings by fixed rules, for the user and for its own planner | Partly: `journal.jsonl`, `reviews.jsonl` and the worker's `report.json` hold the facts; no review by rule reads them |
| A separate watcher (ADR-132, ADR-133) restarted, resumed or filed a repair nine times when the line itself could not | A long loop has a watcher outside it with a short list of allowed actions | Not found (`r4 doctor` checks the installation) |

What carries over without GitHub: the issue queue becomes the loop's plan in UMRS (no second job store in `r4/`, CONSTITUTION ownership table), labels become step states, a pull request becomes a step's result waiting for review, the merge train becomes the publication step. The rules themselves do not read GitHub: the outcome and its layer (`tools/autodev/pipeline.py`, `retro.py`), the breaker, the rules for kept work (`carry.py`), the overlap of held files (`tasks.py`), the review by thresholds (`retro.py`) and the medic's symptoms and bounded actions (`medic.py`).

Two findings about r4 from the same search, for the slice that touches them: `work`, the third sub-agent type of D-2, is not in `companion/subagent_types.py` (S6 is open); and `--runtime local` keeps loop and iteration tables of its own (`runtime/local.py`), which the ownership table has to allow or S7 has to remove.

These rows add no slices. The first four belong to S6 and S7; the review by rule of a plan run's records is small enough for the development line and is filed there (#4922).

## Consequences

- Fewer tokens per call for unattended work; the size of the saving is unknown until S1 is measured.
- Sub-agents become useful (they can read), and the lead's context stays smaller.
- One team mechanism instead of two. About 3,500 lines and their tests leave with S8.
- Anyone who uses `r4 teamup` for HPC tuning gets a different run: a plan with measured candidates instead of a four-role conversation. The walkthrough in S7 is the check that it is not worse.
- The short profile has only been used as an ablation; a headless task that needs a tool outside its 14 will fail until D-4's "ask for more" exists. This is why S1 measures before S4 changes a default.

## Alternatives Considered

- **Keep the roles and give them better prompts.** The cost is structural: every role speaks every round and reads a shared file, whatever the prompts say.
- **Peer agents that message each other** (a bus between sub-agents). None of the systems read does this for coding; the session bus (ADR-114) stays between one person's lead sessions.
- **Drop team plans too and keep only sub-agents.** Plans are r4's equivalent of a scripted fan-out, already built and tested, and the part that matches current practice best.
- **A model call to choose tools per turn.** Adds a call to save tokens; the keyword families already exist and cost nothing.

## Related

- Study of the line's records and of current practice: ledger entry 524 (`docs/development/wave-ledger.md`); entry 525 arrives with pull request 1159.
