# ADR-134: Workers that hand over, can be reached and can be continued

**Status:** Accepted (2026-12-22, maintainer: "yes" to a plan of seven items and a start on the first four: time awareness and handover, watch/stop/steer, continue after review, structured results). The `r4 worker` part is built with this record; the development line's use of it is a second change to a protected path, merged by the maintainer.
**Date:** 2026-12-22
**Amends:** [ADR-120](120-r4-worker-command.md) D-5 (its deferred "persistence and recovery": a caller may now continue a task from its record; there is still no scheduler and no automatic retry in R4) and the record contract (optional fields, version 1).
**Relates to:** [ADR-126](126-unattended-development-line.md) (the line that starts the workers), [ADR-127](127-one-loop-typed-subagents-retire-teamup.md) D-1 (no messages between agents: unchanged, see D-3).

## Context

Measured on the line's issue records, 2026-12-21 12:29 to 23:55 UTC: 81 results on 33 tasks, 59 worker-hours. 27 % of the worker time ended in a pull request, 41 % hit the 90-minute limit, 18 % was lost to infrastructure faults.

- **G-1.** A worker was not told its time limit. At the limit it was cut off in the middle of a step, and what it had learned was lost.
- **G-2.** A running worker could not be watched, corrected or ended except by killing the process, which leaves no report.
- **G-3.** Every retry was a new conversation that read the same files again. The saved session does not help: it keeps the prompt and the final answer, not the tool calls and their results.
- **G-4.** What a worker found out, what it tried and what is left were free text, cut to the last 1200 characters.

## Decision

- **D-1. The turn knows its time.** The prompt states the limit. The turn is told at 70 % and at 85 % of it, and at 95 % (at least 90 s before the end) it gets no more tools and has to answer. Turns under 2 minutes get no notice, turns under 10 minutes are not closed early. A turn closed this way is `exhausted` with the issue `time_exhausted`, apart from `rounds_exhausted` and `work_remains` (D-2). A notice never replaces the task: context trimming keeps the message that started the turn, whatever follows it.
- **D-2. A handoff.** The answer ends with a fenced `handoff` block: `state` (`done`, `partial`, `blocked`), `done`, `failed`, `remaining`, `findings`, `blockers`. It is stored bounded as `claimed.handoff`: a claim, never evidence. `partial` makes the status `exhausted`, so unfinished work is not checked and proposed as finished. No readable block is `null`; nothing is guessed from prose.
- **D-3. Reaching a running task.** `r4 worker watch`, `tell` and `stop`; `report` on a running task shows its age, its last events and the time since the last one. `tell` and `stop` append to `inbox.jsonl` in the record; the command's main thread reads it once a second and the loop hears it between two model calls, so a running tool call is not interrupted. `stop` asks for a handoff, closes the turn after 3 minutes and cancels it after 5; `stop --now` cancels at once. Either way the status is `stopped` and there is a report. The report lists every message and whether the turn read it. Once the turn has ended, `tell` and `stop` are refused: the checks run to their end. This is a channel from the caller to its worker, not between workers.
- **D-4. Continuing a task.** The record keeps the turn's messages (`conversation.json`: tool calls and results included, the system prompt not), also when the turn failed or was cut off. `r4 worker run --continue ID` puts them before a new task text. It works in the first task's worktree with the first base, so the report measures the whole change (`commits_ahead` leaves out what the caller committed in between), or in `--worktree PATH`. A worktree that was removed because nothing had changed is made again. The context budget trims old tool output as within one turn. Refused: a task that runs, a worktree any running task works in (also through a chain of continued tasks), a record without a conversation, a worktree that is gone.
- **D-5. No new trust.** The inbox and the conversation are in the record, outside the worktree, where the sandboxed turn cannot write; both are opened without following a link. The conversation holds file contents the agent read, so the record directory is readable by its owner only. Control characters in what a worker wrote are not printed, and text that cannot be encoded never costs the report.

**Landing order.** The handoff is cut out of `claimed.summary`, the only text the line read until now. The line's change therefore lands first (it reads old reports as before).

## Not decided here

One branch per feature with several workers, helpers inside a worker's turn (ADR-127 S3, S6) and lessons shared between tasks: items 5 to 7 of the plan.

## Alternatives considered

- **Reopen the saved session (`--session ID`).** Rejected: it holds no tool results (G-3), a turn given up on is never saved, and its usage totals would mix two tasks.
- **A handoff file in the worktree.** Rejected: it would be part of the measured change.
- **Signals to the process for stop.** Rejected: they carry no text and end the process before the report.

## Evidence

`r4/tests/test_worker_control.py` (clock, inbox, handoff), `r4/tests/test_worker_teamwork.py` (the commands on real git, records and threads with a stub session), the `test_a_worker_turn_*` tests in `r4/tests/test_companion/test_agent.py` (the real loop). Not yet run against a live model.
