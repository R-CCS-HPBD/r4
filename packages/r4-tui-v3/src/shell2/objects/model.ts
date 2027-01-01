/** Semantic rows → one focus/selection snapshot. Pure, session-scoped UI state only. */
import { DETAIL_LINES, type Row, turnFooterId } from "../../../../r4-console-core/src/render/index";
import { type Block, blockDisplayKind, type SessionView, type Turn, turnsOf } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import type {
  FocusMove,
  ObjectActivation,
  ObjectControllerState,
  ObjectFrameInput,
  ObjectSelection,
  ThreadObject,
} from "./types";

interface BlockOwner {
  readonly block: Block;
  readonly turn: Turn;
}

interface ThreadMetadata {
  readonly blocks: ReadonlyMap<string, BlockOwner>;
  readonly footers: ReadonlyMap<string, Turn>;
}

export const NO_OBJECT = "that object is no longer on this Thread";

export function initialObjectState(sid = "", taskId?: string): ObjectControllerState {
  return { sid, index: -1, expand: {}, ...(taskId === undefined ? {} : { taskId }) };
}

/** Explicit host teardown / session-clear hook. New updates also scope by sid. */
export function clearObjectState(): ObjectControllerState {
  return initialObjectState();
}

function metadataOf(view: SessionView, taskId: string | undefined): ThreadMetadata {
  const blocks = new Map<string, BlockOwner>();
  const footers = new Map<string, Turn>();
  for (const turn of turnsOf(view, taskId)) {
    footers.set(turnFooterId(turn), turn);
    for (const block of turn.blocks) blocks.set(block.id, { block, turn });
  }
  return { blocks, footers };
}

function kindOf(block: Block): ThreadObject["kind"] {
  if (block.kind === "task") return "task";
  if (block.kind === "artifact") return "artifact";
  if (block.kind === "ask") return "ask";
  return "block";
}

function blockObject(row: Row, rowIndex: number, owner: BlockOwner, input: ObjectFrameInput): ThreadObject {
  const { block, turn } = owner;
  const taskId = block.ref?.taskId;
  const artifactId = block.ref?.artifactId;
  const askId = block.ref?.askId;
  const task = taskId === undefined ? undefined : tableGet(input.view.tasks, taskId);
  const artifact = artifactId === undefined ? undefined : tableGet(input.view.artifacts, artifactId);
  const ask = askId === undefined ? undefined : tableGet(input.view.asks, askId);
  return {
    id: row.id as string,
    rowIndex,
    kind: kindOf(block),
    expandable: row.expandable === true,
    turn,
    block,
    ...(task ? { task } : {}),
    ...(artifact ? { artifact } : {}),
    ...(ask ? { ask } : {}),
  };
}

function foldOwner(id: string, metadata: ThreadMetadata): BlockOwner | undefined {
  if (!id.startsWith("fold:")) return undefined;
  const owner = metadata.blocks.get(id.slice("fold:".length));
  return owner !== undefined && `fold:${owner.block.id}` === id ? owner : undefined;
}

function objectOf(row: Row, rowIndex: number, input: ObjectFrameInput, metadata: ThreadMetadata): ThreadObject | undefined {
  if (row.id === undefined || row.id === "") return undefined;
  const owner = metadata.blocks.get(row.id);
  if (owner) return blockObject(row, rowIndex, owner, input);
  const turn = metadata.footers.get(row.id);
  if (turn) return { id: row.id, rowIndex, kind: "turn", expandable: row.expandable === true, turn };
  const folded = foldOwner(row.id, metadata);
  return folded ? { id: row.id, rowIndex, kind: "fold", expandable: row.expandable === true, turn: folded.turn } : undefined;
}

/** Semantic block/fold/turn rows only; decorative and unknown-id rows are ignored. */
export function threadObjects(input: ObjectFrameInput): readonly ThreadObject[] {
  const metadata = metadataOf(input.view, input.taskId);
  const seen = new Set<string>();
  const objects: ThreadObject[] = [];
  for (const [rowIndex, row] of input.screen.thread.entries()) {
    const object = objectOf(row, rowIndex, input, metadata);
    if (!object || seen.has(object.id)) continue;
    seen.add(object.id);
    objects.push(object);
  }
  return objects;
}

