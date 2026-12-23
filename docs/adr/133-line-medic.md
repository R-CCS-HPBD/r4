# ADR-133: The line's medic checks, diagnoses and repairs the line from outside

**Status:** Accepted (2026-12-22, maintainer: "please create another method on rccs-wk which check line stuck or any issues and automatically diagnose and resolve using LLM", with the line's design delegated on 2026-12-19: "please decide by yourself. the priority is to make autonomous completely, speed, accuracy"). Built with this record; installed when the maintainer adds the timer from the operations repository.
**Date:** 2026-12-22
**Amends:** ADR-132 (the line's health): its checks stay; this adds a check that runs outside the line and acts within bounds.
**Relates to:** ADR-126 (the unattended development line, its breaker and its PAUSE file); ADR-107 (code and configuration split: the unit files live in the operations repository).

## Context

ADR-132 lets the line state its own symptoms by fixed rules and diagnose a lasting one with one read-only turn. On the night of 2026-12-21/22 a person still found every fault by hand:

1. The breaker paused the line twice ("breaker: 5 attempts on 4 task(s) in a row ended without a pull request …"), each time until its cooldown ended.
2. The model endpoint refused requests ("RateLimitError … max_parallel_requests. Current limit: 10").
3. Worker turns looped: hundreds of reads and shell calls with few distinct results and no edit, until their time ran out.
4. The line's checkout refused to fast-forward because of a moved submodule, so the line "started nothing new" for hours; and the line drained ("own code changed on the base branch: starting nothing new until idle") for a long time.

Four gaps let these stand:

- **G-1.** The health check runs inside the line's process: when the line is down, hung or paused, nothing checks it.
- **G-2.** Its remedies are reported, never applied: even a step as safe as ending a breaker pause whose cause has passed waits for a person.
- **G-3.** Its rules read the line's events, not the service, the journal's silence, the checkout or the worker records, where (1)–(4) showed.
- **G-4.** A symptom whose remedy did not work is diagnosed again a day later; nothing hands it to the maintainer sooner.

## Decision

- **D-1. A separate pass.** `python -m tools.autodev --config <file> medic` runs one pass and exits. A systemd user timer starts it every 15 minutes (`autodev-medic.timer`, five minutes after boot); the units live in the operations repository (ADR-107), their text in `docs/operations/autodev.md`. It shares no process, lock or memory with the line; one pass at a time (`medic.lock`).
- **D-2. Facts without a model.** The service's state, restart counter and start time (`systemctl --user show`); the line's journal of the last day (`journalctl -o short-unix`) and the age of its last line; the PAUSE file; the line's events (`events.jsonl`) and finished attempts (`outcomes.jsonl`); the numbers of `autodev:ready` and `autodev:running` issues; the checkout's local changes and how far it is behind its base; the newest worker records with a loop statistic (tool calls against distinct results in `activity.log`); free disk, `/tmp` inodes and swap. Every command goes through one injectable runner.
- **D-3. Symptoms by fixed rules** (`tools/autodev/medic.py`, each with a test): `down` (not active, or three starts within the hour); `silent` (active, not paused, and no journal line for 20 minutes while a ready task has room, or for an hour while attempts run); `breaker` (a PAUSE whose reason starts with `breaker:`); `idle` (no attempt started for an hour while tasks are ready, nothing runs, no pause and no drain younger than two hours); `draining` (a drain older than two hours); `failing` (five of the last eight attempts ended infra, error or timeout, naming the turns that looped); `no_output` (no pull request in six hours while at least three attempts ended); `checkout` (local changes, or a logged fast-forward refusal while behind); `host` (disk under 10 % free, `/tmp` inodes over 90 %, swap over 90 %).
- **D-4. A person's pause is left alone.** A PAUSE whose reason does not start with `breaker:` is a person's: while it stands the medic takes no turn and no action, and only logs it.
- **D-5. Diagnosis.** No symptom: no model call; the pass records a healthy line and closes the medic's issue. A symptom: one read-only turn of the planning seat (`planner._turn`, prefix `ad-medic-`, `prompts/medic.md`: about 30 tool calls, read-only `gh`, the plan file `autodev-plan.json`) answering cause, evidence and actions from `resume`, `restart`, `refresh`, `task`, `report`, with an optional configuration change and host command for the maintainer. Unknown kinds are ignored. Repair tasks are kept only with a `task` action and pass the planning agent's checks (`planner.proposals`, `planner.tried`), filed with `autodev:priority` like the doctor's. The same set of symptoms is diagnosed again only after `diagnose_every_min` (60), and at most `turns_per_day` (12) turns run.
- **D-6. Actions are the medic's code, within bounds.** The model names an action; the medic's code runs it, never a command the model wrote. `resume` removes the PAUSE file only when its reason starts with `breaker:`, read again just before; `restart` runs `systemctl --user restart autodev`, at most once in two hours, and not while attempts run on a service that answers (only for `down` or `silent`); `refresh` fetches and fast-forwards a clean checkout to its base (`gitops.Git.fast_forward`) and puts the submodules at their recorded commits; `task` files at most two repair tasks; `report` does nothing. Daily caps (resume 6, restart 4, refresh 4, tasks 4) and the allowed kinds are the `[medic]` settings. Without a usable diagnosis (the endpoint down, no plan file, no turn due) a `down` service is restarted within the same bounds and everything else is reported only.
- **D-7. Escalation.** A symptom still there after the medic acted on it twice within six hours goes to the maintainer: the medic's issue gets `needs-maintainer`, the comment says so, and the medic takes no action on that symptom for twelve hours.
- **D-8. Report.** One standing issue labelled `autodev:medic`; a short comment for each pass that found a symptom or acted (symptoms, cause, evidence, actions with their results, the change and the command for the maintainer), redacted through `policy.redact`. A pass that would repeat the last comment's symptoms, cause and results without acting adds none. The issue is closed by the first pass that finds nothing. State: `medic.json` in the state directory (daily counts, restart samples, actions per symptom, holds, the last diagnosis and comment).
- **D-9. Dry run.** `medic --dry-run` computes facts, symptoms and the actions it would take, prints them and changes nothing (no state, no issue, no action); `--diagnose` adds the model turn.

## What the medic never does

It never runs a command a model wrote, edits configuration or code, removes a person's pause, merges, pushes, moves a checkout that has local changes, touches a credential, or acts outside the account's own systemd user units and the line's checkout and state directory (AGENTS.md rule 6). A configuration change or a host fault is text for the maintainer on the issue.

## Consequences

- A stopped, hung, paused or stuck line is checked within 15 minutes whatever the line's own process does; a breaker pause whose cause has passed ends without a person; a down service is restarted within bounds.
- A pass with no symptom costs a few local commands and two `gh issue list` calls; a pass with a symptom costs at most one planning-seat turn, at most once an hour for the same symptoms.
- The medic's turn and the line share the endpoint: when the endpoint refuses, the medic works without the model (D-6).
- The medic's turn makes a throwaway work tree in the line's clone, as the planning and diagnosing turns do; git's own locks keep the two processes from writing the same ref at once, and a refused write fails that turn, not the line.

## Evidence

`tests/test_autodev_medic.py`: each rule names its symptom and a quiet working line has none; `idle` is not reported during a young drain; facts are read from systemd, the journal, git and the queue; a healthy line costs no turn and closes the issue; a person's pause means nothing is done; a breaker pause is ended on `resume` and `resume` never removes a person's pause; a down service without a model is restarted once, not twice within two hours; daily caps; escalation after two actions; unknown action kinds ignored; restart refused while attempts run; refresh only on a clean checkout; repair tasks filed first with `autodev:priority`; a dry run changes nothing; the same symptoms are not diagnosed again within the hour; the turn tries tasks only for a `task` action; the `[medic]` settings.
