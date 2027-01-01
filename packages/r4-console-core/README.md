# @r4/console-core

The view contract of the R4 console: six nouns, seq-numbered ops, **one**
framework-free reducer and its selectors. The terminal console, the web app
and the VS Code view are three renderers of this one model, so they use the
same words and cannot drift.

Design: console overhaul plan
sections 3.1 and 3.2. This package was started by lane UX-C1 (2026-11-24).

**Status: v1, frozen 2026-11-26 (lane UX-C3).** The binding text is
[`contracts/view/v1/view.schema.json`](../../contracts/view/v1/README.md).
The types are generated from it (`python scripts/view_contract_gen.py
--write`); the hand-written ones were checked equal to the generated ones,
field by field, and removed. A change inside v1 adds an optional field. (Until
2026-11-26 this said "v1 draft": the types were hand-written.)

## What is here

| Path | Content |
|---|---|
| `src/view/types.gen.ts` | GENERATED from the schema: the nouns (Session, Turn, Block, Task, Ask, Artifact), the ops and the value lists |
| `src/view/types.ts` | Re-exports the generated types; adds the state's `Ask`, whose `openedAt` is always set |
| `src/view/reducer.ts` | `applyOp(state, op)`, `applyOps`, `expectSnapshot` |
| `src/view/handlers.ts` | One small handler per op, and the snapshot |
| `src/view/nouns.ts` | One builder per noun, used by the handlers and by the snapshot |
| `src/view/fields.ts` | Typed field picking for wire payloads |
| `src/view/state.ts` | The folded state: one `SessionView` per session id |
| `src/view/selectors.ts` | Data selectors (which rows; never which text) |
| `src/project/` | `project()`: today's bridge wire → ops, in the client process (see "project()" below) |
| `src/lib/` | Pure libs moved out of `packages/r4-tui-v3/src/lib` (see below) |

Three more modules are exported beside `./view`:

- `@r4/console-core/render` — the transcript renderer: `renderLines(view,
  width, ui)` turns one folded session into rows of styled text (header,
  Thread, live line, dock, composer, footer), pure and framework-free
  (lane UX-R1; see `src/render/README.md`).
- `@r4/console-core/tasks` — the task tree: store rows → `task.upsert`
  payloads, `taskTree`, the cross-session `attention` summary and Ask queue,
  the Needs you / Running / Done sections, and task rows as cells and text
  (lane UX-T1).
- `@r4/console-core/project` — `project()`: today's bridge wire → ops, in the
  client process (lane UX-C2; see "project()" below).

```ts
import { applyOp, emptyViewState, sessionView, staleSessions } from "@r4/console-core/view";

let state = emptyViewState();
for (const op of stream) state = applyOp(state, op);
const view = sessionView(state, sid);      // turns, tasks, asks, artifacts
const refetch = staleSessions(state);      // sessions that need a snapshot
```

The contract is read side only. Sending a turn, answering an Ask and stopping
a Task use the existing bridge RPCs and owner routes. The session journal row
stays the durable truth; ops are a live projection of it.

## Ops

Every op is `{ v: 1, sid, seq, at, op, ... }`. `seq` counts up by one per
session; `at` is epoch milliseconds.

| Op | Payload | Effect |
|---|---|---|
| `session.snapshot` | `session, turns, tasks, asks, artifacts` | Replaces the session; each row is stored as its op would store it |
| `session.patch` | `patch` | Changes `title, model, mode, state, ctxPct, detail, liveTok`; other keys are ignored |
| `turn.open` | `turn: { id, taskId?, user?, attachments? }` | A running turn; `seq` and `startedAt` come from the op |
| `turn.close` | `turnId, status, usage?` | Status, `endedAt`, usage (with `ttftMs?` and `rounds?`); settles blocks still running |
| `block.add` | `block: { id, turnId, kind, state?, summary?, body?, tool?, error?, ref?, runAt? }` | Appends to the turn; state defaults to `running` |
| `block.patch` | `blockId, append?, patch?` | `append` streams text onto `body`; `patch` sets fields and `state` |
| `block.close` | `blockId, state, patch?` | Final state (`ok, failed, blocked, stopped`) and `endedAt` |
| `task.upsert` | `task: { id, ...fields }` | Creates the Task or merges the fields; `null` clears an optional field |
| `ask.open` | `ask: { id, kind, prompt, options, allowNote, taskId?, blockId?, preview?, reason? }` | An open Ask; `openedAt` comes from the op |
| `ask.resolve` | `askId, state?, answer?, note?, dismissed?` | `answered` (default) or `expired`; `dismissed: true` with `expired` when the user closed the Ask (2027-01-01) |
| `artifact.add` | `artifact: { id, kind, title, ref, producedBy? }` | Registers the Artifact; the same id replaces it |

