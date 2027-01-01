/**
 * One builder per noun, shared by the op handlers and by `session.snapshot`
 * (handlers.ts). Both paths store a row through the same typed pick
 * (fields.ts), so a snapshot row and a row built op by op have one shape:
 * named fields only, each of its contract type, JSON nulls dropped, required
 * fields defaulted.
 *
 * Defaults for a required field that is missing or of the wrong type: a turn
 * is `running`, a block `running` with an empty summary, a task `queued`
 * with kind `unknown` and its id as title, an ask an open `question`, an
 * artifact a `file`. Times default to the op's `at`, a turn's seq to the
 * op's `seq`.
 */

import {
  type Parse,
  type Rec,
  type Spec,
  bool,
  id,
  isId,
  isRecord,
  list,
  merge,
  num,
  oneOf,
  pick,
  seqNo,
  shape,
  str,
} from "./fields";
import { placeholderSession } from "./state";
import {
  type Artifact,
  type Ask,
  type AskOption,
  type Block,
  type Session,
  type Task,
  type Turn,
  type TurnUsage,
  ASK_END_STATES,
  ASK_KINDS,
  ASK_STATES,
  BLOCK_END_STATES,
  BLOCK_STATES,
  ERROR_KINDS,
  SESSION_DETAILS,
  SESSION_MODES,
  SESSION_PATCH_KEYS,
  SESSION_RUN_STATES,
  TASK_STATES,
  TURN_END_STATUSES,
  TURN_STATUSES,
} from "./types";

/** The seq and time of the op a row is built from. */
export interface Stamp {
  seq: number;
  at: number;
}

// The value lists are the schema's own (types.gen.ts), so the reducer and
// contracts/view/v1/view.schema.json cannot name different states.
export { ASK_END_STATES, BLOCK_END_STATES, TURN_END_STATUSES };

// ── Session ─────────────────────────────────────────────────────────────────

const SESSION: Spec = {
  project: str,
  title: str,
  venue: str,
  model: str,
  mode: oneOf(SESSION_MODES),
  state: oneOf(SESSION_RUN_STATES),
  ctxPct: num,
  detail: oneOf(SESSION_DETAILS),
  liveTok: num,
};

/** The session fields a `session.patch` may change, with their parsers. */
export const SESSION_PATCH: Spec = Object.fromEntries(
  SESSION_PATCH_KEYS.map((key): [string, Parse] => [key, SESSION[key] as Parse]),
);

export function sessionRow(input: Rec, sid: string): Session {
  return { ...placeholderSession(sid), ...pick(input, SESSION) };
}

// ── Blocks ──────────────────────────────────────────────────────────────────

/** The fields an emitter may set on a block (types.ts BlockFields). */
export const BLOCK_FIELDS: Spec = {
  summary: str,
  body: str,
  tool: shape({ name: str, primaryArg: str }, { args: str, resultSize: str, truncated: bool }),
  error: shape({ kind: oneOf(ERROR_KINDS) }, { retryAfterS: num }),
  ref: shape({}, { taskId: id, askId: id, artifactId: id }),
  runAt: num,
};
/** `block.add` and `block.patch`: the fields plus a state. */
export const BLOCK_SET: Spec = { ...BLOCK_FIELDS, state: oneOf(BLOCK_STATES) };
/** A block inside a snapshot also carries its times. */
export const BLOCK_ROW: Spec = { ...BLOCK_SET, startedAt: num, endedAt: num };

/** A block of `turnId`, or null without an id or a kind. */
export function blockRow(input: unknown, turnId: string, at: number, spec: Spec): Block | null {
  if (!isRecord(input) || !isId(input.id) || typeof input.kind !== "string") return null;
  const base = { id: input.id, turnId, kind: input.kind, state: "running", startedAt: at, summary: "" };
  return { ...base, ...pick(input, spec) } as Block;
}

// ── Turns ───────────────────────────────────────────────────────────────────

const ROUND = shape({ tokIn: num, tokOut: num }, { ttftMs: num });
const USAGE = shape({ tokIn: num, tokOut: num }, { cost: num, cited: num, ttftMs: num, rounds: list(ROUND) });

