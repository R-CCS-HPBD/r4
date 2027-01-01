# viewers: the Artifact viewers of shell2

Lane UX-S6b of the console overhaul plan (sections 2.2, 2.4, 2.6), started 2026-11-27. Viewers for file, diff, DAG, log, terminal and citation, in the Tasks side region of lane UX-S4.

**Status (2026-11-27): implemented and mounted.** The eight pure modules of tasks ux-s6b-01…08 were written by worker models and reviewed at integration (fixes: forward `depends_on` edges in `dag-model`, own-key lookups in `keys` and `targets`). `Shell2App` mounts the controller and wraps the Tasks side controller with it; every suite in `tests/shell2-viewers/` runs unconditionally (the stub skip is gone), including the workflow-graph journey ported from `tests/pty-live/journeys-workflow-graph.test.ts`.

## Where a viewer sits

| Width | Viewer |
|---|---|
| under 100 | a page in place of the Thread, as a pane (`../pane.ts`, since 2026-12-04): `project › File` (Diff, Graph, Log, Terminal, Citation) in the header, `read-only` in the composer's place, `pgup pgdn scroll · f5 reload · esc close · f1 help` in the footer (a log names `end follow`; a failed read `f5 retry`) |
| 100 to 159 | a column beside the chat, in place of Tasks: 38 % of the terminal under 140 columns, 45 % from 140 (`viewerCols`, the width of a page beside the chat; never narrower than the Tasks column) |
| 160 and wider | below Tasks in that column of 45 % (Tasks keeps about 2/5 of the rows and is drawn at the column's width); with `tasks: off`, the column alone |

2026-12-24: the column was the Tasks drawer's 40 and the dock's 44, which cut a run's summary, a step's serving note and the cost line at every width from 100, so a run read better at 80 columns than at 180. Three changes: the wider column above; **Enter** gives the viewer the whole page and Enter again puts it back beside the chat (footer `enter wide` / `enter side`; F5 still reloads, the help page names it); and the DAG and job bodies wrap a long row under its words (`wrapLine` in `wrap.ts`) where they cut it with `…`.

**The verb menu** (2026-12-24, `verbs.ts`): `.` opens one menu for the thing shown, as it does for a Task or a Thread object (plan section 2.7: no bare-letter verbs). Every viewer has `wide: the whole page` / `side: beside the chat`, `read again` and a copy verb for what names it; a kind adds its own verbs as a row of `KIND_VERBS` (each verb says what running it means: open another target, a slash line, a bridge RPC, copy, zoom, reload; `controller.ts` runs it). The footer names it (`. actions · enter wide · esc close`); while the menu is open it has every key, is drawn over the viewer's last rows, and Esc closes it before the viewer. `read again` names its key, `f5`, which runs it from the open menu too (2026-12-30). A read that failed is `could not load the <thing>: <why>`, and the head row says `run · could not load`, never `run · failed`: the read failed, not the run (2026-12-30).

The list of Tasks wins while it has the keys (Ctrl+T over a viewer); Esc gives the keys back to the viewer. A Tasks verb that opens a viewer closes the list, so the viewer is drawn and has the keys at once.

## How one opens

| From | Call |
|---|---|
| Tasks verb `graph` (a run, a step of a run; named `open DAG` until 2026-12-24) | `openTask("dag", taskId)` through `SideHost.openView` / `VerbPort.view` |
| Tasks verb `logs` on a job, or a step with a job id | `openTask("logs", taskId)`: the job's log, followed |
| Tasks verbs `logs`, `traces`, `results` on a run or a step of one (2026-12-24) | `openTask(verb, taskId)`: the run's log (`runlog`), traces, results (`targets-run.ts`) |
| `/job <id>` (2026-12-24: it opened the classic job graph overlay) | `openRun("job:<id>")`: the job viewer |
| An artifact block (Enter on it in the Thread) or a command | `openArtifact(artifactId)` |
| `/workflow graph <id>` (lane UX-S6c route `graph`, wired at the wave-4 join 2026-11-27) | `openRun(executionId)` |

The app hands the controller out through `Shell2Props.onViewers`. A viewer belongs to the session it was opened in: a session switch closes it.

| Tasks verbs `details`, `raw events` on a sub-agent (2026-12-25) | `openTask("details" \| "events", taskId)`: its facts, its raw events (`targets-agent.ts`). Enter on the Task is still its Thread, and `open its thread` is a verb of both viewers |
| `/btw <question>`, bare `/btw` (2026-12-25) | `sideQuestion(question)`: the side questions' page, at once |

## Keys while a viewer has them

| Key | Action |
|---|---|
| Up, Down, PgUp, PgDn, Home | scroll |
| End | the tail; a log then follows (read again every 3 s, never while the last read is still on its way) |
| F5 | read again |
| Up, Down, Enter, Left, Right in a viewer with rows (events, side questions; 2026-12-25, `list-keys.ts`) | the focus bar moves; Enter opens or folds the row, Right opens, Left folds. `whole page` is in the `.` menu there |
| Ctrl+T | the Tasks list over the viewer |
| Ctrl+G | the viewer closes and the dock shows the next Ask |
| Esc | back to where it was opened from: another viewer, the Tasks list, a page (`ViewerState.origin`, 2026-12-25); from the Thread, close |

## Reads

| Kind | Read |
|---|---|
| file, table | the local workspace, confined: a regular file inside the root after symlinks, at most 1 MB, no binary (`file-source.ts`). When the session's folder cannot be read, the launch workspace is used and a row under the head says so (2026-12-25) |
| diff | `get_session_changes`, the last change of the path |
| dag | `workflow.detail`, then `workflow.package` for the edges (declaration order when there is no definition) |
| dag: serving (2026-12-05, ADR-123 slice 5e) | the record's `execution.serving` block, read with the same `workflow.detail` (`../../lib/workflow-serving.ts`, `workflow-serving-tui.ts`): `serving 1/2 ready` in the summary, `⇢ <serve badge>` on each step it names, a `serving` section before the cost line, or its one notice. No key or an empty block adds nothing. An ended run is read again while a `keep:window` row with a real endpoint is live or a release is pending or releasing (planned, refused and unknown rows never count); `(as of run end)` shows only once those reads stop. The fixture bridge sends it with `R4_PTY_FIXTURE_SERVING=1` |
| log | `get_job_log { tail_lines: 500 }` (a session artifact's log) |
| job | `get_job { job_id }`, then `traces.job { job_id }`: a UMRS job's status, attempts and traces (`render-job.ts`; the `logs` verb of a job Task or of a step with a job, 2026-12-04, J2) |
| traces (2026-12-24) | `traces.execution { execution_id }` (one step: the same read, that step's rows), or `traces.job { job_id }`; read again while a row has not ended |
| runlog (2026-12-24) | `workflow.logs { execution_id, step?, tail: 200 }`; follows its tail while the run lives |
| results (2026-12-24) | `workflow.results { execution_id, native: true }`; the `save` verb sends the same read with `destination: "results/<run id>"` and folds the files it wrote into the view |
| report | `teamup.report { session_id }`; a plan run's `team.plan_result { run_id }` (the `report` verb, and `logs` of a plan run) |
| terminal | the body of the tool block, as the terminal left it after `\r` |
| citation | `citation.open { sid }`. When it fails and the row carried a preview, the preview, under a line that says so and why; F5 asks again (2026-12-25) |
| agent (2026-12-25) | `inspect_subagent { session_id, after_id: 0, limit: 1 }`: the record of the child session. Read again while it runs |
| agentlog (2026-12-25) | `inspect_subagent { after_id, limit: 100 }`, one page; `next page` and `previous page` in the menu. The last page is read again while the agent runs |
| btw (2026-12-25) | nothing: this console holds the last five of each session (`side-questions.ts`, `session.side_question`) |

A sub-agent is read past the wire tap (`SessionRuntime.agentPage`), so the reply is not folded into the view: a folded page moves the child Thread's cursor on, and reading a later page here would drop rows from it.

**The citations of a turn** (2026-12-25, `citation-steps.ts`): the head says `citation 2 of 5`; `next citation` and `previous citation` open the `.` menu, so `.` then Enter walks through them. Esc closes the viewer, whichever is on screen.

Following (2026-12-04, D2): a log follows its tail; a run graph and a job are read again every 3 s while the last read says they have not ended (`followed` in `controller.ts`), keeping their scroll. `openRun("" | "latest" | prefix | id)` picks the run as the classic `/workflow graph` does (`run-pick.ts`: the newest live run, a unique prefix, the classic hint word for word when none is tracked). The graph's summary counts the steps by state, step rows carry wall time, GPU seconds, the Slurm job and the error, and the cost line closes it (`../../lib/workflow-exec-detail.ts`, D7).

**A run and its job (2026-12-24, lane runs; audit rows WJ-01…WJ-04, WJ-08…WJ-11, WJ-20, WJ-21).** The classic shell showed a run's traces, logs, results and gate from several commands and overlays; here they are viewers of one run, reached from each other through the verb menu, and Esc in a viewer opened from another goes back to it (`ViewerState.back`; footer `esc back`).

- The graph's head says who the run is: `name@version · status · elapsed · run id`, then `started … · by … · project … · code <digest> · job <id>`, a state row when the run needs the user or ended badly (a gate that waits and the key that answers it, the failed step and its error, a stop on its way), and the count `5 steps` with the record's own total. `workflow.package` is asked for the version that ran (WJ-11: it was asked for the current one, so an older run was drawn with today's edges). Without a definition the steps are a plain chain and a note says so (WJ-21).
- A live run opens with its running step on screen; while the whole drawing is on the first page nothing of the head is given up for that.
- Verbs of a graph (`run-verbs.ts`): `approve gate <step>` / `reject gate <step>` (`workflow.approve_gate`; reject asks first), `logs`, `traces`, `results`, `definition` (`/workflow show name@version`, the definition page), `job`, `stop` (asks first), `copy run id`. Of a job: `graph`, `stop` (asks first) / `retry`, `copy job id`. Of results: `save to results/<run id>`, `open <file>` for the text files a save wrote, `graph`. Letters and words are `../menu/vocab.ts` (2026-12-25).
- A verb that cannot be taken back has a `confirm` text: choosing it opens a second menu of the verb and `no, leave it` (`chosenVerb`). The questions are the shared table `../menu/confirm.ts` (2026-12-25: a team-up's, loop's and plan run's stop and a tailor ask too).
- **An open menu keeps its verbs** (2026-12-25). An id names the object (`approve:<step>`, `role:<name>`, `open:<path>`); a choice the content under the menu no longer offers sends nothing and says `that changed: open the menu again`.
- **A read again that fails keeps the content** (2026-12-25, `nextLoad`): a `stale: <reason>` row stands under the head, the header says `stale`, and the beat asks again. No poll while the bridge is not up. Esc back to a viewer left before its first read answered reads it.
- The job viewer adds the durable row's facts (project, the venue as `runs on`, who, priority, attempts n/max, restart policy, time left, next run, created, updated), why it is in its state, and the run and step it belongs to.
- 2026-12-31 (ADR-139 D-5): under the head of a cancelled job the job viewer says how far the cancel got (`cancel_state` of `get_job`, worded by `lib/cancel-state.ts`); the status alone does not say the work has ended. No state in the reply: no row.
- Alt+W on a session without a live run opens its newest run and says so (WJ-20).

Every text off the wire passes `clean.ts` before a renderer sees it: no escape sequence (OSC, DCS, CSI, …) and no control but the newline reaches the terminal. A figure is refused with a toast.

## Modules

`types.ts` is the seam and has the map. Pure: `clean`, `wrap`, `render-text`, `render-diff`, `dag-model`, `render-dag` (one glyph table: the core's `stateGlyph` for the drawing and the list), `render-citation`, `render-job`, `render-traces`, `render-runlog`, `render-results`, `keys`, `placement`, `targets`, `targets-run`, `verbs`, `run-verbs`, `run-pick`, `frame`. Not pure: `file-source.ts` (fs), `controller.ts` (Solid; wraps `createSideController`).

## Not here yet

- (2026-12-24: the line "traces of a workflow: no viewer; the verb keeps its toast" stood here; the traces viewer replaced it.)
- The run form's parity (project id, input files, inferred parameters, opening the run's viewer after a start) and the definition page's verbs: audit rows WJ-05, WJ-06, WJ-07, WJ-12, WJ-13, WJ-16, WJ-17, WJ-18, WJ-22 are open.
- A gate that waits is not counted in the header's "needs you" (`tasks/attention.ts`); it is said in the Task row and in the graph's head.
- A binary or picture output of a run can be saved, not opened.
- A plan run's live team events: shell2 has no team_event ring, so its `logs` shows `team.plan_result` (2026-12-04).
- Opening an artifact from the Thread: Thread focus is not assigned.
- A figure: refused (no image in the terminal).
- Two viewers at once, or a history of viewers: one at a time.