## Reducer rules

1. **Replay-safe.** An op whose `seq` is not greater than the last applied one
   is ignored. Delivering an op twice, or replaying a whole log, returns the
   same state object. This holds for a snapshot and for a stale session too.
2. **Gap.** An op whose `seq` skips ahead marks the session `stale`. A stale
   session drops every op until a newer `session.snapshot` arrives. The client
   asks for one: `staleSessions(state)` lists who needs it.
3. **Snapshot.** A `session.snapshot` applies when its `seq` is greater than
   the last applied one (0 for an unknown session). An older snapshot rolls
   nothing back, stale or not. The snapshot that repairs a gap is always
   newer, because the op that showed the gap already had a greater `seq`.
   (Changed 2026-11-24: a stale session used to take a snapshot of any `seq`,
   so a duplicate of the first snapshot rolled it back and cleared `stale`.)
4. **Only a snapshot starts a session.** A session first seen through another
   op is created stale and empty.
5. **New stream.** A client that opens a stream without resuming it calls
   `expectSnapshot(state, sid)` first. It sets the session stale at `seq` 0,
   so the first snapshot applies whatever its `seq` (an emitter that
   restarted counts from 1 again). The rows stay until that snapshot. This is
   the only way a lower `seq` is accepted.
6. **Unknown op name.** It is consumed (its `seq` counts) and changes nothing
   else, so a newer emitter does not open a false gap.
7. **Unknown kind.** A block or task of an unknown kind is kept;
   `blockDisplayKind` and `taskDisplayKind` tell a client to draw a dim notice.
8. **Another version or a broken envelope.** Ignored entirely. A valid
   envelope has `v: 1`, a non-empty `sid`, a positive integer `seq`, a finite
   `at` and a string `op`.
9. **Dangling or malformed op.** Nothing throws on wire input, and no field
   of the wrong type reaches the state:
   - An op that names an unknown turn, block or ask, or that lacks a field it
     needs, is consumed and counted in `SessionView.dropped`. The needed
     fields are the ids, a block's `kind` (a string), the end state of
     `turn.close`, `block.close` and `ask.resolve`, the `patch` object of
     `session.patch`, and an Ask's `options` (a list of `{ id, label }`).
   - Any other field of the wrong type is left out and the rest of the op
     applies; `dropped` does not count it. A state or kind outside its list
     (`mode`, a block or task `state`, an Ask `kind`, an error `kind`) is a
     wrong type; block and task `kind` are open strings (rule 7).
   - Nested objects are picked by name: `usage` needs numeric `tokIn` and
     `tokOut`, `tool` needs `name` and `primaryArg`, `error` needs a known
     `kind`, `progress` needs `n` and `m`. Numbers must be finite.
   - A snapshot row goes through the same builder as its op. A row without an
     id is skipped, a JSON `null` is a missing field, and a required field
     that is missing gets the default the op gives it (turn and block
     `running`, task `queued`, Ask `open` with `openedAt` = the snapshot's
     `at`). A block is stamped with the id of the turn that holds it.

   The reducer checks types, not meaning: the UX-C3 schema validator is where
   an emitter learns that it sent something wrong.
10. **A closed turn has no spinner.** `turn.close` moves blocks that are still
    `running` to `ok` (turn `done`) or `stopped` (turn `failed` or `stopped`).
    A `task` block is the exception: its Task keeps running after the turn.

