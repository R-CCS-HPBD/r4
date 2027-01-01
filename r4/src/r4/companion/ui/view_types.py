"""Wire types of the console view contract, v1 (GENERATED from contracts/view/v1/view.schema.json).

Do not edit. Change the schema, then run: python scripts/view_contract_gen.py --write

One TypedDict per noun and per op, for the emitters of ``view_op`` lines (the
companion bridge, the session event stream). Keys are the wire's own names,
so a dict of these types is the JSON an emitter sends. Times are epoch
milliseconds.
"""

from __future__ import annotations

from typing import Final, Literal, TypedDict

SCHEMA_SHA256: Final = "56d24aea79af7decd80d9ee897fa152990e30d58f44e21b05e59d3280323cfa1"


# The permission mode of a session.
SESSION_MODES: Final = (
    "chat",
    "plan",
    "autopilot",
)
SessionMode = Literal[
    "chat",
    "plan",
    "autopilot",
]


# What a session is doing. `needs_you`: an Ask of the session is open.
SESSION_RUN_STATES: Final = (
    "idle",
    "working",
    "needs_you",
    "error",
)
SessionRunState = Literal[
    "idle",
    "working",
    "needs_you",
    "error",
]


# `limited`: a remote session that cannot deliver structured events yet.
SESSION_DETAILS: Final = (
    "full",
    "limited",
)
SessionDetail = Literal[
    "full",
    "limited",
]


class _SessionRequired(TypedDict):
    id: str
    # Project id; empty when the session has none.
    project: str
    title: str
    # Where the session runs, as the deployment names it (`local` for this machine).
    venue: str
    # Model name, as the deployment names it.
    model: str
    mode: SessionMode
    state: SessionRunState
    # Context window used, in percent.
    ctxPct: float
    detail: SessionDetail


# One conversation with the agent.
class Session(_SessionRequired, total=False):
    # Tokens the session's running turn has used so far (added 2026-11-26). A client shows
    # it only while a turn of the session runs.
    liveTok: int


# The status of a turn.
TURN_STATUSES: Final = (
    "running",
    "done",
    "failed",
    "stopped",
)
TurnStatus = Literal[
    "running",
    "done",
    "failed",
    "stopped",
]


# The statuses a closed turn can end in.
TURN_END_STATUSES: Final = (
    "done",
    "failed",
    "stopped",
)
TurnEndStatus = Literal[
    "done",
    "failed",
    "stopped",
]


class _TurnRoundRequired(TypedDict):
    tokIn: int
    tokOut: int


# Usage of one model round of a turn (added 2026-11-26).
class TurnRound(_TurnRoundRequired, total=False):
    # Time to the round's first token, in milliseconds.
    ttftMs: int


class _TurnUsageRequired(TypedDict):
    tokIn: int
    tokOut: int


# What a turn used. An emitter that knows only a total sends it as `tokIn` with `tokOut` 0.
class TurnUsage(_TurnUsageRequired, total=False):
    # In the deployment's billing unit.
    cost: float
    # Sources cited by the turn.
    cited: int
    # Time to the turn's first token, in milliseconds (added 2026-11-26).
    ttftMs: int
    # Per-round usage, in round order (added 2026-11-26).
    rounds: list[TurnRound]


# The kind of a block. Open: a kind a client does not know draws as a dim notice row.
BLOCK_KINDS: Final = (
    "context",
    "thinking",
    "text",
    "tool",
    "plan",
    "task",
    "ask",
    "artifact",
    "notice",
    "error",
)
BlockKind = str


# The state of a block. `waiting`: it waits for an Ask.
BLOCK_STATES: Final = (
    "running",
    "ok",
    "failed",
    "blocked",
    "waiting",
    "stopped",
)
BlockState = Literal[
    "running",
    "ok",
    "failed",
    "blocked",
    "waiting",
    "stopped",
]


# The states a closed block can end in.
BLOCK_END_STATES: Final = (
    "ok",
    "failed",
    "blocked",
    "stopped",
)
BlockEndState = Literal[
    "ok",
    "failed",
    "blocked",
    "stopped",
]


class _BlockToolRequired(TypedDict):
    name: str
    # The one argument that names the call (a path, a command).
    primaryArg: str


