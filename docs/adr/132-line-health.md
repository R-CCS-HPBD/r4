# ADR-132: The development line finds, diagnoses and reports its own faults

**Status:** Accepted (2026-12-20, maintainer: "this kind of problem detection/analysis/diagnose/assessment should be done automatically by autodev. is it possible?", with the line's design delegated on 2026-12-19: "please decide by yourself. the priority is to make autonomous completely, speed, accuracy"). Stage 1 built with this record; stages 2 and 3 built the same day (2026-12-20, maintainer: "proceeed"), with D-4's configuration remedy posted, not yet opened as a pull request.
**Date:** 2026-12-20
**Amended by:** ADR-133 (2026-12-22: a medic outside the line's process checks it, diagnoses and acts within bounds).
**Relates to:** ADR-126 (the unattended development line: D-12 its daily review, D-21 a red base is repaired, the breaker); ADR-127 (lessons from the line); ADR-130 (merge train, its D-10 numbers).

## Context

On 2026-12-20, between 23:00 and 03:00 UTC, a person found four faults of the line by reading GitHub, the line's journal on the host and CI logs, and repaired each:

1. Every merge train ended red. A guard test was not updated with the change that broke it (#2662), and one member (#2616) failed on the base; after a red train the line went to trains of one, but the first member that passed ended that mode, and the culprit rode the next train of four three times (#2676, #2690, #2696).
2. Pull requests were opened faster than they landed (about 10 against 2 an hour), until the line stopped starting work at `max_open_prs`.
3. After a restart the line retried every blocked task; five failures of those in a row paused it through the breaker (#2706).
4. A host service of the account (`r4-watchdog-ci-backyard`) had failed at every run since UMRS moved.

Each fault showed in numbers the line had or could read. Its daily review (ADR-126 D-12, `retro.py`) sums attempt outcomes once a day; it does not see trains, merges, starts, breaker pauses or host services, and it is too slow for a fault that stops landing within an hour.

## Decision

- **D-1. Watch (stage 1, no model call).** The line records the events its review does not keep (a train ended and why, a merge, a breaker pause, a start) in `events.jsonl` in its state directory, and every `health_interval_min` (15) checks fixed rules over them and over the line as it stands: red trains in a row, publishing ahead of merging near the open pull request cap, ready tasks waiting at the cap, breaker pauses and starts in a day, failed systemd user units, the review's host findings (inodes, swap), and (added 2026-12-20, after two tasks to be written again had waited since the day before) a task blocked for a day. Rules are code (`tools/autodev/health.py`), each with a test.
- **D-2. Report.** A symptom seen at two checks in a row is reported on one standing issue labelled `autodev:health` (and `needs-maintainer`, never a task); a changed set adds a comment; the issue is closed when none is left. The state is a file: a restart neither reports again nor forgets.
- **D-3. Diagnose (stage 2).** A symptom that stays for two more checks starts one diagnosis turn of the line's model, read-only: it gets the symptom, the events and journal lines around it, the line's configuration and its own code, and answers in a fixed form: cause, evidence (log lines, runs, code lines), and remedy with its class. At most one turn per symptom per day.
- **D-4. Act by class (stage 3).** A fault in the line's code or a test becomes at most two tasks labelled `autodev:priority`, tried on the unchanged base like a plan's, built and reviewed like any other. A fix to another file lands through the train; a fix to `tools/autodev/` is a protected path (ADR-126): its pull request waits for a person, so the line never merges a change to itself unseen. A configuration change is posted on the health issue as the exact change of `ops/autodev/config.toml` (as built: the line opening that pull request itself is a later wave). A host fault, a credential or anything outside the repositories becomes the exact command for the maintainer on the health issue (AGENTS rule 6); the line never edits the host.
- **D-5. Measured.** A remedy that does not clear its symptom within a day is named on the health issue as not working, and its symptom is diagnosed again with that fact.

## Consequences

- A fault like those of 2026-12-20 is on an issue within 30 minutes, with the numbers, instead of waiting for a person to look.
- The health check costs one snapshot of the queue every 15 minutes and no model call; the diagnosis costs at most one turn per symptom per day.
- The rules know only the faults seen so far; a new kind of fault shows first as a symptom with no rule. The daily review and the planning seat remain the place where such a rule is proposed.

## As built (2026-12-20)

- Stage 2: `planner.diagnose` runs the planning seat with `prompts/doctor.md` in a throwaway work tree (the planning turn and it share `planner._turn`); it gets the symptom, the day's events, the end of the line's journal (`journalctl --user -u autodev`, redacted) and an earlier cause (D-5). `health.due` starts one when a reported symptom has lasted 30 minutes and was not diagnosed in the last day; one runs at a time; a turn that did not run is tried at the next check.
- Stage 3: the diagnosis is a comment on the health issue (cause, evidence, remedy); a `code` remedy's tasks are filed first with `autodev:priority`; a `host` remedy is the command for the maintainer; the line runs none.
- Not yet measured live: whether the planning seat's sandbox reaches `gh` for the read-only looks the prompt allows.

## Evidence

`tests/test_autodev.py`: `test_each_health_rule_names_its_symptom_and_a_quiet_line_has_none`, `test_failed_units_are_read_from_systemd_and_none_without_it`, `test_a_symptom_is_reported_at_its_second_check_and_the_issue_closed_when_gone`, `test_the_line_records_train_endings_merges_and_breaker_pauses`; stages 2 and 3: `test_a_lasting_symptom_is_diagnosed_once_a_day_and_its_repair_filed_first`, `test_a_diagnosis_that_did_not_run_is_tried_at_the_next_check`, `test_a_host_remedy_is_the_maintainers_command_and_files_no_task`, `test_a_symptom_that_stays_after_its_diagnosis_is_given_the_earlier_cause`, `test_the_diagnosing_turn_files_tasks_only_for_a_code_remedy`. The blocked-task rule: `test_a_task_blocked_for_a_day_is_a_symptom_that_names_who_it_waits_for`, `test_the_line_keeps_since_when_each_task_is_blocked_across_restarts`, `test_the_health_check_reports_a_task_blocked_since_yesterday`.
