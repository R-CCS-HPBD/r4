# `src/tasks`: the task tree

Lane UX-T1 of the console overhaul plan
(section 2.6, wave 1b), added 2026-11-26. One noun, Task; one tree per
session; one row grammar for the terminal console, the web app and the
VS Code view.

| File | Content |
|---|---|
| `sources.ts` | The store row shapes the projection reads (structural copies; the core cannot import the TUI package) |
| `project.ts` | `projectAgent`, `projectTeam`, `projectLoop`, `projectWorkflow`, `projectJob`, `projectTasks` → `task.upsert` payloads; `changedUpserts`; `taskUpsertOps` |
| `tree.ts` | `taskTree(view, { now })`: nesting, needs-you on every ancestor, order, the 60 s fold, the last 3 iterations, the plan node; `askOwners` |
| `attention.ts` | `sessionAttention`, `attention`, `attentionLabel`, `headerAttention`; `oldestAsk`, `nextAsk`, `askQueue` (Ctrl+G) |
| `sections.ts` | `taskSections(state, { now, focusSid, filter })`: Needs you / Running / Done over every session |
| `row.ts` | `taskRowParts` (cells), `taskRowText` and `taskRow` (text at a width), `elapsedLabel`, `clockLabel` |
| `render.ts` | `renderTaskLines(state, width, options)`: the list as lines, for plain mode and the goldens |
| `glyphs.ts` | State and kind glyphs, the ASCII set, reduced motion |
| `verbs.ts` | `taskVerbs(task)`: the client-side verb table keyed by kind, state and `steerable` |

```ts
import { applyOps } from "../view";
import { changedUpserts, headerAttention, oldestAsk, projectTasks, renderTaskLines, taskUpsertOps } from "./index";

// A store poll: rows → payloads → only what changed → ops of the session.
const tasks = changedUpserts(view, projectTasks({ teams, workflows, loops, agents, jobs }));
state = applyOps(state, taskUpsertOps(sid, tasks, view.lastSeq, Date.now()));

headerAttention(state, sid);                       // "3 running · 1 needs you"
renderTaskLines(state, 80, { now, focusSid: sid }); // the Tasks page
oldestAsk(state);                                  // Ctrl+G: { ask, sid, path }
```

Everything here is pure: the clock (`now`), the spinner frame and the UTC
offset are arguments, so a golden is the same on every run.

## Rules

1. **Needs you comes from open Asks, and from a run parked at a manual gate**
   (2026-12-25; the run is `waiting` and its row names the step, or says
   `waiting for approval`). A node needs the user when an
   open Ask names it (`Ask.taskId`) or it points at one (`Task.askId`). A
   Task in state `waiting` without an open Ask waits for something else and
   reads `◦ waiting`. An Ask has one owner: the Task it names when the
   session has that Task, else the first Task that points at it, else the
   session. A node keeps all its open Asks (`TaskNode.asks`, oldest first;
   `ask` is the oldest). A gate has no Ask: its row (`GateRowRef`) is the
   run, and approve and reject are the run's verbs.
2. **The badge is on every ancestor.** `TaskNode.asksBelow` counts every open
   Ask below a node (two on one child count two); a row prints `?` (`?3` for
   three). The mark of the row itself and of its ancestors, and the elapsed
   time, survive every cut.
3. **Nothing is capped, nothing is lost.** Every Task of a session is in its
   tree: a Task whose parent is unknown is a root, a parent cycle is rooted
   at its first Task. Every open Ask is a row under Needs you, so the section
   holds exactly what the header counts (`counts.needs` equals
   `attention().needsYou` when no filter is set): an approval of the
   session's own turn, a second question on one Task and an Ask that names a
   Task the session does not have are rows too. No section has a row limit;
   a client virtualises.