# The tool call a `tool` block shows.
class BlockTool(_BlockToolRequired, total=False):
    # The call's arguments as display text, cut by the emitter: what an expanded block
    # shows before the result (added 2026-12-14). Absent when the call announced none.
    args: str
    # Display text, e.g. `1.2 kB` or `40 lines`.
    resultSize: str
    truncated: bool


# The type of a failure. Closed in v1: a reducer drops an `error` of another kind.
ERROR_KINDS: Final = (
    "rate_limit",
    "auth",
    "model",
    "timeout",
    "tool",
    "policy",
    "bridge_exit",
)
ErrorKind = Literal[
    "rate_limit",
    "auth",
    "model",
    "timeout",
    "tool",
    "policy",
    "bridge_exit",
]


class _BlockErrorRequired(TypedDict):
    kind: ErrorKind


# The typed failure a block shows.
class BlockError(_BlockErrorRequired, total=False):
    # Seconds until a retry can work.
    retryAfterS: float


# The Task, Ask or Artifact a block stands for.
class BlockRef(TypedDict, total=False):
    taskId: str
    askId: str
    artifactId: str


class _BlockRequired(TypedDict):
    id: str
    turnId: str
    kind: BlockKind
    state: BlockState
    # Epoch milliseconds.
    startedAt: int
    # The one line a folded block shows.
    summary: str


# One typed row of a turn, in arrival order.
class Block(_BlockRequired, total=False):
    # Epoch milliseconds.
    endedAt: int
    # The expanded text: streamed text, a thought, a tool result.
    body: str
    tool: BlockTool
    error: BlockError
    ref: BlockRef
    # When the work the block shows began to run, when that is later than `startedAt`: a
    # tool that waited for an approval (added 2026-11-26). A client times the block from
    # it.
    runAt: int


class _TurnRequired(TypedDict):
    id: str
    sessionId: str
    # The seq of the op that opened the turn: its order in the session.
    seq: int
    # The user line; empty for a turn no user message started.
    user: str
    blocks: list[Block]
    status: TurnStatus
    # Epoch milliseconds.
    startedAt: int


# One user message (or one run of a Task) and the blocks that answer it.
class Turn(_TurnRequired, total=False):
    # Set when the turn belongs to a Task: a child's stream has the same shape.
    taskId: str
    # Attachment names shown as chips on the user line (added 2026-11-26).
    attachments: list[str]
    # Epoch milliseconds.
    endedAt: int
    usage: TurnUsage


# The kind of a Task. Open: a kind a client does not know draws as a dim notice row.
TASK_KINDS: Final = (
    "agent",
    "teamup",
    "role",
    "loop",
    "iteration",
    "workflow",
    "step",
    "job",
)
TaskKind = str


# The state of a Task. `waiting`: an Ask is open; `sleeping`: it wakes at `wakeAt`.
TASK_STATES: Final = (
    "queued",
    "running",
    "waiting",
    "sleeping",
    "done",
    "failed",
    "stopped",
)
TaskState = Literal[
    "queued",
    "running",
    "waiting",
    "sleeping",
    "done",
    "failed",
    "stopped",
]


# `n` of `m` done.
class TaskProgress(TypedDict):
    n: int
    m: int


# Where a Task runs outside the session, in the deployment's own names.
class TaskExternal(TypedDict, total=False):
    jobId: str
    venue: str
    partition: str
    runId: str


class _TaskRequired(TypedDict):
    id: str
    sessionId: str
    kind: TaskKind
    title: str
    state: TaskState
    # The Task takes stop, pause and resume.
    steerable: bool


# A running thing: a sub-agent, a team-up and its roles, a loop, a workflow run, a job.
class Task(_TaskRequired, total=False):
    parentId: str
    # What the Task is doing now, one line.
    activity: str
    progress: TaskProgress
    # Epoch milliseconds.
    startedAt: int
    # Epoch milliseconds.
    endedAt: int
    # Epoch milliseconds.
    wakeAt: int
    # The open Ask the Task waits for.
    askId: str
    external: TaskExternal


# The kind of an Ask.
ASK_KINDS: Final = (
    "approval",
    "question",
    "plan",
)
AskKind = Literal[
    "approval",
    "question",
    "plan",
]


# The state of an Ask.
ASK_STATES: Final = (
    "open",
    "answered",
    "expired",
)
AskState = Literal[
    "open",
    "answered",
    "expired",
]


# The states a resolved Ask can end in.
ASK_END_STATES: Final = (
    "answered",
    "expired",
)
AskEndState = Literal[
    "answered",
    "expired",
]


