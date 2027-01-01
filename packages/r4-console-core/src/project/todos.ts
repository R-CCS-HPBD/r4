/**
 * The agent's to-do list (2026-12-24, next-shell parity rows G15 of
 * `chat.md` and TODO-1 of `teams.md`). The `todo_write` tool rewrites its
 * whole list on every call (`r4/src/r4/agent/tools.py`: `{ items: [{ id,
 * title, status: "not-started" | "in-progress" | "completed" }] }`). The
 * classic shell mirrors it into a checklist tray; here the list is one
 * `plan` block of the turn, changed in place by every later call, and the
 * `todo_write` call gets no tool row of its own (a failed one does).
 *
 * The block, which `tasks/tree.ts` (`planNode`) reads as the session's
 * `plan` Task (its newest block of kind `plan`: `summary` is the Task's
 * activity, `state` its state):
 *
 *   { kind: "plan", state: "running" | "ok" | "stopped",
 *     summary: "3/6 done · ▶ fit the residuals",
 *     body: "[x] read the picks\n[>] fit the residuals\n[ ] write the report" }
 *
 * A body line is `[x]` done, `[>]` in progress, `[ ]` pending or `[!]`
 * cancelled, then the item's text: the renderer draws the mark as a glyph
 * of its own table (`render/blocks.ts` `planLines`), a client that does not
 * know the form still reads a checklist. The block runs while an item is
 * left; a turn that ends with one left closes it `stopped`, never `ok`.
 * Lane `teams` may feed the same node from `get_session_plan`: keep this
 * shape.
 */

import { parseToolArgs } from "../lib/tool-args";
import { type Rec, isRecord } from "../view/fields";
import { type Projection, type Thread, blockId, emit, text } from "./state";

export type TodoState = "done" | "running" | "pending" | "cancelled";

export interface TodoItem {
  text: string;
  state: TodoState;
}

/** The tool names of a to-do list (the classic `isTodoToolName`). */
export function isTodoTool(name: string): boolean {
  return /^todo_?write$|^todo$/i.test(name.trim());
}

const STATE_OF: Readonly<Record<string, TodoState>> = {
  completed: "done",
  done: "done",
  finished: "done",
  in_progress: "running",
  running: "running",
  active: "running",
  cancelled: "cancelled",
  canceled: "cancelled",
  failed: "cancelled",
};

function stateOf(raw: unknown): TodoState {
  const key = text(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  return Object.hasOwn(STATE_OF, key) ? (STATE_OF[key] as TodoState) : "pending";
}

function itemOf(raw: unknown): TodoItem | null {
  if (!isRecord(raw)) return null;
  const label = [raw.title, raw.content, raw.task].map(text).find((value) => value.trim() !== "");
  return label === undefined ? null : { text: label.trim().replace(/\s+/g, " "), state: stateOf(raw.status) };
}

/** The list behind a call's arguments: the array itself, its `items` (the
 * tool's own key) or its `todos`; null when there is none. */
function listOf(args: unknown): unknown[] | null {
  if (Array.isArray(args)) return args;
  if (!isRecord(args)) return null;
  const list = [args.items, args.todos].find((value) => Array.isArray(value));
  return Array.isArray(list) ? list : null;
}

/** The to-do items of a `todo_write` call's `arguments`; null when the
 * arguments hold no list (the call is then an ordinary tool row). */
export function parseTodos(rawArguments: unknown): TodoItem[] | null {
  const list = listOf(parseToolArgs(rawArguments));
  if (!list) return null;
  const items = list.map(itemOf).filter((item): item is TodoItem => item !== null);
  return items.length > 0 ? items : null;
}

/** `3/6 done · ▶ fit the residuals`, `3/6 done · next: write the report`,
 * `6/6 done`. */
export function todoSummary(items: readonly TodoItem[]): string {
  const done = items.filter((item) => item.state === "done").length;
  const head = `${done}/${items.length} done`;
  const running = items.find((item) => item.state === "running");
  if (running) return `${head} · ▶ ${running.text}`;
  const next = items.find((item) => item.state === "pending");
  return next ? `${head} · next: ${next.text}` : head;
}

const BODY_MARK: Readonly<Record<TodoState, string>> = { done: "x", running: ">", pending: " ", cancelled: "!" };

export function todoBody(items: readonly TodoItem[]): string {
  return items.map((item) => `[${BODY_MARK[item.state]}] ${item.text}`).join("\n");
}

function isOpen(items: readonly TodoItem[]): boolean {
  return items.some((item) => item.state === "running" || item.state === "pending");
}

/** A `todo_write` call was announced with its list: add the turn's plan
 * block, or change it. */
export function setTodos(p: Projection, thread: Thread, at: number, turnId: string, items: readonly TodoItem[]): void {
  const facts = thread.facts;
  facts.todoOpen = isOpen(items);
  const fields: Rec = { summary: todoSummary(items), body: todoBody(items), state: facts.todoOpen ? "running" : "ok" };
  if (facts.todoId !== null) {
    emit(p, at, "block.patch", { blockId: facts.todoId, patch: fields });
    return;
  }
  facts.todoId = blockId(thread, "todo");
  emit(p, at, "block.add", { block: { id: facts.todoId, turnId, kind: "plan", ...fields } });
}

/** The turn ends: a list with an item left is `stopped`, not done (the
 * reducer would settle a running block of a finished turn as `ok`). */
export function settleTodos(p: Projection, thread: Thread, at: number): void {
  const facts = thread.facts;
  if (facts.todoId === null || !facts.todoOpen) return;
  emit(p, at, "block.close", { blockId: facts.todoId, state: "stopped" });
  facts.todoOpen = false;
}
