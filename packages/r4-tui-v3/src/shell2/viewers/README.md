# viewers: the Artifact viewers of shell2

Lane UX-S6b of the console overhaul plan (sections 2.2, 2.4, 2.6), started 2026-11-27. Viewers for file, diff, DAG, log, terminal and citation, in the Tasks side region of lane UX-S4.

**Status (2026-11-27): implemented and mounted.** The eight pure modules of tasks ux-s6b-01…08 were written by worker models and reviewed at integration (fixes: forward `depends_on` edges in `dag-model`, own-key lookups in `keys` and `targets`). `Shell2App` mounts the controller and wraps the Tasks side controller with it; every suite in `tests/shell2-viewers/` runs unconditionally (the stub skip is gone), including the workflow-graph journey ported from `tests/pty-live/journeys-workflow-graph.test.ts`.

## Where a viewer sits

| Width | Viewer |
|---|---|
| under 120 | a page in place of the Thread, as a pane (`../pane.ts`, since 2026-12-04): `project › File` (Diff, Graph, Log, Terminal, Citation) in the header, `read-only` in the composer's place, `pgup pgdn scroll · f5 reload · esc close · f1 help` in the footer (a log names `end follow`; a failed read `f5 retry`) |
| 120 to 159 | the drawer of 40, in place of Tasks |
| 160 and wider | below Tasks in the dock's column of 44 (Tasks keeps about 2/5 of the rows); with `tasks: off`, the column alone |

The list of Tasks wins while it has the keys (Ctrl+T over a viewer); Esc gives the keys back to the viewer. A Tasks verb that opens a viewer closes the list, so the viewer is drawn and has the keys at once.

## How one opens

| From | Call |
|---|---|
| Tasks verb `open DAG` (a run, a step of a run) | `openTask("dag", taskId)` through `SideHost.openView` / `VerbPort.view` |
| Tasks verb `logs` on a job, or a step with a job id | `openTask("logs", taskId)`: the job's log, followed |
| An artifact block (Thread focus, not yet assigned) or a command (lane UX-S6c) | `openArtifact(artifactId)` |
| `/workflow graph <id>` (lane UX-S6c route `graph`, wired at the wave-4 join 2026-11-27) | `openRun(executionId)` |

The app hands the controller out through `Shell2Props.onViewers`. A viewer belongs to the session it was opened in: a session switch closes it.

## Keys while a viewer has them

| Key | Action |
|---|---|
| Up, Down, PgUp, PgDn, Home | scroll |
| End | the tail; a log then follows (read again every 3 s, never while the last read is still on its way) |
| F5 | read again |
| Ctrl+T | the Tasks list over the viewer |
| Ctrl+G | the viewer closes and the dock shows the next Ask |
| Esc | close |

## Reads

| Kind | Read |
|---|---|
| file, table | the local workspace, confined: a regular file inside the root after symlinks, at most 1 MB, no binary (`file-source.ts`) |
| diff | `get_session_changes`, the last change of the path |
| dag | `workflow.detail`, then `workflow.package` for the edges (declaration order when there is no definition) |
| dag: serving (2026-12-05, ADR-123 slice 5e) | the record's `execution.serving` block, read with the same `workflow.detail` (`../../lib/workflow-serving.ts`, `workflow-serving-tui.ts`): `serving 1/2 ready` in the summary, `⇢ <serve badge>` on each step it names, a `serving` section before the cost line, or its one notice. No key or an empty block adds nothing. An ended run is read again while a `keep:window` row with a real endpoint is live or a release is pending or releasing (planned, refused and unknown rows never count); `(as of run end)` shows only once those reads stop. The fixture bridge sends it with `R4_PTY_FIXTURE_SERVING=1` |
| log | `get_job_log { tail_lines: 500 }` (a session artifact's log) |
| job | `get_job { job_id }`, then `traces.job { job_id }`: a UMRS job's status, attempts and traces (`render-job.ts`; the `logs` verb of a job Task or of a step with a job, 2026-12-04, J2) |
| report | `teamup.report { session_id }`; a plan run's `team.plan_result { run_id }` (the `report` verb, and `logs` of a plan run) |
| terminal | the body of the tool block, as the terminal left it after `\r` |
| citation | `citation.open { sid }` |

Following (2026-12-04, D2): a log follows its tail; a run graph and a job are read again every 3 s while the last read says they have not ended (`followed` in `controller.ts`), keeping their scroll. `openRun("" | "latest" | prefix | id)` picks the run as the classic `/workflow graph` does (`run-pick.ts`: the newest live run, a unique prefix, the classic hint word for word when none is tracked). The graph's summary counts the steps by state, step rows carry wall time, GPU seconds, the Slurm job and the error, and the cost line closes it (`../../lib/workflow-exec-detail.ts`, D7).

Every text off the wire passes `clean.ts` before a renderer sees it: no escape sequence (OSC, DCS, CSI, …) and no control but the newline reaches the terminal. A figure is refused with a toast.

## Modules

`types.ts` is the seam and has the map. Pure: `clean`, `wrap`, `render-text`, `render-diff`, `dag-model`, `render-dag` (one glyph table: the core's `stateGlyph` for the drawing and the list), `render-citation`, `keys`, `placement`, `targets`, `frame`. Not pure: `file-source.ts` (fs), `controller.ts` (Solid; wraps `createSideController`).

## Not here yet

- Traces (`traces` verb) of a workflow: no viewer; the verb keeps its toast. A job's traces are in its `logs` view.
- A plan run's live team events: shell2 has no team_event ring, so its `logs` shows `team.plan_result` (2026-12-04).
- Opening an artifact from the Thread: Thread focus is not assigned.
- A figure: refused (no image in the terminal).
- Two viewers at once, or a history of viewers: one at a time.
