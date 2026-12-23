# ADR-127: One loop with typed sub-agents; the VibeCodeHPC team session retires

**Status:** Accepted (2026-12-15, maintainer merged pull request 1160; written by the agent on the maintainer's request; S1 configured on the host, S2 filed as task 1162, nothing else built)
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

**D-5. The teamup session retires.** `hpc` becomes a plan template like the other crews: explore the code and the machine, propose candidates, build and measure each in its own work tree, a reducer in code picks by the measured number, the lead reports. What is domain knowledge stays and becomes tools or data for that template: the hardware profiles (`hardware.py`) and the record of the best result (`sota.py`). What is machinery goes: the four roles, the all-roles-every-round loop, `ChangeLog.md` hand-offs and the generated scaffold, `prompt_tailor`. `r4 teamup start` runs the template; `r4 team` stops being an alias for an HPC session. The engine plugin interface (ADR-020) is unchanged; the native engine loses its teamup adapter (`teams/native.py`) last.

**D-6. Nothing here adds a scheduler, a job store or a second engine.** Types are prompt and tool data on the existing sub-agent path; the plan engine is the only orchestrator.

## Slices

| Slice | What | Design change | Proof |
|---|---|---|---|
| S1 | The line asks for the terminal profile (configuration only, off by default; `agent_profile` in pull request 1159) | none | prompt tokens per call and tasks completed, before and after, from the line's records |
| S2 | Sub-agent types; `explore` gets read tools; `async_agent_spawn(type=…)` | D-2 | a child can read a file; the tests that pin "no tools" change with a dated note |
| S3 | `review` type and role; `build_contract_review` on it; findings need a file and line | D-2 | review tests; one live review |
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