# One choice of an Ask.
class AskOption(TypedDict):
    id: str
    label: str


class _AskRequired(TypedDict):
    id: str
    sessionId: str
    kind: AskKind
    prompt: str
    options: list[AskOption]
    # The answer may carry a free-text note.
    allowNote: bool
    state: AskState


# A decision the user is asked for.
class Ask(_AskRequired, total=False):
    taskId: str
    # The block the Ask is shown at.
    blockId: str
    # What is asked about: a command, a diff, a plan.
    preview: str
    reason: str
    # The id of the chosen option, or free text for a question without options.
    answer: str
    note: str
    # True when the user closed the Ask without an answer (added 2027-01-01, UX review
    # 2026-12-30). The state is `expired`, so a client that does not know the field still
    # closes the Ask; one that does shows `dismissed` and keeps `expired` for an Ask that
    # ran out.
    dismissed: bool
    # When the Ask opened, epoch milliseconds (added 2026-11-26). Optional on the wire: a
    # reducer uses the `at` of the op that carried the Ask.
    openedAt: int


# The kind of an Artifact. Open, like block and task kinds.
ARTIFACT_KINDS: Final = (
    "file",
    "diff",
    "table",
    "figure",
    "log",
    "citation",
    "dag",
    "terminal",
)
ArtifactKind = str


# The turn or Task that produced an Artifact.
class ArtifactOrigin(TypedDict, total=False):
    turnId: str
    taskId: str


class _ArtifactRequired(TypedDict):
    id: str
    sessionId: str
    kind: ArtifactKind
    title: str
    # Where the content is: a path, a URL, an id of the deployment's store.
    ref: str


# Something a session produced.
class Artifact(_ArtifactRequired, total=False):
    producedBy: ArtifactOrigin


# The session fields a `session.patch` may change.
class SessionPatch(TypedDict, total=False):
    title: str
    model: str
    mode: SessionMode
    state: SessionRunState
    ctxPct: float
    detail: SessionDetail
    liveTok: int


SESSION_PATCH_KEYS: Final = (
    "title",
    "model",
    "mode",
    "state",
    "ctxPct",
    "detail",
    "liveTok",
)


class _TurnOpenRequired(TypedDict):
    id: str


# The turn a `turn.open` starts. Its `seq` and `startedAt` come from the op.
class TurnOpen(_TurnOpenRequired, total=False):
    taskId: str
    user: str
    attachments: list[str]


# The block fields an emitter may set after `block.add`.
class BlockFields(TypedDict, total=False):
    # The one line a folded block shows.
    summary: str
    # The expanded text: streamed text, a thought, a tool result.
    body: str
    tool: BlockTool
    error: BlockError
    ref: BlockRef
    # When the work the block shows began to run, when that is later than `startedAt`: a
    # tool that waited for an approval (added 2026-11-26). A client times the block from
    # it.
    runAt: int


# The `patch` of a `block.patch`: the fields plus a state.
class BlockSet(TypedDict, total=False):
    # The one line a folded block shows.
    summary: str
    # The expanded text: streamed text, a thought, a tool result.
    body: str
    tool: BlockTool
    error: BlockError
    ref: BlockRef
    # When the work the block shows began to run, when that is later than `startedAt`: a
    # tool that waited for an approval (added 2026-11-26). A client times the block from
    # it.
    runAt: int
    state: BlockState


class _BlockAddRequired(TypedDict):
    id: str
    turnId: str
    kind: BlockKind


# The block a `block.add` appends. Its `startedAt` comes from the op; `state` defaults to
# `running`.
class BlockAdd(_BlockAddRequired, total=False):
    # The one line a folded block shows.
    summary: str
    # The expanded text: streamed text, a thought, a tool result.
    body: str
    tool: BlockTool
    error: BlockError
    ref: BlockRef
    # When the work the block shows began to run, when that is later than `startedAt`: a
    # tool that waited for an approval (added 2026-11-26). A client times the block from
    # it.
    runAt: int
    state: BlockState


class _TaskUpsertRequired(TypedDict):
    id: str