The reducer never mutates its input. Only fields named by the contract enter
the state. Ids come off the wire, so lookups use own keys only (`__proto__`
is an ordinary id).

## Points for the v1 freeze (UX-C3)

**Settled 2026-11-26 by lane UX-C3** (the list below is kept as written):
`Turn.attachments` and `Ask.openedAt` are in the schema and in the plan's
section 3.1, both optional. The `unknown` placeholder kind stays: the schema
cannot tell a first upsert from a later one, so `kind` is optional in
`task.upsert` and the schema's text tells an emitter to send it with a new
id. `Block.error.kind` stays a closed list in v1. `Turn.user` is a string;
times are whole epoch milliseconds. A stream epoch (rule 5) and rule 10 are
not schema matters: rule 10 is in the schema's `turn.close` description, the
epoch is left to lane UX-V2. The reducer also keeps three fields it used to
drop: `Session.liveTok`, `Block.runAt`, and `ttftMs` and `rounds` in a
turn's usage. Its value lists (states, modes, error kinds) are now the
generated ones, so it cannot name a state the schema does not.

These are choices this lane made where the plan left the detail open:

- `Turn.attachments` and `Ask.openedAt` are additions to section 3.1, and the
  plan text has to carry them at the freeze. `openedAt` gives "the oldest
  open Ask" (Ctrl+G) an order across sessions. It is always set in the state
  and optional on the wire: `ask.open` takes it from the op, and a snapshot
  row without it gets the snapshot's `at`, so a snapshot built to the plan
  still folds.
- A Task created by a partial `task.upsert` (no `kind` yet) has kind
  `unknown`, which is not a plan kind. It draws as a dim notice row (rule 7)
  until an upsert names the kind. The schema should either require `kind` on
  the first upsert or name this placeholder.
- `Block.error.kind` is a closed list here: an unknown error kind drops the
  `error` field, not the block. If emitters may add error kinds, make it an
  open string like block and task kinds.
- `Turn.user` is a string, empty for a turn no user message started.
- Times are epoch milliseconds.
- "Needs you" is derived from open Asks (`openAsks`). The reducer does not
  write `Task.askId` or a block's `waiting` state; the emitter sets both.
- Rule 5 exists because a lower `seq` after an emitter restart looks the same
  as a replay. If the SSE layer (UX-V2) carries a stream epoch, the reducer
  can do this itself. Until then a client that is stale after a gap and then
  reconnects to a restarted emitter must call `expectSnapshot`, or the
  session stays stale.
- Rule 10 is not in the plan text.

## project(): the bridge wire → ops

Added 2026-11-26 by lane UX-C2 (plan section 3.4, phase 1: no server change).
`src/project` reads the JSONL the companion bridge already speaks and emits
the ops above. It is deleted when every venue emits ops natively.

```ts
import { createProjection, project, projectBridgeExit } from ".../r4-console-core/src/project";

const projection = createProjection();           // one per bridge process
for (const entry of wire) {                       // { at, dir: "in" | "out", line }
  for (const op of project(projection, entry)) state = applyOp(state, op);
}
// when the bridge process ends:
for (const op of projectBridgeExit(projection, Date.now(), exitCode)) state = applyOp(state, op);
```

Feed it **every line in wire order, both directions**. The user line of a
turn is in the console's own request, and an Ask's answer in the console's
own `approval_response` / `ask_user_response`; the bridge repeats neither.
`at` is the client's clock (epoch milliseconds) when it read or wrote the
line. Nothing is emitted before `initialize` answers: that reply is the
`session.snapshot`. `seq` is counted per session id for the life of the
Projection: a session id counts from 1 the first time, and keeps counting
when it is initialized or loaded again, also after another session was
loaded in between (A, B, A). So the reducer that still holds A takes A's
new snapshot without `expectSnapshot`; only a new Projection (a restarted
bridge client) needs that call (reducer rule 5). `package.json` has no
`./project` export yet (not a lane file of UX-C2): import by path, as the
shims do.