function clampIndex(index: number, last: number): number {
  if (last < 0) return -1;
  const whole = Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.max(0, Math.min(last, whole));
}

function selectionOf(state: ObjectControllerState, objects: readonly ThreadObject[], detail = false): ObjectSelection {
  const focusedIndex = state.focusId === undefined ? -1 : objects.findIndex((object) => object.id === state.focusId);
  const focused = focusedIndex < 0 ? undefined : objects[focusedIndex];
  return { state, objects, focusedIndex, focused, detail, ui: { focus: focused?.id, expand: state.expand } };
}

function reconciled(state: ObjectControllerState, objects: readonly ThreadObject[]): ObjectControllerState {
  const index = clampIndex(state.index, objects.length - 1);
  if (state.focusId === undefined) return index === state.index ? state : { ...state, index };
  if (objects.length === 0) return { ...state, index: -1, focusId: undefined };
  const found = objects.findIndex((object) => object.id === state.focusId);
  if (found >= 0) return found === state.index ? state : { ...state, index: found };
  return { ...state, index, focusId: objects[index]?.id };
}

/** Derive the next frame and restore focus by id, or clamp its old index. */
export function updateObjectSelection(previous: ObjectControllerState, input: ObjectFrameInput): ObjectSelection {
  const sid = input.view.session.id;
  const sameThread = previous.sid === sid && previous.taskId === input.taskId;
  const scoped = sameThread ? previous : initialObjectState(sid, input.taskId);
  const objects = threadObjects(input);
  return selectionOf(reconciled(scoped, objects), objects, input.detail === true);
}

export function objectAt(selection: ObjectSelection, id?: string): ThreadObject | undefined {
  const wanted = id ?? selection.focused?.id;
  return wanted === undefined ? undefined : selection.objects.find((object) => object.id === wanted);
}

function focusIndex(selection: ObjectSelection, index: number): ObjectSelection {
  const clamped = clampIndex(index, selection.objects.length - 1);
  const target = clamped < 0 ? undefined : selection.objects[clamped];
  const state = { ...selection.state, index: clamped, focusId: target?.id };
  return target?.id === selection.focused?.id ? selection : selectionOf(state, selection.objects, selection.detail);
}

/** Focus by semantic id (no-op for an unknown id) or by clamped index. */
export function focusObject(selection: ObjectSelection, target: string | number): ObjectSelection {
  if (typeof target === "number") return focusIndex(selection, target);
  const index = selection.objects.findIndex((object) => object.id === target);
  return index < 0 ? selection : focusIndex(selection, index);
}

function backwards(move: FocusMove): boolean {
  return move === "previous" || move === "pagePrevious" || move === "last";
}

function pageMove(move: FocusMove): boolean {
  return move === "pageNext" || move === "pagePrevious";
}

function pageDistance(page: number): number {
  return Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;
}

function moveIndex(selection: ObjectSelection, move: FocusMove, page: number): number {
  const current = selection.focusedIndex;
  const last = selection.objects.length - 1;
  if (move === "first") return 0;
  if (move === "last") return last;
  const backward = backwards(move);
  if (current < 0) return backward ? last : 0;
  const distance = pageMove(move) ? pageDistance(page) : 1;
  return current + (backward ? -distance : distance);
}

/** Arrows select when nothing was focused and stop at either end, never blur. */
export function moveObjectFocus(selection: ObjectSelection, move: FocusMove, page = 1): ObjectSelection {
  return focusIndex(selection, moveIndex(selection, move, page));
}

export function blurObject(selection: ObjectSelection): ObjectSelection {
  return selection.focused ? selectionOf({ ...selection.state, focusId: undefined }, selection.objects, selection.detail) : selection;
}

function expansionLevel(selection: ObjectSelection, id: string): number {
  const own = Object.hasOwn(selection.state.expand, id) ? selection.state.expand[id] : undefined;
  if (own === 0 || own === 1 || own === 2) return own;
  return selection.detail ? 1 : 0;
}