4. **Fold.** A subtree in which everything ended folds 60 s after its last
   end. A fold hides children from the list (`(+N)` on the row); the nodes
   stay in the tree. The newest 3 iterations of a loop never fold. A subtree
   that holds an open Ask, or does not say when it ended, never folds. A
   step or an iteration that ended without a time of its own ended with its
   parent (a loop's iteration rows carry no times), so a finished run or
   loop folds 60 s after its own end; a run or a loop without an end time
   stays open.
5. **Order.** Steps and iterations first, in the order they arrived (since
   2026-12-25 also when a job is nested beside them); then the other
   siblings: needs you, running, queued or waiting, sleeping,
   ended; arrival order inside a rank.
6. **Sections.** Needs you is flat, one row per open Ask, oldest first, with
   the parent (or the session) as origin. A row is an `AskRowRef`: the Ask,
   the owning node when there is one, and a title (the owner's, else the
   summary of the Ask's block, else the kind of the Ask). Running and Done
   rows are `TreeRowRef`s. Running holds the roots with live work. An ended
   child of a live parent moves to Done at its own depth, except a step or
   an iteration, which stays in its parent's sequence.
7. **Attention.** `running` counts top-level work per session: roots with
   something live, plus the session's own running turn unless that turn
   shows one of those Tasks as a task block. `needsYou` counts open Asks
   and gates. A Task two sessions both list counts once, and shows once:
   the session on screen has its copy win (`sessionTrees`, 2026-12-25).
   Counts are per session; the header shows the sum.
8. **What is live follows the store of the kind.** A workflow run is live
   only under the seven words of `_NON_TERMINAL` in the TUI's
   `stores/umrs-workflow.ts` (that store stops polling under any other
   word) and only while the store has not marked it `_stale`. Any other word
   is an ended run: its own state when the word is a known ended one, else
   `stopped` with the word as its activity (`■ stopped: timeout`). A loop,
   a job, an agent and a team-up stay live under a word nobody knows (a loop
   by `loopIsLive`). Nothing is live below something that ended: a step, an
   iteration or a role that had not ended when its parent did is ended with
   it, so a failed run with a step left `pending` is not counted as running
   work for ever.
9. **Restart.** Task ids come from the server's ids (`teamup:<session_id>`,
   `step:<execution_id>:<name>`, ...), and a projector clears the fields it
   owns (`activity`, `progress`, `endedAt`) with `null` when the row no
   longer has them. So the tree built from the stores' first fetch after a
   launch equals the tree a console built live (`tests/tasks/project.test.ts`,
   "restart").

## Choices where the plan left the detail open

For the reviewers of this lane and for the v1 freeze (UX-C3):

- **The plan node is synthetic.** "The session plan is the first node", but
  `plan` is a block kind, not a Task kind. `taskTree` builds a node of kind
  `plan` (id `plan:<sid>`) from the newest `plan` block of the session's own
  turns. It is the first node of the tree and of its section (the mockup
  [80-D] draws it last under Done). It is not counted as running work and
  has no verbs but copy.
- **Progress of a team-up is its iteration count** (`1/3`), not roles done
  of roles (the mockup's `1/4`): the team rows carry no per-role completion.
  An idle role of a live team is `queued`.
- **`null` in a `task.upsert`.** The reducer clears an optional field on
  `null` (core README, Ops), but `TaskUpsertOp` does not type it. `TaskUpsert`
  here allows `null` for the three owned fields and `taskUpsertOps` casts.
  The schema should say which fields may be `null`.
- **No wake time is projected.** The loop rows have none, so a paused loop
  is `sleeping` without `wakeAt` and reads `◦ sleeping`. `sleeping until
  hh:mm` appears when an emitter sets `wakeAt`; the clock is UTC unless the
  client passes `utcOffsetMin`.
- **The words of a sleeping row** are `sleeping until 02:00, iteration 4`
  (the mockup has the activity first): a cut then takes the activity, never
  the time.
- **Elapsed time** is `21s`, `3m12s`, `14m`, `2h05m`, `3d`. The mockups mix
  `0m21s`, `6m` and `6m02s`; lane UX-R1 formats block times and the two
  should end as one function.
- **Glyphs.** The state glyphs are the plan's one table (`glyphs.ts` says
  where it should move once UX-R1's `tokens.json` table has merged). Kind
  glyphs: `⤷` agent and role, `▶` team-up and workflow, `↻` loop, `▣` job,
  `☑` plan; a step and an iteration lead with their state glyph.
- **Verbs** are listed in the order of `VERB_IDS`: what reads comes before
  what stops, so the preselected first item never ends anything
  (2026-12-25). They are offered only where the classic shell already has a way to do
  them (the header comment of `verbs.ts` has the table of what was checked,
  RPC by RPC). A team-up and a loop have stop, pause and resume
  (`loops.pause`, `loops.resume`). A workflow run has no retry: no RPC
  retries a run, only a job (`retry` there needs a new RPC first). No RPC
  cancels a step, a sub-agent or one role: they offer `stop` only through
  the job they carry (`external.jobId`), and an agent or a role also on a
  steering venue (`steerable`: stop, pause, resume). No row offers `diff`
  yet: the shell has one diff, of the whole workspace, none of one Task;
  the id and its label stay for the day a Task names its own changes.
  `open DAG` belongs to a workflow run, not to a role. The plan's mockup
  for the role `experiment` (`stop · logs · open DAG · copy job id`) reads
  `stop · logs · copy job id` here.
- **A stopped row says why when it knows**: `stopped: <activity>`, as a
  failed row does. For a workflow run that is the status word nobody knew,
  or `gone from the server, last seen running` for a stale run.
- **Times without a zone are the client's local time.** `Date.parse` reads
  `2026-11-24T09:00:00` as local. The team rows are written that way
  (`datetime.now().isoformat()` in `r4/src/r4/teamup/session.py`), so a
  team-up's elapsed time and its 60 s fold are right only when the client
  and the bridge share a zone, and off by the zone difference in the web
  app or a remote session. Pinned by `project.test.ts`, "times without a
  zone". For the v1 freeze (UX-C3): the emitter should send epoch
  milliseconds or an offset; the fix is not on the client.
- **An Ask target's path holds Tasks only.** `AskTarget.path` is empty for an
  Ask the session owns and for a plan gate (the plan node `plan:<sid>` is
  not in `view.tasks`); `ask.blockId` names the block to show.
- **Jobs have no lineage** in their rows: `projectJob(job, parentId)` takes
  the parent from the caller, and `projectTasks` leaves jobs at the top.
- **Widths.** Below 60 columns a row is one flowing cell (the 40-column
  drawer, the 44-column dock); from 60 it has a title and an activity
  column; from 72 an origin column. 24 columns is the narrowest width the
  tests hold.

## Not in this lane

- The package does not export this directory yet: `package.json` needs
  `"./tasks": "./src/tasks/index.ts"` (UX-C1's file, shared with UX-R1 and
  UX-C2 in this wave), and the package README still lists `src/tasks` under
  "Not here yet".
- Emitting the ops inside a session's stream (`seq` interleaved with turns
  and blocks) is `project()`, lane UX-C2.
- Keys, the cursor, the drawer and the dock are lane UX-S4; the web Task
  tree is lane UX-W1. Both render `taskRowParts` or `renderTaskLines`.

## Tests and goldens

`tests/tasks/*.test.ts`; text goldens in `tests/golden/tasks/*.txt`
(a team-up with 4 children at 40, 80, 120 and 180 columns, with the focus
bar and in the ASCII set; two busy sessions; a 200-node tree folded and
open; ancestor badges six levels deep; the recorded `fx-work` team-up and
workflow; `projected-*`: runs and a loop built by `projectWorkflow` and
`projectLoop`, finished, failed and stale, with three Asks of which one is
the session's). Refresh with `UPDATE_GOLDEN=1 bun test tests/tasks/golden.test.ts`
and read the diff. The projection tests replay the fixture-bridge recordings
of lane UX-F1 (`packages/r4-tui-v3/tests/pty-live/fixture-bridge/recordings`).