# The Task a `task.upsert` creates or updates. A new id creates the Task (send `kind`,
# `title`, `state` and `steerable` with it: without `kind` it draws as a dim notice row); a
# known id merges the given fields. `null` removes an optional field.
class TaskUpsert(_TaskUpsertRequired, total=False):
    kind: TaskKind
    title: str
    state: TaskState
    steerable: bool
    parentId: str | None
    # What the Task is doing now, one line.
    activity: str | None
    progress: TaskProgress | None
    # Epoch milliseconds.
    startedAt: int | None
    # Epoch milliseconds.
    endedAt: int | None
    # Epoch milliseconds.
    wakeAt: int | None
    # The open Ask the Task waits for.
    askId: str | None
    external: TaskExternal | None


class _AskOpenRequired(TypedDict):
    id: str
    kind: AskKind
    prompt: str
    options: list[AskOption]
    # The answer may carry a free-text note.
    allowNote: bool


# The Ask an `ask.open` opens. Its `openedAt` comes from the op.
class AskOpen(_AskOpenRequired, total=False):
    taskId: str
    # The block the Ask is shown at.
    blockId: str
    # What is asked about: a command, a diff, a plan.
    preview: str
    reason: str


class _ArtifactNewRequired(TypedDict):
    id: str
    kind: ArtifactKind
    title: str
    # Where the content is: a path, a URL, an id of the deployment's store.
    ref: str


# The Artifact an `artifact.add` registers; the same id replaces it.
class ArtifactNew(_ArtifactNewRequired, total=False):
    producedBy: ArtifactOrigin


# What every op carries, beside its name and its payload.
class OpBase(TypedDict):
    # Contract version.
    v: Literal[1]
    # Session id.
    sid: str
    # Counts up by one per session.
    seq: int
    # Epoch milliseconds.
    at: int
    # The op name. A consumer ignores a name it does not know.
    op: str


# Full state of a session: the first message of a stream, and after a gap.
class SessionSnapshotOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["session.snapshot"]
    session: Session
    turns: list[Turn]
    tasks: list[Task]
    asks: list[Ask]
    artifacts: list[Artifact]


# Changes session fields.
class SessionPatchOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["session.patch"]
    patch: SessionPatch


# Starts a running turn.
class TurnOpenOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["turn.open"]
    turn: TurnOpen


class _TurnCloseOpRequired(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["turn.close"]
    turnId: str
    status: TurnEndStatus


# Closes a turn with its status and usage; blocks still running are settled.
class TurnCloseOp(_TurnCloseOpRequired, total=False):
    usage: TurnUsage


# Appends a block to a turn.
class BlockAddOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["block.add"]
    block: BlockAdd


class _BlockPatchOpRequired(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["block.patch"]
    blockId: str


# Streams text onto a block's body, or sets fields and state.
class BlockPatchOp(_BlockPatchOpRequired, total=False):
    # Streamed text: appended to the block's body.
    append: str
    patch: BlockSet


class _BlockCloseOpRequired(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["block.close"]
    blockId: str
    state: BlockEndState


# Gives a block its final state; its `endedAt` comes from the op.
class BlockCloseOp(_BlockCloseOpRequired, total=False):
    patch: BlockFields


# Creates or updates a Task (idempotent by id).
class TaskUpsertOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["task.upsert"]
    task: TaskUpsert


# Opens an Ask.
class AskOpenOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["ask.open"]
    ask: AskOpen


class _AskResolveOpRequired(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["ask.resolve"]
    askId: str


# Records the answer to an Ask.
class AskResolveOp(_AskResolveOpRequired, total=False):
    # Default `answered`.
    state: AskEndState
    answer: str
    note: str
    # True when the user closed the Ask without an answer; sent with `state: expired`
    # (added 2027-01-01).
    dismissed: bool


# Registers an Artifact.
class ArtifactAddOp(TypedDict):
    v: Literal[1]
    sid: str
    seq: int
    at: int
    op: Literal["artifact.add"]
    artifact: ArtifactNew


# Any op of the view contract.
ViewOp = (
    SessionSnapshotOp
    | SessionPatchOp
    | TurnOpenOp
    | TurnCloseOp
    | BlockAddOp
    | BlockPatchOp
    | BlockCloseOp
    | TaskUpsertOp
    | AskOpenOp
    | AskResolveOp
    | ArtifactAddOp
)


VIEW_VERSION: Final = 1
OP_NAMES: Final = (
    "session.snapshot",
    "session.patch",
    "turn.open",
    "turn.close",
    "block.add",
    "block.patch",
    "block.close",
    "task.upsert",
    "ask.open",
    "ask.resolve",
    "artifact.add",
)