### Every line type maps to ops or is dropped on purpose

`src/project/lines.ts` (`BRIDGE_LINES`) is the inventory: one row per line
type with the ops it becomes, or the reason it becomes none.
`tests/project/inventory.test.ts` reads the bridge's own lists out of the
code (`CompanionEventType` in `r4/src/r4/companion/agent.py`, the control
schema's `EVENT` names, the console's channel table in
`packages/r4-tui-v3/src/bridge/wire.ts`) and fails when one has no row
(when it runs: see "Tests" for the CI gap on an `r4/`-only change). A line
of a type nobody listed emits nothing and is counted in
`projection.unknown`.

| Line | Becomes |
|---|---|
| reply to `initialize`, `load_session` | `session.snapshot` (earlier messages as closed turns with text blocks) |
| request `send_message` / `confirm_plan` / `dispatch_slash_command`, event `turn_opened` | `turn.open` (user line from the request, id from the event) |
| events `response_chunk`, `response_done` | a `text` block, streamed |
| envelopes `thinking_delta`, `thinking_done` | a `thinking` block, streamed |
| event `thinking` (`context_pack`), event `tool_selection` | one `context` block per turn: `3 passages · skills code, residual-report · 31/125 tools` |
| envelope `tool_call_start`, event `tool_call` | a `tool` block |
| events `tool_result`, `tool_blocked` | `block.close` `ok` / `failed` / `stopped` / `blocked`; `artifact.add` for a written file |
| `approval_request`, `approval_response` | `ask.open` / `ask.resolve`; the tool block goes `waiting`, then `running` |
| `ask_user_request`, `ask_user_response` | an `ask` block, `ask.open` / `ask.resolve` |
| events `agent_spawn`, `agent_result` | `task.upsert` (`kind: agent`) and a `task` block |
| reply to `inspect_subagent` | the sub-agent's turns (`Turn.taskId`) and blocks |
| envelope `cost` | `session.patch` (`ctxPct`, `model`); the turn's usage at `turn.close` |
| reply to a turn method | `turn.close` `done` with usage and citations, or an `error` block and `turn.close` `failed` |
| `turn_stopped`, a turn reply with `cancelled: true` | open Asks expire, `turn.close` `stopped` (see "A user Stop") |
| `session_title`, any reply that carries this session | `session.patch` (`title`, `model`, `mode`) |
| events `tools_disabled`, `context_compact`, `thinking` (`model_scale`) | a `notice` block |

Dropped on purpose (the reason is in the table row):

- **Duplicates.** The `tool_call_end` and `tool_selection` envelopes are
  built from the legacy line that follows them; the legacy line is the one
  that always goes out.
- **Not this module's.** `team_event` and `project_job_event` feed Task
  rows, which `src/tasks` (lane UX-T1) projects from the stores. Replies to
  the other RPC methods (about 130) are inventory or Task rows.
- **Not conversation.** `worktree_event`, `search_server_event`,
  `session_inbox`, `cancel_turn`.
- **Not sent.** `approval_decision`, `mode_change`, `budget_state`,
  `session_state`, `turn_progress` are in the control schema; the JSONL
  bridge sends none of them today.

### A user Stop on the real bridge

Verified against `bridge_server.py` (2026-11-26, review of UX-C2); the
recordings hold no stop.

1. **`turn_stopped` goes out twice.** `cancel_turn` writes it, then the
   turn's poll loop (`_poll_turn_once`) sees the cancel flag and writes it
   again. The first closes the turn as `stopped`; the repeat finds nothing
   to close and changes nothing.
2. **The reply is `ok: true`.** Its `response` is the stop marker
   (`(Generation stopped.)`) and it carries `cancelled: true`. It only
   confirms the stop: it closes a turn that is still open as `stopped`,
   never opens one, and its `response` is not printed.
3. **The fixture bridge of UX-F1 writes `turn_stopped` once**
   (`fixture-bridge/server.ts`), so a PTY journey does not cover the
   repeat; `tests/project/pairing.test.ts` does, on a hand-written wire.