function linesOf(text: string | undefined): number {
  const kept = (text ?? "").replace(/\n+$/u, "");
  return kept === "" ? 0 : kept.split("\n").length;
}

const BAR_DETAIL_KINDS = new Set(["tool", "context", "notice", "error"]);

function hasWholeBody(object: ThreadObject): boolean {
  if (object.kind !== "block" || !object.block) return false;
  if (!BAR_DETAIL_KINDS.has(blockDisplayKind(object.block))) return false;
  // The call (a tool's arguments text) and the body are each capped.
  return [object.block.body, object.block.tool?.args].some((text) => linesOf(text) > DETAIL_LINES);
}

function expandedRecord(selection: ObjectSelection, id: string, level: number): Readonly<Record<string, number>> {
  const entries = Object.entries(selection.state.expand).filter(
    ([key, value]) => key !== id && (value === 0 || value === 1 || value === 2),
  );
  return Object.fromEntries([...entries, [id, level]]);
}

function unavailable(selection: ObjectSelection, reason: string): ObjectActivation {
  return { selection, action: { kind: "unavailable", verb: "disclose", reason } };
}

/** Cycle closed → capped detail → whole body → closed, when the core has a cap. */
export function discloseObject(selection: ObjectSelection, id?: string): ObjectActivation {
  const object = objectAt(selection, id);
  if (!object) return unavailable(selection, NO_OBJECT);
  if (!object.expandable) return unavailable(selection, `${object.id} has no detail to disclose`);
  const current = expansionLevel(selection, object.id);
  const next = current === 0 ? 1 : current === 1 && hasWholeBody(object) ? 2 : 0;
  const state = { ...selection.state, expand: expandedRecord(selection, object.id, next) };
  return { selection: selectionOf(state, selection.objects, selection.detail) };
}

/** A turn's `details` verb (2026-12-24; it only showed a toast): every
 * object of the turn that has detail opens, its footer included; when all
 * of them are open already, they close. Objects of other turns keep their
 * state. */
export function discloseTurn(selection: ObjectSelection, turnId: string): ObjectSelection {
  const own = selection.objects.filter((object) => object.turn.id === turnId && object.expandable);
  if (own.length === 0) return selection;
  const level = own.every((object) => expansionLevel(selection, object.id) > 0) ? 0 : 1;
  const ids = new Set(own.map((object) => object.id));
  const kept = Object.entries(selection.state.expand).filter(([key]) => !ids.has(key));
  const expand = Object.fromEntries([...kept, ...own.map((object) => [object.id, level] as const)]);
  return selectionOf({ ...selection.state, expand }, selection.objects, selection.detail);
}

/** The id of the object a row on screen belongs to: the nearest row at or
 * above it that starts one (`Row.id`; an object's detail rows are under
 * its first row). Undefined when that first row is scrolled off. */
export function rowObjectId(rows: readonly Pick<Row, "id">[], row: number): string | undefined {
  return rows.slice(0, row + 1).findLast((one) => one.id !== undefined)?.id;
}

/** The objects a click opens and closes; a Task, an Artifact and an Ask
 * have an owner to open, which stays the keyboard's (Tab, then Enter). */
const CLICK_KINDS: ReadonlySet<string> = new Set(["block", "fold", "turn"]);

/** A click on the row at `row` of the rows on screen (QA 2026-12-14: "the
 * tool calls cannot be expanded"): the row's object opens or closes as
 * Enter on it does, and the focus stays where it was, so the composer
 * keeps the keys. A row with nothing to disclose changes nothing. */
export function discloseRow(selection: ObjectSelection, rows: readonly Pick<Row, "id">[], row: number): ObjectSelection {
  const id = rowObjectId(rows, row);
  const object = id === undefined ? undefined : objectAt(selection, id);
  if (!object?.expandable || !CLICK_KINDS.has(object.kind)) return selection;
  return discloseObject(selection, object.id).selection;
}
