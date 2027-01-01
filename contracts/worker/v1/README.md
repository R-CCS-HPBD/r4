# Worker record contract, version 1 (ADR-120)

`r4 worker run` writes one directory per task, `<main repo>/.r4/workers/<task_id>/`.
An orchestrator reads it. R4 reads it for one purpose: `r4 worker run --continue <id>`, asked for by the caller, starts from the record's conversation (ADR-134, 2026-12-22). Nothing in R4 reads it to schedule or retry work.

| File | Schema | Written |
|---|---|---|
| `task.json` | [task.schema.json](task.schema.json) | at start, created exclusively, never rewritten |
| `report.json` | [report.schema.json](report.schema.json) | when the turn ends; `validation` and `issues` are replaced by `r4 worker validate` |
| `.r4/worker.json` (in the repository, at the base commit) | [gate.schema.json](gate.schema.json) | by the repository's maintainers |

Rules:

- `schema_version` is `1`. A reader refuses a version it does not know.
- Adding an optional field keeps version 1. Removing or re-typing a field makes version 2.
- Every report field is measured by the command except `claimed` (`summary` and `handoff`), the model's own words. `requires_review` is always `true`.
- A measurement that failed is said, never left empty: `measure_error` is not empty and `issues` holds `measure_failed`. A reader must not take `modified_files: []` as "nothing changed" without checking it.
- `measure_error` and `refs_changed` were added on 2026-11-26 (optional, version 1).
- `continues`, `messages`, `unfinished`, `claimed.handoff` and the status `stopped` were added on 2026-12-22 (ADR-134; optional, version 1).
- `effort` was added to both files, and `effort_from` to `task.json`, on 2026-12-24 (ADR-129 D-7; optional, version 1).
- `inbox.jsonl` (written by `r4 worker tell` and `stop`), `turn-ended` (from then on the inbox is closed) and `conversation.json` (read by `--continue`) are private to r4: use the commands. The conversation holds what the agent read, file contents included.
- A task with a `task.json` and no `report.json` is `running` while its `pid` is alive, else `interrupted`. Neither word is stored.

The code is `r4/src/r4/workers.py`. `r4/tests/test_worker_contract.py` checks what it writes against these schemas.