### Spike 1: tool call ↔ result pairing

Verified on `fx-rich.jsonl` and against `bridge_server._forward_event`.

1. **A call is announced twice and ends twice.** Order on the wire:
   `tool_call_start` envelope, `cost` envelope, legacy `tool_call`; then
   `tool_call_end` envelope, legacy `tool_result` (or `tool_blocked`). All
   carry `tool_call_id`, so pairing is by id. The envelope end is built
   inside the forwarding of the legacy end line, so it never arrives alone.
2. **The first announcement adds the block, the second fills the argument.**
   `args_summary` is empty for most tools (`grep_search`, `glob_search`,
   `web_fetch`, …); the primary argument is the first of `command`, `code`,
   `pattern`, `query`, `q`, `url`, `path`, `file_path`, `task`, `question`
   in the legacy event's `arguments` JSON string (`primaryArgOf`).
3. **The legacy end line closes the block.** `tool_call_end.status` is only
   `done` / `error` / `cancelled`: it cannot tell a call blocked by policy
   from one that failed. `tool_blocked` → `blocked` with `error.kind:
   policy`; `tool_result` with `data.status: error` → `failed` with
   `error.kind: tool`; `cancelled` → `stopped`.
4. **An executor error is two lines.** The `error` event has no call id and
   repeats in the `tool_result` that follows; an `error` whose text starts
   with `Error executing ` is that echo and emits nothing. It is the only
   `error` event the companion emits today; any other text is an `error` block.
5. **Without call ids** (an older bridge) a result closes the oldest open
   call of the same tool name. An envelope without an id is ignored.