/** `usage` picked by name, or undefined without numeric `tokIn` and `tokOut`. */
export const usageOf = USAGE as (value: unknown) => TurnUsage | undefined;

/** `turn.open`: what the emitter may set. */
export const TURN_OPEN: Spec = { taskId: id, user: str, attachments: list(str) };
/** A turn inside a snapshot also carries its order, outcome and times. */
export const TURN_ROW: Spec = {
  ...TURN_OPEN,
  seq: seqNo,
  status: oneOf(TURN_STATUSES),
  startedAt: num,
  endedAt: num,
  usage: USAGE,
};

/** A turn without blocks; the caller checked `input.id`. */
export function turnRow(input: Rec, sid: string, stamp: Stamp, spec: Spec): Turn {
  const base = { id: input.id, sessionId: sid, seq: stamp.seq, user: "", blocks: [], status: "running", startedAt: stamp.at };
  return { ...base, ...pick(input, spec) } as Turn;
}

// ── Tasks ───────────────────────────────────────────────────────────────────

const TASK_OPTIONAL: Spec = {
  parentId: id,
  activity: str,
  progress: shape({ n: num, m: num }),
  startedAt: num,
  endedAt: num,
  wakeAt: num,
  askId: id,
  external: shape({}, { jobId: str, venue: str, partition: str, runId: str }),
};
const TASK: Spec = { kind: id, title: str, state: oneOf(TASK_STATES), steerable: bool, ...TASK_OPTIONAL };
const TASK_CLEARABLE = Object.keys(TASK_OPTIONAL);

/** The Task a partial `task.upsert` creates. `unknown` is not a plan kind:
 * the row draws as a dim notice until an upsert names the kind. */
function newTask(taskId: string, sid: string): Task {
  return { id: taskId, sessionId: sid, kind: "unknown", title: taskId, state: "queued", steerable: false };
}

/** `base` (or a new Task) with the fields of `input`; the caller checked
 * `input.id`. With `clear`, a null optional field is removed (`task.upsert`). */
export function taskRow(input: Rec, sid: string, base: Task | undefined, clear: boolean): Task {
  const fields = pick(input, TASK, clear ? TASK_CLEARABLE : []);
  return merge(base ?? newTask(input.id as string, sid), fields);
}

// ── Asks ────────────────────────────────────────────────────────────────────

const OPTIONS = list(shape({ id, label: str })) as (value: unknown) => AskOption[] | undefined;

/** `ask.open`: what the emitter may set, `options` and `allowNote` aside. */
export const ASK_OPEN: Spec = { taskId: id, blockId: id, kind: oneOf(ASK_KINDS), prompt: str, preview: str, reason: str };
/** An ask inside a snapshot also carries its outcome and its opening time. */
export const ASK_ROW: Spec = { ...ASK_OPEN, state: oneOf(ASK_STATES), answer: str, note: str, dismissed: bool, openedAt: num };
/** `ask.resolve`: what the answer carries. */
export const ASK_ANSWER: Spec = { answer: str, note: str, dismissed: bool };

/** An Ask, or null when `options` is not a list of `{ id, label }`. The
 * caller checked `input.id`. */
export function askRow(input: Rec, sid: string, at: number, spec: Spec): Ask | null {
  const options = OPTIONS(input.options);
  if (!options) return null;
  const base = { id: input.id, sessionId: sid, kind: "question", prompt: "", state: "open", openedAt: at };
  return { ...base, ...pick(input, spec), options, allowNote: input.allowNote === true } as Ask;
}

// ── Artifacts ───────────────────────────────────────────────────────────────

const ARTIFACT: Spec = { kind: id, title: str, ref: str, producedBy: shape({}, { turnId: id, taskId: id }) };

/** An Artifact; the caller checked `input.id`. */
export function artifactRow(input: Rec, sid: string): Artifact {
  const base = { id: input.id, sessionId: sid, kind: "file", title: input.id, ref: "" };
  return { ...base, ...pick(input, ARTIFACT) } as Artifact;
}