6. **An approval names the tool, not the call.** `approval_request` has
   `tool` and a request `id`, no `tool_call_id`: it pairs with the newest
   open call of that tool name. Two parallel calls of one tool that both
   ask would pair with the same block; the bridge asks one at a time today.
   The arguments (the Ask's `preview`) are only in the control envelope that
   precedes the line the console answers.
7. **No tool duration on the wire** (`duration_ms` is null). A block's
   clock is the client's: `startedAt` at the first announcement, `endedAt`
   at the end line.
8. **One owner per object.** `ask_user` and `*agent_spawn` calls get no tool
   block: the `ask` block and the `task` block stand for them. If such a
   call fails or is blocked, its tool block is added then, so a failure is
   never hidden.
9. **Result size** is `N lines`, or `N chars` for a one-line result
   (`result_chars` when the wire has it); `truncated` follows
   `result_truncated`, and then the count is of the preview.

### Spike 2: sub-agent event log → blocks

Verified on the `inspect_subagent` page of `fx-rich.jsonl` and against
`r4/src/r4/companion/subagent_sessions.py`.

1. **The parent's wire has two lines per sub-agent**, `agent_spawn` and
   `agent_result`, both with `agent_id`, `child_session_id` and
   `parent_agent_id`. The Task id is `agent_id`. `parent_agent_id` names the
   lead agent of the session, which is not a Task, so it becomes
   `Task.parentId` only when it names a known Task; a spawn seen inside a
   sub-agent's own log hangs under that sub-agent.
2. **`agent_result.duration_ms` is the one measured duration.** The Task's
   `endedAt` is `startedAt + duration_ms`; the line itself may arrive later
   or (in the fixture) much sooner.
3. **A background agent's result can arrive after the parent turn closed.**
   The `task` block is closed then; the reducer keeps it running across
   `turn.close` (rule 10).
4. **The sub-agent's own tool calls are only in its event log**, read page
   by page (polled). A page row is a stored legacy event (`event_type`,
   `message`, `data`, an ISO `timestamp`) plus four bookkeeping rows:
   `session_start` → `turn.open` (user line = the task text),
   `session_resume` → `turn.open` (a follow-up; user line = its message),
   `session_end` → `turn.close done`, and an `error` row with `data.status`
   → an `error` block and `turn.close` `failed` / `stopped`.
5. **Every other row goes through the same handlers as the session's wire**
   on the child's own thread, so a child's turn has the same block shapes.
   Ops are stamped with the row's own `timestamp`.
6. **Rows are taken once, by log id**, so a poll that re-reads a page adds
   nothing. The log stores `response_done` after the chunks; text is taken
   from it only when the round streamed none.
7. **A log read for an agent nobody announced** (a console attached later)
   creates the Task from the page's session record.
8. **Limits.** The log caps a payload (`event_payload_cap`, 8,000
   characters), so a child's tool body may be abridged. A child's approval
   arrives on the parent's wire with an `agent` *label*, not an id, so its
   Ask carries no `taskId`. A child turn has no usage.

### Typed errors

`classifyError` reads the `error` object of a failed reply. `rate_limit` is
both the model endpoint's 429 (`RateLimitError`) and the platform's own
quota refusal (`QuotaRefusedError`: request rate, daily tokens, session
cap); the text patterns catch an `APIError` that carries only a status.
`retryAfterS` is read from the message (`try again in 20s`): the wire has
no retry-after field, and a provider 429 names no delay. `bridge_exit` is
never the answer for a reply: only `projectBridgeExit`, which the client
calls when the process ended, emits it.

### Tests

```bash
bun test tests/project                                     # replay, pairing, errors, inventory
R4_GOLDEN_UPDATE=1 bun test tests/project/replay.test.ts   # refresh the golden states, then read the diff
```

`tests/project/replay.test.ts` folds the four recordings of lane UX-F1
(`packages/r4-tui-v3/tests/pty-live/fixture-bridge/recordings/`) through
`project()` and the reducer and compares the state with
`tests/project/golden/<name>.state.json`. The inventory test reads three
source files outside this package; the "Console core" CI job checks out the
whole repository.

**CI gap (2026-11-26, review of UX-C2).** The "Console core" job runs only
when the `tui` suite is in scope, and `scripts/ci_change_scope.py` does not
put `tui` in scope for a path under `r4/`. A PR that only adds a
`CompanionEventType` or a control envelope therefore merges green, and the
inventory test goes red on the next TUI-scoped PR. The fix is outside this
lane's files: add `tui` to the scope of
`r4/src/r4/companion/(agent|control_schema).py` and
`r4/src/r4/companion/ui/bridge_server.py`. Until then the inventory is
checked late, not at the change that breaks it.

### Points for the v1 freeze (UX-C3), from this lane

**Answered 2026-11-26 by lane UX-C3.** Live usage: `Session.liveTok`, sent by
`session.patch` (no op was added). The in/out split stays required: an
emitter with one total sends it as `tokIn` with `tokOut` 0, as `project()`
does. `project()` does not emit `liveTok`, `Block.runAt` or per-round usage
yet (it is not this lane's file); the renderer still reads `ui.liveTokens`.
No `turn.remove` in v1: it is left to the native emission lanes. The rest of
the list describes `project()`, not the contract, and stands.

- **No in/out token split on `cost`.** `Turn.usage` needs `tokIn` and
  `tokOut`; the `cost` envelope has one total. The split is taken from the
  cumulative `usage.summary` of the state replies when it moves; otherwise
  the whole count is `tokIn` and `tokOut` is 0 (the fixture, and every
  failed turn). Either make the fields optional beside a `tok` total, or
  have native emission send the split.
- **No live usage.** Usage arrives only at `turn.close`, so the live line's
  token count (plan section 2.2) has no source while a turn runs. A
  `turn.patch` op, or `usage` on `session.patch`, would carry it.
- **No op removes a turn.** `/clear` answers a new snapshot here. Rewind and
  edit-and-resend (`dropped_turn_ids` in a slash reply) leave the dropped
  turns in the state: `project()` cannot rebuild the kept turns' tool blocks
  from the journal, so it does not snapshot. Needs `turn.remove`.
- **A block has one `body`.** A tool block's body is its result; the full
  arguments are not kept (only `tool.primaryArg`, and the Ask's `preview`).
- **`Ask.allowNote` is false for every Ask**: `approval_response` carries
  only a decision and `ask_user_response` only an answer.
- **Approval option ids are the wire's** (`once`, `always`, `reject`); a
  question's option id is its label.
- **Ids.** Blocks are `<turn>:tool:<call id>`, `<turn>:task:<agent id>`,
  `<turn>:b<n>`, `<turn>:ask<n>`, `<turn>:cite<n>` (`b`/`ask`/`cite` share
  one counter); Asks `approval:<id>`, `question:<id>`; artifacts
  `file:<path>`, `cite:<artifact id>`. Native emission must produce the
  same ids for the contract test (plan section 3.4) to compare states.
- **Artifacts.** A successful `file_write` / `file_edit` / `apply_patch`
  registers a `file` (or `figure`, by extension) artifact; its existing tool
  row is enough, so it adds no second block. Each citation registers a
  `citation` artifact and immediately adds one semantic `artifact` block,
  linked by `ref.artifactId`. Files a shell command wrote are not detectable.
- **Session state** (`working`, `needs_you`, `error`, `idle`) is derived
  here from the open turn and the open Asks of the session's own thread.
- **Remote sessions.** A session whose `venue` is not `local` gets
  `detail: "limited"`. Mapping the venue worker's `partial` projection
  (text plus tool lines) is not done in this lane.

## The framework ban

`src/` imports only its own files. `tests/view/purity.test.ts` fails on any
package, `node:` or `bun:` import and on a relative import that leaves `src/`.
`tsconfig.json` compiles `src/` with no ambient types and no DOM lib, so a
use of `Bun`, `process` or `document` fails `bun run typecheck`.

`types: []` and `lib` stop only the automatic inclusion, so the same test
also fails on what would bring the globals back or silence the check: a
triple-slash `/// <reference ...>` directive, an ambient `declare` (anything
but `declare type` / `declare interface`), a `@ts-ignore`, `@ts-nocheck` or
`@ts-expect-error` comment, and the word `globalThis` outside two named
files. Those two read a host function through `globalThis` and have a pure
fallback: `displayWidth` in `src/lib/markdown-wrap.ts` and the terminal
width in `src/lib/term-width.ts`. (Added 2026-11-24: a file starting with
`/// <reference types="bun" />` used to pass the whole check.)

## Moved libs and their shims

Moved on 2026-11-24 with a one-line re-export left at the old path in
`packages/r4-tui-v3/src/lib/`: `tool-activity`, `tool-args`,
`markdown-tables`, `markdown-wrap`, and their imports `tool-glyph`,
`tool-icons`, `term-width`, `modified-files`, `workflow-activity`,
`pane-layout`. Their tests stay in the TUI package and run through the shims.

One change came with the move: `displayWidth` no longer names `Bun`. Under bun
it still calls `Bun.stringWidth`; elsewhere it uses `pureDisplayWidth`.

`tests/view/display-width.test.ts` holds the two equal on the supported
repertoire: the glyphs the console prints, the sample texts, CSI escapes
(colours, cursor and erase codes) and OSC strings (OSC 8 hyperlinks). It also
checks every assigned, printable code point from U+0020 to U+2FFFF for a valid
0/1/2-column fallback result, not host equality: supported Bun releases use
different Unicode width tables (2026-12-27: Bun 1.3.14 and 1.4.3 differ on
hundreds of Hangul, symbolic and ideographic code points). Host-version
changes therefore cannot redefine the web fallback's contract. Golden files
shared by the TUI and the web stay inside the tested repertoire; combining
marks or modifier letters without a base, and unassigned code points, remain
outside it.

`term-width` keeps module state (the last synced widths). The shim re-exports
the same module instance, so the classic shell and the core read one value.

New code imports from this package; the shims go away with the classic shell
(lane UX-RM).

## Develop

```bash
cd packages/r4-console-core
bun install
bun run check        # typecheck (src, then tests) + bun test
```

CI: job "Console core" in `.github/workflows/ci.yaml`, in the `tui` suite.
Complexity is at most 9 per function, tests included (`lizard -C 9`).
